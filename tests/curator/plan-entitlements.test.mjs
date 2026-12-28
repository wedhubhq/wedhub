import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COUPLE_PORTAL_GRACE_DAYS,
  evaluateSeatDowngrade,
  formatBillingCycle,
  formatBillingEventLabel,
  formatInr,
  formatPaymentMethodLabel,
  formatPlanLabel,
  formatPlanStatus,
  getCouplePortalGraceState,
  getEffectivePlan,
  getPlaylistEntitlements,
  getPlaylistTracksEntitlement,
  shouldShowBetaEndedModal
} from '../../src/utils/planEntitlements.js';

const NOW = new Date('2026-12-28T12:00:00Z').getTime();

test('planEntitlements display labels keep internal keys separate', () => {
  assert.equal(formatPlanLabel('individual_free'), 'Solo (Basic)');
  assert.equal(formatPlanLabel('individual_paid'), 'Solo (Pro)');
  assert.equal(formatPlanLabel('studio_trial'), 'Studio Pro');
  assert.equal(formatPlanLabel('studio_paid'), 'Studio Pro');
  assert.equal(formatBillingCycle('beta'), 'Beta');
  assert.equal(formatPlanStatus('grace_period').label, 'Grace Period');
  assert.equal(formatBillingEventLabel('code_redeemed'), 'Code Redeemed');
  assert.equal(formatPaymentMethodLabel('upi'), 'UPI');
  assert.equal(formatInr(1499), '₹1,499');
  assert.equal(formatInr(null), '—');
});

test('getPlaylistTracksEntitlement handles 0, 10, and 15 tracks on Free vs Pro', () => {
  const makeItems = (n) => Array.from({ length: n }, (_, i) => ({ id: `t-${i + 1}` }));

  // 0 tracks on Free
  const zeroFree = getPlaylistTracksEntitlement(makeItems(0), { plan: 'individual_free', playlistType: 'personal' });
  assert.equal(zeroFree.playableItems.length, 0);
  assert.equal(zeroFree.lockedCount, 0);
  assert.equal(zeroFree.canAddTrack, true);
  assert.equal(zeroFree.canRemoveTrack, true);

  // 10 tracks on Free (at cap)
  const tenFree = getPlaylistTracksEntitlement(makeItems(10), { plan: 'individual_free', playlistType: 'personal' });
  assert.equal(tenFree.playableItems.length, 10);
  assert.equal(tenFree.lockedCount, 0);
  assert.equal(tenFree.canAddTrack, false);
  assert.equal(tenFree.canRemoveTrack, true);

  // 15 tracks on Free (downgraded — first 10 playable, 5 blurred/locked, remove allowed)
  const fifteenFree = getPlaylistTracksEntitlement(makeItems(15), { plan: 'individual_free', playlistType: 'personal' });
  assert.equal(fifteenFree.playableItems.length, 10);
  assert.equal(fifteenFree.lockedItems.length, 5);
  assert.equal(fifteenFree.lockedCount, 5);
  assert.equal(fifteenFree.canAddTrack, false);
  assert.equal(fifteenFree.canRemoveTrack, true);
  assert.equal(fifteenFree.isOverCap, true);

  // 15 tracks on Solo (Pro)
  const fifteenPro = getPlaylistTracksEntitlement(makeItems(15), { plan: 'individual_paid', playlistType: 'personal' });
  assert.equal(fifteenPro.playableItems.length, 15);
  assert.equal(fifteenPro.lockedCount, 0);
  assert.equal(fifteenPro.canAddTrack, true);

  // Shared playlist preserved as locked on Solo (Basic)
  const sharedFree = getPlaylistTracksEntitlement(makeItems(4), { plan: 'individual_free', playlistType: 'shared' });
  assert.equal(sharedFree.playableItems.length, 0);
  assert.equal(sharedFree.lockedCount, 4);
  assert.equal(sharedFree.canAddTrack, false);
  assert.equal(sharedFree.canRemoveTrack, false);
});

test('getPlaylistEntitlements keeps first 2 personal playlists active on Free and preserves extras + Team playlists', () => {
  const playlists = [
    { id: 'p1', type: 'personal', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'p2', type: 'personal', createdAt: '2026-01-02T00:00:00Z' },
    { id: 'p3', type: 'personal', createdAt: '2026-01-03T00:00:00Z' },
    { id: 's1', type: 'shared', createdAt: '2026-01-04T00:00:00Z' }
  ];

  const freeEnt = getPlaylistEntitlements(playlists, { plan: 'individual_free', maxPersonalPlaylists: 2 });
  assert.equal(freeEnt.activePersonalCount, 2);
  assert.equal(freeEnt.lockedPersonalCount, 1);
  assert.equal(freeEnt.canCreatePersonal, false);
  assert.equal(freeEnt.canCreateShared, false);
  assert.equal(freeEnt.personalWithState[0].locked, false);
  assert.equal(freeEnt.personalWithState[1].locked, false);
  assert.equal(freeEnt.personalWithState[2].locked, true);
  assert.equal(freeEnt.sharedWithState[0].locked, true);

  const studioEnt = getPlaylistEntitlements(playlists, { plan: 'studio_paid', maxPersonalPlaylists: 2 });
  assert.equal(studioEnt.lockedPersonalCount, 0);
  assert.equal(studioEnt.canCreatePersonal, true);
  assert.equal(studioEnt.canCreateShared, true);
  assert.equal(studioEnt.sharedWithState[0].locked, false);
});

