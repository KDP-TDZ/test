import { extractJsonStringFromModelOutput } from './groqProvider.js';

export const DEFAULT_BEARAPI_BASE_URL = 'https://api.bearapiai.com/v1';

export const BEARAPI_DEFAULT_GRADE_MODEL = 'bear:gpt-6-sol';
export const BEARAPI_DEFAULT_VERIFY_MODEL = 'bear:gpt-5.6-sol';
export const BEARAPI_DEFAULT_VISION_MODEL = 'bear:gemini-3.8-flash';
// Reuse the 3 core BearAPI models (no extra 4th/5th model needed)
export const BEARAPI_DEFAULT_FALLBACK_GRADE_MODEL = BEARAPI_DEFAULT_VERIFY_MODEL;
export const BEARAPI_DEFAULT_FAST_MODEL = BEARAPI_DEFAULT_VISION_MODEL;

export type BearApiReasoningEffort = 'none' | 'minimal' | 'low' | 'medium';
export type BearApiVerifyMode = 'smart' | 'always' | 'off';

const KNOWN_BEARAPI_MODEL_PREFIXES = [
  'claude-',
  'gpt-5',
  'gpt-6',
  'gemini-3.8',
  'gemini-4',
];

export function isLegacyFreeProvidersEnabled(): boolean {
  return String(process.env.ENABLE_LEGACY_FREE_PROVIDERS || '').trim().toLowerCase() === 'true';
}

export function getBearApiBaseUrl(): string {
  const raw = String(process.env.BEARAPI_BASE_URL || DEFAULT_BEARAPI_BASE_URL).trim();
  return raw.replace(/\/+$/, '');
}

export function getBearApiChatCompletionsUrl(): string {
  const base = getBearApiBaseUrl();
  if (base.endsWith('/chat/completions')) return base;
  return `${base}/chat/completions`;
}

export function getBearApiKey(): string {
  return String(
    process.env.BEARAPI_API_KEY ||
      process.env.BEAR_API_KEY ||
      process.env.BEARAPIAI_API_KEY ||
      ''
  ).trim();
}

export function isBearApiConfigured(): boolean {
  return getBearApiKey().length > 0;
}

export function isBearApiModelId(modelId: string): boolean {
  const clean = String(modelId || '').trim().toLowerCase();
  if (!clean) return false;
  if (clean.startsWith('bear:') || clean.startsWith('bearapi:')) return true;
  if (clean.startsWith('mistral:') || clean.startsWith('groq:') || clean.startsWith('cf:') || clean.startsWith('cloudflare:')) {
    return false;
  }
  return KNOWN_BEARAPI_MODEL_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

export function stripBearApiPrefix(modelId: string): string {
  const trimmed = String(modelId || '').trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('bear:')) return trimmed.slice(5).trim();
  if (lower.startsWith('bearapi:')) return trimmed.slice(8).trim();
  return trimmed;
}

export function normalizeBearApiModelId(modelId: string): string {
  const raw = stripBearApiPrefix(modelId);
  if (!raw) return getBearApiGradeModel();
  return `bear:${raw}`;
}

export function getBearApiGradeModel(): string {
  const envVal = String(process.env.BEARAPI_GRADE_MODEL || '').trim();
  return envVal ? normalizeBearApiModelId(envVal) : BEARAPI_DEFAULT_GRADE_MODEL;
}

export function getBearApiFallbackGradeModel(): string {
  const envVal = String(process.env.BEARAPI_FALLBACK_GRADE_MODEL || '').trim();
  return envVal ? normalizeBearApiModelId(envVal) : getBearApiVerifyModel();
}

export function getBearApiVerifyModel(): string {
  const envVal = String(process.env.BEARAPI_VERIFY_MODEL || '').trim();
  return envVal ? normalizeBearApiModelId(envVal) : BEARAPI_DEFAULT_VERIFY_MODEL;
}

export function getBearApiVisionModel(): string {
  const envVal = String(process.env.BEARAPI_VISION_MODEL || '').trim();
  return envVal ? normalizeBearApiModelId(envVal) : BEARAPI_DEFAULT_VISION_MODEL;
}

export function getBearApiFastModel(): string {
  const envVal = String(process.env.BEARAPI_FAST_MODEL || '').trim();
  return envVal ? normalizeBearApiModelId(envVal) : getBearApiVisionModel();
}

