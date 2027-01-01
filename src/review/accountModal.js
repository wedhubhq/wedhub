// Review Account & Plan modal (pixel-matched to music.wedhubhq.com) and Report an Issue modal.
// Uses Review's independent api/review/account.js (review_customers, review_customer_events, review_coupons).
import { ANIMATED_CHARACTERS, renderUserAvatar } from '../utils/avatars.js';
import {
  deleteReviewAccount,
  fetchR2StorageUsage,
  fetchReviewAccountBilling,
  redeemReviewCouponCode,
  submitReviewFeedback,
  updateReviewAccountProfile
} from './api.js';
import { closeReviewModal, mountReviewModal, showToast } from './components.js';
import { emitStorageChanged } from './r2Upload.js';
import { escapeHtml, formatBytes, preserveScroll } from './utils.js';

const PLAN_LABELS = {
  individual_free: 'Solo (Basic)',
  freelancer_basic: 'Solo (Basic)',
  individual_paid: 'Solo (Pro)',
  freelancer_pro: 'Solo (Pro)',
  studio_trial: 'Studio Pro',
  studio_paid: 'Studio Pro',
  studio_pro: 'Studio Pro'
};

const REVIEW_PLAN_TIERS = [
  {
    id: 'freelancer_basic',
    name: 'Solo (Basic)',
    summary: 'Core wedding film review workflow with unlisted link playback, timecoded notes, and PIN-protected sharing.'
  },
  {
    id: 'freelancer_pro',
    name: 'Solo (Pro)',
    summary: 'Extended draft retention, voice note transcription, NLE marker sync (Resolve/Premiere/FCP), and priority tools.'
  },
  {
    id: 'studio_pro',
    name: 'Studio Pro',
    summary: 'Full studio team seats, shared Clients & Couples portals, unlimited review drafts, and client approval tracking.'
  }
];

function mapToReviewPlanKey(rawPlan = '') {
  const key = String(rawPlan || '').trim().toLowerCase();
  if (key === 'studio_pro' || key === 'studio_paid' || key === 'studio_trial') return 'studio_pro';
  if (key === 'freelancer_pro' || key === 'individual_paid' || key === 'individual_pro') return 'freelancer_pro';
  return 'freelancer_basic';
}

export function formatReviewPlanName(planId = '') {
  const key = String(planId || '').trim().toLowerCase();
  return PLAN_LABELS[key] || 'Solo (Basic)';
}

export function formatReviewRoleLabel(role = '') {
  const map = {
    wedhub_admin: 'WedHub Admin',
    curator: 'Curator',
    studio_admin: 'Studio Admin',
    studio_editor: 'Studio Editor',
    individual_editor: 'Solo Editor'
  };
  return map[role] || 'Member';
}

function formatBillingCycle(cycle = '') {
  const c = String(cycle || '').trim().toLowerCase();
  if (c === 'yearly' || c === 'annual') return 'Yearly';
  if (c === 'monthly') return 'Monthly';
  if (c === 'beta' || c === 'coupon') return 'Beta';
  if (c === 'free' || !c) return 'Free';
  return c.charAt(0).toUpperCase() + c.slice(1);
}

function formatEventLabel(eventType = '') {
  const map = {
    payment: 'Payment',
    plan_change: 'Plan change',
    beta_grant: 'Beta grant',
    coupon_redeemed: 'Coupon redeemed',
    note: 'Note',
    account_deleted: 'Account deleted'
  };
  const key = String(eventType || '').trim().toLowerCase();
  return map[key] || key.replace(/_/g, ' ') || 'Event';
}