test('evaluateSeatDowngrade keeps workspace for owner and reverts invited editors to Solo (Basic)', () => {
  const members = [
    { userId: 'u-owner', email: 'owner@studio.in', role: 'studio_admin' },
    { userId: 'u-ed1', email: 'ed1@studio.in', role: 'studio_editor' },
    { userId: 'u-ed2', email: 'ed2@studio.in', role: 'studio_editor' }
  ];

  const downgraded = evaluateSeatDowngrade({
    workspacePlan: 'individual_free',
    members,
    ownerId: 'u-owner',
    ownerEmail: 'owner@studio.in'
  });

  assert.equal(downgraded[0].action, 'keep_workspace');
  assert.equal(downgraded[0].losesStudioAccess, false);
  assert.equal(downgraded[0].preserveLogin, true);

  assert.equal(downgraded[1].action, 'revert_to_solo_basic');
  assert.equal(downgraded[1].nextPlan, 'individual_free');
  assert.equal(downgraded[1].nextRole, 'individual_editor');
  assert.equal(downgraded[1].preserveLogin, true);
  assert.equal(downgraded[1].losesStudioAccess, true);

  assert.equal(downgraded[2].action, 'revert_to_solo_basic');
  assert.equal(downgraded[2].losesStudioAccess, true);

  const active = evaluateSeatDowngrade({
    workspacePlan: 'studio_paid',
    members,
    ownerId: 'u-owner',
    ownerEmail: 'owner@studio.in'
  });
  assert.ok(active.every((m) => m.action === 'keep_studio_access' && !m.losesStudioAccess));
});

test('getCouplePortalGraceState enforces 30-day read-only grace period and post-grace freeze', () => {
  // Active Studio Pro
  const active = getCouplePortalGraceState({ plan: 'studio_paid', hasExistingPortals: true }, NOW);
  assert.equal(active.mode, 'active');
  assert.equal(active.canCreate, true);
  assert.equal(active.canEdit, true);
  assert.equal(active.coupleReadOnly, false);
  assert.equal(active.showEditorGraceBanner, false);

  // Within 30-day grace window (ended 10 days ago => 20 days left)
  const ended10dAgo = new Date(NOW - 10 * 86400000).toISOString();
  const inGrace = getCouplePortalGraceState(
    {
      plan: 'individual_free',
      lastPlanName: 'Studio Pro',
      lastPlanEndedAt: ended10dAgo,
      hasExistingPortals: true
    },
    NOW
  );
  assert.equal(inGrace.mode, 'grace_period');
  assert.equal(inGrace.canCreate, false);
  assert.equal(inGrace.canEdit, false);
  assert.equal(inGrace.coupleReadOnly, true);
  assert.equal(inGrace.showEditorGraceBanner, true);
  assert.equal(inGrace.graceDaysLeft, COUPLE_PORTAL_GRACE_DAYS - 10);

  // Past 30-day grace window (ended 35 days ago)
  const ended35dAgo = new Date(NOW - 35 * 86400000).toISOString();
  const frozen = getCouplePortalGraceState(
    {
      plan: 'individual_free',
      lastPlanName: 'Studio Pro',
      lastPlanEndedAt: ended35dAgo,
      hasExistingPortals: true
    },
    NOW
  );
  assert.equal(frozen.mode, 'frozen');
  assert.equal(frozen.canCreate, false);
  assert.equal(frozen.canEdit, false);
  assert.equal(frozen.coupleReadOnly, true);
  assert.equal(frozen.showEditorGraceBanner, true);
  assert.equal(frozen.graceDaysLeft, 0);

  // Never had Studio / no portals
  const locked = getCouplePortalGraceState({ plan: 'individual_free', hasExistingPortals: false }, NOW);
  assert.equal(locked.mode, 'locked');
  assert.equal(locked.showEditorGraceBanner, false);
});

test('shouldShowBetaEndedModal shows once after beta ends on Free plan', () => {
  const past = new Date(NOW - 86400000).toISOString();
  const future = new Date(NOW + 86400000).toISOString();

  assert.equal(
    shouldShowBetaEndedModal({ role: 'individual_editor', plan: 'individual_free', betaEndedAt: past }, NOW),
    true
  );
  assert.equal(
    shouldShowBetaEndedModal(
      { role: 'individual_editor', plan: 'individual_free', betaEndedAt: past, betaEndedModalDismissedAt: past },
      NOW
    ),
    false
  );
  assert.equal(
    shouldShowBetaEndedModal({ role: 'individual_editor', plan: 'individual_paid', betaEndedAt: past }, NOW),
    false
  );
  assert.equal(
    shouldShowBetaEndedModal({ role: 'individual_editor', plan: 'individual_free', betaEndedAt: future }, NOW),
    false
  );
  assert.equal(
    shouldShowBetaEndedModal({ role: 'wedhub_admin', plan: 'individual_free', betaEndedAt: past }, NOW),
    false
  );
  assert.equal(getEffectivePlan({ plan: 'studio_paid', planExpiresAt: past }, NOW), 'individual_free');
});