function parseReasoningEffort(
  raw: string | undefined,
  fallback: BearApiReasoningEffort
): BearApiReasoningEffort {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'none' || v === 'minimal' || v === 'low' || v === 'medium') {
    return v;
  }
  return fallback;
}

/**
 * Default reasoning effort for grading (<= 4 pages): 'minimal' to balance accuracy and low token spend.
 * Override via BEARAPI_GRADE_EFFORT=none|minimal|low.
 */
export function getBearApiGradeEffort(): BearApiReasoningEffort {
  return 'low';
}

/**
 * Default reasoning effort for Tier 3 verification: 'minimal'.
 * Override via BEARAPI_VERIFY_EFFORT=none|minimal|low.
 */
export function getBearApiVerifyEffort(): BearApiReasoningEffort {
  return parseReasoningEffort(process.env.BEARAPI_VERIFY_EFFORT, 'minimal');
}

/**
 * Tier 3 Verifier mode on BearAPI:
 * - 'smart' (default): skip Call 2 when primary grader already caught concrete errors cleanly;
 *   auto-run Call 2 only if primary returned 0 errors on a substantial doc (anti-sycophancy guard)
 *   or left UNVERIFIED/AMBIGUOUS claims. Cuts token spend ~45-50% on normal runs.
 * - 'always': always run Tier 3 Verifier after primary grading.
 * - 'off': never run Tier 3 Verifier (1 API call total per grading).
 */
export function getBearApiVerifyMode(): BearApiVerifyMode {
  const legacyEnable = String(process.env.BEARAPI_ENABLE_VERIFY || '').trim().toLowerCase();
  if (legacyEnable === 'false' || legacyEnable === '0' || legacyEnable === 'off') {
    return 'off';
  }
  const rawMode = String(process.env.BEARAPI_VERIFY_MODE || '').trim().toLowerCase();
  if (rawMode === 'always' || rawMode === 'off' || rawMode === 'smart') {
    return rawMode;
  }
  return 'smart';
}

export function isBearApiVerifyEnabled(): boolean {
  return getBearApiVerifyMode() !== 'off';
}

export interface BearApiImageInput {
  mimeType: string;
  base64?: string;
  base64Data?: string;
}

export interface BearApiCallParams {
  modelId: string;
  prompt: string;
  systemInstruction?: string;
  images?: BearApiImageInput[];
  jsonMode?: boolean;
  jsonSchemaHint?: string;
  maxOutputTokens?: number;
  temperature?: number;
  seed?: number;
  reasoningEffort?: BearApiReasoningEffort;
  stream?: boolean;
  strictModelLock?: boolean;
  apiKeyOverride?: string;
  signal?: AbortSignal;
}

export interface BearApiCallResult {
  text: string;
  modelUsed: string;
  resolvedModel: string;
  systemFingerprint?: string;
  promptTokens: number;
  candidateTokens: number;
  totalTokens: number;
  usageMetadata?: {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
  };
}

interface ModelCapabilityHints {
  disableReasoningEffort?: boolean;
  preferLowOverMinimalEffort?: boolean;
  disableResponseFormat?: boolean;
  disableSeed?: boolean;
  disableTemperature?: boolean;
  useMaxCompletionTokens?: boolean;
  disableStream?: boolean;
}

// Per-model capability cache learned automatically if the proxy rejects optional OpenAI parameters with HTTP 400
const modelCapabilityCache = new Map<string, ModelCapabilityHints>();

export function clearBearApiModelCapabilityCache(): void {
  modelCapabilityCache.clear();
}

/**
 * Default to SSE streaming (matching terminal clients like Codex/Claude Code/OpenCode)
 * because OpenAI-compatible proxy gateways handle reasoning models much faster and avoid
 * non-streaming gateway buffering timeouts. Disable via BEARAPI_STREAM=false if needed.
 */
export function isBearApiStreamingEnabled(): boolean {
  const raw = String(process.env.BEARAPI_STREAM || '').trim().toLowerCase();
  if (raw === 'false' || raw === '0' || raw === 'off') return false;
  return true;
}

function buildUserContent(
  prompt: string,
  images?: BearApiImageInput[]
): string | Array<Record<string, unknown>> {
  if (!images || images.length === 0) return prompt;
  const parts: Array<Record<string, unknown>> = [];
  for (const img of images) {
    const rawB64 = img.base64Data ?? img.base64 ?? '';
    const cleanBase64 = rawB64.replace(/^data:[^;]+;base64,/, '');
    if (!cleanBase64) continue;
    const mime = img.mimeType || 'image/jpeg';
    parts.push({
      type: 'image_url',
      image_url: {
        url: `data:${mime};base64,${cleanBase64}`,
      },
    });
  }
  parts.push({ type: 'text', text: prompt });
  return parts;
}