function formatInr(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return '₹0';
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function formatDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function isReviewCustomerActive(cust) {
  if (!cust?.plan_key) return false;
  if (String(cust.status || 'active').trim().toLowerCase() !== 'active') return false;
  if (
    String(cust.billing_cycle || '').trim().toLowerCase() === 'beta' &&
    cust.beta_end_at &&
    new Date(cust.beta_end_at).getTime() <= Date.now()
  ) {
    return false;
  }
  return true;
}

export function openReviewAccountModal({
  profile,
  session,
  reviewCustomer = null,
  storageUsage = null,
  initialTab = 'account',
  onProfileRefresh,
  onSignedOut
} = {}) {
  let tab = initialTab === 'billing' ? 'billing' : 'account';
  let draftAvatar =
    profile?.avatar?.type === 'character' && profile?.avatar?.value
      ? { type: 'character', value: profile.avatar.value }
      : { type: 'character', value: ANIMATED_CHARACTERS[0].id };
  let draftName = String(profile?.name || '').trim();
  let draftPhone = String(profile?.phone || '').trim();
  const isTeamEditor = profile?.role === 'studio_editor';
  const initialAgency = String(profile?.workspace?.name || profile?.agency || '').trim();
  let draftAgency = initialAgency;
  let savingProfile = false;
  let profileErr = '';

  let deleteConfirmOpen = false;
  let deleteConfirmText = '';
  let deleteError = '';
  let deletingAccount = false;

  let billingState = {
    loading: false,
    loaded: false,
    error: '',
    customer: reviewCustomer || null,
    events: [],
    storage: storageUsage || null
  };
  let couponInput = '';
  let couponStatus = null; // { ok, text }
  let redeeming = false;

  const isAdminOrCurator = profile?.role === 'wedhub_admin' || profile?.role === 'curator';

  const getEffectivePlanKey = () => {
    if (isReviewCustomerActive(billingState.customer)) {
      const ck = mapToReviewPlanKey(billingState.customer.plan_key);
      if (ck !== 'freelancer_basic') return ck;
    }
    if (billingState.storage?.planKey) return mapToReviewPlanKey(billingState.storage.planKey);
    if (billingState.storage?.tier === 'pro') return 'studio_pro';
    if (isReviewCustomerActive(billingState.customer)) return mapToReviewPlanKey(billingState.customer.plan_key);
    return mapToReviewPlanKey(profile?.workspace?.plan || profile?.plan || 'individual_free');
  };

  const getEffectivePlanName = () => formatReviewPlanName(getEffectivePlanKey());

  const loadBilling = async (force = false) => {
    if (billingState.loading || (billingState.loaded && !force)) return;
    billingState = { ...billingState, loading: true, error: '' };
    preserveScroll(render);
    const [res, storageRes] = await Promise.all([
      fetchReviewAccountBilling(),
      fetchR2StorageUsage().catch(() => null)
    ]);
    billingState = {
      loading: false,
      loaded: true,
      error: res.ok ? '' : res.error || 'Could not load plan history.',
      customer: res.customer || null,
      events: Array.isArray(res.events) ? res.events : [],
      storage: storageRes?.ok ? storageRes : billingState.storage
    };
    if (document.getElementById('rev-tab-billing')) {
      preserveScroll(render);
    }
  };

  const syncAccountDraftsFromDom = () => {
    const n = document.getElementById('rev-acc-name')?.value;
    if (n !== undefined) draftName = n;
    const p = document.getElementById('rev-acc-phone')?.value;
    if (p !== undefined) draftPhone = p;
    const a = document.getElementById('rev-acc-agency')?.value;
    if (a !== undefined && !isTeamEditor) draftAgency = a;
  };

  const render = () => {
    const email = profile?.email || session?.user?.email || '-';
    const roleLabel = formatReviewRoleLabel(profile?.role);
    const effPlanKey = getEffectivePlanKey();
    const planName = getEffectivePlanName();
    const planTierObj = REVIEW_PLAN_TIERS.find((t) => t.id === effPlanKey) || REVIEW_PLAN_TIERS[0];

    const cust = billingState.customer || {};
    const effCycle = formatBillingCycle(cust.billing_cycle || profile?.workspace?.billing_cycle || profile?.billing_cycle || 'Free');
    const effBetaEnd = cust.beta_end_at || profile?.workspace?.plan_expires_at || profile?.plan_expires_at || '';
    const effLastPlan = cust.last_plan_label || profile?.workspace?.last_plan_name || profile?.last_plan_name || '';
    const effLastEnded = cust.last_plan_ended_at || profile?.workspace?.last_plan_ended_at || profile?.last_plan_ended_at || '';
    const effBetaCode = cust.coupon_code || profile?.workspace?.beta_code_used || profile?.beta_code_used || '';

    const expiryLabel =
      effPlanKey === 'freelancer_basic'
        ? 'No expiry'
        : isAdminOrCurator || !effBetaEnd
          ? 'Lifetime / Active'
          : formatDate(effBetaEnd);

    const bodyHtml =
      tab === 'account'
        ? `
        <div class="review-acc-avatar-section">
          <div class="review-acc-avatar-ring">
            ${renderUserAvatar({ name: draftName || email, avatar: draftAvatar }, 56)}
          </div>
          <div class="review-acc-avatar-chooser">
            <div class="review-acc-avatar-label">Choose Profile Icon</div>
            <div class="review-acc-char-row">
              ${ANIMATED_CHARACTERS.map(
                (ch) => `
                <button
                  type="button"
                  class="review-acc-char-btn ${draftAvatar.value === ch.id ? 'is-selected' : ''}"
                  data-rev-char-id="${escapeHtml(ch.id)}"
                  title="${escapeHtml(ch.label)}"
                  aria-label="${escapeHtml(ch.label)}"
                >
                  <span class="avatar-char-wrap" style="width:32px;height:32px;background:${ch.bg};">${ch.svg}</span>
                </button>`
              ).join('')}
            </div>
          </div>
        </div>

        ${profileErr ? `<div class="review-ss-error" style="margin-bottom:12px;">${escapeHtml(profileErr)}</div>` : ''}

        <form id="rev-account-form">
          <div class="review-acc-grid-2">
            <div class="review-ss-field">
              <label class="review-ss-label" for="rev-acc-name">NAME</label>
              <input class="review-input" id="rev-acc-name" type="text" maxlength="120" value="${escapeHtml(draftName)}" required />
            </div>
            <div class="review-ss-field">
              <label class="review-ss-label" for="rev-acc-phone">PHONE NUMBER</label>
              <input class="review-input" id="rev-acc-phone" type="text" maxlength="40" value="${escapeHtml(draftPhone)}" placeholder="+91 ..." />
            </div>
          </div>
          <div class="review-acc-grid-2" style="margin-top:12px;">
            <div class="review-ss-field">
              <label class="review-ss-label" for="rev-acc-email">EMAIL</label>
              <input class="review-input" id="rev-acc-email" type="email" value="${escapeHtml(email)}" disabled />
            </div>
            <div class="review-ss-field">
              <label class="review-ss-label" for="rev-acc-agency">STUDIO / BRAND</label>
              <input class="review-input" id="rev-acc-agency" type="text" maxlength="120" value="${escapeHtml(draftAgency)}" placeholder="Wedding Studio" ${isTeamEditor ? 'disabled readonly' : ''} />
              ${isTeamEditor ? `<div class="review-acc-helper">Managed by Studio Owner</div>` : ''}
            </div>
          </div>
          <div class="review-ss-field" style="margin-top:12px;">
            <label class="review-ss-label" for="rev-acc-plan">CURRENT PLAN</label>
            <input class="review-input" id="rev-acc-plan" type="text" value="${escapeHtml(planName)}" disabled />
          </div>

          <div class="review-acc-footer">
            <button type="button" class="review-acc-btn-dark is-danger" id="rev-delete-account-btn" ${savingProfile ? 'disabled' : ''}>Delete Account</button>
            <button type="submit" class="review-acc-btn-gold" id="rev-save-profile-btn" ${savingProfile ? 'disabled' : ''}>
              ${savingProfile ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>

        ${
          deleteConfirmOpen
            ? `
          <div class="review-acc-delete-panel">
            <div style="font-weight:700;font-size:13px;color:#fecaca;margin-bottom:4px;">Delete Account Permanently</div>
            <div style="font-size:12px;line-height:1.45;color:#fecaca;opacity:0.9;margin-bottom:10px;">
              This permanently removes your WedHub login, profile, and personal workspace access. Type <strong>DELETE</strong> to confirm.
            </div>
            ${deleteError ? `<div style="font-size:12px;font-weight:700;color:#fca5a5;margin-bottom:8px;">${escapeHtml(deleteError)}</div>` : ''}
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <input class="review-input" id="rev-del-acc-input" type="text" value="${escapeHtml(deleteConfirmText)}" placeholder="Type DELETE to confirm" style="flex:1;min-width:170px;" autocomplete="off" />
              <button type="button" class="review-btn review-btn--danger-solid" id="rev-del-acc-confirm" ${deletingAccount || deleteConfirmText.trim() !== 'DELETE' ? 'disabled' : ''}>
                ${deletingAccount ? 'Deleting...' : 'Confirm Delete'}
              </button>
              <button type="button" class="review-acc-btn-dark" id="rev-del-acc-cancel" ${deletingAccount ? 'disabled' : ''}>Cancel</button>
            </div>
          </div>`
            : ''
        }`
        : `
        <div class="review-acc-card">
          <div class="review-ss-label" style="margin-bottom:6px;">MANAGE PLAN</div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="font-size:18px;font-weight:700;color:var(--ink,#f5f5f5);">${escapeHtml(planName)}</span>
            <span class="review-acc-badge is-success">Active</span>
          </div>
          <p style="margin:6px 0 4px;font-size:12.5px;line-height:1.5;color:var(--ink-soft,#9a9a9a);">${escapeHtml(planTierObj.summary)}</p>
          <div style="font-size:12px;color:var(--ink-muted,#7c7c84);">${escapeHtml(effCycle)}</div>

          <div class="review-acc-meta-grid">
            <div>
              <div class="review-acc-meta-label">EXPIRY DATE</div>
              <div class="review-acc-meta-value">${escapeHtml(expiryLabel)}</div>
            </div>
            <div>
              <div class="review-acc-meta-label">LAST PLAN</div>
              <div class="review-acc-meta-value">${effLastPlan ? `${escapeHtml(effLastPlan)}${effLastEnded ? ` (${escapeHtml(formatDate(effLastEnded))})` : ''}` : '-'}</div>
            </div>
            <div>
              <div class="review-acc-meta-label">BETA CODE USED</div>
              <div class="review-acc-meta-value">${effBetaCode ? escapeHtml(effBetaCode) : '-'}</div>
            </div>
          </div>
          ${
            billingState.storage?.limitBytes
              ? (() => {
                  const s = billingState.storage;
                  const pct = Math.max(0, Math.min(100, (Number(s.usedBytes || 0) / Number(s.limitBytes)) * 100));
                  const ret = s.retentionDays ? ` · ${s.retentionDays}-day retention` : '';
                  return `
                    <div class="review-storage-meter" style="margin-top:14px;">
                      <div class="review-storage-meter-label">Storage: ${escapeHtml(formatBytes(s.usedBytes))} / ${escapeHtml(formatBytes(s.limitBytes))}${escapeHtml(ret)}</div>
                      <div class="review-storage-meter-track">
                        <div class="review-storage-meter-fill ${pct >= 85 ? 'is-near-limit' : ''}" style="width:${pct.toFixed(1)}%;"></div>
                      </div>
                    </div>`;
                })()
              : ''
          }
        </div>

        <form id="rev-coupon-form" class="review-acc-card">
          <div style="font-weight:700;font-size:13.5px;color:var(--ink,#f0f0f0);margin-bottom:4px;">Coupon Code</div>
          <div style="font-size:12px;color:var(--ink-soft,#9a9a9a);margin-bottom:10px;">Have a coupon code? Enter it below to unlock your Pro plan.</div>
          <div class="review-acc-coupon-row">
            <input class="review-input" id="rev-coupon-input" type="text" value="${escapeHtml(couponInput)}" placeholder="ENTER COUPON CODE" style="text-transform:uppercase;" autocomplete="off" required />
            <button type="submit" class="review-acc-btn-dark" id="rev-apply-coupon-btn" ${redeeming ? 'disabled' : ''}>${redeeming ? 'Applying...' : 'Apply Coupon'}</button>
          </div>
          ${
            couponStatus
              ? `<div style="margin-top:8px;font-size:12px;font-weight:600;color:${couponStatus.ok ? '#34d399' : '#f87171'};">${escapeHtml(couponStatus.text)}</div>`
              : ''
          }
        </form>

        <div class="review-acc-tiers">
          ${REVIEW_PLAN_TIERS.map((p) => {
            const isActive = effPlanKey === p.id;
            return `
              <div class="review-acc-tier ${isActive ? 'is-active' : ''}">
                <div style="min-width:0;">
                  <div style="font-weight:700;font-size:14px;color:var(--ink,#f0f0f0);">${escapeHtml(p.name)}</div>
                  <div style="font-size:12px;color:var(--ink-soft,#9a9a9a);margin-top:2px;">${escapeHtml(p.summary)}</div>
                </div>
                <span class="review-acc-tier-badge">${isActive ? 'Active' : 'Coming Soon'}</span>
              </div>`;
          }).join('')}
        </div>

        <div class="review-acc-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
            <div style="font-weight:700;font-size:13.5px;color:var(--ink,#f0f0f0);">Plan &amp; Payment History</div>
            <button type="button" class="review-acc-btn-dark" id="rev-refresh-history" ${billingState.loading ? 'disabled' : ''}>${billingState.loading ? 'Refreshing...' : 'Refresh'}</button>
          </div>
          ${
            billingState.loading && !billingState.loaded
              ? `<div style="font-size:12.5px;color:var(--ink-soft,#9a9a9a);">Loading plan history...</div>`
              : billingState.error
                ? `<div style="font-size:12.5px;color:#f87171;">${escapeHtml(billingState.error)}</div>`
                : billingState.events.length === 0
                  ? `<div style="font-size:12.5px;color:var(--ink-soft,#9a9a9a);">No plan or payment events recorded yet.</div>`
                  : `<div class="review-ss-event-list">
                      ${billingState.events
                        .map(
                          (ev) => `
                        <div class="review-ss-event-row">
                          <div class="review-ss-event-main">
                            <div class="review-ss-event-title">
                              <span>${escapeHtml(ev.title || formatEventLabel(ev.event_type))}</span>
                              <span class="review-ss-event-type">${escapeHtml(formatEventLabel(ev.event_type))}</span>
                            </div>
                            ${ev.note ? `<div class="review-ss-event-note">${escapeHtml(ev.note)}</div>` : ''}
                          </div>
                          <div class="review-ss-event-meta">
                            ${Number(ev.amount_inr) ? `<strong style="color:var(--ink,#ededed);">${escapeHtml(formatInr(ev.amount_inr))}</strong>` : ''}
                            ${ev.plan_label ? `<span>${escapeHtml(ev.plan_label)}</span>` : ''}
                            <span>${escapeHtml(formatDate(ev.created_at))}</span>
                          </div>
                        </div>`
                        )
                        .join('')}
                    </div>`
          }
        </div>
        `;

    mountReviewModal(
      `
      <div class="review-acc-header">
        <h2 style="margin:0;font-size:20px;font-weight:700;color:var(--ink,#f5f5f5);">Account &amp; Plan</h2>
        <p style="margin:4px 0 0;font-size:12.5px;color:var(--ink-soft,#9a9a9a);">${escapeHtml(email)} · ${escapeHtml(roleLabel)} · ${escapeHtml(planName)}</p>
      </div>

      <div class="review-acc-tabs" role="tablist" aria-label="Account and Plan sections">
        <button type="button" class="review-acc-tab ${tab === 'account' ? 'is-active' : ''}" id="rev-tab-account" role="tab" aria-selected="${tab === 'account' ? 'true' : 'false'}">Account Details</button>
        <button type="button" class="review-acc-tab ${tab === 'billing' ? 'is-active' : ''}" id="rev-tab-billing" role="tab" aria-selected="${tab === 'billing' ? 'true' : 'false'}">Billing &amp; Plans</button>
      </div>

      ${bodyHtml}
    `,
      { wide: true }
    );

    document.getElementById('rev-tab-account')?.addEventListener('click', () => {
      if (tab === 'account') return;
      tab = 'account';
      render();
    });
    document.getElementById('rev-tab-billing')?.addEventListener('click', () => {
      if (tab === 'account') syncAccountDraftsFromDom();
      if (tab === 'billing') return;
      tab = 'billing';
      render();
      loadBilling(false);
    });

    // Account Details listeners
    document.querySelectorAll('[data-rev-char-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncAccountDraftsFromDom();
        draftAvatar = { type: 'character', value: btn.dataset.revCharId };
        preserveScroll(render);
      });
    });

    document.getElementById('rev-account-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncAccountDraftsFromDom();
      const cleanName = draftName.trim();
      if (!cleanName) {
        profileErr = 'Name is required.';
        render();
        return;
      }
      savingProfile = true;
      profileErr = '';
      render();
      const res = await updateReviewAccountProfile({
        name: cleanName,
        phone: draftPhone.trim(),
        avatar: draftAvatar,
        ...(isTeamEditor ? {} : { agency: draftAgency.trim() })
      });
      savingProfile = false;
      if (!res.ok) {
        profileErr = res.error || 'Could not save changes.';
        render();
        return;
      }
      if (profile) {
        profile.name = res.profile?.name ?? cleanName;
        profile.phone = res.profile?.phone ?? draftPhone.trim();
        profile.avatar = res.profile?.avatar ?? draftAvatar;
        if (!isTeamEditor && draftAgency.trim()) {
          profile.agency = draftAgency.trim();
          if (profile.workspace) profile.workspace.name = draftAgency.trim();
        }
      }
      showToast('Profile saved.', 'success');
      await onProfileRefresh?.();
      preserveScroll(render);
    });

    document.getElementById('rev-delete-account-btn')?.addEventListener('click', () => {
      syncAccountDraftsFromDom();
      deleteConfirmOpen = !deleteConfirmOpen;
      deleteError = '';
      deleteConfirmText = '';
      preserveScroll(render);
    });
    document.getElementById('rev-del-acc-cancel')?.addEventListener('click', () => {
      deleteConfirmOpen = false;
      deleteConfirmText = '';
      deleteError = '';
      preserveScroll(render);
    });
    document.getElementById('rev-del-acc-input')?.addEventListener('input', (e) => {
      deleteConfirmText = e.target.value;
      const confirmBtn = document.getElementById('rev-del-acc-confirm');
      if (confirmBtn) confirmBtn.disabled = deletingAccount || deleteConfirmText.trim() !== 'DELETE';
    });
    document.getElementById('rev-del-acc-confirm')?.addEventListener('click', async () => {
      if (deleteConfirmText.trim() !== 'DELETE' || deletingAccount) return;
      deletingAccount = true;
      deleteError = '';
      render();
      const res = await deleteReviewAccount(deleteConfirmText);
      deletingAccount = false;
      if (!res.ok) {
        deleteError = res.error || 'Could not delete account.';
        render();
        return;
      }
      closeReviewModal();
      showToast('Your WedHub account has been permanently deleted.', 'success');
      await onSignedOut?.();
    });

    // Billing & Plans listeners
    document.getElementById('rev-refresh-history')?.addEventListener('click', () => loadBilling(true));
    document.getElementById('rev-coupon-input')?.addEventListener('input', (e) => {
      couponInput = e.target.value;
    });
    document.getElementById('rev-coupon-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = String(couponInput || '').trim().toUpperCase();
      if (!code || redeeming) return;
      redeeming = true;
      couponStatus = null;
      preserveScroll(render);
      const res = await redeemReviewCouponCode(code);
      redeeming = false;
      if (!res.ok) {
        couponStatus = { ok: false, text: res.error || 'Could not apply coupon.' };
        preserveScroll(render);
        return;
      }
      couponStatus = { ok: true, text: `Coupon ${code} applied! Plan unlocked.` };
      couponInput = '';
      if (res.customer) billingState.customer = res.customer;
      if (res.event) billingState.events = [res.event, ...billingState.events];
      if (res.quota) {
        billingState.storage = res.quota;
        emitStorageChanged(res.quota);
      }
      showToast('Coupon applied.', 'success');
      preserveScroll(render);
      await onProfileRefresh?.({ customer: res.customer || null, quota: res.quota || null });
    });
  };

  render();
  if (tab === 'billing') loadBilling(false);
}

