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

function createBaseConfig(): SystemAiConfig {
  return {
    enabled: true,
    disabledReason: '',
    maintenanceMessage: '',
    allowedOrigins: [],
    activeModel: 'mistral-small-latest',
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
    taskModels: DEFAULT_TASK_MODELS,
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
});

test('Mistral 402 auto-fails over to Groq, cools down Mistral, and bypasses Mistral on subsequent requests until reset', async () => {
  const prevMistral = process.env.MISTRAL_API_KEY;
  const prevGroq = process.env.GROQ_API_KEY;
  const prevCfAcc = process.env.CLOUDFLARE_ACCOUNT_ID;
  const prevCfTok = process.env.CLOUDFLARE_API_TOKEN;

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

test('executeRoutedAiTask attaches multi-hop attemptTrace when all configured providers fail', async () => {
  const prevMistral = process.env.MISTRAL_API_KEY;
  const prevGroq = process.env.GROQ_API_KEY;
  const prevCfAcc = process.env.CLOUDFLARE_ACCOUNT_ID;
  const prevCfTok = process.env.CLOUDFLARE_API_TOKEN;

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

test('IteraCompute (Auto / Qwen3.8-27B) normalizes model IDs, appears in health snapshot, and rescues failed Mistral/Groq hops', async () => {
  const { normalizeSupportedModelId, getProviderForModel } = await import('./modelRouter.js');
  const { selectSecondGraderModel, selectCrossProviderVerifierModel } = await import(
    '../core/adaptiveApiPlan.js'
  );

  assert.equal(
    normalizeSupportedModelId('iteracompute:qwen/qwen3.8-27b'),
    'iteracompute:qwen/qwen3.8-27b'
  );
  assert.equal(
    normalizeSupportedModelId('ic:qwen/qwen3.8-27b'),
    'iteracompute:qwen/qwen3.8-27b'
  );
  assert.equal(normalizeSupportedModelId('iteracompute:Auto'), 'iteracompute:Auto');
  assert.equal(getProviderForModel('iteracompute:Auto'), 'iteracompute');
  assert.equal(getProviderForModel('iteracompute:qwen/qwen3.8-27b'), 'iteracompute');

  const secondGrader = selectSecondGraderModel({
    slot1Provider: 'mistral',
    configuredProviders: { mistral: true, groq: false, cloudflare: false, iteracompute: true },
  });
  assert.equal(secondGrader.primaryProvider, 'iteracompute');
  assert.equal(secondGrader.primaryModel, 'iteracompute:Auto');

  const verifier = selectCrossProviderVerifierModel({
    gradedByProvider: 'mistral',
    gradedByProviders: ['mistral', 'groq'],
    slot: 1,
    configuredProviders: { mistral: true, groq: true, cloudflare: false, iteracompute: true },
  });
  assert.equal(verifier.primaryProvider, 'iteracompute');
  assert.equal(verifier.primaryModel, 'iteracompute:Auto');

  const prevMistral = process.env.MISTRAL_API_KEY;
  const prevGroq = process.env.GROQ_API_KEY;
  const prevCfAcc = process.env.CLOUDFLARE_ACCOUNT_ID;
  const prevCfTok = process.env.CLOUDFLARE_API_TOKEN;
  const prevIc = process.env.ITERACOMPUTE_API_KEY;

  process.env.MISTRAL_API_KEY = 'mistral_test_key_for_unit_test_123456';
  delete process.env.GROQ_API_KEY;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;
  process.env.ITERACOMPUTE_API_KEY = 'ick_test_unit_placeholder_key_1234567890';

  clearProviderCooldown();
  clearAiResponseCache();

  try {
    const snapBefore = getProviderHealthSnapshot();
    assert.equal(snapBefore.iteracompute.configured, true);
    assert.equal(snapBefore.iteracompute.status, 'healthy');

    const cfg = createBaseConfig();
    const called: string[] = [];
    const res = await executeRoutedAiTask({
      taskType: 'knowledge_analysis',
      config: cfg,
      bypassCache: true,
      runWithModel: async (modelId) => {
        called.push(modelId);
        if (!modelId.startsWith('iteracompute:')) {
          throw new Error('Mistral 429 RESOURCE_EXHAUSTED (mistral-small-latest): rate limit');
        }
        return { ok: true, used: modelId };
      },
    });

    assert.equal(res.usedFallback, true);
    assert.equal(res.actualModel, 'iteracompute:Auto');
    assert.deepEqual(called, ['mistral:mistral-small-latest', 'iteracompute:Auto']);
  } finally {
    clearProviderCooldown();
    clearAiResponseCache();
    if (prevMistral === undefined) delete process.env.MISTRAL_API_KEY;
    else process.env.MISTRAL_API_KEY = prevMistral;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
    if (prevCfAcc === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
    else process.env.CLOUDFLARE_ACCOUNT_ID = prevCfAcc;
    if (prevCfTok === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
    else process.env.CLOUDFLARE_API_TOKEN = prevCfTok;
    if (prevIc === undefined) delete process.env.ITERACOMPUTE_API_KEY;
    else process.env.ITERACOMPUTE_API_KEY = prevIc;
  }
});

test('callIteracomputeChatCompletion uses official Auto payload (reasoning_effort: low, max_tokens >= 512) and rejects empty replies', async () => {
  const { callIteracomputeChatCompletion, ITERACOMPUTE_API_URL } = await import(
    './iteracomputeProvider.js'
  );

  const originalFetch = globalThis.fetch;
  const captured: Array<{ url: string; body: Record<string, unknown>; authHeader: string }> = [];

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      captured.push({
        url: String(input),
        body: parsedBody,
        authHeader: headers.Authorization || headers.authorization || '',
      });
      return new Response(
        JSON.stringify({
          model: 'Auto',
          choices: [{ message: { content: 'Hello!' } }],
          usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const okResult = await callIteracomputeChatCompletion({
      modelId: 'iteracompute:Auto',
      prompt: 'Reply with exactly: Hello!',
      maxOutputTokens: 64,
      temperature: 0.3,
      apiKeyOverride: 'ick_unit_test_dummy_key_1234567890',
    });

    assert.equal(okResult.text, 'Hello!');
    assert.equal(okResult.resolvedModel, 'iteracompute:Auto');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, ITERACOMPUTE_API_URL);
    assert.equal(captured[0].authHeader, 'Bearer ick_unit_test_dummy_key_1234567890');
    assert.equal(captured[0].body.model, 'Auto');
    assert.equal(captured[0].body.max_tokens, 512);
    assert.equal(captured[0].body.reasoning_effort, 'low');
    assert.equal(captured[0].body.temperature, undefined);
    assert.equal(captured[0].body.chat_template_kwargs, undefined);
    assert.deepEqual(captured[0].body.messages, [
      { role: 'user', content: 'Reply with exactly: Hello!' },
    ]);

    // Empty content must throw rather than reporting success
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          model: 'Auto',
          choices: [{ message: { content: '   ', reasoning_content: 'thinking only' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    await assert.rejects(
      () =>
        callIteracomputeChatCompletion({
          modelId: 'iteracompute:Auto',
          prompt: 'Reply with exactly: Hello!',
          maxOutputTokens: 512,
          apiKeyOverride: 'ick_unit_test_dummy_key_1234567890',
        }),
      /phản hồi rỗng/
    );

    // Legacy model 403 key_model_access_denied must auto-retry with Auto (reasoning_effort: low)
    const retryModels: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      retryModels.push(String(parsedBody.model || ''));
      if (parsedBody.model === 'qwen/qwen3.8-27b') {
        return new Response(
          JSON.stringify({
            error: {
              message: 'This API key is not allowed to call the requested model.',
              type: 'permission_error',
              code: 'key_model_access_denied',
            },
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          model: 'Auto',
          choices: [{ message: { content: 'Hello from Auto!' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const autoRetryRes = await callIteracomputeChatCompletion({
      modelId: 'iteracompute:qwen/qwen3.8-27b',
      prompt: 'Reply with exactly: Hello!',
      maxOutputTokens: 256,
      apiKeyOverride: 'ick_unit_test_dummy_key_1234567890',
    });
    assert.deepEqual(retryModels, ['qwen/qwen3.8-27b', 'Auto']);
    assert.equal(autoRetryRes.text, 'Hello from Auto!');

    // 403 provider_permission_denied must report PERMISSION_DENIED (not API_KEY_INVALID) and trigger billing_blocked cooldown
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: {
            message: 'IteraCompute access denied',
            type: 'permission_error',
            code: 'provider_permission_denied',
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    let permErr: Error | null = null;
    try {
      await callIteracomputeChatCompletion({
        modelId: 'iteracompute:Auto',
        prompt: 'Reply with exactly: Hello!',
        maxOutputTokens: 512,
        apiKeyOverride: 'ick_unit_test_dummy_key_1234567890',
      });
    } catch (err) {
      permErr = err as Error;
    }
    assert.ok(permErr);
    assert.match(permErr.message, /PERMISSION_DENIED/);
    assert.doesNotMatch(permErr.message, /API_KEY_INVALID/);
    const classified = classifyProviderFailure(permErr);
    assert.equal(classified.code, 'PROVIDER_PERMISSION_DENIED');
    assert.equal(classified.shouldCooldown, true);
    assert.equal(classified.cooldownStatus, 'billing_blocked');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
