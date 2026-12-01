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
    modelId: 'bear:claude-sonnet-5.5',
    displayName: 'BearAPI · Claude Sonnet 5.5 (Mặc định · Chấm kiểm định)',
    provider: 'bearapi',
    tier: 'paid',
    strengths:
      'Model mặc định cho bước Chấm kiểm định kiến thức — bắt lỗi công thức, định nghĩa và thiếu điều kiện chính xác cao (effort minimal tiết kiệm token).',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'bear:gpt-5.6-sol',
    displayName: 'BearAPI · GPT-5.6 Sol (Dò đối soát & Dự phòng Chấm)',
    provider: 'bearapi',
    tier: 'paid',
    strengths:
      'Khác họ với Claude — chuyên bước Dò phản biện độc lập (chế độ smart) và kiêm dự phòng cho bước Chấm.',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'bear:gemini-3.8-flash',
    displayName: 'BearAPI · Gemini 3.8 Flash (Quét OCR ảnh & Dự phòng nhẹ)',
    provider: 'bearapi',
    tier: 'paid',
    strengths:
      'Siêu nhanh, đọc chữ viết tay & công thức chuẩn — chuyên bước Quét OCR ảnh và dự phòng chi phí thấp khi không có API free.',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'groq:openai/gpt-oss-120b',
    displayName: 'Groq · GPT-OSS 120B (Free · Ngoài tab Kiểm định)',
    provider: 'groq',
    tier: 'free',
    strengths:
      'Ưu tiên miễn phí cho các tác vụ phụ ngoài Kiểm định (tạo trắc nghiệm, ma trận đề, giải thích đáp án).',
    supportsMultimodal: false,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'groq:openai/gpt-oss-20b',
    displayName: 'Groq · GPT-OSS 20B Fast (Free · Ngoài tab Kiểm định)',
    provider: 'groq',
    tier: 'free',
    strengths:
      'Siêu nhanh, miễn phí cho các tác vụ nhẹ ngoài Kiểm định (nhận diện môn, flashcard, kiểm tra đề, phân tích phản hồi).',
    supportsMultimodal: false,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'groq:qwen/qwen3.8-27b',
    displayName: 'Groq · Qwen 3.8 27B Vision (Free · Dự phòng đa phương thức)',
    provider: 'groq',
    tier: 'free',
    strengths:
      'Model đa phương thức miễn phí dự phòng (chỉ dùng cho Kiểm định nếu bật ENABLE_LEGACY_FREE_PROVIDERS=true).',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'mistral:mistral-small-latest',
    displayName: 'Mistral AI · Mistral Small Latest (Free · Dự phòng tác vụ phụ)',
    provider: 'mistral',
    tier: 'free',
    strengths:
      'Dự phòng miễn phí chất lượng tốt cho trắc nghiệm & giải thích ngoài tab Kiểm định.',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'mistral:ministral-8b-latest',
    displayName: 'Mistral AI · Ministral 8B Fast (Free · Dự phòng tác vụ nhẹ)',
    provider: 'mistral',
    tier: 'free',
    strengths:
      'Dự phòng miễn phí tốc độ cao cho các tác vụ nhẹ ngoài tab Kiểm định.',
    supportsMultimodal: false,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    displayName: 'Cloudflare · Llama 3.3 70B FP8 Fast (Free · Dự phòng)',
    provider: 'cloudflare',
    tier: 'free',
    strengths:
      'Dự phòng miễn phí (10.000 Neurons/ngày) cho các tác vụ ngoài tab Kiểm định.',
    supportsMultimodal: false,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'cf:@cf/qwen/qwen3.8-27b',
    displayName: 'Cloudflare · Qwen 3.8 27B Vision (Free · Dự phòng)',
    provider: 'cloudflare',
    tier: 'free',
    strengths:
      'Dự phòng miễn phí hỗ trợ ảnh khi các nhà cung cấp miễn phí khác bận.',
    supportsMultimodal: true,
    supportsGoogleSearch: false,
  },
  {
    modelId: 'cf:@cf/meta/llama-3.1-8b-instruct-fast',
    displayName: 'Cloudflare · Llama 3.1 8B Fast (Free · Dự phòng nhẹ)',
    provider: 'cloudflare',
    tier: 'free',
    strengths:
      'Dự phòng miễn phí siêu nhẹ cho flashcard và phân tích phản hồi.',
    supportsMultimodal: false,
    supportsGoogleSearch: false,
  },
];