export function openReviewReportIssueModal({ session, profile = null, planKey = '' } = {}) {
  let busy = false;
  let errMsg = '';
  const userId = session?.user?.id || '';

  const render = () => {
    mountReviewModal(`
      <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:var(--ink,#f0f0f0);">Report an Issue</h2>
      <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft,#9a9a9a);">Tell us what went wrong and we'll look into it right away.</p>
      ${errMsg ? `<div style="padding:9px 11px;border-radius:8px;background:rgba(239,68,68,0.14);border:1px solid rgba(248,113,113,0.35);color:#fecaca;font-size:12.5px;margin-bottom:12px;">${escapeHtml(errMsg)}</div>` : ''}
      <form id="rev-issue-form">
        <div class="field-group">
          <label class="field-label" style="color:var(--ink-soft,#b5b5b5);">What happened?</label>
          <textarea class="review-textarea review-textarea--wide" id="rev-issue-text" placeholder="Describe the issue or share feedback..." required></textarea>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="review-btn" id="rev-issue-cancel" ${busy ? 'disabled' : ''}>Cancel</button>
          <button type="submit" class="review-btn review-btn--primary" ${busy ? 'disabled' : ''}>${busy ? 'Sending...' : 'Send Report'}</button>
        </div>
      </form>
    `);

    document.getElementById('rev-issue-cancel')?.addEventListener('click', closeReviewModal);
    document.getElementById('rev-issue-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const message = String(document.getElementById('rev-issue-text')?.value || '').trim();
      if (!message || !userId) return;
      busy = true;
      errMsg = '';
      render();
      const userName = profile?.name || session?.user?.user_metadata?.name || '';
      const userEmail = profile?.email || session?.user?.email || '';
      const planLabel = formatReviewPlanName(planKey || profile?.workspace?.plan || profile?.plan || 'individual_free');
      const res = await submitReviewFeedback({
        userId,
        userName,
        userEmail,
        planLabel,
        pageRoute: window.location.pathname + window.location.search,
        message
      });
      busy = false;
      if (!res.ok) {
        errMsg = res.error || 'Could not send report.';
        render();
        return;
      }
      closeReviewModal();
      showToast('Report sent. Thank you!', 'success');
    });
  };

  render();
}
