// Pure helpers for deriving coupon effective status and formatting redemption validity.
// Safe to import in both browser modules and Node unit tests (no DOM dependency).

const DAY_MS = 86_400_000;
export const MAX_COUPON_DURATION_DAYS = 3650;

export function formatDurationDays(days) {
  if (days === null || days === undefined || days === '') return 'Lifetime';
  const n = Number(days);
  if (!Number.isFinite(n) || n <= 0) return 'Lifetime';
  const whole = Math.floor(n);
  return `${whole} ${whole === 1 ? 'day' : 'days'}`;
}

export function formatCouponDurationLabel(days) {
  if (days === null || days === undefined || days === '') return 'Lifetime';
  const n = Number(days);
  if (!Number.isFinite(n) || n <= 0) return 'Lifetime';
  return `${formatDurationDays(n)} after redemption`;
}

export function parseCustomCouponDurationDays(selectedValue, customInput = '') {
  const mode = String(selectedValue ?? '').trim();
  if (mode === '') {
    return { ok: true, durationDays: null };
  }
  const raw = mode === 'custom' ? String(customInput ?? '').trim() : mode;
  if (!raw || !/^\d+$/.test(raw)) {
    return { ok: false, error: `Enter a whole number of days (1 to ${MAX_COUPON_DURATION_DAYS}).` };
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_COUPON_DURATION_DAYS) {
    return { ok: false, error: `Access duration must be between 1 and ${MAX_COUPON_DURATION_DAYS} days.` };
  }
  return { ok: true, durationDays: parsed };
}

export function formatCouponDate(isoValue) {
  if (!isoValue) return '—';
  const dt = new Date(isoValue);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
}

export function resolveRedemptionExpiryMs(redemption, durationDays) {
  if (redemption?.expires_at) {
    const parsed = Date.parse(redemption.expires_at);
    if (Number.isFinite(parsed)) return parsed;
  }
  const days = Number(durationDays);
  if (Number.isFinite(days) && days > 0 && redemption?.redeemed_at) {
    const redeemedMs = Date.parse(redemption.redeemed_at);
    if (Number.isFinite(redeemedMs)) {
      return redeemedMs + days * DAY_MS;
    }
  }
  return null;
}

export function formatRedemptionValidity(redemption, durationDays, now = Date.now()) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const expiryMs = resolveRedemptionExpiryMs(redemption, durationDays);
  if (expiryMs === null) {
    return {
      state: 'lifetime',
      label: 'Lifetime access',
      dateText: ''
    };
  }
  const dateText = formatCouponDate(new Date(expiryMs).toISOString());
  if (expiryMs > nowMs) {
    return {
      state: 'active',
      label: `Valid until ${dateText}`,
      dateText
    };
  }
  return {
    state: 'expired',
    label: `Ended on ${dateText}`,
    dateText
  };
}

export function deriveCouponStatus(coupon = {}, now = Date.now()) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const redemptions = Array.isArray(coupon?.redemptions) ? coupon.redemptions : [];
  const maxUses = Math.max(1, Number(coupon?.max_uses ?? 1) || 1);
  const usedCount = Math.max(Number(coupon?.used_count || 0), redemptions.length);
  const isFullyRedeemed = usedCount >= maxUses;

  const codeExpiresMs = coupon?.expires_at ? Date.parse(coupon.expires_at) : NaN;
  const codeExpired = Number.isFinite(codeExpiresMs) && codeExpiresMs <= nowMs;

  let hasRunningRedemption = false;
  if (redemptions.length > 0) {
    hasRunningRedemption = redemptions.some((r) => {
      const expMs = resolveRedemptionExpiryMs(r, coupon?.duration_days);
      return expMs === null || expMs > nowMs;
    });
  } else if (usedCount > 0) {
    const days = Number(coupon?.duration_days);
    hasRunningRedemption = coupon?.duration_days === null || coupon?.duration_days === undefined || coupon?.duration_days === '' || !Number.isFinite(days) || days <= 0;
  }

  let key = 'active';
  let label = 'Active';

  if (coupon?.active === false) {
    key = 'revoked';
    label = 'Revoked';
  } else if (isFullyRedeemed && hasRunningRedemption) {
    key = 'redeemed_active';
    label = 'Redeemed · Active';
  } else if (isFullyRedeemed && !hasRunningRedemption) {
    key = 'redeemed_expired';
    label = 'Used · Expired';
  } else if (!isFullyRedeemed && codeExpired) {
    key = 'expired';
    label = usedCount > 0 ? 'Expired' : 'Expired · Unused';
  }

  return {
    key,
    label,
    usedCount,
    maxUses,
    isFullyRedeemed,
    codeExpired,
    hasRunningRedemption
  };
}
