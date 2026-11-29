import type { RateLimitConfig } from './types.js';
import {
  ADAPTIVE_LONG_TEXT_CHAR_THRESHOLD,
  clampAdaptiveThresholdChars,
} from './adaptiveApiPlan.js';

export type EditableRateLimitField =
  | 'requestsPerMinute'
  | 'requestsPerHour'
  | 'analysesPerDay'
  | 'cooldownSeconds'
  | 'maximumConcurrentJobs'
  | 'maximumPagesPerAnalysis'
  | 'maximumFileSizeMb';

export const EDITABLE_RATE_LIMIT_FIELDS: readonly EditableRateLimitField[] = [
  'requestsPerMinute',
  'requestsPerHour',
  'analysesPerDay',
  'cooldownSeconds',
  'maximumConcurrentJobs',
  'maximumPagesPerAnalysis',
  'maximumFileSizeMb',
] as const;

export const RATE_LIMIT_BOUNDS: Record<
  EditableRateLimitField,
  { min: number; max: number; label: string }
> = {
  requestsPerMinute: { min: 5, max: 1000, label: 'Yêu cầu / phút (mỗi học sinh)' },
  requestsPerHour: { min: 20, max: 10000, label: 'Yêu cầu / giờ (mỗi học sinh)' },
  analysesPerDay: { min: 5, max: 5000, label: 'Số lần phân tích / ngày' },
  cooldownSeconds: { min: 0, max: 120, label: 'Thời gian chờ giữa 2 lần (giây)' },
  maximumConcurrentJobs: { min: 1, max: 20, label: 'Số tác vụ chạy song song tối đa' },
  maximumPagesPerAnalysis: { min: 1, max: 50, label: 'Số trang tối đa mỗi lần phân tích' },
  maximumFileSizeMb: { min: 1, max: 50, label: 'Dung lượng tệp tối đa (MB)' },
};

/**
 * Fields that can NEVER safely be 1 in production (a single upload triggers 2-3 API calls,
 * and the legacy Admin input bug `Number(val) || 1` previously corrupted them to 1 in Firestore).
 */
const CORRUPTED_ONE_GUARD_FIELDS = new Set<EditableRateLimitField>([
  'requestsPerMinute',
  'requestsPerHour',
  'analysesPerDay',
]);

export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  requestsPerMinute: 30,
  requestsPerHour: 200,
  analysesPerDay: 100,
  cooldownSeconds: 2,
  maximumConcurrentJobs: 3,
  maximumPagesPerAnalysis: 25,
  maximumFileSizeMb: 20,
  adaptiveLongTextThresholdChars: ADAPTIVE_LONG_TEXT_CHAR_THRESHOLD,
};

function parseFiniteInt(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.round(raw) : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? Math.round(parsed) : null;
  }
  return null;
}

export interface SanitizeRateLimitOptions {
  /**
   * When reading persisted Firestore config, automatically heal legacy corrupted `1` values
   * on RPM/RPH/analysesPerDay back to the safe fallback default so users are never locked to 1 turn.
   */
  healCorruptedOnes?: boolean;
}

