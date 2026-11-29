import { resolveActiveIteracomputeApiKey } from './singleKeyService.js';
import { extractJsonStringFromModelOutput } from './groqProvider.js';

export const ITERACOMPUTE_API_URL = 'https://api.iteracompute.com/v1/chat/completions';
export const ITERACOMPUTE_MODELS_URL = 'https://api.iteracompute.com/v1/models';

export const ITERACOMPUTE_AUTO_MODEL = 'iteracompute:Auto';
export const ITERACOMPUTE_QWEN_MODEL = 'iteracompute:qwen/qwen3.8-27b';
export const ITERACOMPUTE_PRIMARY_MODEL = ITERACOMPUTE_AUTO_MODEL;
export const ITERACOMPUTE_VISION_MODEL = ITERACOMPUTE_AUTO_MODEL;
export const ITERACOMPUTE_FAST_MODEL = 'iteracompute:qwen/qwen3.8-flash';

export interface IteracomputeImageInput {
  mimeType: string;
  base64Data?: string;
  base64?: string;
}

export interface IteracomputeCallParams {
  modelId: string;
  prompt: string;
  systemInstruction?: string;
  temperature?: number;
  maxOutputTokens?: number;
  jsonMode?: boolean;
  jsonSchemaHint?: string;
  images?: IteracomputeImageInput[];
  signal?: AbortSignal;
  apiKeyOverride?: string;
}

