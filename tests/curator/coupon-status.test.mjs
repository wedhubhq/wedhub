import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveCouponStatus,
  formatCouponDate,
  formatRedemptionValidity,
  resolveRedemptionExpiryMs
} from '../../src/utils/couponStatus.js';

const NOW = Date.parse('2026-12-27T12:00:00Z');

test('deriveCouponStatus: active (unused, future expiry, and partially used)', () => {
  const unused = deriveCouponStatus({
    active: true,
    max_uses: 5,
    used_count: 0,
    duration_days: 30,
    expires_at: null,
    redemptions: []
  }, NOW);
  assert.equal(unused.key, 'active');
  assert.equal(unused.label, 'Active');
  assert.equal(unused.usedCount, 0);
  assert.equal(unused.maxUses, 5);

  const futureExpiry = deriveCouponStatus({
    active: true,
    max_uses: 1,
    used_count: 0,
    duration_days: 7,
    expires_at: '2027-01-10T00:00:00Z',
    redemptions: []
  }, NOW);
  assert.equal(futureExpiry.key, 'active');
  assert.equal(futureExpiry.codeExpired, false);

  const partial = deriveCouponStatus({
    active: true,
    max_uses: 5,
    used_count: 1,
    duration_days: 30,
    expires_at: null,
    redemptions: [{ redeemed_at: '2026-12-20T00:00:00Z', expires_at: '2027-01-19T00:00:00Z' }]
  }, NOW);
  assert.equal(partial.key, 'active');
  assert.equal(partial.usedCount, 1);
  assert.equal(partial.isFullyRedeemed, false);
});

test('deriveCouponStatus: redeemed_active (running window, lifetime, and mixed redemptions)', () => {
  const running = deriveCouponStatus({
    active: true,
    max_uses: 1,
    used_count: 1,
    duration_days: 7,
    redemptions: [{ redeemed_at: '2026-12-25T12:00:00Z', expires_at: '2027-01-01T12:00:00Z' }]
  }, NOW);
  assert.equal(running.key, 'redeemed_active');
  assert.equal(running.label, 'Redeemed · Active');
  assert.equal(running.hasRunningRedemption, true);

  const lifetime = deriveCouponStatus({
    active: true,
    max_uses: 1,
    used_count: 1,
    duration_days: null,
    redemptions: [{ redeemed_at: '2026-01-01T00:00:00Z', expires_at: null }]
  }, NOW);
  assert.equal(lifetime.key, 'redeemed_active');
  assert.equal(lifetime.hasRunningRedemption, true);

  const mixed = deriveCouponStatus({
    active: true,
    max_uses: 2,
    used_count: 2,
    duration_days: 7,
    redemptions: [
      { redeemed_at: '2026-12-01T00:00:00Z', expires_at: '2026-12-08T00:00:00Z' },
      { redeemed_at: '2026-12-24T00:00:00Z', expires_at: '2026-12-31T00:00:00Z' }
    ]
  }, NOW);
  assert.equal(mixed.key, 'redeemed_active');
});

test('deriveCouponStatus: redeemed_expired (7-day single-use past validity and fallback calc)', () => {
  const sevenDayUsed = deriveCouponStatus({
    active: true,
    max_uses: 1,
    used_count: 1,
    duration_days: 7,
    expires_at: null,
    redemptions: [{ redeemed_at: '2026-12-10T12:00:00Z', expires_at: '2026-12-17T12:00:00Z' }]
  }, NOW);
  assert.equal(sevenDayUsed.key, 'redeemed_expired');
  assert.equal(sevenDayUsed.label, 'Used · Expired');
  assert.equal(sevenDayUsed.usedCount, 1);
  assert.equal(sevenDayUsed.maxUses, 1);
  assert.equal(sevenDayUsed.hasRunningRedemption, false);

  const fallbackCalc = deriveCouponStatus({
    active: true,
    max_uses: 1,
    used_count: 1,
    duration_days: 7,
    redemptions: [{ redeemed_at: '2026-12-15T12:00:00Z', expires_at: null }]
  }, NOW);
  assert.equal(fallbackCalc.key, 'redeemed_expired');
  assert.equal(fallbackCalc.label, 'Used · Expired');
});

test('deriveCouponStatus: expired (unused past code expiry and partial past code expiry)', () => {
  const unusedExpired = deriveCouponStatus({
    active: true,
    max_uses: 1,
    used_count: 0,
    duration_days: 30,
    expires_at: '2026-12-20T00:00:00Z',
    redemptions: []
  }, NOW);
  assert.equal(unusedExpired.key, 'expired');
  assert.equal(unusedExpired.label, 'Expired · Unused');
  assert.equal(unusedExpired.codeExpired, true);

  const partialExpired = deriveCouponStatus({
    active: true,
    max_uses: 5,
    used_count: 2,
    duration_days: 30,
    expires_at: '2026-12-20T00:00:00Z',
    redemptions: []
  }, NOW);
  assert.equal(partialExpired.key, 'expired');
  assert.equal(partialExpired.label, 'Expired');
});

test('deriveCouponStatus: revoked overrides all states without losing usage count', () => {
  const revokedUnused = deriveCouponStatus({
    active: false,
    max_uses: 1,
    used_count: 0,
    redemptions: []
  }, NOW);
  assert.equal(revokedUnused.key, 'revoked');
  assert.equal(revokedUnused.label, 'Revoked');

  const revokedUsed = deriveCouponStatus({
    active: false,
    max_uses: 1,
    used_count: 1,
    duration_days: 7,
    redemptions: [{ redeemed_at: '2026-12-10T12:00:00Z', expires_at: '2026-12-17T12:00:00Z' }]
  }, NOW);
  assert.equal(revokedUsed.key, 'revoked');
  assert.equal(revokedUsed.label, 'Revoked');
  assert.equal(revokedUsed.usedCount, 1);
  assert.equal(revokedUsed.maxUses, 1);
});

test('formatRedemptionValidity, resolveRedemptionExpiryMs, and formatCouponDate', () => {
  assert.equal(formatCouponDate(''), '—');
  assert.equal(formatCouponDate('invalid'), '—');
  assert.equal(resolveRedemptionExpiryMs({ redeemed_at: '2026-12-01T00:00:00Z', expires_at: null }, null), null);

  const valid = formatRedemptionValidity(
    { redeemed_at: '2026-12-25T12:00:00Z', expires_at: '2027-01-01T12:00:00Z' },
    7,
    NOW
  );
  assert.equal(valid.state, 'active');
  assert.match(valid.label, /^Valid until Jan\s+1,\s+2027$/);

  const ended = formatRedemptionValidity(
    { redeemed_at: '2026-12-10T12:00:00Z', expires_at: '2026-12-17T12:00:00Z' },
    7,
    NOW
  );
  assert.equal(ended.state, 'expired');
  assert.match(ended.label, /^Ended on Dec\s+17,\s+2026$/);

  const lifetime = formatRedemptionValidity(
    { redeemed_at: '2026-12-10T12:00:00Z', expires_at: null },
    null,
    NOW
  );
  assert.equal(lifetime.state, 'lifetime');
  assert.equal(lifetime.label, 'Lifetime access');
});
