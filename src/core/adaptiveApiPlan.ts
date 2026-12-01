import type { AdaptiveApiPlanAudit, AiProviderId, CoverageStatus } from './types.js';

export const ADAPTIVE_LONG_TEXT_WORD_THRESHOLD = 1500;
export const ADAPTIVE_LONG_TEXT_CHAR_THRESHOLD = ADAPTIVE_LONG_TEXT_WORD_THRESHOLD;
export const MIN_ADAPTIVE_THRESHOLD_CHARS = 300;
export const MAX_ADAPTIVE_THRESHOLD_CHARS = 20000;

export const MISTRAL_GRADE_MODEL = 'mistral:mistral-small-latest';
export const MISTRAL_VERIFY_MODEL = 'mistral:ministral-8b-latest';
export const MISTRAL_VISION_MODEL = 'mistral:mistral-small-latest';

export const CF_GRADE_MODEL = 'cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const CF_VERIFY_MODEL = 'cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const CF_VERIFY_LIGHT_MODEL = 'cf:@cf/meta/llama-3.1-8b-instruct-fast';
export const CF_VISION_MODEL = 'cf:@cf/qwen/qwen3.8-27b';

export const GROQ_SCAN_VISION_MODEL = 'groq:qwen/qwen3.8-27b';
export const GROQ_VERIFY_SLOT1_MODEL = 'groq:openai/gpt-oss-20b';
export const GROQ_VERIFY_SLOT2_MODEL = 'groq:qwen/qwen3.8-27b';
export const GROQ_GRADE_FALLBACK_MODEL = 'groq:openai/gpt-oss-120b';

export type AdaptiveStageCode = 'QUET' | 'CHAM' | 'DO';
export type AdaptiveSlotNumber = 1 | 2;

export interface AdaptiveApiPlan {
  textLength: number;
  wordCount?: number;
  thresholdChars: number;
  isLongText: boolean;
  scanApiCount: 1 | 2;
  gradeApiCount: 1 | 2;
  verifyApiCount: 1 | 2;
}

export interface StudentGradingBlock {
  pageNumber: number;
  blockId: string;
  text: string;
  sourceBlockId?: string;
}

export interface AdaptiveTextPageLike {
  pageNumber?: number;
  rawText?: string;
  confirmedText?: string;
  blocks?: Array<{ blockId?: string; extractedText?: string; text?: string }>;
  textBlocks?: Array<{ blockId?: string; text?: string; extractedText?: string }>;
}

export interface ConfiguredProvidersMap {
  bearapi?: boolean;
  mistral: boolean;
  groq: boolean;
  cloudflare: boolean;
}

export interface CoverageMergeCandidate {
  itemId?: string;
  criterionId?: string;
  concept: string;
  chapter?: string;
  lesson?: string;
  importanceWeight?: number;
  status: CoverageStatus | string;
  suggestedAddition?: string;
  referenceExcerpt?: string;
  referencePage?: number;
  matchedChunkId?: string;
}

export interface GradedHalfPayload<TClaim = Record<string, unknown>, TCov extends CoverageMergeCandidate = CoverageMergeCandidate> {
  claims: TClaim[];
  coverageItems: TCov[];
  strengths: string[];
  weaknesses: string[];
  suggestions: string[];
}

const COVERAGE_STATUS_RANK: Record<string, number> = {
  COVERED: 4,
  PARTIALLY_COVERED: 3,
  MISSING: 2,
  OUT_OF_SCOPE: 1,
};

/**
 * Clamp Admin-configurable threshold strictly to [300, 20000], defaulting to 1500 words.
 */
export function clampAdaptiveThresholdChars(
  value: unknown,
  fallback = ADAPTIVE_LONG_TEXT_WORD_THRESHOLD
): number {
  const safeFallback =
    typeof fallback === 'number' && Number.isFinite(fallback)
      ? Math.min(MAX_ADAPTIVE_THRESHOLD_CHARS, Math.max(MIN_ADAPTIVE_THRESHOLD_CHARS, Math.round(fallback)))
      : ADAPTIVE_LONG_TEXT_WORD_THRESHOLD;

  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(
      MAX_ADAPTIVE_THRESHOLD_CHARS,
      Math.max(MIN_ADAPTIVE_THRESHOLD_CHARS, Math.round(value))
    );
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) {
      return Math.min(
        MAX_ADAPTIVE_THRESHOLD_CHARS,
        Math.max(MIN_ADAPTIVE_THRESHOLD_CHARS, Math.round(parsed))
      );
    }
  }
  return safeFallback;
}