export interface IteracomputeCallResult {
  text: string;
  modelUsed: string;
  resolvedModel: string;
  promptTokens: number;
  candidateTokens: number;
  totalTokens: number;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export function isIteracomputeModelId(modelId: string | null | undefined): boolean {
  if (!modelId) return false;
  const clean = modelId.trim().toLowerCase();
  return clean.startsWith('iteracompute:') || clean.startsWith('ic:');
}

export function stripIteracomputePrefix(modelId: string): string {
  const trimmed = modelId.trim();
  if (trimmed.toLowerCase().startsWith('iteracompute:')) {
    return trimmed.slice('iteracompute:'.length).trim();
  }
  if (trimmed.toLowerCase().startsWith('ic:')) {
    return trimmed.slice('ic:'.length).trim();
  }
  return trimmed;
}

export function normalizeIteracomputeModelId(modelId: string): string {
  const trimmed = modelId.trim();
  if (!trimmed) return ITERACOMPUTE_PRIMARY_MODEL;
  if (trimmed.toLowerCase().startsWith('iteracompute:')) {
    return `iteracompute:${stripIteracomputePrefix(trimmed)}`;
  }
  if (trimmed.toLowerCase().startsWith('ic:')) {
    return `iteracompute:${stripIteracomputePrefix(trimmed)}`;
  }
  return `iteracompute:${trimmed}`;
}

export function getIteracomputeApiKey(): string | null {
  const resolved = resolveActiveIteracomputeApiKey();
  if (resolved) return resolved;
  const raw = process.env.ITERACOMPUTE_API_KEY?.trim();
  if (!raw || raw === 'YOUR_ITERACOMPUTE_API_KEY') return null;
  return raw;
}

export function isIteracomputeConfigured(): boolean {
  return Boolean(getIteracomputeApiKey());
}

function buildUserContent(
  prompt: string,
  images?: IteracomputeImageInput[]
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

function stripReasoningTags(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

export async function callIteracomputeChatCompletion(
  params: IteracomputeCallParams
): Promise<IteracomputeCallResult> {
  const apiKey = params.apiKeyOverride?.trim() || getIteracomputeApiKey();
  if (!apiKey) {
    throw new Error(
      'ITERACOMPUTE_API_KEY_UNCONFIGURED: Máy chủ chưa cấu hình ITERACOMPUTE_API_KEY.'
    );
  }

  const rawModel = stripIteracomputePrefix(params.modelId || ITERACOMPUTE_PRIMARY_MODEL);
  const messages: Array<{
    role: 'system' | 'user';
    content: string | Array<Record<string, unknown>>;
  }> = [];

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

  const isAutoModel = rawModel.toLowerCase() === 'auto';
  const normalizedRawModel = isAutoModel ? 'Auto' : rawModel;

  // IteraCompute Auto has mandatory reasoning (reasoning_effort: "low") and requires >= 512 max_tokens
  // so reasoning tokens never starve choices[0].message.content; Qwen3.8-27B caps output at 8192 tokens.
  const requestedMax = params.maxOutputTokens ?? 4096;
  const minTokens = isAutoModel ? 512 : 128;
  const maxTokens = Math.max(minTokens, Math.min(8192, requestedMax));

  const baseBody: Record<string, unknown> = {
    model: normalizedRawModel,
    messages,
    max_tokens: maxTokens,
  };

  if (isAutoModel) {
    baseBody.reasoning_effort = 'low';
  } else if (typeof params.temperature === 'number' && Number.isFinite(params.temperature)) {
    baseBody.temperature = params.temperature;
  } else {
    baseBody.temperature = 0;
  }

  if (params.jsonMode) {
    baseBody.response_format = { type: 'json_object' };
    if (!isAutoModel && normalizedRawModel.toLowerCase().includes('qwen')) {
      baseBody.chat_template_kwargs = { enable_thinking: false };
    }
  }

  const doFetch = async (body: Record<string, unknown>) =>
    fetch(ITERACOMPUTE_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: params.signal,
    });

  let activeRawModel = normalizedRawModel;
  let res = await doFetch(baseBody);

  // Clean compatibility retry if optional response_format / chat_template_kwargs / temperature is rejected with HTTP 400
  if (res.status === 400 && (baseBody.response_format || baseBody.chat_template_kwargs || baseBody.temperature !== undefined)) {
    const fallbackBody: Record<string, unknown> = {
      model: normalizedRawModel,
      messages,
      max_tokens: maxTokens,
      ...(isAutoModel ? { reasoning_effort: 'low' } : {}),
    };
    res = await doFetch(fallbackBody);
  }

  let rawText = await res.text();

  // If a legacy/specific model (e.g. qwen/qwen3.8-27b) is retired (404) or not on the key's allowlist (403 key_model_access_denied),
  // automatically retry once with IteraCompute's official "Auto" router (reasoning_effort: "low", max_tokens >= 512).
  if (!res.ok && !isAutoModel && (res.status === 404 || res.status === 403)) {
    let probeErrCode = '';
    try {
      probeErrCode = String(JSON.parse(rawText)?.error?.code || '').trim();
    } catch {
      // ignore parse failure
    }
    if (res.status === 404 || probeErrCode === 'key_model_access_denied' || probeErrCode === 'model_not_found') {
      const autoMaxTokens = Math.max(512, maxTokens);
      const autoBody: Record<string, unknown> = {
        model: 'Auto',
        messages,
        max_tokens: autoMaxTokens,
        reasoning_effort: 'low',
        ...(params.jsonMode ? { response_format: { type: 'json_object' } } : {}),
      };
      activeRawModel = 'Auto';
      res = await doFetch(autoBody);
      if (res.status === 400 && autoBody.response_format) {
        delete autoBody.response_format;
        res = await doFetch(autoBody);
      }
      rawText = await res.text();
    }
  }

  if (!res.ok) {
    let errDetail = rawText.slice(0, 320);
    let errCode = '';
    try {
      const parsed = JSON.parse(rawText);
      errDetail = parsed?.error?.message || parsed?.message || parsed?.detail || errDetail;
      errCode = String(parsed?.error?.code || '').trim();
    } catch {
      // keep raw snippet
    }
    if (res.status === 429) {
      throw new Error(`IteraCompute 429 RESOURCE_EXHAUSTED (${activeRawModel}): ${errDetail}`);
    }
    if (res.status === 401 || errCode === 'invalid_api_key') {
      const codeTag = errCode ? ` [${errCode}]` : '';
      throw new Error(
        `IteraCompute ${res.status} API_KEY_INVALID (${activeRawModel})${codeTag}: API key không hợp lệ hoặc đã bị thu hồi (${errDetail}).`
      );
    }
    if (res.status === 403) {
      const codeTag = errCode ? ` [${errCode}]` : '';
      if (errCode === 'key_model_access_denied') {
        throw new Error(
          `IteraCompute 403 MODEL_ACCESS_DENIED (${activeRawModel})${codeTag}: API key không được cấp quyền gọi model "${activeRawModel}". Hãy chọn "iteracompute:Auto" hoặc bật quyền model trong IteraCompute Dashboard.`
        );
      }
      throw new Error(
        `IteraCompute 403 PERMISSION_DENIED (${activeRawModel})${codeTag}: API key đã xác thực nhưng IteraCompute từ chối thực thi (${errDetail}) — gói miễn phí Qwen3.8-27B đã ngừng trên hệ thống hoặc tài khoản chưa kích hoạt/chưa nạp số dư trên iteracompute.com.`
      );
    }
    throw new Error(`IteraCompute HTTP ${res.status} (${activeRawModel}): ${errDetail}`);
  }

  const data = JSON.parse(rawText) as {
    model?: string;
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

  content = stripReasoningTags(content);
  if (!content.trim()) {
    throw new Error(`IteraCompute (${rawModel}) trả về phản hồi rỗng.`);
  }

  const finalText = params.jsonMode ? extractJsonStringFromModelOutput(content) : content.trim();
  const promptTokens = data.usage?.prompt_tokens ?? 0;
  const candidateTokens = data.usage?.completion_tokens ?? 0;
  const totalTokens = data.usage?.total_tokens ?? promptTokens + candidateTokens;
  const resolvedModel = `iteracompute:${data.model || rawModel}`;

  return {
    text: finalText,
    modelUsed: resolvedModel,
    resolvedModel,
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
