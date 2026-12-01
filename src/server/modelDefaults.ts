import type { AiProviderId, AiTaskType, TaskModelConfig } from '../core/types.js';

export interface ModelCatalogItem {
  modelId: string;
  displayName: string;
  provider: AiProviderId;
  tier: 'free' | 'paid';
  strengths: string;
  supportsMultimodal: boolean;
  supportsGoogleSearch: boolean;
}

export const MODEL_CATALOG: ModelCatalogItem[] = [
  {
    modelId: 'bear:claude-sonnet-5',
    displayName: 'BearAPI · Claude Sonnet 5 (Ưu tiên #1 · Chấm chính & Sinh đề)',
    provider: 'bearapi',
    tier: 'paid',
    strengths:
      'Ưu tiên số 1 cho kiểm định kiến thức, bắt lỗi công thức/định nghĩa/thiếu điều kiện chính xác cao (effort minimal tiết kiệm token).',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'bear:gpt-5.6-sol',
    displayName: 'BearAPI · GPT-5.6 Sol (Đối soát chéo họ model · Tiết kiệm)',
    provider: 'bearapi',
    tier: 'paid',
    strengths:
      'Khác họ với Claude — tối ưu cho Tầng 3 Đối soát phản biện độc lập với chi phí thấp và tốc độ nhanh.',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'bear:gemini-3.8-flash',
    displayName: 'BearAPI · Gemini 3.8 Flash (OCR ảnh & Tác vụ nhẹ · Effort None)',
    provider: 'bearapi',
    tier: 'paid',
    strengths:
      'Siêu nhanh, đọc công thức/chữ viết tay cực chuẩn — chuyên OCR ảnh, phân loại môn, flashcard và dự phòng nhanh.',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'bear:gpt-6-sol',
    displayName: 'BearAPI · GPT-6 Sol (Dự phòng chấm chính cao cấp)',
    provider: 'bearapi',
    tier: 'paid',
    strengths:
      'Dự phòng mạnh trong BearAPI cho các bài khó/nhiều công thức khi model chính tạm bận.',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'bear:claude-sonnet-5-5',
    displayName: 'BearAPI · Claude Sonnet 5.5 (Tùy chọn nâng cao)',
    provider: 'bearapi',
    tier: 'paid',
    strengths:
      'Phiên bản nâng cao của Claude Sonnet cho các đề thi hoặc tài liệu cần độ chặt chẽ cao.',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'mistral:mistral-small-latest',
    displayName: 'Mistral AI · Mistral Small Latest (Tạm tắt · Legacy Free)',
    provider: 'mistral',
    tier: 'free',
    strengths:
      'Đang tạm tắt để ưu tiên BearAPI (bật lại bằng ENABLE_LEGACY_FREE_PROVIDERS=true).',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'mistral:ministral-8b-latest',
    displayName: 'Mistral AI · Ministral 8B Fast (Tạm tắt · Legacy Free)',
    provider: 'mistral',
    tier: 'free',
    strengths:
      'Đang tạm tắt để ưu tiên BearAPI (bật lại bằng ENABLE_LEGACY_FREE_PROVIDERS=true).',
    supportsMultimodal: false,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'groq:qwen/qwen3.8-27b',
    displayName: 'Groq · Qwen 3.8 27B Vision (Tạm tắt · Legacy Free)',
    provider: 'groq',
    tier: 'free',
    strengths:
      'Đang tạm tắt để ưu tiên BearAPI (bật lại bằng ENABLE_LEGACY_FREE_PROVIDERS=true).',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'groq:openai/gpt-oss-120b',
    displayName: 'Groq · GPT-OSS 120B (Tạm tắt · Legacy Free)',
    provider: 'groq',
    tier: 'free',
    strengths:
      'Đang tạm tắt để ưu tiên BearAPI (bật lại bằng ENABLE_LEGACY_FREE_PROVIDERS=true).',
    supportsMultimodal: false,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'groq:openai/gpt-oss-20b',
    displayName: 'Groq · GPT-OSS 20B Fast (Tạm tắt · Legacy Free)',
    provider: 'groq',
    tier: 'free',
    strengths:
      'Đang tạm tắt để ưu tiên BearAPI (bật lại bằng ENABLE_LEGACY_FREE_PROVIDERS=true).',
    supportsMultimodal: false,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    displayName: 'Cloudflare · Llama 3.3 70B FP8 Fast (Tạm tắt · Legacy Free)',
    provider: 'cloudflare',
    tier: 'free',
    strengths:
      'Đang tạm tắt để ưu tiên BearAPI (bật lại bằng ENABLE_LEGACY_FREE_PROVIDERS=true).',
    supportsMultimodal: false,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'cf:@cf/qwen/qwen3.8-27b',
    displayName: 'Cloudflare · Qwen 3.8 27B Vision (Tạm tắt · Legacy Free)',
    provider: 'cloudflare',
    tier: 'free',
    strengths:
      'Đang tạm tắt để ưu tiên BearAPI (bật lại bằng ENABLE_LEGACY_FREE_PROVIDERS=true).',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'cf:@cf/meta/llama-3.1-8b-instruct-fast',
    displayName: 'Cloudflare · Llama 3.1 8B Fast (Tạm tắt · Legacy Free)',
    provider: 'cloudflare',
    tier: 'free',
    strengths:
      'Đang tạm tắt để ưu tiên BearAPI (bật lại bằng ENABLE_LEGACY_FREE_PROVIDERS=true).',
    supportsMultimodal: false,
    supportsGoogleSearch: false,
  },
];