interface ParsedChatCompletionPayload {
  content: string;
  model?: string;
  systemFingerprint?: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function extractTextFromContentField(rawContent: unknown): string {
  if (typeof rawContent === 'string') return rawContent;
  if (Array.isArray(rawContent)) {
    return rawContent
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('');
  }
  return '';
}

function applySseDataLine(
  line: string,
  acc: {
    contentParts: string[];
    model?: string;
    systemFingerprint?: string;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    sawFinishReason?: boolean;
    done: boolean;
  },
  rawModel: string
): void {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(':')) return;
  if (!trimmed.startsWith('data:')) return;
  const payloadStr = trimmed.slice(5).trim();
  if (!payloadStr) return;
  if (payloadStr === '[DONE]') {
    acc.done = true;
    return;
  }

  let chunk: {
    model?: string;
    system_fingerprint?: string;
    error?: string | { message?: string; code?: string };
    type?: string;
    delta?: string | { content?: unknown; text?: string };
    output_text?: string;
    response?: {
      model?: string;
      output_text?: string;
      output?: Array<{ content?: unknown }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        input_tokens?: number;
        output_tokens?: number;
      };
    };
    choices?: Array<{
      delta?: { content?: unknown; text?: string };
      message?: { content?: unknown };
      text?: string;
      finish_reason?: string | null;
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };
  try {
    chunk = JSON.parse(payloadStr);
  } catch {
    return;
  }

  if (typeof chunk?.error === 'string' && chunk.error.trim()) {
    throw new Error(`BearAPI stream error (${rawModel}): ${chunk.error}`);
  }
  if (chunk?.error && typeof chunk.error === 'object' && chunk.error.message) {
    throw new Error(`BearAPI stream error (${rawModel}): ${chunk.error.message}`);
  }
  if (chunk.model) acc.model = chunk.model;
  if (chunk.system_fingerprint) acc.systemFingerprint = chunk.system_fingerprint;
  if (chunk.usage) acc.usage = chunk.usage;

  if (chunk.type === 'response.completed' || chunk.type === 'message_stop') {
    if (chunk.response?.model && !acc.model) acc.model = chunk.response.model;
    if (chunk.response?.usage && !acc.usage) {
      const ru = chunk.response.usage;
      const pt = ru.prompt_tokens ?? ru.input_tokens ?? 0;
      const ct = ru.completion_tokens ?? ru.output_tokens ?? 0;
      acc.usage = {
        prompt_tokens: pt,
        completion_tokens: ct,
        total_tokens: ru.total_tokens ?? pt + ct,
      };
    }
    if (acc.contentParts.length === 0 && chunk.response) {
      if (typeof chunk.response.output_text === 'string' && chunk.response.output_text) {
        acc.contentParts.push(chunk.response.output_text);
      } else if (Array.isArray(chunk.response.output)) {
        for (const item of chunk.response.output) {
          const t = extractTextFromContentField(item?.content);
          if (t) acc.contentParts.push(t);
        }
      }
    }
    acc.done = true;
    return;
  }

  const choice = chunk.choices?.[0];
  if (choice) {
    const piece =
      extractTextFromContentField(choice.delta?.content) ||
      (typeof choice.delta?.text === 'string' ? choice.delta.text : '') ||
      extractTextFromContentField(choice.message?.content) ||
      (typeof choice.text === 'string' ? choice.text : '');
    if (piece) {
      acc.contentParts.push(piece);
    }
    if (choice.finish_reason) {
      acc.sawFinishReason = true;
    }
    if (acc.sawFinishReason && chunk.usage) {
      acc.done = true;
    }
    return;
  }

  // Fallback for proxies emitting Anthropic content_block_delta or OpenAI Responses delta chunks
  if (typeof chunk.delta === 'string' && chunk.delta) {
    acc.contentParts.push(chunk.delta);
  } else if (chunk.delta && typeof chunk.delta === 'object') {
    const altPiece =
      (typeof chunk.delta.text === 'string' ? chunk.delta.text : '') ||
      extractTextFromContentField(chunk.delta.content);
    if (altPiece) acc.contentParts.push(altPiece);
  } else if (typeof chunk.output_text === 'string' && chunk.output_text) {
    acc.contentParts.push(chunk.output_text);
  }
  if (acc.sawFinishReason && chunk.usage) {
    acc.done = true;
  }
}

