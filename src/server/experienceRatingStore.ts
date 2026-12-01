import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Response } from 'express';
import {
  buildExperienceRatingRecord,
  isValidExperienceRatingId,
  isValidGuestRatingId,
  validateExperienceRatingInput,
  type ExperienceRatingInput,
  type ExperienceRatingRecord,
} from '../core/experienceRatings.js';

const MAX_STORED_RATINGS = 500;
const MAX_SSE_CLIENTS = 200;
const SSE_SERVERLESS_MAX_LIFE_MS = 230_000;
const RATING_RATE_LIMIT_WINDOW_MS = 15 * 60_000;
const RATING_RATE_LIMIT_MAX_GUEST = 3;
const RATING_RATE_LIMIT_MAX_AUTH = 10;
const MAX_RATE_LIMIT_KEYS = 2_000;

export interface ExperienceRatingFeatureConfig {
  enabled: boolean;
  updatedAt: string;
  updatedBy: string;
}

function resolveStoreFilePath(): string {
  if (process.env.VERCEL === '1') {
    return path.join(os.tmpdir(), 'studycheck-experience-ratings.json');
  }
  return path.resolve(process.cwd(), 'data', 'experience-ratings.json');
}

function resolveConfigFilePath(): string {
  if (process.env.VERCEL === '1') {
    return path.join(os.tmpdir(), 'studycheck-experience-rating-config.json');
  }
  return path.resolve(process.cwd(), 'data', 'experience-rating-config.json');
}

const storePath = resolveStoreFilePath();
const configPath = resolveConfigFilePath();
const ratingsMap = new Map<string, ExperienceRatingRecord>();
const sseClients = new Set<Response>();
const ratingRateLimitWindows = new Map<string, number[]>();
let loadedFromDisk = false;
let configLoadedFromDisk = false;
let featureConfig: ExperienceRatingFeatureConfig = {
  enabled: true,
  updatedAt: new Date().toISOString(),
  updatedBy: '',
};

function checkAndRecordRatingRateLimit(clientKey: string, maxRequests: number): boolean {
  const now = Date.now();
  const normalizedKey = (clientKey || 'unknown').slice(0, 128);
  const existing = (ratingRateLimitWindows.get(normalizedKey) || []).filter(
    (ts) => now - ts < RATING_RATE_LIMIT_WINDOW_MS
  );
  if (existing.length >= maxRequests) {
    ratingRateLimitWindows.set(normalizedKey, existing);
    return false;
  }
  existing.push(now);
  ratingRateLimitWindows.set(normalizedKey, existing);

  if (ratingRateLimitWindows.size > MAX_RATE_LIMIT_KEYS) {
    for (const [key, timestamps] of ratingRateLimitWindows.entries()) {
      const fresh = timestamps.filter((ts) => now - ts < RATING_RATE_LIMIT_WINDOW_MS);
      if (fresh.length === 0) {
        ratingRateLimitWindows.delete(key);
      }
      if (ratingRateLimitWindows.size <= MAX_RATE_LIMIT_KEYS) break;
    }
    while (ratingRateLimitWindows.size > MAX_RATE_LIMIT_KEYS) {
      const firstKey = ratingRateLimitWindows.keys().next().value;
      if (!firstKey) break;
      ratingRateLimitWindows.delete(firstKey);
    }
  }
  return true;
}

function ensureConfigLoaded(): void {
  if (configLoadedFromDisk) return;
  configLoadedFromDisk = true;
  try {
    if (!fs.existsSync(configPath)) return;
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ExperienceRatingFeatureConfig> | null;
    if (parsed && typeof parsed.enabled === 'boolean') {
      featureConfig = {
        enabled: parsed.enabled,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : '',
      };
    }
  } catch (err) {
    console.warn('Experience rating config load skipped:', err);
  }
}

