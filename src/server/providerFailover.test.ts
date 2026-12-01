import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyProviderFailure,
  clearAiResponseCache,
  clearProviderCooldown,
  DEFAULT_TASK_MODELS,
  executeRoutedAiTask,
  getProviderHealthSnapshot,
  isProviderCoolingDown,
  type RoutedAttemptTrace,
} from './modelRouter.js';
import type { SystemAiConfig } from '../core/types.js';

function createBaseConfig(primary = 'mistral:mistral-small-latest', fallback = 'groq:openai/gpt-oss-120b'): SystemAiConfig {
  const taskModels = { ...DEFAULT_TASK_MODELS };
  for (const key of Object.keys(taskModels) as Array<keyof typeof taskModels>) {
    taskModels[key] = {
      ...taskModels[key],
      defaultModel: primary,
      fallbackModel: fallback,
      enableFallback: true,
    };
  }
  return {
    enabled: true,
    disabledReason: '',
    maintenanceMessage: '',
    allowedOrigins: [],
    activeModel: primary,
    adaptiveLongTextThresholdChars: 1500,
    configVersion: 1,
    rateLimitConfig: {
      requestsPerMinute: 20,
      requestsPerHour: 120,
      analysesPerDay: 50,
      cooldownSeconds: 5,
      maximumConcurrentJobs: 3,
      maximumPagesPerAnalysis: 25,
      maximumFileSizeMb: 20,
    },
    taskModels,
    updatedAt: new Date().toISOString(),
    updatedBy: 'test',
  };
}

test('classifyProviderFailure detects Mistral HTTP 402 subscription errors for billing cooldown', () => {
  const c1 = classifyProviderFailure(
    new Error('Mistral 402 MISTRAL_BILLING_REQUIRED (mistral-small-latest): You need a subscription to access this API.')
  );
  assert.equal(c1.code, 'MISTRAL_BILLING_REQUIRED');
  assert.equal(c1.shouldCooldown, true);
  assert.equal(c1.cooldownStatus, 'billing_blocked');

  const c2 = classifyProviderFailure(
    new Error('Mistral HTTP 402 (mistral-small-latest): You need a subscription to access this API.')
  );
  assert.equal(c2.code, 'MISTRAL_BILLING_REQUIRED');
  assert.equal(c2.shouldCooldown, true);

  const c3 = classifyProviderFailure(new Error('Mistral 429 RESOURCE_EXHAUSTED (mistral-small-latest): rate limit'));
  assert.equal(c3.code, 'PROVIDER_QUOTA_EXCEEDED');
  assert.equal(c3.shouldCooldown, false);

  const c4 = classifyProviderFailure(
    new Error('BearAPI 402 BEARAPI_BILLING_REQUIRED (claude-sonnet-5): insufficient credits')
  );
  assert.equal(c4.code, 'BEARAPI_BILLING_REQUIRED');
  assert.equal(c4.shouldCooldown, true);
  assert.equal(c4.cooldownStatus, 'billing_blocked');
});