export function parseBearApiSseText(
  rawText: string,
  rawModel: string
): ParsedChatCompletionPayload {
  const acc: {
    contentParts: string[];
    model?: string;
    systemFingerprint?: string;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    done: boolean;
  } = {
    contentParts: [],
    done: false,
  };

  for (const line of rawText.split(/\r?\n/)) {
    applySseDataLine(line, acc, rawModel);
    if (acc.done) break;
  }

  return {
    content: acc.contentParts.join(''),
    model: acc.model,
    systemFingerprint: acc.systemFingerprint,
    usage: acc.usage,
  };
}

function parseBearApiJsonPayload(rawText: string): ParsedChatCompletionPayload {
  const data = JSON.parse(rawText) as {
    model?: string;
    system_fingerprint?: string;
    output_text?: string;
    content?: unknown;
    choices?: Array<{
      message?: {
        content?: unknown;
        reasoning_content?: string;
      };
      text?: string;
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };

  const firstChoice = data?.choices?.[0];
  const content =
    extractTextFromContentField(firstChoice?.message?.content) ||
    (typeof firstChoice?.text === 'string' ? firstChoice.text : '') ||
    (typeof data.output_text === 'string' ? data.output_text : '') ||
    extractTextFromContentField(data.content);

  return {
    content,
    model: data.model,
    systemFingerprint: data.system_fingerprint,
    usage: data.usage,
  };
}

async function readBearApiSuccessResponse(
  res: Response,
  rawModel: string
): Promise<ParsedChatCompletionPayload> {
  const contentType = (res.headers?.get?.('content-type') || '').toLowerCase();
  const isSseHeader = contentType.includes('text/event-stream');

  if (isSseHeader && res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const acc: {
      contentParts: string[];
      model?: string;
      systemFingerprint?: string;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      sawFinishReason?: boolean;
      done: boolean;
    } = {
      contentParts: [],
      done: false,
    };

    const readNextChunk = async () => {
      if (!acc.sawFinishReason) {
        return reader.read();
      }
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          reader.read(),
          new Promise<{ value?: Uint8Array; done: true }>((resolve) => {
            idleTimer = setTimeout(() => resolve({ done: true }), 1_500);
          }),
        ]);
      } finally {
        if (idleTimer !== undefined) clearTimeout(idleTimer);
      }
    };

    try {
      while (!acc.done) {
        const { value, done } = await readNextChunk();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);
          applySseDataLine(line, acc, rawModel);
          if (acc.done) break;
          newlineIdx = buffer.indexOf('\n');
        }
      }
      buffer += decoder.decode();
      if (!acc.done && buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) {
          applySseDataLine(line, acc, rawModel);
          if (acc.done) break;
        }
      }
    } finally {
      if (acc.done || acc.sawFinishReason) {
        // Close stream immediately once [DONE] or post-finish idle arrives so keep-alive proxies don't stall
        await reader.cancel().catch(() => undefined);
      } else {
        reader.releaseLock();
      }
    }

    return {
      content: acc.contentParts.join(''),
      model: acc.model,
      systemFingerprint: acc.systemFingerprint,
      usage: acc.usage,
    };
  }

  const rawText = await res.text();
  const trimmed = rawText.trimStart();
  if (isSseHeader || trimmed.startsWith('data:')) {
    return parseBearApiSseText(rawText, rawModel);
  }
  return parseBearApiJsonPayload(rawText);
}

