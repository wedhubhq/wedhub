export const COUPLE_PORTAL_GRACE_DAYS = 30;
export const FREE_PERSONAL_PLAYLIST_CAP = 2;
export const FREE_TRACKS_PER_PLAYLIST_CAP = 10;

const PLAN_LABELS = {
  individual_free: 'Solo (Basic)',
  individual_paid: 'Solo (Pro)',
  studio_trial: 'Studio Pro',
  studio_paid: 'Studio Pro'
};

const BILLING_CYCLE_LABELS = {
  free: 'Free',
  beta: 'Beta',
  monthly: 'Monthly',
  annual: 'Annual'
};

const EVENT_TYPE_LABELS = {
  beta_started: 'Beta Started',
  beta_ended: 'Beta Ended',
  code_redeemed: 'Code Redeemed',
  payment_succeeded: 'Payment Succeeded',
  payment_failed: 'Payment Failed',
  refund: 'Refund',
  manual_extension: 'Manual Extension',
  downgraded: 'Downgraded',
  upgraded: 'Upgraded'
};

const PAYMENT_METHOD_LABELS = {
  upi: 'UPI',
  card: 'Card',
  netbanking: 'Netbanking',
  manual_transfer: 'Manual Transfer',
  coupon: 'Coupon Code',
  beta: 'Beta Access',
  admin_grant: 'Admin Grant'
};

const STATUS_META = {
  active: { key: 'active', label: 'Active', tone: 'success' },
  grace_period: { key: 'grace_period', label: 'Grace Period', tone: 'warn' },
  expired: { key: 'expired', label: 'Expired', tone: 'muted' },
  cancelled: { key: 'cancelled', label: 'Cancelled', tone: 'danger' }
};

export function formatPlanLabel(planId) {
  if (!planId) return 'Solo (Basic)';
  return PLAN_LABELS[planId] || String(planId);
}

export function formatBillingCycle(cycle) {
  if (!cycle) return 'Free';
  return BILLING_CYCLE_LABELS[cycle] || String(cycle);
}

export function formatPlanStatus(status) {
  const key = String(status || 'active').toLowerCase();
  return STATUS_META[key] || { key: 'active', label: 'Active', tone: 'success' };
}

export function formatBillingEventLabel(eventType) {
  return EVENT_TYPE_LABELS[eventType] || String(eventType || 'Plan Update');
}

export function formatPaymentMethodLabel(method) {
  if (!method) return '—';
  return PAYMENT_METHOD_LABELS[method] || String(method);
}

export function formatInr(amount) {
  if (amount === null || amount === undefined || amount === '') return '—';
  const num = Number(amount);
  if (!Number.isFinite(num)) return '—';
  return `₹${num.toLocaleString('en-IN', {
    minimumFractionDigits: Number.isInteger(num) ? 0 : 2,
    maximumFractionDigits: 2
  })}`;
}

export function formatShortDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