export function sanitizeRateLimitConfig(
  incoming: Partial<Record<keyof RateLimitConfig, unknown>> | null | undefined,
  base: RateLimitConfig = DEFAULT_RATE_LIMITS,
  options?: SanitizeRateLimitOptions
): RateLimitConfig {
  const healCorruptedOnes = Boolean(options?.healCorruptedOnes);
  const safeBase: RateLimitConfig = {
    requestsPerMinute: Math.max(
      RATE_LIMIT_BOUNDS.requestsPerMinute.min,
      Math.min(RATE_LIMIT_BOUNDS.requestsPerMinute.max, parseFiniteInt(base?.requestsPerMinute) ?? DEFAULT_RATE_LIMITS.requestsPerMinute)
    ),
    requestsPerHour: Math.max(
      RATE_LIMIT_BOUNDS.requestsPerHour.min,
      Math.min(RATE_LIMIT_BOUNDS.requestsPerHour.max, parseFiniteInt(base?.requestsPerHour) ?? DEFAULT_RATE_LIMITS.requestsPerHour)
    ),
    analysesPerDay: Math.max(
      RATE_LIMIT_BOUNDS.analysesPerDay.min,
      Math.min(RATE_LIMIT_BOUNDS.analysesPerDay.max, parseFiniteInt(base?.analysesPerDay) ?? DEFAULT_RATE_LIMITS.analysesPerDay)
    ),
    cooldownSeconds: Math.max(
      RATE_LIMIT_BOUNDS.cooldownSeconds.min,
      Math.min(RATE_LIMIT_BOUNDS.cooldownSeconds.max, parseFiniteInt(base?.cooldownSeconds) ?? DEFAULT_RATE_LIMITS.cooldownSeconds)
    ),
    maximumConcurrentJobs: Math.max(
      RATE_LIMIT_BOUNDS.maximumConcurrentJobs.min,
      Math.min(RATE_LIMIT_BOUNDS.maximumConcurrentJobs.max, parseFiniteInt(base?.maximumConcurrentJobs) ?? DEFAULT_RATE_LIMITS.maximumConcurrentJobs)
    ),
    maximumPagesPerAnalysis: Math.max(
      RATE_LIMIT_BOUNDS.maximumPagesPerAnalysis.min,
      Math.min(RATE_LIMIT_BOUNDS.maximumPagesPerAnalysis.max, parseFiniteInt(base?.maximumPagesPerAnalysis) ?? DEFAULT_RATE_LIMITS.maximumPagesPerAnalysis)
    ),
    maximumFileSizeMb: Math.max(
      RATE_LIMIT_BOUNDS.maximumFileSizeMb.min,
      Math.min(RATE_LIMIT_BOUNDS.maximumFileSizeMb.max, parseFiniteInt(base?.maximumFileSizeMb) ?? DEFAULT_RATE_LIMITS.maximumFileSizeMb)
    ),
    adaptiveLongTextThresholdChars: clampAdaptiveThresholdChars(
      base?.adaptiveLongTextThresholdChars ?? DEFAULT_RATE_LIMITS.adaptiveLongTextThresholdChars
    ),
  };

  if (!incoming || typeof incoming !== 'object') {
    return {
      ...safeBase,
      requestsPerHour: Math.max(safeBase.requestsPerHour, safeBase.requestsPerMinute),
    };
  }

  const out: RateLimitConfig = { ...safeBase };

  for (const field of EDITABLE_RATE_LIMIT_FIELDS) {
    const rawVal = incoming[field];
    if (rawVal === undefined) continue;
    const parsed = parseFiniteInt(rawVal);
    if (parsed === null) continue;

    if (healCorruptedOnes && CORRUPTED_ONE_GUARD_FIELDS.has(field) && parsed <= 1) {
      out[field] = safeBase[field];
      continue;
    }

    const { min, max } = RATE_LIMIT_BOUNDS[field];
    out[field] = Math.max(min, Math.min(max, parsed));
  }

  if (incoming.adaptiveLongTextThresholdChars !== undefined) {
    out.adaptiveLongTextThresholdChars = clampAdaptiveThresholdChars(
      incoming.adaptiveLongTextThresholdChars
    );
  }

  // Hourly budget must never be lower than per-minute budget
  if (out.requestsPerHour < out.requestsPerMinute) {
    out.requestsPerHour = Math.min(RATE_LIMIT_BOUNDS.requestsPerHour.max, out.requestsPerMinute);
  }

  return out;
}

export function validateAdminRateLimitPatch(
  incoming: unknown,
  base: RateLimitConfig = DEFAULT_RATE_LIMITS
): { ok: true; value: RateLimitConfig } | { ok: false; error: string } {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return { ok: false, error: 'Dữ liệu cấu hình giới hạn lưu lượng không hợp lệ.' };
  }
  const obj = incoming as Partial<Record<keyof RateLimitConfig, unknown>>;

  for (const field of EDITABLE_RATE_LIMIT_FIELDS) {
    if (obj[field] === undefined) continue;
    const parsed = parseFiniteInt(obj[field]);
    const { min, max, label } = RATE_LIMIT_BOUNDS[field];
    if (parsed === null) {
      return {
        ok: false,
        error: `"${label}" phải là số nguyên hợp lệ (từ ${min} đến ${max}).`,
      };
    }
    if (parsed < min || parsed > max) {
      return {
        ok: false,
        error: `"${label}" phải nằm trong khoảng ${min}–${max} (giá trị vừa gửi: ${parsed}).`,
      };
    }
  }

  const merged = sanitizeRateLimitConfig(obj, base, { healCorruptedOnes: false });
  return { ok: true, value: merged };
}

export type RateLimitDraftMap = Record<EditableRateLimitField, string>;

export function rateLimitConfigToDrafts(cfg: RateLimitConfig): RateLimitDraftMap {
  return {
    requestsPerMinute: String(cfg.requestsPerMinute),
    requestsPerHour: String(cfg.requestsPerHour),
    analysesPerDay: String(cfg.analysesPerDay),
    cooldownSeconds: String(cfg.cooldownSeconds),
    maximumConcurrentJobs: String(cfg.maximumConcurrentJobs),
    maximumPagesPerAnalysis: String(cfg.maximumPagesPerAnalysis),
    maximumFileSizeMb: String(cfg.maximumFileSizeMb),
  };
}

export function parseRateLimitDrafts(
  drafts: RateLimitDraftMap,
  base: RateLimitConfig = DEFAULT_RATE_LIMITS
): { ok: true; value: RateLimitConfig } | { ok: false; error: string } {
  const payload: Partial<Record<EditableRateLimitField, unknown>> = {};
  for (const field of EDITABLE_RATE_LIMIT_FIELDS) {
    const raw = (drafts[field] ?? '').trim();
    const { min, max, label } = RATE_LIMIT_BOUNDS[field];
    if (!raw || !/^\d+$/.test(raw)) {
      return {
        ok: false,
        error: `Vui lòng nhập số nguyên hợp lệ cho "${label}" (${min}–${max}).`,
      };
    }
    payload[field] = Number(raw);
  }
  return validateAdminRateLimitPatch(payload, base);
}