function extractCombinedNormalizedText(
  input: string | AdaptiveTextPageLike[],
  ocrConfirmed = false
): string {
  if (typeof input === 'string') {
    return input
      .normalize('NFC')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .trim();
  }
  if (!Array.isArray(input) || input.length === 0) return '';

  const sortedPages = [...input].sort(
    (a, b) => (Number(a.pageNumber) || 1) - (Number(b.pageNumber) || 1)
  );

  const combined = sortedPages
    .map((page) => {
      const preferred =
        ocrConfirmed && page.confirmedText && page.confirmedText.trim()
          ? page.confirmedText
          : page.rawText || page.confirmedText || '';
      if (preferred.trim()) return preferred.normalize('NFC').trim();
      const blocksList = Array.isArray(page.blocks)
        ? page.blocks
        : Array.isArray(page.textBlocks)
        ? page.textBlocks
        : [];
      if (blocksList.length > 0) {
        return blocksList
          .map((b) => String(b?.extractedText || b?.text || '').normalize('NFC').trim())
          .filter(Boolean)
          .join('\n');
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');

  return combined
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
}

/**
 * Compute deterministic normalized (NFC + trimmed) character count from text or pages.
 */
export function computeNormalizedTextLength(
  input: string | AdaptiveTextPageLike[],
  ocrConfirmed = false
): number {
  return extractCombinedNormalizedText(input, ocrConfirmed).length;
}

/**
 * Compute deterministic normalized word count ("số chữ") from text or pages.
 * Used to determine whether a document reaches the >= 1,500-word threshold
 * requiring 2 parallel grading APIs + 1 verification API.
 */
export function computeNormalizedWordCount(
  input: string | AdaptiveTextPageLike[],
  ocrConfirmed = false
): number {
  const combined = extractCombinedNormalizedText(input, ocrConfirmed);
  if (!combined) return 0;
  return combined.split(/\s+/).filter((token) => token.length > 0).length;
}

/**
 * Adaptive API Plan:
 * - Tasks with < threshold words (default 1,500 chữ): 1 Scan API, 1 Grade API, 1 Verify API (1-1-1).
 * - Tasks with >= threshold words (từ 1,500 chữ trở lên): 1 Scan API, 2 Parallel Grade APIs, 1 Verify API (1-2-1).
 */
export function computeAdaptiveApiPlan(
  wordOrTextCount: number,
  thresholdWords?: number,
  explicitCharLength?: number
): AdaptiveApiPlan {
  const safeCount =
    Number.isFinite(wordOrTextCount) && wordOrTextCount > 0 ? Math.floor(wordOrTextCount) : 0;
  const threshold = clampAdaptiveThresholdChars(thresholdWords);
  const isLongText = safeCount >= threshold;
  const reportedLength =
    typeof explicitCharLength === 'number' && Number.isFinite(explicitCharLength) && explicitCharLength >= 0
      ? Math.floor(explicitCharLength)
      : safeCount;

  return {
    textLength: reportedLength,
    wordCount: safeCount,
    thresholdChars: threshold,
    isLongText,
    scanApiCount: 1,
    gradeApiCount: isLongText ? 2 : 1,
    verifyApiCount: 1,
  };
}

export function createAdaptiveAuditMetadata(
  plan: AdaptiveApiPlan,
  overrides?: Partial<Pick<AdaptiveApiPlanAudit, 'verifyExecutedApiCount' | 'verifyAdjustmentsCount' | 'gradeModels' | 'verifyModels'>>
): AdaptiveApiPlanAudit {
  return {
    textLength: plan.textLength,
    thresholdChars: plan.thresholdChars,
    isLongText: plan.isLongText,
    scanApiCount: plan.scanApiCount,
    gradeApiCount: plan.gradeApiCount,
    verifyApiCount: plan.verifyApiCount,
    verifyExecutedApiCount: overrides?.verifyExecutedApiCount ?? 0,
    verifyAdjustmentsCount: overrides?.verifyAdjustmentsCount ?? 0,
    ...(overrides?.gradeModels ? { gradeModels: overrides.gradeModels } : {}),
    ...(overrides?.verifyModels ? { verifyModels: overrides.verifyModels } : {}),
  };
}

/**
 * Find a clean midpoint split index on newline or sentence boundary inside a single giant block.
 */
function findCleanMidpointSplit(text: string): number {
  const mid = Math.floor(text.length / 2);
  const windowRadius = Math.max(40, Math.floor(text.length * 0.2));
  const minIdx = Math.max(1, mid - windowRadius);
  const maxIdx = Math.min(text.length - 1, mid + windowRadius);

  // 1. Prefer newline nearest to midpoint
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = minIdx; i <= maxIdx; i++) {
    if (text[i] === '\n') {
      const dist = Math.abs(i - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i + 1;
      }
    }
  }
  if (bestIdx > 0 && bestIdx < text.length) return bestIdx;

  // 2. Next prefer sentence punctuation (. ! ? ;) followed by whitespace
  for (let i = minIdx; i <= maxIdx; i++) {
    const ch = text[i];
    if ((ch === '.' || ch === '!' || ch === '?' || ch === ';') && /\s/.test(text[i + 1] || '')) {
      const dist = Math.abs(i - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i + 1;
      }
    }
  }
  if (bestIdx > 0 && bestIdx < text.length) return bestIdx;

  // 3. Fallback to nearest whitespace
  for (let i = minIdx; i <= maxIdx; i++) {
    if (/\s/.test(text[i])) {
      const dist = Math.abs(i - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i + 1;
      }
    }
  }
  if (bestIdx > 0 && bestIdx < text.length) return bestIdx;

  return mid;
}

/**
 * Split student blocks into 2 character-balanced halves preserving page headers & blockIds.
 * If only 1 giant block exists, splits it cleanly near midpoint on newline/sentence boundary.
 */
export function splitStudentBlocksIntoTwoHalves(
  blocks: StudentGradingBlock[]
): [StudentGradingBlock[], StudentGradingBlock[]] {
  const clean = blocks
    .map((b) => ({
      ...b,
      text: String(b.text || '').normalize('NFC').trim(),
    }))
    .filter((b) => b.text.length > 0);

  if (clean.length === 0) return [[], []];

  if (clean.length === 1) {
    const only = clean[0];
    if (only.text.length < 40) {
      return [[only], []];
    }
    const splitAt = findCleanMidpointSplit(only.text);
    const leftText = only.text.slice(0, splitAt).trim();
    const rightText = only.text.slice(splitAt).trim();
    if (!leftText || !rightText) {
      return [[only], []];
    }
    return [
      [
        {
          pageNumber: only.pageNumber,
          blockId: only.blockId,
          sourceBlockId: only.sourceBlockId || only.blockId,
          text: leftText,
        },
      ],
      [
        {
          pageNumber: only.pageNumber,
          blockId: `${only.blockId}_part2`,
          sourceBlockId: only.sourceBlockId || only.blockId,
          text: rightText,
        },
      ],
    ];
  }

  const totalChars = clean.reduce((sum, b) => sum + b.text.length, 0);
  const target = totalChars / 2;

  let running = 0;
  let splitIndex = 1;
  let bestDiff = Infinity;

  for (let i = 0; i < clean.length - 1; i++) {
    running += clean[i].text.length;
    const diff = Math.abs(running - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      splitIndex = i + 1;
    }
  }

  return [clean.slice(0, splitIndex), clean.slice(splitIndex)];
}

/**
 * Format a half of student grading blocks into a prompt-ready page-grouped string.
 */
export function formatStudentBlocksForPrompt(blocks: StudentGradingBlock[]): string {
  const byPage = new Map<number, StudentGradingBlock[]>();
  for (const block of blocks) {
    const arr = byPage.get(block.pageNumber) || [];
    arr.push(block);
    byPage.set(block.pageNumber, arr);
  }
  const pageNums = Array.from(byPage.keys()).sort((a, b) => a - b);
  return pageNums
    .map((pageNumber) => {
      const items = byPage.get(pageNumber) || [];
      const lines = items.map((b) => `[${b.blockId}] ${b.text}`).join('\n');
      return `=== TRANG ${pageNumber} ===\n${lines}`;
    })
    .join('\n\n');
}

/**
 * Split graded claims into 2 balanced halves preserving original order.
 */
export function splitClaimsIntoTwoHalves<T>(claims: T[]): [T[], T[]] {
  if (!Array.isArray(claims) || claims.length === 0) return [[], []];
  if (claims.length === 1) return [[claims[0]], []];
  const mid = Math.ceil(claims.length / 2);
  return [claims.slice(0, mid), claims.slice(mid)];
}

function normalizeMergeKey(val: string | undefined): string {
  return String(val || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function deduplicateStringsPreserveOrder(listA: string[], listB: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...listA, ...listB]) {
    const trimmed = String(raw || '').normalize('NFC').trim();
    if (!trimmed) continue;
    const key = normalizeMergeKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * Merge 2 parallel grading outputs deterministically:
 * - Claims concatenated in order (Part 1 then Part 2).
 * - CoverageItems merged by criterionId or normalized concept with strict precedence:
 *   COVERED > PARTIALLY_COVERED > MISSING > OUT_OF_SCOPE.
 * - Strengths, weaknesses, suggestions deduplicated cleanly.
 */
export function mergeGradedHalves<
  TClaim = Record<string, unknown>,
  TCov extends CoverageMergeCandidate = CoverageMergeCandidate,
>(
  part1: GradedHalfPayload<TClaim, TCov>,
  part2: GradedHalfPayload<TClaim, TCov>
): GradedHalfPayload<TClaim, TCov> {
  const claims = [...(part1.claims || []), ...(part2.claims || [])];

  const covMap = new Map<string, TCov>();
  const covOrder: string[] = [];

  for (const item of [...(part1.coverageItems || []), ...(part2.coverageItems || [])]) {
    const key = item.criterionId?.trim()
      ? `cid:${item.criterionId.trim()}`
      : `concept:${normalizeMergeKey(item.concept)}`;
    const existing = covMap.get(key);
    if (!existing) {
      covMap.set(key, item);
      covOrder.push(key);
      continue;
    }

    const existingRank = COVERAGE_STATUS_RANK[existing.status] ?? 0;
    const incomingRank = COVERAGE_STATUS_RANK[item.status] ?? 0;

    if (incomingRank > existingRank) {
      covMap.set(key, {
        ...existing,
        ...item,
        suggestedAddition:
          item.status === 'COVERED'
            ? item.suggestedAddition || ''
            : item.suggestedAddition || existing.suggestedAddition || '',
        referenceExcerpt: item.referenceExcerpt || existing.referenceExcerpt || '',
        matchedChunkId: item.matchedChunkId || existing.matchedChunkId,
      });
    } else if (incomingRank === existingRank) {
      covMap.set(key, {
        ...existing,
        suggestedAddition: existing.suggestedAddition || item.suggestedAddition || '',
        referenceExcerpt: existing.referenceExcerpt || item.referenceExcerpt || '',
        matchedChunkId: existing.matchedChunkId || item.matchedChunkId,
      });
    }
  }

  return {
    claims,
    coverageItems: covOrder.map((k) => covMap.get(k)!),
    strengths: deduplicateStringsPreserveOrder(part1.strengths || [], part2.strengths || []),
    weaknesses: deduplicateStringsPreserveOrder(part1.weaknesses || [], part2.weaknesses || []),
    suggestions: deduplicateStringsPreserveOrder(part1.suggestions || [], part2.suggestions || []),
  };
}

export interface ReconcilableRawClaim {
  blockId?: string;
  blockIds?: string[];
  sourcePage: number;
  sourceText: string;
  errorSpan?: string;
  contextBefore?: string;
  contextAfter?: string;
  startOffset?: number;
  endOffset?: number;
  shortFix?: string;
  chapter: string;
  concept: string;
  importanceWeight: number;
  knowledgeType?: string;
  evaluationStatus: string;
  explanation: string;
  correctKnowledge: string;
  suggestedFix?: string;
  matchedChunkId?: string;
  matchedExcerpt?: string;
  matchedPage?: number;
}

function isPureOmissionComplaint(explanation: string | undefined): boolean {
  const text = String(explanation || '').normalize('NFC').toLowerCase();
  if (!text) return false;
  const hasOmission =
    /\b(thiếu|chưa\s+nêu|chưa\s+ghi|không\s+nêu|không\s+nhắc\s+lại|chưa\s+giải\s+thích|bỏ\s+sót|chưa\s+bổ\s+sung)\b/i.test(
      text
    );
  const hasHardFactualError =
    /\b(sai\s+công\s+thức|sai\s+bản\s+chất|ngược\s+lại|mâu\s+thuẫn|nhầm\s+lẫn|tỉ\s+lệ\s+nghịch|tốc\s+độ\s+thay\s+đổi)\b/i.test(
      text
    );
  return hasOmission && !hasHardFactualError;
}

/**
 * Deterministically reconcile 2 parallel full-context grading outputs (for tasks >= 1,500 words)
 * before sending the unified claim list to the 1 Verifier API ("2 API cùng chấm và 1 API dò lại"):
 * - Deduplicates overlapping claims on the same blockId/page + sourceText.
 * - If one grader marks a claim CORRECT in whole-document context while the other marks it
 *   PARTIALLY_CORRECT or MISSING purely for not repeating an earlier condition/unit, resolves to CORRECT.
 * - If either grader flags a concrete INCORRECT factual/formula error with a verbatim errorSpan,
 *   retains the INCORRECT candidate so the 1 Verifier API can audit and confirm/overturn it.
 */
export function reconcileDualFullContextGradings<
  TClaim extends ReconcilableRawClaim = ReconcilableRawClaim,
  TCov extends CoverageMergeCandidate = CoverageMergeCandidate,
  TStrength extends { title: string; detail: string; sourceExcerpt?: string; pageNumber?: number } = {
    title: string;
    detail: string;
    sourceExcerpt?: string;
    pageNumber?: number;
  },
  TWeakness extends { title: string; detail: string; pageNumber?: number } = {
    title: string;
    detail: string;
    pageNumber?: number;
  },
  TSuggestion extends { priority: number; title: string; description: string } = {
    priority: number;
    title: string;
    description: string;
  },
>(
  eval1: {
    claims?: TClaim[];
    coverageItems?: TCov[];
    strengths?: TStrength[];
    weaknesses?: TWeakness[];
    suggestions?: TSuggestion[];
  },
  eval2: {
    claims?: TClaim[];
    coverageItems?: TCov[];
    strengths?: TStrength[];
    weaknesses?: TWeakness[];
    suggestions?: TSuggestion[];
  }
): {
  claims: TClaim[];
  coverageItems: TCov[];
  strengths: TStrength[];
  weaknesses: TWeakness[];
  suggestions: TSuggestion[];
} {
  const claimMap = new Map<string, TClaim>();
  const claimOrder: string[] = [];

  const makeClaimKey = (c: TClaim): string => {
    const loc = (c.blockId || `p${c.sourcePage || 1}`).trim().replace(/_part2$/, '');
    const src = normalizeMergeKey(c.sourceText).slice(0, 140);
    return `${loc}|${src}`;
  };

  for (const c of [...(eval1.claims || []), ...(eval2.claims || [])]) {
    if (!c || !String(c.sourceText || '').trim()) continue;
    const key = makeClaimKey(c);
    const existing = claimMap.get(key);
    if (!existing) {
      claimMap.set(key, { ...c });
      claimOrder.push(key);
      continue;
    }

    const st1 = existing.evaluationStatus;
    const st2 = c.evaluationStatus;

    // Context-aware consensus: if one grader says CORRECT and the other says PARTIALLY_CORRECT/MISSING
    // purely due to an omission complaint, prefer CORRECT (inheriting whole-document context).
    if (
      st1 === 'CORRECT' &&
      (st2 === 'PARTIALLY_CORRECT' || st2 === 'MISSING') &&
      isPureOmissionComplaint(c.explanation)
    ) {
      continue;
    }
    if (
      st2 === 'CORRECT' &&
      (st1 === 'PARTIALLY_CORRECT' || st1 === 'MISSING') &&
      isPureOmissionComplaint(existing.explanation)
    ) {
      claimMap.set(key, {
        ...existing,
        ...c,
        errorSpan: undefined,
        shortFix: undefined,
        suggestedFix: undefined,
      });
      continue;
    }

    // If incoming claim found a concrete INCORRECT error with errorSpan while existing was not INCORRECT, keep it for Verifier audit
    if (st2 === 'INCORRECT' && st1 !== 'INCORRECT' && c.errorSpan?.trim()) {
      claimMap.set(key, {
        ...existing,
        ...c,
      });
      continue;
    }

    // Otherwise enrich existing claim with any missing fields
    claimMap.set(key, {
      ...existing,
      blockId: existing.blockId || c.blockId,
      errorSpan: existing.errorSpan || c.errorSpan,
      shortFix: existing.shortFix || c.shortFix,
      matchedChunkId: existing.matchedChunkId || c.matchedChunkId,
      matchedExcerpt: existing.matchedExcerpt || c.matchedExcerpt,
      matchedPage: existing.matchedPage ?? c.matchedPage,
    });
  }

  // Merge coverage items using mergeGradedHalves logic
  const mergedHalves = mergeGradedHalves<TClaim, TCov>(
    {
      claims: [],
      coverageItems: eval1.coverageItems || [],
      strengths: [],
      weaknesses: [],
      suggestions: [],
    },
    {
      claims: [],
      coverageItems: eval2.coverageItems || [],
      strengths: [],
      weaknesses: [],
      suggestions: [],
    }
  );

  const dedupByTitle = <T extends { title: string }>(arrA: T[], arrB: T[]): T[] => {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const item of [...arrA, ...arrB]) {
      if (!item || !String(item.title || '').trim()) continue;
      const k = normalizeMergeKey(item.title);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(item);
    }
    return out;
  };

  return {
    claims: claimOrder.map((k) => claimMap.get(k)!),
    coverageItems: mergedHalves.coverageItems,
    strengths: dedupByTitle(eval1.strengths || [], eval2.strengths || []).slice(0, 6),
    weaknesses: dedupByTitle(eval1.weaknesses || [], eval2.weaknesses || []).slice(0, 10),
    suggestions: dedupByTitle(eval1.suggestions || [], eval2.suggestions || [])
      .slice(0, 6)
      .map((s, idx) => ({ ...s, priority: idx + 1 })),
  };
}

/**
 * Select the primary and fallback models for Grader Slot 2 when `gradeApiCount === 2` (>= 1,500 words).
 * Prefers a distinct provider from Slot 1 whenever >= 2 providers are configured.
 */
export function selectSecondGraderModel(params: {
  slot1Provider: AiProviderId;
  configuredProviders: ConfiguredProvidersMap;
}): { primaryModel: string; fallbackModel: string; primaryProvider: AiProviderId } {
  const { slot1Provider, configuredProviders } = params;
  if (slot1Provider === 'bearapi' || (configuredProviders.bearapi && !configuredProviders.mistral && !configuredProviders.groq && !configuredProviders.cloudflare)) {
    return {
      primaryModel: 'bear:claude-sonnet-5',
      fallbackModel: 'bear:gpt-6-sol',
      primaryProvider: 'bearapi',
    };
  }
  const modelForGraderProvider = (p: AiProviderId): string => {
    if (p === 'bearapi') return 'bear:claude-sonnet-5';
    if (p === 'cloudflare') return CF_GRADE_MODEL;
    if (p === 'groq') return GROQ_GRADE_FALLBACK_MODEL;
    return MISTRAL_GRADE_MODEL;
  };

  const preferredOrder: AiProviderId[] = ['groq', 'cloudflare', 'mistral'];
  const crossConfigured = preferredOrder.filter(
    (p) => p !== slot1Provider && configuredProviders[p]
  );

  if (crossConfigured.length >= 2) {
    return {
      primaryModel: modelForGraderProvider(crossConfigured[0]),
      fallbackModel: modelForGraderProvider(crossConfigured[1]),
      primaryProvider: crossConfigured[0],
    };
  }

  if (crossConfigured.length === 1) {
    const primary = crossConfigured[0];
    return {
      primaryModel: modelForGraderProvider(primary),
      fallbackModel: modelForGraderProvider(slot1Provider),
      primaryProvider: primary,
    };
  }

  const fallbackP = preferredOrder.find((p) => p !== slot1Provider) || 'groq';
  return {
    primaryModel: modelForGraderProvider(slot1Provider),
    fallbackModel: modelForGraderProvider(fallbackP),
    primaryProvider: slot1Provider,
  };
}

/**
 * Identify provider from model ID string.
 */
export function detectProviderIdFromModel(modelId: string): AiProviderId {
  const clean = String(modelId || '').trim().toLowerCase();
  if (
    clean.startsWith('bear:') ||
    clean.startsWith('bearapi:') ||
    clean.startsWith('claude-') ||
    clean.startsWith('gpt-5') ||
    clean.startsWith('gpt-6') ||
    clean.startsWith('gemini-3.8') ||
    clean.startsWith('gemini-4')
  ) {
    return 'bearapi';
  }
  if (clean.startsWith('groq:')) return 'groq';
  if (clean.startsWith('cf:') || clean.startsWith('cloudflare:') || clean.startsWith('@cf/')) {
    return 'cloudflare';
  }
  return 'mistral';
}

/**
 * Select the primary and fallback Verification models enforcing:
 * 1. NEVER reuse the provider that graded this part whenever >= 2 providers are configured.
 * 2. In parallel 2-API verification, Slot 1 and Slot 2 avoid hitting the exact same Groq 8K-TPM
 *    model bucket (Slot 1 prefers `groq:openai/gpt-oss-20b`; Slot 2 prefers `groq:qwen/qwen3.8-27b`
 *    or `mistral:ministral-8b-latest`).
 */
export function selectCrossProviderVerifierModel(params: {
  gradedByProvider: AiProviderId;
  gradedByProviders?: AiProviderId[];
  slot: AdaptiveSlotNumber;
  configuredProviders: ConfiguredProvidersMap;
  slot1VerifyModel?: string;
}): { primaryModel: string; fallbackModel: string; primaryProvider: AiProviderId } {
  const { gradedByProvider, gradedByProviders, slot, configuredProviders, slot1VerifyModel } = params;

  if (
    configuredProviders.bearapi &&
    (gradedByProvider === 'bearapi' ||
      (!configuredProviders.mistral && !configuredProviders.groq && !configuredProviders.cloudflare))
  ) {
    return {
      primaryModel: 'bear:gpt-5.6-sol',
      fallbackModel: 'bear:gemini-3.8-flash',
      primaryProvider: 'bearapi',
    };
  }

  const excludedSet = new Set<AiProviderId>([
    gradedByProvider,
    ...(Array.isArray(gradedByProviders) ? gradedByProviders : []),
  ]);

  const configuredList = (['mistral', 'groq', 'cloudflare'] as AiProviderId[]).filter(
    (p) => configuredProviders[p]
  );

  // Ordered candidate models tailored to slot and avoiding Groq 8K-TPM bucket collision
  const slot1GroqModel = GROQ_VERIFY_SLOT1_MODEL; // groq:openai/gpt-oss-20b
  const slot2GroqModel =
    slot1VerifyModel === GROQ_VERIFY_SLOT1_MODEL
      ? GROQ_VERIFY_SLOT2_MODEL // groq:qwen/qwen3.8-27b (separate 8K-TPM bucket)
      : GROQ_VERIFY_SLOT1_MODEL;

  const modelForProvider = (p: AiProviderId): string => {
    if (p === 'groq') return slot === 1 ? slot1GroqModel : slot2GroqModel;
    if (p === 'cloudflare') return CF_VERIFY_MODEL;
    return MISTRAL_VERIFY_MODEL;
  };

  // Preferred provider priority per slot
  // Slot 1 (typically verifying Mistral): Groq -> Cloudflare -> Mistral
  // Slot 2 (typically verifying Cloudflare): Groq (qwen3.8-27b bucket) -> Mistral -> Cloudflare
  const preferredOrder: AiProviderId[] =
    slot === 1
      ? ['groq', 'cloudflare', 'mistral']
      : ['groq', 'mistral', 'cloudflare'];

  // Step 1: Strictly exclude ALL grading providers (Slot 1 + Slot 2) if an independent configured provider exists
  const strictlyIndependent = preferredOrder.filter(
    (p) => !excludedSet.has(p) && configuredProviders[p]
  );
  // Step 2: If all configured providers participated in dual grading, at least avoid Slot 1's primary grader
  const crossConfigured =
    strictlyIndependent.length > 0
      ? strictlyIndependent
      : preferredOrder.filter((p) => p !== gradedByProvider && configuredProviders[p]);

  if (crossConfigured.length >= 2) {
    return {
      primaryModel: modelForProvider(crossConfigured[0]),
      fallbackModel: modelForProvider(crossConfigured[1]),
      primaryProvider: crossConfigured[0],
    };
  }

  if (crossConfigured.length === 1) {
    const primary = crossConfigured[0];
    // Fallback prefers another configured provider (preferring one outside excludedSet if available)
    const fallbackProvider =
      preferredOrder.find((p) => p !== primary && !excludedSet.has(p) && configuredProviders[p]) ||
      configuredList.find((p) => p !== primary) ||
      preferredOrder.find((p) => p !== primary) ||
      primary;
    return {
      primaryModel: modelForProvider(primary),
      fallbackModel: modelForProvider(fallbackProvider),
      primaryProvider: primary,
    };
  }

  // Only 1 provider (the grading provider itself) or 0 providers configured
  const sole = configuredList[0] || preferredOrder.find((p) => !excludedSet.has(p)) || 'groq';
  const fallbackP = preferredOrder.find((p) => p !== sole) || 'cloudflare';
  return {
    primaryModel: modelForProvider(sole),
    fallbackModel: modelForProvider(fallbackP),
    primaryProvider: sole,
  };
}

/**
 * Resolve scoped stage/slot API keys from environment variables with strict priority:
 * 1. Exact provider + stage + slot: `<PROVIDER>_KEY_<STAGE>_<SLOT>` (e.g. `GROQ_KEY_QUET_1`, `MISTRAL_KEY_CHAM_1`)
 * 2. Short stage + slot alias: `KEY_<STAGE>_<SLOT>` (e.g. `KEY_QUET_1`, `KEY_CHAM_1`, `KEY_DO_1`)
 *    (Safeguard: never send a Groq `gsk_` key to Mistral via the short alias.)
 * 3. Numbered provider key: `<PROVIDER>_API_KEY_<SLOT>` (e.g. `GROQ_API_KEY_1`, `MISTRAL_API_KEY_2`)
 * 4. Default provider key (`defaultKey` or `<PROVIDER>_API_KEY`)
 */
export function resolveScopedStageApiKey(params: {
  provider: 'groq' | 'mistral';
  stage: AdaptiveStageCode;
  slot: AdaptiveSlotNumber;
  env?: Record<string, string | undefined>;
  defaultKey?: string | null;
}): string | null {
  const { provider, stage, slot, defaultKey } = params;
  const env = params.env || (typeof process !== 'undefined' ? process.env : {});
  const prefix = provider === 'groq' ? 'GROQ' : 'MISTRAL';

  const pick = (name: string): string | null => {
    const val = env[name]?.trim();
    return val ? val : null;
  };

  // 1. Exact provider + stage + slot
  const exact = pick(`${prefix}_KEY_${stage}_${slot}`);
  if (exact) return exact;

  // 2. Short stage + slot alias
  const shortAlias = pick(`KEY_${stage}_${slot}`);
  if (shortAlias) {
    const looksLikeGroqKey = shortAlias.startsWith('gsk_');
    if (!(provider === 'mistral' && looksLikeGroqKey)) {
      return shortAlias;
    }
  }

  // 3. Numbered provider key
  const numbered = pick(`${prefix}_API_KEY_${slot}`);
  if (numbered) return numbered;

  // 4. Default provider key
  if (defaultKey && defaultKey.trim()) return defaultKey.trim();
  const baseEnv = pick(`${prefix}_API_KEY`);
  return baseEnv;
}

// ============================================================================
// 3-Tier Cross-Provider Split Grading Scheduler (1 Scan -> 2 Split Graders -> 1 Verifier)
// ============================================================================

export const DEFAULT_MAX_PAGES_PER_CLUSTER = 2;
export const DEFAULT_MAX_CLUSTERS = 4;
export const DEFAULT_DENSE_CLUSTER_CHAR_LIMIT = 3400;
export const DEFAULT_DENSE_CLUSTER_BLOCK_LIMIT = 18;
export const DEFAULT_DENSE_CLUSTER_FORMULA_LIMIT = 10;
export const DEFAULT_DENSE_CLUSTER_SCORE_LIMIT = 4600;

export interface GradingClusterBlock {
  pageNumber: number;
  blockId: string;
  text: string;
  textType?: string;
  confidence?: number;
  sourceBlockId?: string;
}

export interface GradingCluster {
  clusterId: string;
  index: number;
  slot: AdaptiveSlotNumber;
  pageNumbers: number[];
  blockIds: string[];
  blocks: GradingClusterBlock[];
  charCount: number;
  wordCount: number;
  formulaCount: number;
  densityScore: number;
  label: string;
}

export interface AdaptiveClusterPlanOptions {
  maxPagesPerCluster?: number;
  maxClusters?: number;
  denseCharLimit?: number;
  denseBlockLimit?: number;
  denseFormulaLimit?: number;
  denseScoreLimit?: number;
}

export interface ClusterPageInput {
  pageNumber: number;
  rawText?: string;
  blocks?: Array<{
    blockId: string;
    pageNumber?: number;
    extractedText?: string;
    text?: string;
    textType?: string;
    confidence?: number;
  }>;
}

function isFormulaLikeBlock(block: Pick<GradingClusterBlock, 'text' | 'textType'>): boolean {
  if (block.textType === 'formula') return true;
  const text = (block.text || '').trim();
  if (!text) return false;
  if (/[=≈≠≤≥∑∫√±×÷⇒→←↔^]/.test(text)) return true;
  if (/\\(?:frac|sqrt|Delta|alpha|beta|gamma|omega|pi|cdot|times|vec|sum|int)\b/.test(text)) return true;
  if (/\b[a-zA-Z]\s*=\s*[a-zA-Z0-9(\\]/.test(text)) return true;
  return false;
}

function isLeadInOrHeadingBlock(block: Pick<GradingClusterBlock, 'text' | 'textType'>): boolean {
  if (block.textType === 'heading') return true;
  const text = (block.text || '').normalize('NFC').trim();
  if (!text || text.length > 140) return false;
  if (/[:：]\s*$/.test(text)) return true;
  if (
    /^(chương|bài|mục|phần|[ivxlcdm]+\.|[a-z]\)|\d+[.)])\s+/i.test(text) &&
    !/[=≈≤≥]/.test(text) &&
    text.split(/\s+/).length <= 16
  ) {
    return true;
  }
  return false;
}

function isExplanationOrContinuationBlock(block: Pick<GradingClusterBlock, 'text' | 'textType'>): boolean {
  const text = (block.text || '').normalize('NFC').trim();
  if (!text) return false;
  if (
    /^(trong đó|với|ở đây|ký hiệu|kí hiệu|đơn vị|điều kiện|do đó|vì vậy|suy ra|từ đó|nên|tức là|nghĩa là|chú thích|giải thích|chú ý|lưu ý|vì|bởi vì|trong trường hợp|khi đó|=>|⇒|→|[-+•*]\s+)/i.test(
      text
    )
  ) {
    return true;
  }
  // Short symbol/unit annotation line (e.g., "v là tốc độ (m/s), t là thời gian (s)")
  if (
    text.length <= 180 &&
    /\b([a-zA-Z][₀-₉0-9]?)\s*(là|:|=)\s*/.test(text) &&
    /(đơn vị|m\/s|m\/s²|kg|mol|\(m\)|\(s\)|\(n\)|\(j\)|\(w\)|tốc độ|vận tốc|thời gian|quãng đường|khối lượng|gia tốc|lực)/i.test(
      text
    )
  ) {
    return true;
  }
  return false;
}

function computeBlockMetrics(blocks: GradingClusterBlock[]): {
  charCount: number;
  wordCount: number;
  formulaCount: number;
  densityScore: number;
} {
  let charCount = 0;
  let wordCount = 0;
  let formulaCount = 0;
  for (const b of blocks) {
    const clean = (b.text || '').normalize('NFC').trim();
    charCount += clean.length;
    if (clean) {
      wordCount += clean.split(/\s+/).filter(Boolean).length;
    }
    if (isFormulaLikeBlock(b)) {
      formulaCount += 1;
    }
  }
  const densityScore = charCount + formulaCount * 160 + blocks.length * 40;
  return { charCount, wordCount, formulaCount, densityScore };
}

interface AtomicBlockUnit {
  blocks: GradingClusterBlock[];
  charCount: number;
  formulaCount: number;
  densityScore: number;
}

/**
 * Group consecutive blocks into indivisible semantic units so splitting a dense page by blockId
 * NEVER cuts mid-argument or separates a formula / heading from its following explanation ("Trong đó:", units, conditions).
 */
export function groupBlocksIntoAtomicUnits(blocks: GradingClusterBlock[]): AtomicBlockUnit[] {
  if (!Array.isArray(blocks) || blocks.length === 0) return [];
  const units: AtomicBlockUnit[] = [];

  let i = 0;
  while (i < blocks.length) {
    const group: GradingClusterBlock[] = [blocks[i]];
    let groupChars = blocks[i].text.length;
    let groupHasFormula = isFormulaLikeBlock(blocks[i]);
    i += 1;

    while (i < blocks.length) {
      const prev = group[group.length - 1];
      const next = blocks[i];
      const samePage = prev.pageNumber === next.pageNumber;
      if (!samePage) break;

      const prevIsLeadIn = isLeadInOrHeadingBlock(prev);
      const nextIsExplanation = isExplanationOrContinuationBlock(next);
      const nextIsExplicitArgumentStep = /^(do đó|vì vậy|suy ra|từ đó|khi đó|=>|⇒|→)/i.test(
        next.text.trim()
      );

      // Always keep a heading/lead-in attached to the content/formula immediately below it
      if (prevIsLeadIn && groupChars < 1600) {
        group.push(next);
        groupChars += next.text.length;
        if (isFormulaLikeBlock(next)) groupHasFormula = true;
        i += 1;
        continue;
      }

      // Always keep a formula attached to its immediately following explanation / "Trong đó:" / unit lines
      if (groupHasFormula && nextIsExplanation && groupChars < 1800) {
        group.push(next);
        groupChars += next.text.length;
        if (isFormulaLikeBlock(next)) groupHasFormula = true;
        i += 1;
        continue;
      }

      // Keep tightly coupled reasoning steps together unless the unit is already very large
      if (nextIsExplicitArgumentStep && groupChars < 1100) {
        group.push(next);
        groupChars += next.text.length;
        if (isFormulaLikeBlock(next)) groupHasFormula = true;
        i += 1;
        continue;
      }

      break;
    }

    const metrics = computeBlockMetrics(group);
    units.push({
      blocks: group,
      charCount: metrics.charCount,
      formulaCount: metrics.formulaCount,
      densityScore: metrics.densityScore,
    });
  }

  return units;
}

function splitBlocksByAtomicUnits(blocks: GradingClusterBlock[]): [GradingClusterBlock[], GradingClusterBlock[]] | null {
  const units = groupBlocksIntoAtomicUnits(blocks);
  if (units.length < 2) return null;

  const totalScore = units.reduce((sum, u) => sum + u.densityScore, 0);
  const target = totalScore / 2;

  let running = 0;
  let bestSplit = 1;
  let bestDiff = Infinity;

  for (let i = 0; i < units.length - 1; i += 1) {
    running += units[i].densityScore;
    const diff = Math.abs(running - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestSplit = i + 1;
    }
  }

  const left = units.slice(0, bestSplit).flatMap((u) => u.blocks);
  const right = units.slice(bestSplit).flatMap((u) => u.blocks);
  if (left.length === 0 || right.length === 0) return null;
  return [left, right];
}

function formatPageRangeLabel(pageNumbers: number[], clusterIdx: number, totalClusters: number): string {
  const sorted = Array.from(new Set(pageNumbers)).sort((a, b) => a - b);
  const pageText =
    sorted.length === 0
      ? 'Trang 1'
      : sorted.length === 1
      ? `Trang ${sorted[0]}`
      : `Trang ${sorted[0]}–${sorted[sorted.length - 1]}`;
  return totalClusters > 1 ? `${pageText} (Cụm ${clusterIdx + 1}/${totalClusters})` : pageText;
}

/**
 * Build adaptive, density-aware grading clusters strictly honoring the 3-tier split architecture:
 * - Default page split:
 *   - 1 page  -> API 1: Page 1 | API 2: not called (unless single page is ultra-dense -> split by blockId)
 *   - 2 pages -> API 1: Page 1 | API 2: Page 2
 *   - 3 pages -> API 1: Pages 1–2 | API 2: Page 3 (rebalanced to Page 1 vs Pages 2–3 if Page 1 >= 55% density)
 *   - 4 pages -> API 1: Pages 1–2 | API 2: Pages 3–4
 * - Dense slices (> denseCharLimit / denseBlockLimit / denseFormulaLimit / denseScoreLimit) are subdivided
 *   cleanly along atomic `blockId` boundaries without ever separating a formula from its explanation.
 * - Never assigns > 2 pages to a single grading cluster; alternates clusters across API 1 & API 2 by workload.
 */
export function buildAdaptiveGradingClusters(
  pages: ClusterPageInput[],
  options: AdaptiveClusterPlanOptions = {}
): GradingCluster[] {
  if (!Array.isArray(pages) || pages.length === 0) return [];

  const maxPagesPerCluster = Math.max(1, options.maxPagesPerCluster ?? DEFAULT_MAX_PAGES_PER_CLUSTER);
  const denseCharLimit = options.denseCharLimit ?? DEFAULT_DENSE_CLUSTER_CHAR_LIMIT;
  const denseBlockLimit = options.denseBlockLimit ?? DEFAULT_DENSE_CLUSTER_BLOCK_LIMIT;
  const denseFormulaLimit = options.denseFormulaLimit ?? DEFAULT_DENSE_CLUSTER_FORMULA_LIMIT;
  const denseScoreLimit = options.denseScoreLimit ?? DEFAULT_DENSE_CLUSTER_SCORE_LIMIT;

  const sortedPages = [...pages].sort((a, b) => (a.pageNumber || 1) - (b.pageNumber || 1));

  // Normalize blocks per page
  const pageGroups: Array<{ pageNumber: number; blocks: GradingClusterBlock[]; densityScore: number }> = [];
  for (const page of sortedPages) {
    const pageNumber = Number(page.pageNumber) || pageGroups.length + 1;
    const rawBlocks = Array.isArray(page.blocks) ? page.blocks : [];
    const normalizedBlocks: GradingClusterBlock[] = rawBlocks
      .map((b, idx) => ({
        pageNumber,
        blockId: b.blockId || `p${pageNumber}_b${idx + 1}`,
        text: String(b.extractedText ?? b.text ?? '').normalize('NFC').trim(),
        textType: b.textType,
        confidence: b.confidence,
      }))
      .filter((b) => b.text.length > 0);

    if (normalizedBlocks.length === 0 && (page.rawText || '').trim()) {
      normalizedBlocks.push({
        pageNumber,
        blockId: `p${pageNumber}_b1`,
        text: String(page.rawText || '').normalize('NFC').trim(),
        textType: 'paragraph',
      });
    }

    if (normalizedBlocks.length > 0) {
      const metrics = computeBlockMetrics(normalizedBlocks);
      pageGroups.push({
        pageNumber,
        blocks: normalizedBlocks,
        densityScore: metrics.densityScore,
      });
    }
  }

  if (pageGroups.length === 0) return [];

  const effectiveMaxClusters = Math.max(
    options.maxClusters ?? DEFAULT_MAX_CLUSTERS,
    Math.ceil(pageGroups.length / maxPagesPerCluster)
  );

  // Step 1: Initial page-level partitioning following the default matrix
  let rawClusters: GradingClusterBlock[][] = [];
  if (pageGroups.length === 1) {
    rawClusters = [pageGroups[0].blocks];
  } else if (pageGroups.length === 2) {
    rawClusters = [pageGroups[0].blocks, pageGroups[1].blocks];
  } else if (pageGroups.length === 3) {
    const totalDensity = pageGroups.reduce((sum, p) => sum + p.densityScore, 0);
    const p1Ratio = totalDensity > 0 ? pageGroups[0].densityScore / totalDensity : 0;
    // Default 3-page split: Pages 1–2 vs Page 3; rebalance to Page 1 vs Pages 2–3 only if Page 1 is >= 55% of load
    if (p1Ratio >= 0.55) {
      rawClusters = [
        pageGroups[0].blocks,
        [...pageGroups[1].blocks, ...pageGroups[2].blocks],
      ];
    } else {
      rawClusters = [
        [...pageGroups[0].blocks, ...pageGroups[1].blocks],
        pageGroups[2].blocks,
      ];
    }
  } else {
    // 4 pages -> [1–2], [3–4]; >4 pages -> consecutive chunks of at most maxPagesPerCluster (2) pages
    for (let i = 0; i < pageGroups.length; i += maxPagesPerCluster) {
      const slice = pageGroups.slice(i, i + maxPagesPerCluster);
      rawClusters.push(slice.flatMap((p) => p.blocks));
    }
  }

  // Step 2: Density-based subdivision along atomic `blockId` boundaries (never increasing page span!)
  const isClusterTooDense = (blocks: GradingClusterBlock[]): boolean => {
    const m = computeBlockMetrics(blocks);
    return (
      m.charCount > denseCharLimit ||
      blocks.length > denseBlockLimit ||
      m.formulaCount > denseFormulaLimit ||
      m.densityScore > denseScoreLimit
    );
  };

  let didSplit = true;
  while (didSplit && rawClusters.length < effectiveMaxClusters) {
    didSplit = false;
    // Pick the densest splittable cluster first so the heaviest work gets subdivided first
    let heaviestIdx = -1;
    let heaviestScore = -1;
    for (let idx = 0; idx < rawClusters.length; idx += 1) {
      const blocks = rawClusters[idx];
      if (!isClusterTooDense(blocks)) continue;
      const splitCandidate = splitBlocksByAtomicUnits(blocks);
      if (!splitCandidate) continue;
      const m = computeBlockMetrics(blocks);
      if (m.densityScore > heaviestScore) {
        heaviestScore = m.densityScore;
        heaviestIdx = idx;
      }
    }

    if (heaviestIdx >= 0) {
      const splitPair = splitBlocksByAtomicUnits(rawClusters[heaviestIdx]);
      if (splitPair) {
        rawClusters.splice(heaviestIdx, 1, splitPair[0], splitPair[1]);
        didSplit = true;
      }
    }
  }

  // Step 3: Assign API slots (1 or 2) alternating across waves while balancing cumulative workload
  const totalClusters = rawClusters.length;
  const slotLoads: Record<AdaptiveSlotNumber, number> = { 1: 0, 2: 0 };
  const preliminary = rawClusters.map((blocks, idx) => {
    const metrics = computeBlockMetrics(blocks);
    const pageNumbers = Array.from(new Set(blocks.map((b) => b.pageNumber))).sort((a, b) => a - b);
    return {
      idx,
      blocks,
      pageNumbers,
      blockIds: blocks.map((b) => b.blockId),
      metrics,
    };
  });

  const assignedSlots: AdaptiveSlotNumber[] = new Array(totalClusters).fill(1);
  if (totalClusters === 1) {
    assignedSlots[0] = 1;
  } else {
    for (let waveStart = 0; waveStart < totalClusters; waveStart += 2) {
      const first = preliminary[waveStart];
      const second = preliminary[waveStart + 1];
      if (!second) {
        // Odd leftover cluster goes to whichever API currently has lighter load
        const lighterSlot: AdaptiveSlotNumber = slotLoads[1] <= slotLoads[2] ? 1 : 2;
        assignedSlots[waveStart] = lighterSlot;
        slotLoads[lighterSlot] += first.metrics.densityScore;
        continue;
      }

      if (waveStart === 0) {
        // Wave 1: always API 1 first, API 2 second for deterministic default matrix
        assignedSlots[0] = 1;
        assignedSlots[1] = 2;
        slotLoads[1] += first.metrics.densityScore;
        slotLoads[2] += second.metrics.densityScore;
      } else {
        // Subsequent waves: pair heavier cluster with the lighter-loaded API while still running both APIs in parallel
        const firstIsHeavier = first.metrics.densityScore >= second.metrics.densityScore;
        const slot1IsLighter = slotLoads[1] <= slotLoads[2];
        if ((firstIsHeavier && slot1IsLighter) || (!firstIsHeavier && !slot1IsLighter)) {
          assignedSlots[waveStart] = 1;
          assignedSlots[waveStart + 1] = 2;
        } else {
          assignedSlots[waveStart] = 2;
          assignedSlots[waveStart + 1] = 1;
        }
        slotLoads[assignedSlots[waveStart]] += first.metrics.densityScore;
        slotLoads[assignedSlots[waveStart + 1]] += second.metrics.densityScore;
      }
    }
  }

  return preliminary.map((item, idx) => ({
    clusterId: `cluster_${idx + 1}`,
    index: idx,
    slot: assignedSlots[idx],
    pageNumbers: item.pageNumbers,
    blockIds: item.blockIds,
    blocks: item.blocks,
    charCount: item.metrics.charCount,
    wordCount: item.metrics.wordCount,
    formulaCount: item.metrics.formulaCount,
    densityScore: item.metrics.densityScore,
    label: formatPageRangeLabel(item.pageNumbers, idx, totalClusters),
  }));
}

/**
 * Format assigned cluster blocks for the grading prompt preserving blockId, page, and low-OCR tags.
 */
export function formatClusterBlocksForPrompt(
  blocks: GradingClusterBlock[],
  ocrConfirmed = false,
  lowConfidenceThreshold = 0.65
): string {
  const byPage = new Map<number, GradingClusterBlock[]>();
  for (const b of blocks) {
    const arr = byPage.get(b.pageNumber) || [];
    arr.push(b);
    byPage.set(b.pageNumber, arr);
  }
  const pageNums = Array.from(byPage.keys()).sort((a, b) => a - b);
  return pageNums
    .map((pageNumber) => {
      const items = byPage.get(pageNumber) || [];
      const lines = items
        .map((b) => {
          const showLowConf =
            !ocrConfirmed && typeof b.confidence === 'number' && b.confidence < lowConfidenceThreshold;
          const confTag = showLowConf ? ` | ocrConf=${b.confidence!.toFixed(2)}` : '';
          return `[blockId=${b.blockId} | page=${pageNumber}${confTag}] ${b.text}`;
        })
        .join('\n');
      return `--- TRANG ${pageNumber} ---\n${lines}`;
    })
    .join('\n\n');
}

/**
 * Build compact read-only document context for all blocks OUTSIDE the cluster's assigned blockIds.
 * Lets API 2 (and multi-cluster slots) read whole-document definitions/symbols/conditions without
 * blowing Groq's 8K-TPM budget or grading outside its assigned scope.
 */
export function buildCompactReadOnlyContext(
  pages: ClusterPageInput[],
  excludedBlockIds: string[],
  maxChars = 3000
): string {
  const excluded = new Set(excludedBlockIds);
  const sortedPages = [...pages].sort((a, b) => (a.pageNumber || 1) - (b.pageNumber || 1));

  const otherBlocks: GradingClusterBlock[] = [];
  for (const page of sortedPages) {
    const pageNumber = Number(page.pageNumber) || 1;
    for (const b of page.blocks || []) {
      const text = String(b.extractedText ?? b.text ?? '').normalize('NFC').trim();
      if (!text || excluded.has(b.blockId)) continue;
      otherBlocks.push({
        pageNumber,
        blockId: b.blockId,
        text,
        textType: b.textType,
      });
    }
  }

  if (otherBlocks.length === 0) return '';

  const formatWithCap = (perBlockCap: number): string => {
    const byPage = new Map<number, string[]>();
    for (const b of otherBlocks) {
      const clipped = b.text.length > perBlockCap ? `${b.text.slice(0, perBlockCap - 1)}…` : b.text;
      const arr = byPage.get(b.pageNumber) || [];
      arr.push(`[${b.blockId}] ${clipped}`);
      byPage.set(b.pageNumber, arr);
    }
    return Array.from(byPage.keys())
      .sort((a, b) => a - b)
      .map((p) => `--- TRANG ${p} (CHỈ ĐỌC NGỮ CẢNH) ---\n${(byPage.get(p) || []).join('\n')}`)
      .join('\n\n');
  };

  let rendered = formatWithCap(420);
  if (rendered.length <= maxChars) return rendered;

  const overhead = otherBlocks.length * 18 + sortedPages.length * 40;
  const available = Math.max(400, maxChars - overhead);
  const perBlockCap = Math.max(80, Math.floor(available / otherBlocks.length));
  rendered = formatWithCap(perBlockCap);
  return rendered.length > maxChars ? `${rendered.slice(0, maxChars - 1)}…` : rendered;
}

/**
 * Hard server-side scope fence: keeps ONLY claims belonging to this cluster's assigned blockIds/pages
 * so neither API 1 nor API 2 can ever grade out-of-scope read-only context blocks.
 */
export function filterClaimsToAssignedCluster<
  TClaim extends { blockId?: string; blockIds?: string[]; sourcePage?: number },
>(
  claims: TClaim[],
  assignedBlockIds: string[],
  assignedPageNumbers: number[]
): TClaim[] {
  if (!Array.isArray(claims) || claims.length === 0) return [];
  const allowedBlocks = new Set(assignedBlockIds);
  const allowedPages = new Set(assignedPageNumbers);

  const out: TClaim[] = [];
  for (const claim of claims) {
    if (!claim) continue;
    const rawBlockId = typeof claim.blockId === 'string' ? claim.blockId.trim() : '';
    const rawBlockIds = Array.isArray(claim.blockIds)
      ? claim.blockIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];

    if (rawBlockId || rawBlockIds.length > 0) {
      const validIds = rawBlockIds.filter((id) => allowedBlocks.has(id));
      const primaryValid = rawBlockId && allowedBlocks.has(rawBlockId);
      if (!primaryValid && validIds.length === 0) {
        // Claim explicitly points outside this cluster -> strictly drop!
        continue;
      }
      out.push({
        ...claim,
        blockId: primaryValid ? rawBlockId : validIds[0],
        ...(validIds.length > 0 ? { blockIds: validIds } : {}),
      });
      continue;
    }

    // Fallback when AI omitted blockId: allow only if sourcePage is inside assignedPageNumbers
    if (typeof claim.sourcePage === 'number' && allowedPages.has(claim.sourcePage)) {
      out.push(claim);
    }
  }

  return out;
}

export interface ClusterCoverageReport {
  gradableBlockCount: number;
  coveredBlockCount: number;
  coverageRatio: number;
  uncoveredBlocks: GradingClusterBlock[];
  missingPageNumbers: number[];
  needsCompensation: boolean;
}

/**
 * Server-side coverage check for a graded cluster:
 * Detects when an API returned empty claims, skipped an entire page inside its assigned cluster,
 * or missed >50% of gradable non-header blocks so the server can trigger targeted compensation grading.
 */
export function findUncoveredGradableBlocks(
  clusterBlocks: GradingClusterBlock[],
  clusterClaims: Array<{ blockId?: string; blockIds?: string[]; sourcePage?: number; sourceText?: string }>,
  isLeadInFn?: (text: string) => boolean
): ClusterCoverageReport {
  const gradableBlocks = clusterBlocks.filter((b) => {
    const clean = (b.text || '')
      .replace(/\[KHÔNG NHÌN RÕ\]/gi, '')
      .replace(/[\s\p{P}\p{S}]+/gu, '')
      .trim();
    if (clean.length < 15) return false;
    if (b.textType === 'heading') return false;
    if (isLeadInFn && isLeadInFn(b.text)) return false;
    if (isLeadInOrHeadingBlock(b) && b.text.length < 60) return false;
    return true;
  });

  if (gradableBlocks.length === 0) {
    return {
      gradableBlockCount: 0,
      coveredBlockCount: 0,
      coverageRatio: 1,
      uncoveredBlocks: [],
      missingPageNumbers: [],
      needsCompensation: false,
    };
  }

  const coveredBlockIds = new Set<string>();
  const claimsByPage = new Map<number, Array<{ normText: string; tokens: Set<string> }>>();

  for (const c of clusterClaims || []) {
    if (c.blockId) coveredBlockIds.add(c.blockId);
    if (Array.isArray(c.blockIds)) {
      for (const bid of c.blockIds) coveredBlockIds.add(bid);
    }
    const page = Number(c.sourcePage) || 0;
    if (page > 0) {
      const normText = normalizeMergeKey(c.sourceText);
      const tokens = new Set(normText.split(/\s+/).filter((t) => t.length >= 3));
      const arr = claimsByPage.get(page) || [];
      arr.push({ normText, tokens });
      claimsByPage.set(page, arr);
    }
  }

  const uncoveredBlocks: GradingClusterBlock[] = [];
  const gradablePages = new Set<number>();
  const coveredPages = new Set<number>();

  let prevPageNumber = -1;
  let prevBlockWasCovered = false;

  for (const b of gradableBlocks) {
    gradablePages.add(b.pageNumber);
    let isCovered = coveredBlockIds.has(b.blockId);

    // If AI properly grouped a formula/statement with its immediately following explanation ("Trong đó:", units, continuation),
    // treat the continuation block as covered by its parent claim so we don't trigger unnecessary compensation calls.
    if (
      !isCovered &&
      prevBlockWasCovered &&
      b.pageNumber === prevPageNumber &&
      isExplanationOrContinuationBlock(b)
    ) {
      isCovered = true;
    }

    if (!isCovered) {
      const pageClaims = claimsByPage.get(b.pageNumber) || [];
      const normBlock = normalizeMergeKey(b.text);
      const blockTokens = normBlock.split(/\s+/).filter((t) => t.length >= 3);
      for (const pc of pageClaims) {
        if (!pc.normText) continue;
        if (
          (pc.normText.length >= 16 && normBlock.includes(pc.normText.slice(0, 40))) ||
          (normBlock.length >= 16 && pc.normText.includes(normBlock.slice(0, 40)))
        ) {
          isCovered = true;
          break;
        }
        if (blockTokens.length > 0 && pc.tokens.size > 0) {
          let overlap = 0;
          for (const tok of blockTokens) {
            if (pc.tokens.has(tok)) overlap += 1;
          }
          if (overlap / Math.min(blockTokens.length, pc.tokens.size) >= 0.4) {
            isCovered = true;
            break;
          }
        }
      }
    }

    if (isCovered) {
      coveredPages.add(b.pageNumber);
    } else {
      uncoveredBlocks.push(b);
    }
    prevPageNumber = b.pageNumber;
    prevBlockWasCovered = isCovered;
  }

  const missingPageNumbers = Array.from(gradablePages)
    .filter((p) => !coveredPages.has(p))
    .sort((a, b) => a - b);
  const coveredBlockCount = gradableBlocks.length - uncoveredBlocks.length;
  const coverageRatio = coveredBlockCount / gradableBlocks.length;

  const needsCompensation =
    clusterClaims.length === 0 ||
    missingPageNumbers.length > 0 ||
    (gradableBlocks.length >= 4 && coverageRatio < 0.35);

  return {
    gradableBlockCount: gradableBlocks.length,
    coveredBlockCount,
    coverageRatio,
    uncoveredBlocks,
    missingPageNumbers,
    needsCompensation,
  };
}

const CLAIM_SEVERITY_RANK: Record<string, number> = {
  INCORRECT: 4,
  PARTIALLY_CORRECT: 3,
  MISSING: 2,
  OCR_UNCERTAIN: 2,
  AMBIGUOUS: 2,
  UNVERIFIED: 1,
  CORRECT: 1,
  OUT_OF_SCOPE: 0,
};

/**
 * Deterministically merge N cluster grading payloads (in document order):
 * - Preserves document order across clusters and deduplicates any accidental overlap.
 * - Merges coverageItems with strict precedence (COVERED > PARTIALLY_COVERED > MISSING > OUT_OF_SCOPE).
 * - Deduplicates strengths, weaknesses, and suggestions cleanly.
 */
export function mergeClusterGradings<
  TClaim extends ReconcilableRawClaim = ReconcilableRawClaim,
  TCov extends CoverageMergeCandidate = CoverageMergeCandidate,
  TStrength extends { title: string; detail: string; sourceExcerpt?: string; pageNumber?: number } = {
    title: string;
    detail: string;
    sourceExcerpt?: string;
    pageNumber?: number;
  },
  TWeakness extends { title: string; detail: string; pageNumber?: number } = {
    title: string;
    detail: string;
    pageNumber?: number;
  },
  TSuggestion extends { priority: number; title: string; description: string } = {
    priority: number;
    title: string;
    description: string;
  },
>(
  clusterPayloads: Array<{
    claims?: TClaim[];
    coverageItems?: TCov[];
    strengths?: TStrength[];
    weaknesses?: TWeakness[];
    suggestions?: TSuggestion[];
  }>
): {
  claims: TClaim[];
  coverageItems: TCov[];
  strengths: TStrength[];
  weaknesses: TWeakness[];
  suggestions: TSuggestion[];
} {
  const claimMap = new Map<string, TClaim>();
  const claimOrder: string[] = [];

  for (const payload of clusterPayloads || []) {
    for (const c of payload?.claims || []) {
      if (!c || !String(c.sourceText || '').trim()) continue;
      const loc = (c.blockId || `p${c.sourcePage || 1}`).trim().replace(/_part2$/, '');
      const key = `${loc}|${normalizeMergeKey(c.sourceText).slice(0, 140)}`;
      const existing = claimMap.get(key);
      if (!existing) {
        claimMap.set(key, { ...c });
        claimOrder.push(key);
        continue;
      }

      const existingRank = CLAIM_SEVERITY_RANK[existing.evaluationStatus] ?? 0;
      const incomingRank = CLAIM_SEVERITY_RANK[c.evaluationStatus] ?? 0;
      if (incomingRank > existingRank) {
        claimMap.set(key, { ...existing, ...c });
      } else {
        claimMap.set(key, {
          ...existing,
          blockId: existing.blockId || c.blockId,
          errorSpan: existing.errorSpan || c.errorSpan,
          shortFix: existing.shortFix || c.shortFix,
          matchedChunkId: existing.matchedChunkId || c.matchedChunkId,
          matchedExcerpt: existing.matchedExcerpt || c.matchedExcerpt,
          matchedPage: existing.matchedPage ?? c.matchedPage,
        });
      }
    }
  }

  let mergedCoverage: TCov[] = [];
  for (const payload of clusterPayloads || []) {
    mergedCoverage = mergeGradedHalves<TClaim, TCov>(
      {
        claims: [],
        coverageItems: mergedCoverage,
        strengths: [],
        weaknesses: [],
        suggestions: [],
      },
      {
        claims: [],
        coverageItems: payload?.coverageItems || [],
        strengths: [],
        weaknesses: [],
        suggestions: [],
      }
    ).coverageItems;
  }

  const dedupByTitle = <T extends { title: string }>(lists: Array<T[] | undefined>): T[] => {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const list of lists) {
      for (const item of list || []) {
        if (!item || !String(item.title || '').trim()) continue;
        const k = normalizeMergeKey(item.title);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(item);
      }
    }
    return out;
  };

  return {
    claims: claimOrder.map((k) => claimMap.get(k)!),
    coverageItems: mergedCoverage,
    strengths: dedupByTitle(clusterPayloads.map((p) => p?.strengths)).slice(0, 6),
    weaknesses: dedupByTitle(clusterPayloads.map((p) => p?.weaknesses)).slice(0, 10),
    suggestions: dedupByTitle(clusterPayloads.map((p) => p?.suggestions))
      .slice(0, 6)
      .map((s, idx) => ({ ...s, priority: idx + 1 })),
  };
}