// 3 core BearAPI models (Quét -> Chấm -> Dò)
export const UNIFIED_PRIMARY_MODEL = 'bear:claude-sonnet-5.5';
export const UNIFIED_VERIFY_MODEL = 'bear:gpt-5.6-sol';
export const UNIFIED_FALLBACK_MODEL = UNIFIED_VERIFY_MODEL;
export const UNIFIED_FAST_MODEL = 'bear:gemini-3.8-flash';

export const TASK_MODELS_SCHEMA_VERSION = 'v7.0_bearapi_sonnet_single_pass';

/**
 * Core Verification (Kiểm định: Quét -> Chấm -> Dò) defaults 100% to BearAPI (3 models).
 * Non-verification tabs (Quiz, Flashcard, Classification, Feedback...) use Free APIs first
 * and seamlessly fall back to BearAPI Gemini 3.8 Flash on cold start if no free keys are set.
 */
export const DEFAULT_TASK_MODELS: Record<AiTaskType, TaskModelConfig> = {
  // === TAB KIỂM ĐỊNH (Quét -> Chấm -> Dò): 100% BearAPI mặc định ===
  curriculum_extraction: {
    defaultModel: UNIFIED_FAST_MODEL,
    fallbackModel: UNIFIED_PRIMARY_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: TASK_MODELS_SCHEMA_VERSION,
  },
  knowledge_analysis: {
    defaultModel: 'bear:claude-sonnet-5.5',
    fallbackModel: 'bear:claude-sonnet-5.5',
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: TASK_MODELS_SCHEMA_VERSION,
  },
  completeness_analysis: {
    defaultModel: UNIFIED_PRIMARY_MODEL,
    fallbackModel: UNIFIED_VERIFY_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: TASK_MODELS_SCHEMA_VERSION,
  },
  claim_validation: {
    defaultModel: UNIFIED_VERIFY_MODEL,
    fallbackModel: UNIFIED_FAST_MODEL,
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: TASK_MODELS_SCHEMA_VERSION,
  },

  // === CÁC TÁC VỤ NGOÀI TAB KIỂM ĐỊNH: Ưu tiên Free API (tự fallback về BearAPI nhẹ nếu chưa cấu hình key free) ===
  subject_classification: {
    defaultModel: 'groq:openai/gpt-oss-20b',
    fallbackModel: 'mistral:ministral-8b-latest',
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: TASK_MODELS_SCHEMA_VERSION,
  },
  quiz_blueprint: {
    defaultModel: 'groq:openai/gpt-oss-120b',
    fallbackModel: 'mistral:mistral-small-latest',
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: TASK_MODELS_SCHEMA_VERSION,
  },
  quiz_generation: {
    defaultModel: 'groq:openai/gpt-oss-120b',
    fallbackModel: 'mistral:mistral-small-latest',
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: TASK_MODELS_SCHEMA_VERSION,
  },
  quiz_validation: {
    defaultModel: 'groq:openai/gpt-oss-20b',
    fallbackModel: 'mistral:ministral-8b-latest',
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: TASK_MODELS_SCHEMA_VERSION,
  },
  answer_explanation: {
    defaultModel: 'groq:openai/gpt-oss-120b',
    fallbackModel: 'mistral:mistral-small-latest',
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: TASK_MODELS_SCHEMA_VERSION,
  },
  flashcard_generation: {
    defaultModel: 'groq:openai/gpt-oss-20b',
    fallbackModel: 'cf:@cf/meta/llama-3.1-8b-instruct-fast',
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: TASK_MODELS_SCHEMA_VERSION,
  },
  feedback_analysis: {
    defaultModel: 'groq:openai/gpt-oss-20b',
    fallbackModel: 'mistral:ministral-8b-latest',
    enableFallback: true,
    oneTimeOverrideModel: null,
    promptVersion: TASK_MODELS_SCHEMA_VERSION,
  },
};