function persistConfigToDisk(): void {
  try {
    const dir = path.dirname(configPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${configPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(featureConfig, null, 2), 'utf8');
    fs.renameSync(tmpPath, configPath);
  } catch (err) {
    console.warn('Experience rating config disk write skipped:', err);
  }
}

function ensureLoaded(): void {
  ensureConfigLoaded();
  if (loadedFromDisk) return;
  loadedFromDisk = true;
  try {
    if (!fs.existsSync(storePath)) return;
    const raw = fs.readFileSync(storePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as ExperienceRatingRecord).ratingId === 'string' &&
        isValidExperienceRatingId((item as ExperienceRatingRecord).ratingId) &&
        typeof (item as ExperienceRatingRecord).stars === 'number'
      ) {
        const rec = item as ExperienceRatingRecord;
        ratingsMap.set(rec.ratingId, rec);
      }
    }
  } catch (err) {
    console.warn('Experience rating store load skipped:', err);
  }
}

function persistToDisk(): void {
  try {
    const dir = path.dirname(storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const list = listStoredExperienceRatings();
    const tmpPath = `${storePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmpPath, storePath);
  } catch (err) {
    console.warn('Experience rating store disk write skipped:', err);
  }
}

export function getExperienceRatingConfig(): ExperienceRatingFeatureConfig {
  ensureConfigLoaded();
  return { ...featureConfig };
}

export function isExperienceRatingEnabled(): boolean {
  ensureConfigLoaded();
  return featureConfig.enabled;
}

export function broadcastExperienceRatingConfig(): void {
  if (sseClients.size === 0) return;
  const payload = JSON.stringify(getExperienceRatingConfig());
  const frame = `event: config\ndata: ${payload}\n\n`;
  for (const client of Array.from(sseClients)) {
    try {
      client.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
}

export function setExperienceRatingEnabled(
  enabled: boolean,
  updatedBy = ''
): ExperienceRatingFeatureConfig {
  ensureConfigLoaded();
  featureConfig = {
    enabled: Boolean(enabled),
    updatedAt: new Date().toISOString(),
    updatedBy: String(updatedBy || '').slice(0, 128),
  };
  persistConfigToDisk();
  broadcastExperienceRatingConfig();
  broadcastExperienceRatingsSnapshot();
  return { ...featureConfig };
}

export function listStoredExperienceRatings(): ExperienceRatingRecord[] {
  ensureLoaded();
  return Array.from(ratingsMap.values()).sort(
    (a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt)
  );
}

export function getStoredExperienceRating(ratingId: string): ExperienceRatingRecord | null {
  ensureLoaded();
  if (!isValidExperienceRatingId(ratingId)) return null;
  return ratingsMap.get(ratingId) ?? null;
}

export function broadcastExperienceRatingsSnapshot(): void {
  if (sseClients.size === 0) return;
  const payload = JSON.stringify({
    ratings: listStoredExperienceRatings(),
    enabled: isExperienceRatingEnabled(),
  });
  const frame = `event: ratings\ndata: ${payload}\n\n`;
  for (const client of Array.from(sseClients)) {
    try {
      client.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
}

export function attachExperienceRatingsSseClient(res: Response): (() => void) | null {
  ensureLoaded();
  // Purge any closed sockets before checking capacity
  for (const client of Array.from(sseClients)) {
    if (client.writableEnded || client.destroyed) {
      sseClients.delete(client);
    }
  }
  if (sseClients.size >= MAX_SSE_CLIENTS) {
    return null;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  sseClients.add(res);
  res.write('retry: 15000\n\n');
  const cfg = getExperienceRatingConfig();
  res.write(`event: config\ndata: ${JSON.stringify(cfg)}\n\n`);
  const initialPayload = JSON.stringify({
    ratings: listStoredExperienceRatings(),
    enabled: cfg.enabled,
  });
  res.write(`event: ratings\ndata: ${initialPayload}\n\n`);

  let cleanedUp = false;
  let serverlessRecycleTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeat: ReturnType<typeof setInterval>;

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(heartbeat);
    if (serverlessRecycleTimer) {
      clearTimeout(serverlessRecycleTimer);
      serverlessRecycleTimer = null;
    }
    sseClients.delete(res);
  };

  heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      cleanup();
      return;
    }
    try {
      res.write(': ping\n\n');
    } catch {
      cleanup();
    }
  }, 25_000);
  heartbeat.unref?.();

  // Gracefully close SSE streams before Vercel's 300s function timeout so visitors
  // cleanly reconnect instead of triggering runtime timeout errors.
  if (process.env.VERCEL === '1') {
    serverlessRecycleTimer = setTimeout(() => {
      cleanup();
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.end();
        } catch {
          // Ignore already-closed stream
        }
      }
    }, SSE_SERVERLESS_MAX_LIFE_MS);
    serverlessRecycleTimer.unref?.();
  }

  return cleanup;
}

export function saveStoredExperienceRating(params: {
  input: Partial<ExperienceRatingInput>;
  ratingId: string;
  authenticatedUid?: string;
  clientIp?: string;
}): { ok: true; record: ExperienceRatingRecord } | { ok: false; status: number; error: string } {
  ensureLoaded();
  if (!isExperienceRatingEnabled()) {
    return {
      ok: false,
      status: 403,
      error: 'Tính năng đánh giá trải nghiệm hiện đang được quản trị viên tạm tắt.',
    };
  }

  const isAuth = Boolean(params.authenticatedUid);
  const rateLimitKey = isAuth
    ? `uid:${params.authenticatedUid}`
    : `ip:${(params.clientIp || 'unknown').trim()}`;
  const allowedByRateLimit = checkAndRecordRatingRateLimit(
    rateLimitKey,
    isAuth ? RATING_RATE_LIMIT_MAX_AUTH : RATING_RATE_LIMIT_MAX_GUEST
  );
  if (!allowedByRateLimit) {
    return {
      ok: false,
      status: 429,
      error: 'Bạn gửi đánh giá quá nhanh. Vui lòng thử lại sau ít phút.',
    };
  }

  const validation = validateExperienceRatingInput(params.input);
  if (!validation.ok) {
    return { ok: false, status: 400, error: validation.error };
  }

  const resolvedId = isAuth ? params.authenticatedUid! : params.ratingId;

  if (isAuth) {
    if (!isValidExperienceRatingId(resolvedId)) {
      return { ok: false, status: 400, error: 'Mã tài khoản không hợp lệ.' };
    }
  } else {
    if (!isValidGuestRatingId(resolvedId)) {
      return { ok: false, status: 400, error: 'Mã phiên đánh giá khách không hợp lệ.' };
    }
    if (ratingsMap.has(resolvedId)) {
      return {
        ok: false,
        status: 409,
        error: 'Trình duyệt này đã gửi đánh giá trước đó.',
      };
    }
  }

  const existing = ratingsMap.get(resolvedId);
  const nowIso = new Date().toISOString();
  const record = buildExperienceRatingRecord({
    ratingId: resolvedId,
    ownerUid: isAuth ? params.authenticatedUid! : 'guest',
    isVerifiedAccount: isAuth,
    sanitized: validation.sanitized,
    createdAt: existing?.createdAt || nowIso,
    nowIso,
  });

  if (ratingsMap.size >= MAX_STORED_RATINGS && !ratingsMap.has(resolvedId)) {
    const sorted = listStoredExperienceRatings();
    // Protect verified user ratings from being evicted by unauthenticated guest spam
    const guestCandidates = sorted.filter((r) => !r.isVerifiedAccount);
    if (!isAuth && guestCandidates.length === 0) {
      return {
        ok: false,
        status: 429,
        error: 'Bộ nhớ đánh giá công khai đã đầy. Vui lòng đăng nhập tài khoản để gửi đánh giá.',
      };
    }
    const evictionTarget =
      guestCandidates.length > 0
        ? guestCandidates[guestCandidates.length - 1]
        : sorted[sorted.length - 1];
    if (evictionTarget) {
      ratingsMap.delete(evictionTarget.ratingId);
    }
  }

  ratingsMap.set(resolvedId, record);
  persistToDisk();
  broadcastExperienceRatingsSnapshot();
  return { ok: true, record };
}