export async function callBearApiChatCompletion(
  params: BearApiCallParams
): Promise<BearApiCallResult> {
  const apiKey = params.apiKeyOverride?.trim() || getBearApiKey();
  if (!apiKey) {
    throw new Error(
      'BEARAPI_API_KEY_UNCONFIGURED: Máy chủ chưa cấu hình biến môi trường BEARAPI_API_KEY.'
    );
  }

  const rawModel = stripBearApiPrefix(params.modelId || getBearApiGradeModel());
  const hints = modelCapabilityCache.get(rawModel) || {};

  const messages: Array<{ role: 'system' | 'user'; content: string | Array<Record<string, unknown>> }> = [];
  if (params.systemInstruction && params.systemInstruction.trim()) {
    messages.push({ role: 'system', content: params.systemInstruction.trim() });
  }

  const effectivePrompt =
    params.jsonMode && params.jsonSchemaHint
      ? `${params.prompt}\n\n[ĐỊNH DẠNG JSON BẮT BUỘC — chỉ trả về JSON hợp lệ, không kèm văn bản thừa]:\n${params.jsonSchemaHint}`
      : params.prompt;

  messages.push({
    role: 'user',
    content: buildUserContent(effectivePrompt, params.images),
  });

  const buildRequestBody = (opts: {
    reasoningEffortValue?: BearApiReasoningEffort;
    includeResponseFormat: boolean;
    includeSeed: boolean;
    includeTemperature: boolean;
    useMaxCompletionTokens: boolean;
    useStream: boolean;
  }): Record<string, unknown> => {
    const tokenLimit = params.maxOutputTokens ?? 4096;
    const body: Record<string, unknown> = {
      model: rawModel,
      messages,
    };

    if (opts.useMaxCompletionTokens) {
      body.max_completion_tokens = tokenLimit;
    } else {
      body.max_tokens = tokenLimit;
    }

    if (opts.includeTemperature) {
      body.temperature = params.temperature ?? 0;
    }
    if (opts.includeSeed && typeof params.seed === 'number' && Number.isFinite(params.seed)) {
      body.seed = Math.max(0, Math.floor(Math.abs(params.seed)));
    }
    if (opts.includeResponseFormat && params.jsonMode && (!params.images || params.images.length === 0)) {
      body.response_format = { type: 'json_object' };
    }
    if (opts.reasoningEffortValue && opts.reasoningEffortValue !== 'none') {
      body.reasoning_effort = opts.reasoningEffortValue;
    }
    if (opts.useStream) {
      body.stream = true;
    }
    return body;
  };

  const url = getBearApiChatCompletionsUrl();
  const doFetch = async (body: Record<string, unknown>) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: body.stream ? 'text/event-stream, application/json' : 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: params.signal,
    });

  let reasoningEffortValue: BearApiReasoningEffort | undefined =
    !hints.disableReasoningEffort && params.reasoningEffort && params.reasoningEffort !== 'none'
      ? hints.preferLowOverMinimalEffort && params.reasoningEffort === 'minimal'
        ? 'low'
        : params.reasoningEffort
      : undefined;
  let useResponseFormat = !hints.disableResponseFormat && Boolean(params.jsonMode);
  let useSeed = !hints.disableSeed && typeof params.seed === 'number';
  let useTemperature = !hints.disableTemperature;
  let useMaxCompletionTokens = Boolean(hints.useMaxCompletionTokens);
  let useStream =
    !hints.disableStream &&
    (typeof params.stream === 'boolean' ? params.stream : isBearApiStreamingEnabled());

  let res = await doFetch(
    buildRequestBody({
      reasoningEffortValue,
      includeResponseFormat: useResponseFormat,
      includeSeed: useSeed,
      includeTemperature: useTemperature,
      useMaxCompletionTokens,
      useStream,
    })
  );

  // Auto-adapt on HTTP 400 (up to 2 retries) when a specific upstream model rejects optional OpenAI parameters
  for (let retry = 0; retry < 2 && res.status === 400; retry += 1) {
    const hasAdaptableOption = Boolean(
      reasoningEffortValue ||
        useResponseFormat ||
        useSeed ||
        useTemperature ||
        !useMaxCompletionTokens ||
        useStream
    );
    if (!hasAdaptableOption) break;

    const firstErrText = await res.text();
    const lowerErr = firstErrText.toLowerCase();
    const nextHints: ModelCapabilityHints = {
      ...(modelCapabilityCache.get(rawModel) || hints),
    };
    let changed = false;

    if (
      reasoningEffortValue &&
      (lowerErr.includes('reasoning') || lowerErr.includes('effort'))
    ) {
      if (reasoningEffortValue === 'minimal' && !nextHints.preferLowOverMinimalEffort) {
        reasoningEffortValue = 'low';
        nextHints.preferLowOverMinimalEffort = true;
      } else {
        reasoningEffortValue = undefined;
        nextHints.disableReasoningEffort = true;
      }
      changed = true;
    }
    if (
      useTemperature &&
      lowerErr.includes('temperature')
    ) {
      useTemperature = false;
      nextHints.disableTemperature = true;
      changed = true;
    }
    if (
      !useMaxCompletionTokens &&
      (lowerErr.includes('max_completion_tokens') || lowerErr.includes('max_tokens'))
    ) {
      useMaxCompletionTokens = true;
      nextHints.useMaxCompletionTokens = true;
      changed = true;
    }
    if (
      useResponseFormat &&
      (lowerErr.includes('response_format') || lowerErr.includes('json_object') || lowerErr.includes('format'))
    ) {
      useResponseFormat = false;
      nextHints.disableResponseFormat = true;
      changed = true;
    }
    if (useSeed && lowerErr.includes('seed')) {
      useSeed = false;
      nextHints.disableSeed = true;
      changed = true;
    }
    if (useStream && lowerErr.includes('stream')) {
      useStream = false;
      nextHints.disableStream = true;
      changed = true;
    }
    if (!changed) {
      // Generic 400 fallback: strip optional hints so the core chat completion succeeds
      if (reasoningEffortValue && !params.strictModelLock) {
        reasoningEffortValue = undefined;
        nextHints.disableReasoningEffort = true;
        changed = true;
      }
      if (useResponseFormat) {
        useResponseFormat = false;
        nextHints.disableResponseFormat = true;
        changed = true;
      }
      if (useSeed) {
        useSeed = false;
        nextHints.disableSeed = true;
        changed = true;
      }
      if (useTemperature) {
        useTemperature = false;
        nextHints.disableTemperature = true;
        changed = true;
      }
    }

    if (!changed) break;
    modelCapabilityCache.set(rawModel, nextHints);
    res = await doFetch(
      buildRequestBody({
        reasoningEffortValue,
        includeResponseFormat: useResponseFormat,
        includeSeed: useSeed,
        includeTemperature: useTemperature,
        useMaxCompletionTokens,
        useStream,
      })
    );
  }

  if (!res.ok) {
    const rawText = await res.text();
    let errDetail = rawText.slice(0, 320);
    try {
      const parsed = JSON.parse(rawText);
      errDetail = parsed?.error?.message || parsed?.message || parsed?.detail || errDetail;
    } catch {
      // keep raw snippet
    }
    if (res.status === 402) {
      throw new Error(`BearAPI 402 BEARAPI_BILLING_REQUIRED (${rawModel}): ${errDetail}`);
    }
    if (res.status === 429) {
      throw new Error(`BearAPI 429 RESOURCE_EXHAUSTED (${rawModel}): ${errDetail}`);
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`BearAPI ${res.status} API_KEY_INVALID (${rawModel}): ${errDetail}`);
    }
    if (res.status === 404) {
      throw new Error(`BearAPI 404 NOT_FOUND (${rawModel}): ${errDetail}`);
    }
    throw new Error(`BearAPI HTTP ${res.status} (${rawModel}): ${errDetail}`);
  }

  const parsedPayload = await readBearApiSuccessResponse(res, rawModel);
  const content = parsedPayload.content || '';

  if (!content.trim()) {
    throw new Error(`BearAPI (${rawModel}) trả về phản hồi rỗng.`);
  }

  const cleanedContent = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const finalText = params.jsonMode
    ? extractJsonStringFromModelOutput(cleanedContent)
    : cleanedContent;

  const promptTokens = parsedPayload.usage?.prompt_tokens ?? 0;
  const candidateTokens = parsedPayload.usage?.completion_tokens ?? 0;
  const totalTokens = parsedPayload.usage?.total_tokens ?? promptTokens + candidateTokens;
  const resolvedModel = normalizeBearApiModelId(parsedPayload.model || rawModel);
  if (
    params.strictModelLock &&
    parsedPayload.model &&
    stripBearApiPrefix(resolvedModel).toLowerCase() !== rawModel.toLowerCase()
  ) {
    throw new Error(
      `BEARAPI_MODEL_MISMATCH: Requested ${rawModel}, but BearAPI responded with ${stripBearApiPrefix(resolvedModel)}. Refusing to accept a result from a different model.`
    );
  }

  return {
    text: finalText,
    modelUsed: resolvedModel,
    resolvedModel,
    ...(parsedPayload.systemFingerprint ? { systemFingerprint: parsedPayload.systemFingerprint } : {}),
    promptTokens,
    candidateTokens,
    totalTokens,
    usageMetadata: parsedPayload.usage
      ? {
          promptTokenCount: promptTokens,
          candidatesTokenCount: candidateTokens,
          totalTokenCount: totalTokens,
        }
      : undefined,
  };
}

