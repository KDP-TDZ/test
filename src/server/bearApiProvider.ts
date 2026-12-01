import { extractJsonStringFromModelOutput } from './groqProvider.js';

export const DEFAULT_BEARAPI_BASE_URL = 'https://api.bearapiai.com/v1';

export const BEARAPI_DEFAULT_GRADE_MODEL = 'bear:claude-sonnet-5';
export const BEARAPI_DEFAULT_FALLBACK_GRADE_MODEL = 'bear:gpt-6-sol';
export const BEARAPI_DEFAULT_VERIFY_MODEL = 'bear:gpt-5.6-sol';
export const BEARAPI_DEFAULT_VISION_MODEL = 'bear:gemini-3.8-flash';
export const BEARAPI_DEFAULT_FAST_MODEL = 'bear:gemini-3.8-flash';

export type BearApiReasoningEffort = 'none' | 'minimal' | 'low' | 'medium';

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
  return String(process.env.BEARAPI_API_KEY || '').trim();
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
  return envVal ? normalizeBearApiModelId(envVal) : BEARAPI_DEFAULT_FALLBACK_GRADE_MODEL;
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
  return envVal ? normalizeBearApiModelId(envVal) : BEARAPI_DEFAULT_FAST_MODEL;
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
  return parseReasoningEffort(process.env.BEARAPI_GRADE_EFFORT, 'minimal');
}

/**
 * Default reasoning effort for Tier 3 verification: 'minimal'.
 * Override via BEARAPI_VERIFY_EFFORT=none|minimal|low.
 */
export function getBearApiVerifyEffort(): BearApiReasoningEffort {
  return parseReasoningEffort(process.env.BEARAPI_VERIFY_EFFORT, 'minimal');
}

export function isBearApiVerifyEnabled(): boolean {
  const raw = String(process.env.BEARAPI_ENABLE_VERIFY || 'true').trim().toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'off';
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
  disableResponseFormat?: boolean;
  disableSeed?: boolean;
}

// Per-model capability cache learned automatically if the proxy rejects optional OpenAI parameters with HTTP 400
const modelCapabilityCache = new Map<string, ModelCapabilityHints>();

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
    includeReasoningEffort: boolean;
    includeResponseFormat: boolean;
    includeSeed: boolean;
  }): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: rawModel,
      messages,
      temperature: params.temperature ?? 0,
      max_tokens: params.maxOutputTokens ?? 4096,
    };

    if (opts.includeSeed && typeof params.seed === 'number' && Number.isFinite(params.seed)) {
      body.seed = Math.max(0, Math.floor(Math.abs(params.seed)));
    }
    if (opts.includeResponseFormat && params.jsonMode && (!params.images || params.images.length === 0)) {
      body.response_format = { type: 'json_object' };
    }
    if (opts.includeReasoningEffort && params.reasoningEffort && params.reasoningEffort !== 'none') {
      body.reasoning_effort = params.reasoningEffort;
    } else if (opts.includeReasoningEffort && params.reasoningEffort === 'none') {
      // Only send reasoning_effort: 'none' when explicitly requested and not rejected by the endpoint
      body.reasoning_effort = 'none';
    }
    return body;
  };

  const url = getBearApiChatCompletionsUrl();
  const doFetch = async (body: Record<string, unknown>) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: params.signal,
    });

  let useReasoning = !hints.disableReasoningEffort && Boolean(params.reasoningEffort);
  let useResponseFormat = !hints.disableResponseFormat && Boolean(params.jsonMode);
  let useSeed = !hints.disableSeed && typeof params.seed === 'number';

  let res = await doFetch(
    buildRequestBody({
      includeReasoningEffort: useReasoning,
      includeResponseFormat: useResponseFormat,
      includeSeed: useSeed,
    })
  );

  // Auto-adapt on HTTP 400 when a specific upstream model does not support reasoning_effort / response_format / seed
  if (res.status === 400 && (useReasoning || useResponseFormat || useSeed)) {
    const firstErrText = await res.text();
    const lowerErr = firstErrText.toLowerCase();
    const nextHints: ModelCapabilityHints = { ...hints };
    let changed = false;

    if (
      useReasoning &&
      (lowerErr.includes('reasoning') || lowerErr.includes('effort') || lowerErr.includes('unsupported'))
    ) {
      useReasoning = false;
      nextHints.disableReasoningEffort = true;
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
    if (!changed) {
      // Generic 400 fallback: strip all optional hints so the core chat completion succeeds
      if (useReasoning) {
        useReasoning = false;
        nextHints.disableReasoningEffort = true;
      }
      if (useResponseFormat) {
        useResponseFormat = false;
        nextHints.disableResponseFormat = true;
      }
      if (useSeed) {
        useSeed = false;
        nextHints.disableSeed = true;
      }
    }

    modelCapabilityCache.set(rawModel, nextHints);
    res = await doFetch(
      buildRequestBody({
        includeReasoningEffort: useReasoning,
        includeResponseFormat: useResponseFormat,
        includeSeed: useSeed,
      })
    );
  }

  const rawText = await res.text();
  if (!res.ok) {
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

  const data = JSON.parse(rawText) as {
    model?: string;
    system_fingerprint?: string;
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }>;
        reasoning_content?: string;
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };

  const rawContent = data?.choices?.[0]?.message?.content;
  let content = '';
  if (typeof rawContent === 'string') {
    content = rawContent;
  } else if (Array.isArray(rawContent)) {
    content = rawContent
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }

  if (!content.trim()) {
    throw new Error(`BearAPI (${rawModel}) trả về phản hồi rỗng.`);
  }

  const cleanedContent = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const finalText = params.jsonMode
    ? extractJsonStringFromModelOutput(cleanedContent)
    : cleanedContent;

  const promptTokens = data.usage?.prompt_tokens ?? 0;
  const candidateTokens = data.usage?.completion_tokens ?? 0;
  const totalTokens = data.usage?.total_tokens ?? promptTokens + candidateTokens;
  const resolvedModel = normalizeBearApiModelId(data.model || rawModel);

  return {
    text: finalText,
    modelUsed: resolvedModel,
    resolvedModel,
    ...(data.system_fingerprint ? { systemFingerprint: data.system_fingerprint } : {}),
    promptTokens,
    candidateTokens,
    totalTokens,
    usageMetadata: data.usage
      ? {
          promptTokenCount: promptTokens,
          candidatesTokenCount: candidateTokens,
          totalTokenCount: totalTokens,
        }
      : undefined,
  };
}