test('BearAPI Kiểm định falls back cleanly between BearAPI models without touching free providers, while Quiz uses Free first and falls back to BearAPI on cold start', async () => {
  const prevBear = process.env.BEARAPI_API_KEY;
  const prevLegacy = process.env.ENABLE_LEGACY_FREE_PROVIDERS;
  const prevMistral = process.env.MISTRAL_API_KEY;
  const prevGroq = process.env.GROQ_API_KEY;
  const prevCfAcc = process.env.CLOUDFLARE_ACCOUNT_ID;
  const prevCfTok = process.env.CLOUDFLARE_API_TOKEN;

  delete process.env.ENABLE_LEGACY_FREE_PROVIDERS;
  process.env.BEARAPI_API_KEY = 'sk-bear-unit-test-123456';
  process.env.MISTRAL_API_KEY = 'mistral_free_key_123456';
  process.env.GROQ_API_KEY = 'gsk_free_key_123456';
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;

  clearProviderCooldown();
  clearAiResponseCache();

  try {
    // 1) Kiểm định (knowledge_analysis): ONLY uses BearAPI (claude-sonnet-5 -> gpt-5.6-sol), never touches free providers
    const cfg = createBaseConfig('bear:claude-sonnet-5', 'bear:gpt-5.6-sol');
    const calledGrade: string[] = [];

    const gradeRes = await executeRoutedAiTask({
      taskType: 'knowledge_analysis',
      config: cfg,
      bypassCache: true,
      runWithModel: async (modelId) => {
        calledGrade.push(modelId);
        if (modelId === 'bear:claude-sonnet-5') {
          throw new Error('BearAPI 429 RESOURCE_EXHAUSTED (claude-sonnet-5): busy');
        }
        return { ok: true, used: modelId };
      },
    });

    assert.equal(gradeRes.usedFallback, true);
    assert.equal(gradeRes.actualModel, 'bear:gpt-5.6-sol');
    assert.deepEqual(calledGrade, ['bear:claude-sonnet-5', 'bear:gpt-5.6-sol']);

    // 2) Auxiliary tab outside Kiểm định (quiz_generation): uses Free Groq first when free key is configured
    const hybridCfg: SystemAiConfig = {
      ...cfg,
      taskModels: { ...DEFAULT_TASK_MODELS },
    };
    const calledQuizFree: string[] = [];
    const quizFreeRes = await executeRoutedAiTask({
      taskType: 'quiz_generation',
      config: hybridCfg,
      bypassCache: true,
      runWithModel: async (modelId) => {
        calledQuizFree.push(modelId);
        return { ok: true, used: modelId };
      },
    });
    assert.equal(quizFreeRes.actualModel.startsWith('groq:'), true);
    assert.equal(calledQuizFree.length, 1);

    // 3) Cold start with ONLY BEARAPI_API_KEY (no free keys): Quiz still works seamlessly via bear:gemini-3.8-flash
    delete process.env.MISTRAL_API_KEY;
    delete process.env.GROQ_API_KEY;
    const calledQuizColdStart: string[] = [];
    const quizColdRes = await executeRoutedAiTask({
      taskType: 'quiz_generation',
      config: hybridCfg,
      bypassCache: true,
      runWithModel: async (modelId) => {
        calledQuizColdStart.push(modelId);
        return { ok: true, used: modelId };
      },
    });
    assert.equal(quizColdRes.actualModel, 'bear:gemini-3.8-flash');
    assert.deepEqual(calledQuizColdStart, ['bear:gemini-3.8-flash']);

    const snap = getProviderHealthSnapshot();
    assert.equal(snap.bearapi.configured, true);
    assert.equal(snap.mistral.configured, false);
    assert.equal(snap.groq.configured, false);
    assert.equal(snap.cloudflare.configured, false);
  } finally {
    clearProviderCooldown();
    clearAiResponseCache();
    if (prevBear === undefined) delete process.env.BEARAPI_API_KEY;
    else process.env.BEARAPI_API_KEY = prevBear;
    if (prevLegacy === undefined) delete process.env.ENABLE_LEGACY_FREE_PROVIDERS;
    else process.env.ENABLE_LEGACY_FREE_PROVIDERS = prevLegacy;
    if (prevMistral === undefined) delete process.env.MISTRAL_API_KEY;
    else process.env.MISTRAL_API_KEY = prevMistral;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
    if (prevCfAcc === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
    else process.env.CLOUDFLARE_ACCOUNT_ID = prevCfAcc;
    if (prevCfTok === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
    else process.env.CLOUDFLARE_API_TOKEN = prevCfTok;
  }
});

test('Mistral 402 auto-fails over to Groq when legacy free providers are enabled, cools down Mistral, and bypasses Mistral until reset', async () => {
  const prevBear = process.env.BEARAPI_API_KEY;
  const prevLegacy = process.env.ENABLE_LEGACY_FREE_PROVIDERS;
  const prevMistral = process.env.MISTRAL_API_KEY;
  const prevGroq = process.env.GROQ_API_KEY;
  const prevCfAcc = process.env.CLOUDFLARE_ACCOUNT_ID;
  const prevCfTok = process.env.CLOUDFLARE_API_TOKEN;

  delete process.env.BEARAPI_API_KEY;
  process.env.ENABLE_LEGACY_FREE_PROVIDERS = 'true';
  process.env.MISTRAL_API_KEY = 'mistral_test_key_for_unit_test_123456';
  process.env.GROQ_API_KEY = 'gsk_test_key_for_unit_test_1234567890';
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;

  clearProviderCooldown();
  clearAiResponseCache();

  try {
    const cfg = createBaseConfig();
    const calledModelsRun1: string[] = [];

    const firstResult = await executeRoutedAiTask({
      taskType: 'knowledge_analysis',
      config: cfg,
      bypassCache: true,
      runWithModel: async (modelId) => {
        calledModelsRun1.push(modelId);
        if (!modelId.startsWith('groq:')) {
          throw new Error(
            'Mistral 402 MISTRAL_BILLING_REQUIRED (mistral-small-latest): You need a subscription to access this API.'
          );
        }
        return { ok: true, used: modelId };
      },
    });

    assert.equal(firstResult.usedFallback, true);
    assert.ok(firstResult.actualModel.startsWith('groq:'));
    assert.equal(calledModelsRun1.length, 2);
    assert.equal(isProviderCoolingDown('mistral'), true);
    const snapshot = getProviderHealthSnapshot();
    assert.equal(snapshot.mistral.status, 'billing_blocked');
    assert.equal(snapshot.groq.status, 'healthy');

    // Second request must route directly to Groq without calling Mistral again
    const calledModelsRun2: string[] = [];
    const secondResult = await executeRoutedAiTask({
      taskType: 'knowledge_analysis',
      config: cfg,
      bypassCache: true,
      runWithModel: async (modelId) => {
        calledModelsRun2.push(modelId);
        return { ok: true, used: modelId };
      },
    });

    assert.equal(calledModelsRun2.length, 1);
    assert.ok(calledModelsRun2[0].startsWith('groq:'));
    assert.ok(secondResult.actualModel.startsWith('groq:'));

    // After Admin resets provider health, Mistral is eligible again
    clearProviderCooldown('mistral');
    assert.equal(isProviderCoolingDown('mistral'), false);
    const calledModelsRun3: string[] = [];
    await executeRoutedAiTask({
      taskType: 'knowledge_analysis',
      config: cfg,
      bypassCache: true,
      runWithModel: async (modelId) => {
        calledModelsRun3.push(modelId);
        return { ok: true, used: modelId };
      },
    });
    assert.equal(calledModelsRun3[0], 'mistral:mistral-small-latest');
  } finally {
    clearProviderCooldown();
    clearAiResponseCache();
    if (prevBear === undefined) delete process.env.BEARAPI_API_KEY;
    else process.env.BEARAPI_API_KEY = prevBear;
    if (prevLegacy === undefined) delete process.env.ENABLE_LEGACY_FREE_PROVIDERS;
    else process.env.ENABLE_LEGACY_FREE_PROVIDERS = prevLegacy;
    if (prevMistral === undefined) delete process.env.MISTRAL_API_KEY;
    else process.env.MISTRAL_API_KEY = prevMistral;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
    if (prevCfAcc === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
    else process.env.CLOUDFLARE_ACCOUNT_ID = prevCfAcc;
    if (prevCfTok === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
    else process.env.CLOUDFLARE_API_TOKEN = prevCfTok;
  }
});

test('executeRoutedAiTask attaches multi-hop attemptTrace when all configured legacy providers fail', async () => {
  const prevBear = process.env.BEARAPI_API_KEY;
  const prevLegacy = process.env.ENABLE_LEGACY_FREE_PROVIDERS;
  const prevMistral = process.env.MISTRAL_API_KEY;
  const prevGroq = process.env.GROQ_API_KEY;
  const prevCfAcc = process.env.CLOUDFLARE_ACCOUNT_ID;
  const prevCfTok = process.env.CLOUDFLARE_API_TOKEN;

  delete process.env.BEARAPI_API_KEY;
  process.env.ENABLE_LEGACY_FREE_PROVIDERS = 'true';
  process.env.MISTRAL_API_KEY = 'mistral_test_key_for_unit_test_123456';
  process.env.GROQ_API_KEY = 'gsk_test_key_for_unit_test_1234567890';
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;

  clearProviderCooldown();
  clearAiResponseCache();

  try {
    const cfg = createBaseConfig();
    let caught: (Error & { attemptTrace?: RoutedAttemptTrace[] }) | null = null;
    try {
      await executeRoutedAiTask({
        taskType: 'knowledge_analysis',
        config: cfg,
        bypassCache: true,
        runWithModel: async (modelId) => {
          if (modelId.startsWith('groq:')) {
            throw new Error('Groq 401 API_KEY_INVALID (openai/gpt-oss-120b): Invalid API Key');
          }
          throw new Error(
            'Mistral 402 MISTRAL_BILLING_REQUIRED (mistral-small-latest): You need a subscription to access this API.'
          );
        },
      });
    } catch (err) {
      caught = err as Error & { attemptTrace?: RoutedAttemptTrace[] };
    }

    assert.ok(caught);
    assert.ok(Array.isArray(caught.attemptTrace));
    assert.equal(caught.attemptTrace.length, 2);
    assert.equal(caught.attemptTrace[0].provider, 'mistral');
    assert.equal(caught.attemptTrace[0].errorCode, 'MISTRAL_BILLING_REQUIRED');
    assert.equal(caught.attemptTrace[1].provider, 'groq');
    assert.equal(caught.attemptTrace[1].errorCode, 'PROVIDER_AUTH_ERROR');
  } finally {
    clearProviderCooldown();
    clearAiResponseCache();
    if (prevBear === undefined) delete process.env.BEARAPI_API_KEY;
    else process.env.BEARAPI_API_KEY = prevBear;
    if (prevLegacy === undefined) delete process.env.ENABLE_LEGACY_FREE_PROVIDERS;
    else process.env.ENABLE_LEGACY_FREE_PROVIDERS = prevLegacy;
    if (prevMistral === undefined) delete process.env.MISTRAL_API_KEY;
    else process.env.MISTRAL_API_KEY = prevMistral;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
    if (prevCfAcc === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
    else process.env.CLOUDFLARE_ACCOUNT_ID = prevCfAcc;
    if (prevCfTok === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
    else process.env.CLOUDFLARE_API_TOKEN = prevCfTok;
  }
});
