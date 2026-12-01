import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractJsonStringFromModelOutput,
  isGroqChatModelId,
  isGroqModelId,
  isGroqVisionModelId,
  normalizeGroqModelId,
  pickBestAvailableGroqModel,
  stripGroqPrefix,
} from './groqProvider.js';
import {
  buildCloudflareChatEndpoint,
  isCloudflareModelId,
  stripCloudflarePrefix,
} from './cloudflareProvider.js';
import {
  isMistralModelId,
  stripMistralPrefix,
} from './mistralProvider.js';
import {
  decryptSecretPayload,
  encryptSecretPayload,
  maskCloudflareIdentifier,
  validateApiKeyInput,
  validateCloudflareAccountId,
  validateCloudflareToken,
} from './singleKeyService.js';
import { DEFAULT_TASK_MODELS, MODEL_CATALOG } from './modelDefaults.js';

test('isMistralModelId, isGroqModelId, isCloudflareModelId, and prefix strippers handle 3-provider IDs cleanly', () => {
  assert.equal(isMistralModelId('mistral:mistral-small-latest'), true);
  assert.equal(isMistralModelId('MISTRAL:ministral-8b-latest'), true);
  assert.equal(isMistralModelId('groq:openai/gpt-oss-120b'), false);
  assert.equal(stripMistralPrefix('mistral:mistral-small-latest'), 'mistral-small-latest');

  assert.equal(isGroqModelId('groq:openai/gpt-oss-120b'), true);
  assert.equal(isGroqModelId('GROQ:openai/gpt-oss-20b'), true);
  assert.equal(isGroqModelId('mistral:mistral-small-latest'), false);
  assert.equal(stripGroqPrefix('groq:openai/gpt-oss-120b'), 'openai/gpt-oss-120b');
  assert.equal(isGroqVisionModelId('groq:qwen/qwen3.8-27b'), true);
  assert.equal(isGroqVisionModelId('groq:meta-llama/llama-4-scout-17b-16e-instruct'), true);
  assert.equal(isGroqVisionModelId('groq:openai/gpt-oss-120b'), false);

  assert.equal(isCloudflareModelId('cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast'), true);
  assert.equal(isCloudflareModelId('CF:@cf/meta/llama-3.1-8b-instruct-fast'), true);
  assert.equal(isCloudflareModelId('mistral:mistral-small-latest'), false);
  assert.equal(
    stripCloudflarePrefix('cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast'),
    '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
  );
  assert.match(buildCloudflareChatEndpoint('acc_123'), /accounts\/acc_123\/ai\/v1\/chat\/completions/);
});

test('normalizeGroqModelId upgrades retired/legacy Groq IDs and preserves active models', () => {
  assert.equal(normalizeGroqModelId('groq:llama3-70b-8192'), 'groq:openai/gpt-oss-120b');
  assert.equal(normalizeGroqModelId('groq:llama3-8b-8192'), 'groq:openai/gpt-oss-20b');
  assert.equal(
    normalizeGroqModelId('groq:meta-llama/llama-4-scout-17b-16e-instruct'),
    'groq:qwen/qwen3.8-27b'
  );
  assert.equal(normalizeGroqModelId('groq:llama-3.3-70b-versatile'), 'groq:llama-3.3-70b-versatile');
  assert.equal(normalizeGroqModelId('groq:llama-3.1-8b-instant'), 'groq:llama-3.1-8b-instant');
  assert.equal(normalizeGroqModelId('groq:openai/gpt-oss-120b'), 'groq:openai/gpt-oss-120b');
  assert.equal(normalizeGroqModelId('mistral:mistral-small-latest'), 'mistral:mistral-small-latest');
});