function toTimestampMs(value) {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function getEffectivePlan({ plan = 'individual_free', planExpiresAt = null, role = '' } = {}, nowMs = Date.now()) {
  if (role === 'wedhub_admin' || role === 'wedhub_team') {
    return plan || 'studio_paid';
  }
  const rawPlan = plan || 'individual_free';
  if (['individual_paid', 'studio_paid', 'studio_trial'].includes(rawPlan)) {
    const expMs = toTimestampMs(planExpiresAt);
    if (expMs !== null && expMs <= nowMs) {
      return 'individual_free';
    }
  }
  return rawPlan;
}

/**
 * Non-destructive playlist entitlement check:
 * On Solo (Basic), the oldest `maxPersonalPlaylists` personal playlists remain active;
 * any extra personal playlists and all Team playlists remain visible as locked/blurred.
 */
export function getPlaylistEntitlements(
  playlists = [],
  {
    plan = 'individual_free',
    maxPersonalPlaylists = FREE_PERSONAL_PLAYLIST_CAP,
    isCurator = false
  } = {}
) {
  const list = Array.isArray(playlists) ? playlists : [];
  const sortAsc = (arr) =>
    arr.slice().sort((a, b) => String(a?.createdAt || '').localeCompare(String(b?.createdAt || '')));

  const personal = sortAsc(list.filter((p) => p?.type === 'personal'));
  const shared = sortAsc(list.filter((p) => p?.type === 'shared'));

  const isStudio = isCurator || plan === 'studio_paid' || plan === 'studio_trial';
  const isFree = !isCurator && plan === 'individual_free';
  const cap = isFree
    ? Number.isFinite(maxPersonalPlaylists) && maxPersonalPlaylists > 0
      ? maxPersonalPlaylists
      : FREE_PERSONAL_PLAYLIST_CAP
    : Infinity;

  const personalWithState = personal.map((pl, index) => ({
    playlist: pl,
    index,
    locked: isFree && index >= cap,
    lockReason:
      isFree && index >= cap
        ? `Solo (Basic) keeps your first ${cap} personal playlists active. Upgrade to Solo (Pro) to unlock.`
        : ''
  }));

  const sharedWithState = shared.map((pl, index) => ({
    playlist: pl,
    index,
    locked: !isStudio,
    lockReason: !isStudio
      ? 'Preserved · Upgrade to Studio Pro to unlock Team playlists.'
      : ''
  }));

  const lockedPersonalCount = personalWithState.filter((x) => x.locked).length;
  const activePersonalCount = personalWithState.length - lockedPersonalCount;

  return {
    personalWithState,
    sharedWithState,
    activePersonalCount,
    lockedPersonalCount,
    canCreatePersonal: !isFree || personal.length < cap,
    canCreateShared: isStudio
  };
}

/**
 * Non-destructive per-playlist track cap check:
 * On Solo (Basic) personal playlists, tracks 0..(cap-1) remain playable;
 * tracks cap+ stay visible as blurred/locked with an upgrade overlay.
 * Users can always remove tracks to drop back under the cap.
 */
export function getPlaylistTracksEntitlement(
  trackItems = [],
  {
    plan = 'individual_free',
    playlistType = 'personal',
    maxTracksPerPlaylist = FREE_TRACKS_PER_PLAYLIST_CAP,
    isCurator = false
  } = {}
) {
  const items = Array.isArray(trackItems) ? trackItems : [];
  const isFree = !isCurator && plan === 'individual_free';
  const isStudio = isCurator || plan === 'studio_paid' || plan === 'studio_trial';

  if (playlistType === 'shared' && !isStudio) {
    return {
      cap: 0,
      total: items.length,
      playableItems: [],
      lockedItems: items,
      lockedCount: items.length,
      canAddTrack: false,
      canRemoveTrack: false,
      isOverCap: items.length > 0
    };
  }

  const cap =
    isFree && playlistType === 'personal'
      ? Number.isFinite(maxTracksPerPlaylist) && maxTracksPerPlaylist > 0
        ? maxTracksPerPlaylist
        : FREE_TRACKS_PER_PLAYLIST_CAP
      : Infinity;

  if (!Number.isFinite(cap)) {
    return {
      cap: Infinity,
      total: items.length,
      playableItems: items,
      lockedItems: [],
      lockedCount: 0,
      canAddTrack: true,
      canRemoveTrack: true,
      isOverCap: false
    };
  }

  const playableItems = items.slice(0, cap);
  const lockedItems = items.slice(cap);

  return {
    cap,
    total: items.length,
    playableItems,
    lockedItems,
    lockedCount: lockedItems.length,
    canAddTrack: items.length < cap,
    canRemoveTrack: true,
    isOverCap: lockedItems.length > 0
  };
}

/**
 * Couple Music Portal 30-day grace-period evaluation after downgrading from Studio Pro.
 * Never breaks a live link mid-wedding; couples get read-only access while editors see a warning banner.
 */
export function getCouplePortalGraceState(
  {
    plan = 'individual_free',
    planExpiresAt = null,
    lastPlanName = null,
    lastPlanEndedAt = null,
    gracePeriodEndsAt = null,
    hasExistingPortals = false,
    isCurator = false
  } = {},
  nowMs = Date.now()
) {
  const effectivePlan = isCurator ? 'studio_paid' : getEffectivePlan({ plan, planExpiresAt }, nowMs);
  if (isCurator || effectivePlan === 'studio_paid' || effectivePlan === 'studio_trial') {
    return {
      mode: 'active',
      canCreate: true,
      canEdit: true,
      coupleReadOnly: false,
      showEditorGraceBanner: false,
      graceDaysLeft: 0,
      graceEndsAt: null
    };
  }

  const endedMs = toTimestampMs(lastPlanEndedAt);
  const explicitGraceMs = toTimestampMs(gracePeriodEndsAt);
  const hadStudio =
    String(lastPlanName || '').toLowerCase().includes('studio') ||
    explicitGraceMs !== null ||
    Boolean(hasExistingPortals);

  if (!hasExistingPortals && !hadStudio) {
    return {
      mode: 'locked',
      canCreate: false,
      canEdit: false,
      coupleReadOnly: true,
      showEditorGraceBanner: false,
      graceDaysLeft: 0,
      graceEndsAt: null
    };
  }

  if (!hasExistingPortals) {
    return {
      mode: 'locked',
      canCreate: false,
      canEdit: false,
      coupleReadOnly: true,
      showEditorGraceBanner: false,
      graceDaysLeft: 0,
      graceEndsAt: explicitGraceMs ? new Date(explicitGraceMs).toISOString() : null
    };
  }

  const computedGraceMs =
    explicitGraceMs !== null
      ? explicitGraceMs
      : endedMs !== null
      ? endedMs + COUPLE_PORTAL_GRACE_DAYS * 86400000
      : null;

  if (computedGraceMs !== null && computedGraceMs > nowMs) {
    const graceDaysLeft = Math.max(1, Math.ceil((computedGraceMs - nowMs) / 86400000));
    return {
      mode: 'grace_period',
      canCreate: false,
      canEdit: false,
      coupleReadOnly: true,
      showEditorGraceBanner: true,
      graceDaysLeft,
      graceEndsAt: new Date(computedGraceMs).toISOString()
    };
  }

  return {
    mode: 'frozen',
    canCreate: false,
    canEdit: false,
    coupleReadOnly: true,
    showEditorGraceBanner: true,
    graceDaysLeft: 0,
    graceEndsAt: computedGraceMs !== null ? new Date(computedGraceMs).toISOString() : null
  };
}

/**
 * Classifies workspace owner vs invited editors during Studio Pro -> Solo (Basic) downgrade.
 * Owner keeps the workspace (all preserved rows); invited editors keep their personal login
 * and revert to Solo (Basic), losing access to the Studio workspace until re-upgraded.
 */
export function evaluateSeatDowngrade({
  workspacePlan = 'individual_free',
  members = [],
  ownerId = null,
  ownerEmail = ''
} = {}) {
  const isStudioActive = workspacePlan === 'studio_paid' || workspacePlan === 'studio_trial';
  const normalizedOwnerEmail = String(ownerEmail || '').trim().toLowerCase();

  return (Array.isArray(members) ? members : []).map((m) => {
    const memberEmail = String(m?.email || '').trim().toLowerCase();
    const isOwner =
      Boolean(ownerId && m?.userId && m.userId === ownerId) ||
      Boolean(normalizedOwnerEmail && memberEmail && memberEmail === normalizedOwnerEmail);

    if (isStudioActive) {
      return {
        ...m,
        action: 'keep_studio_access',
        nextPlan: workspacePlan,
        nextRole: m?.role || (isOwner ? 'studio_admin' : 'studio_editor'),
        preserveLogin: true,
        losesStudioAccess: false
      };
    }

    if (isOwner) {
      return {
        ...m,
        action: 'keep_workspace',
        nextPlan: 'individual_free',
        nextRole: 'individual_editor',
        preserveLogin: true,
        losesStudioAccess: false
      };
    }

    return {
      ...m,
      action: 'revert_to_solo_basic',
      nextPlan: 'individual_free',
      nextRole: 'individual_editor',
      preserveLogin: true,
      losesStudioAccess: true
    };
  });
}

/**
 * Returns true when the one-time Beta-End pop-up should be shown after login.
 */
export function shouldShowBetaEndedModal(user = {}, nowMs = Date.now()) {
  if (!user || typeof user !== 'object') return false;
  if (user.role === 'wedhub_admin' || user.role === 'wedhub_team') return false;
  const effPlan = getEffectivePlan({
    plan: user.currentPlan || user.plan || 'individual_free',
    planExpiresAt: user.planExpiresAt,
    role: user.role
  }, nowMs);
  if (effPlan !== 'individual_free') return false;
  if (user.betaEndedModalDismissedAt) return false;
  const betaEndedMs = toTimestampMs(user.betaEndedAt);
  if (betaEndedMs === null || betaEndedMs > nowMs) return false;
  return true;
}