export const UNIFIED_PRIMARY_MODEL = 'bear:claude-sonnet-5';
export const UNIFIED_FALLBACK_MODEL = 'bear:gpt-6-sol';
export const UNIFIED_FAST_MODEL = 'bear:gemini-3.8-flash';
export const UNIFIED_VERIFY_MODEL = 'bear:gpt-5.6-sol';

export const DEFAULT_TASK_MODELS: Record<AiTaskType, TaskModelConfig> = {
  subject_classification: {
    defaultModel: UNIFIED_FAST_MODEL,
    fallbackModel: UNIFIED_VERIFY_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: 'v4.9_bearapi',
  },
  curriculum_extraction: {
    defaultModel: UNIFIED_FAST_MODEL,
    fallbackModel: UNIFIED_PRIMARY_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: 'v4.9_bearapi',
  },
  knowledge_analysis: {
    defaultModel: UNIFIED_PRIMARY_MODEL,
    fallbackModel: UNIFIED_FALLBACK_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: 'v4.9_bearapi',
  },
  completeness_analysis: {
    defaultModel: UNIFIED_PRIMARY_MODEL,
    fallbackModel: UNIFIED_FALLBACK_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: 'v4.9_bearapi',
  },
  claim_validation: {
    defaultModel: UNIFIED_VERIFY_MODEL,
    fallbackModel: UNIFIED_FAST_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: 'v4.9_bearapi',
  },
  quiz_blueprint: {
    defaultModel: UNIFIED_PRIMARY_MODEL,
    fallbackModel: UNIFIED_FALLBACK_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: 'v4.9_bearapi',
  },
  quiz_generation: {
    defaultModel: UNIFIED_PRIMARY_MODEL,
    fallbackModel: UNIFIED_FALLBACK_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: 'v4.9_bearapi',
  },
  quiz_validation: {
    defaultModel: UNIFIED_FAST_MODEL,
    fallbackModel: UNIFIED_VERIFY_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: 'v4.9_bearapi',
  },
  answer_explanation: {
    defaultModel: UNIFIED_PRIMARY_MODEL,
    fallbackModel: UNIFIED_FAST_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: 'v4.9_bearapi',
  },
  flashcard_generation: {
    defaultModel: UNIFIED_FAST_MODEL,
    fallbackModel: UNIFIED_PRIMARY_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: 'v4.9_bearapi',
  },
  feedback_analysis: {
    defaultModel: UNIFIED_FAST_MODEL,
    fallbackModel: UNIFIED_VERIFY_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: 'v4.9_bearapi',
  },
};
