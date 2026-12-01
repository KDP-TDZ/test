import test from 'node:test';
import assert from 'node:assert/strict';
import {
  callBearApiChatCompletion,
  clearBearApiModelCapabilityCache,
  parseBearApiSseText,
} from '../server/bearApiProvider.js';

test('strict BearAPI model lock rejects responses served by a different model without retrying', async () => {
  clearBearApiModelCapabilityCache();
  const originalFetch = globalThis.fetch;
  const sentModels: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
    sentModels.push(body.model || '');
    return new Response(
      JSON.stringify({
        model: 'gemini-3.8-flash',
        choices: [{ message: { content: '{"claims":[]}' } }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    await assert.rejects(
      callBearApiChatCompletion({
        modelId: 'bear:claude-sonnet-5.5',
        prompt: 'Grade this',
        jsonMode: true,
        reasoningEffort: 'low',
        strictModelLock: true,
        apiKeyOverride: 'sk-test-key',
        stream: false,
      }),
      /BEARAPI_MODEL_MISMATCH.*claude-sonnet-5\.5.*gemini-3\.8-flash/
    );
    assert.deepEqual(sentModels, ['claude-sonnet-5.5']);
  } finally {
    globalThis.fetch = originalFetch;
    clearBearApiModelCapabilityCache();
  }
});

test('parseBearApiSseText concatenates delta chunks, strips [DONE], and extracts usage', () => {
  const sse = [
    'data: {"id":"1","model":"gpt-5.6-sol","choices":[{"delta":{"content":"O"}}]}',
    '',
    'data: {"id":"1","model":"gpt-5.6-sol","choices":[{"delta":{"content":"K"}}],"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}',
    '',
    'data: [DONE]',
    '',
  ].join('\n');

  const parsed = parseBearApiSseText(sse, 'gpt-5.6-sol');
  assert.equal(parsed.content, 'OK');
  assert.equal(parsed.model, 'gpt-5.6-sol');
  assert.equal(parsed.usage?.total_tokens, 15);
});

test('callBearApiChatCompletion handles SSE streaming response and cancels cleanly on [DONE]', async () => {
  clearBearApiModelCapabilityCache();
  const originalFetch = globalThis.fetch;
  const capturedBodies: Array<Record<string, unknown>> = [];

  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    capturedBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'data: {"model":"gpt-5.6-sol","choices":[{"delta":{"content":"<think>quick</think>O"}}]}\n\n'
          )
        );
        controller.enqueue(
          encoder.encode(
            'data: {"model":"gpt-5.6-sol","choices":[{"delta":{"content":"K"}}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}\n\n'
          )
        );
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    });
  }) as typeof fetch;

  try {
    const result = await callBearApiChatCompletion({
      modelId: 'bear:gpt-5.6-sol',
      prompt: 'Trả lời duy nhất 1 từ: OK',
      maxOutputTokens: 256,
      reasoningEffort: 'low',
      apiKeyOverride: 'sk-test-key',
    });

    assert.equal(capturedBodies[0]?.stream, true);
    assert.equal(capturedBodies[0]?.reasoning_effort, 'low');
    assert.equal(result.text, 'OK');
    assert.equal(result.resolvedModel, 'bear:gpt-5.6-sol');
    assert.equal(result.totalTokens, 12);
  } finally {
    globalThis.fetch = originalFetch;
    clearBearApiModelCapabilityCache();
  }
});

test('callBearApiChatCompletion auto-adapts minimal->low reasoning_effort, temperature, and max_completion_tokens on HTTP 400', async () => {
  clearBearApiModelCapabilityCache();
  const originalFetch = globalThis.fetch;
  const sentBodies: Array<Record<string, unknown>> = [];

  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    sentBodies.push(body);
    if (sentBodies.length === 1) {
      return new Response(
        JSON.stringify({
          error: {
            message:
              'Unsupported parameter: max_tokens is not supported with this model. Use max_completion_tokens. Unsupported temperature and reasoning_effort minimal.',
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        model: 'gpt-5.6-sol',
        choices: [{ message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const result = await callBearApiChatCompletion({
      modelId: 'bear:gpt-5.6-sol',
      prompt: 'Return JSON',
      jsonMode: true,
      maxOutputTokens: 256,
      reasoningEffort: 'minimal',
      apiKeyOverride: 'sk-test-key',
    });

    assert.equal(sentBodies.length, 2);
    assert.equal(sentBodies[0].reasoning_effort, 'minimal');
    assert.equal(sentBodies[0].max_tokens, 256);
    assert.equal(sentBodies[1].reasoning_effort, 'low');
    assert.equal(sentBodies[1].max_completion_tokens, 256);
    assert.equal('temperature' in sentBodies[1], false);
    assert.equal(result.text, '{"ok":true}');
  } finally {
    globalThis.fetch = originalFetch;
    clearBearApiModelCapabilityCache();
  }
});

test('parseBearApiSseText handles Anthropic content_block_delta and OpenAI Responses delta strings', () => {
  const anthropicSse = [
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{\\"ok\\":"}}',
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"true}"}}',
    'data: [DONE]',
  ].join('\n');
  assert.equal(parseBearApiSseText(anthropicSse, 'claude-sonnet-5').content, '{"ok":true}');

  const responsesSse = [
    'data: {"type":"response.output_text.delta","delta":"O"}',
    'data: {"type":"response.output_text.delta","delta":"K"}',
    'data: [DONE]',
  ].join('\n');
  assert.equal(parseBearApiSseText(responsesSse, 'gpt-5.6-sol').content, 'OK');
});

test('BearAPI key resolves BEARAPI_API_KEY and BEAR_API_KEY alias, with low-token defaults', async () => {
  const mod = await import('../server/bearApiProvider.js');
  const prevPrimary = process.env.BEARAPI_API_KEY;
  const prevAlias = process.env.BEAR_API_KEY;
  const prevEffort = process.env.BEARAPI_GRADE_EFFORT;
  const prevVerifyMode = process.env.BEARAPI_VERIFY_MODE;
  try {
    delete process.env.BEARAPI_API_KEY;
    process.env.BEAR_API_KEY = 'sk-alias-demo';
    assert.equal(mod.getBearApiKey(), 'sk-alias-demo');
    assert.equal(mod.isBearApiConfigured(), true);

    delete process.env.BEARAPI_GRADE_EFFORT;
    delete process.env.BEARAPI_VERIFY_MODE;
    assert.equal(mod.getBearApiGradeEffort(), 'low');
    process.env.BEARAPI_GRADE_EFFORT = 'minimal';
    assert.equal(mod.getBearApiGradeEffort(), 'low');
    assert.equal(mod.getBearApiVerifyMode(), 'smart');
  } finally {
    if (prevPrimary === undefined) delete process.env.BEARAPI_API_KEY;
    else process.env.BEARAPI_API_KEY = prevPrimary;
    if (prevAlias === undefined) delete process.env.BEAR_API_KEY;
    else process.env.BEAR_API_KEY = prevAlias;
    if (prevEffort === undefined) delete process.env.BEARAPI_GRADE_EFFORT;
    else process.env.BEARAPI_GRADE_EFFORT = prevEffort;
    if (prevVerifyMode === undefined) delete process.env.BEARAPI_VERIFY_MODE;
    else process.env.BEARAPI_VERIFY_MODE = prevVerifyMode;
  }
});

