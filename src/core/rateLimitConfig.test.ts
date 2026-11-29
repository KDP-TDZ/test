import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RATE_LIMITS,
  parseRateLimitDrafts,
  rateLimitConfigToDrafts,
  sanitizeRateLimitConfig,
  validateAdminRateLimitPatch,
} from './rateLimitConfig.js';

describe('rateLimitConfig — validation, draft parsing, and corrupted-1 self-healing', () => {
  it('heals legacy corrupted 1/1/1 values loaded from Firestore back to safe defaults', () => {
    const healed = sanitizeRateLimitConfig(
      {
        requestsPerMinute: 1,
        requestsPerHour: 1,
        analysesPerDay: 1,
        cooldownSeconds: 2,
        maximumConcurrentJobs: 3,
        maximumPagesPerAnalysis: 25,
        maximumFileSizeMb: 20,
      },
      DEFAULT_RATE_LIMITS,
      { healCorruptedOnes: true }
    );

    assert.equal(healed.requestsPerMinute, DEFAULT_RATE_LIMITS.requestsPerMinute);
    assert.equal(healed.requestsPerHour, DEFAULT_RATE_LIMITS.requestsPerHour);
    assert.equal(healed.analysesPerDay, DEFAULT_RATE_LIMITS.analysesPerDay);
    assert.equal(healed.cooldownSeconds, 2);
  });

  it('preserves valid admin settings like 100/100/100 verbatim without modifying them', () => {
    const res = validateAdminRateLimitPatch(
      {
        requestsPerMinute: 100,
        requestsPerHour: 100,
        analysesPerDay: 100,
        cooldownSeconds: 0,
        maximumConcurrentJobs: 5,
        maximumPagesPerAnalysis: 25,
        maximumFileSizeMb: 20,
      },
      DEFAULT_RATE_LIMITS
    );

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.value.requestsPerMinute, 100);
      assert.equal(res.value.requestsPerHour, 100);
      assert.equal(res.value.analysesPerDay, 100);
      assert.equal(res.value.cooldownSeconds, 0);
      assert.equal(res.value.maximumConcurrentJobs, 5);
    }
  });

  it('rejects accidental 1 or empty values on admin save instead of silently saving 1', () => {
    const emptyDrafts = {
      ...rateLimitConfigToDrafts({
        ...DEFAULT_RATE_LIMITS,
        requestsPerMinute: 100,
        requestsPerHour: 100,
        analysesPerDay: 100,
      }),
      analysesPerDay: '',
    };
    const emptyRes = parseRateLimitDrafts(emptyDrafts, DEFAULT_RATE_LIMITS);
    assert.equal(emptyRes.ok, false);

    const lowRes = validateAdminRateLimitPatch(
      { requestsPerMinute: 1, requestsPerHour: 100, analysesPerDay: 100 },
      DEFAULT_RATE_LIMITS
    );
    assert.equal(lowRes.ok, false);

    const lowDaily = validateAdminRateLimitPatch(
      { requestsPerMinute: 100, requestsPerHour: 100, analysesPerDay: 1 },
      DEFAULT_RATE_LIMITS
    );
    assert.equal(lowDaily.ok, false);
  });

  it('ensures requestsPerHour is never lower than requestsPerMinute and ignores NaN/null fields', () => {
    const sanitized = sanitizeRateLimitConfig(
      {
        requestsPerMinute: 150,
        requestsPerHour: 80,
        analysesPerDay: Number.NaN,
        cooldownSeconds: null,
      },
      {
        ...DEFAULT_RATE_LIMITS,
        analysesPerDay: 100,
        cooldownSeconds: 3,
      }
    );

    assert.equal(sanitized.requestsPerMinute, 150);
    assert.equal(sanitized.requestsPerHour, 150);
    assert.equal(sanitized.analysesPerDay, 100);
    assert.equal(sanitized.cooldownSeconds, 3);
  });
});