test('isGroqChatModelId and pickBestAvailableGroqModel filter non-chat models and select preferred fallback', () => {
  assert.equal(isGroqChatModelId('whisper-large-v3'), false);
  assert.equal(isGroqChatModelId('playai-tts'), false);
  assert.equal(isGroqChatModelId('meta-llama/llama-guard-4-12b'), false);
  assert.equal(isGroqChatModelId('openai/gpt-oss-120b'), true);
  assert.equal(isGroqChatModelId('qwen/qwen3-32b'), true);

  assert.equal(
    pickBestAvailableGroqModel(['qwen/qwen3-32b', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b']),
    'openai/gpt-oss-120b'
  );
  assert.equal(
    pickBestAvailableGroqModel(['qwen/qwen3-32b', 'openai/gpt-oss-20b'], 'openai/gpt-oss-20b'),
    'qwen/qwen3-32b'
  );
});

test('extractJsonStringFromModelOutput strips markdown fences and surrounding prose', () => {
  assert.equal(
    extractJsonStringFromModelOutput('```json\n{"ok":true,"count":3}\n```'),
    '{"ok":true,"count":3}'
  );
  assert.equal(
    extractJsonStringFromModelOutput('Đây là kết quả:\n{"suggestedGrade":"10"}\nXong.'),
    '{"suggestedGrade":"10"}'
  );
  assert.equal(extractJsonStringFromModelOutput(''), '{}');
});

test('MODEL_CATALOG prioritizes BearAPI (#1) and retains legacy 3-provider free entries', () => {
  assert.equal(MODEL_CATALOG[0].provider, 'bearapi');
  assert.equal(MODEL_CATALOG[0].modelId, 'bear:claude-sonnet-5.5');
  const ids = MODEL_CATALOG.map((m) => m.modelId);
  assert.ok(ids.includes('bear:claude-sonnet-5.5'));
  assert.ok(ids.includes('bear:gpt-5.6-sol'));
  assert.ok(ids.includes('bear:gemini-3.8-flash'));
  assert.ok(ids.includes('mistral:mistral-small-latest'));
  assert.ok(ids.includes('mistral:ministral-8b-latest'));
  assert.ok(ids.includes('groq:openai/gpt-oss-120b'));
  assert.ok(ids.includes('groq:qwen/qwen3.8-27b'));
  assert.ok(ids.includes('groq:openai/gpt-oss-20b'));
  assert.ok(ids.includes('cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast'));
  assert.ok(ids.includes('cf:@cf/qwen/qwen3.8-27b'));
  assert.ok(ids.includes('cf:@cf/meta/llama-3.1-8b-instruct-fast'));

  // Vision models exist on all 3 providers (Groq Qwen, Cloudflare Qwen, Mistral Small)
  assert.equal(
    MODEL_CATALOG.find((m) => m.modelId === 'groq:qwen/qwen3.8-27b')?.supportsMultimodal,
    true
  );
  assert.equal(
    MODEL_CATALOG.find((m) => m.modelId === 'cf:@cf/qwen/qwen3.8-27b')?.supportsMultimodal,
    true
  );
  assert.equal(
    MODEL_CATALOG.find((m) => m.modelId === 'mistral:mistral-small-latest')?.supportsMultimodal,
    true
  );

  // Exactly 3 core BearAPI models (Quét -> Chấm -> Dò)
  const bearModels = MODEL_CATALOG.filter((m) => m.provider === 'bearapi').map((m) => m.modelId);
  assert.deepEqual(bearModels, [
    'bear:claude-sonnet-5.5',
    'bear:gpt-5.6-sol',
    'bear:gemini-3.8-flash',
  ]);

  // Core Kiểm định tasks (Quét -> Chấm -> Dò) default 100% to BearAPI
  const verificationTasks = [
    'curriculum_extraction',
    'knowledge_analysis',
    'completeness_analysis',
    'claim_validation',
  ] as const;
  for (const t of verificationTasks) {
    const taskModel = DEFAULT_TASK_MODELS[t].defaultModel;
    if (t === 'knowledge_analysis') {
      assert.equal(taskModel, 'groq:openai/gpt-oss-120b');
      assert.equal(DEFAULT_TASK_MODELS[t].fallbackModel, taskModel);
    } else {
      assert.ok(taskModel.startsWith('bear:'));
      assert.ok(DEFAULT_TASK_MODELS[t].fallbackModel.startsWith('bear:'));
    }
    assert.equal(DEFAULT_TASK_MODELS[t].promptVersion, 'v6.0_groq_single_pass');
    assert.equal(DEFAULT_TASK_MODELS[t].enableFallback, true);
  }
  assert.equal(DEFAULT_TASK_MODELS.curriculum_extraction.defaultModel, 'bear:gemini-3.8-flash');
  assert.equal(DEFAULT_TASK_MODELS.claim_validation.defaultModel, 'bear:gpt-5.6-sol');

  // Auxiliary tabs outside Kiểm định default to Free providers (saving BearAPI credits)
  const auxiliaryTasks = [
    'subject_classification',
    'quiz_blueprint',
    'quiz_generation',
    'quiz_validation',
    'answer_explanation',
    'flashcard_generation',
    'feedback_analysis',
  ] as const;
  for (const t of auxiliaryTasks) {
    assert.equal(DEFAULT_TASK_MODELS[t].defaultModel.startsWith('bear:'), false);
    assert.equal(DEFAULT_TASK_MODELS[t].promptVersion, 'v6.0_groq_single_pass');
    assert.equal(DEFAULT_TASK_MODELS[t].enableFallback, true);
  }
});

test('provider secret encryption, validation, and Firestore maskedIdentifier constraints hold', () => {
  const samplePayload = JSON.stringify({
    accountId: '0123456789abcdef0123456789abcdef',
    apiToken: 'cf_test_token_1234567890abcdef',
  });
  const enc = encryptSecretPayload(samplePayload);
  assert.ok(enc.ciphertext.length >= 16 && enc.ciphertext.length <= 1024);
  assert.ok(enc.iv.length >= 8 && enc.iv.length <= 64);
  assert.ok(enc.authTag.length >= 16 && enc.authTag.length <= 64);
  assert.equal(decryptSecretPayload(enc), samplePayload);

  const masked = maskCloudflareIdentifier(
    '0123456789abcdef0123456789abcdef',
    'cf_test_token_1234567890abcdef'
  );
  assert.ok(masked.length > 0 && masked.length <= 40);

  assert.equal(validateApiKeyInput('gsk_1234567890abcdefghij').valid, true);
  assert.equal(validateApiKeyInput('short').valid, false);
  assert.equal(validateApiKeyInput('gsk_1234567890 abcdefghij').valid, false);

  assert.equal(validateCloudflareAccountId('0123456789abcdef0123456789abcdef').valid, true);
  assert.equal(validateCloudflareAccountId('../etc/passwd123456').valid, false);
  assert.equal(validateCloudflareAccountId('short').valid, false);

  assert.equal(validateCloudflareToken('cf_token_1234567890').valid, true);
  assert.equal(validateCloudflareToken('bad token with spaces 12345').valid, false);
});

