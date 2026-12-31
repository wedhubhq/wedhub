// Review Account / Profile, Manage Plan / Billing History, and Report an Issue modals.
// Mirrors Music's shared Supabase RPCs read-only (never exposes admin_note).
import { getMyPlanHistory, redeemReviewCoupon, submitReviewFeedback } from './api.js';
import { closeReviewModal, mountReviewModal, showToast } from './components.js';
import { escapeHtml } from './utils.js';

const PLAN_LABELS = {
  individual_free: 'Solo (Basic)',
  individual_paid: 'Solo (Pro)',
  studio_trial: 'Studio Pro',
  studio_paid: 'Studio Pro'
};

const PLAN_SUMMARIES = [
  {
    id: 'individual_free',
    name: 'Solo (Basic)',
    summary: 'Core review workflow for independent wedding filmmakers.'
  },
  {
    id: 'individual_paid',
    name: 'Solo (Pro)',
    summary: 'Expanded review deliverables, longer retention, and pro tools.'
  },
  {
    id: 'studio_paid',
    name: 'Studio Pro',
    summary: 'Full team seats, shared client/couple portals, and priority tools.'
  }
];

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
  if (c === 'beta' || c === 'coupon') return 'Coupon';
  return c ? c.charAt(0).toUpperCase() + c.slice(1) : 'Standard';
}

function formatPlanStatus(status = '', planId = '') {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'grace_period') return { label: 'Grace period', tone: 'warn' };
  if (s === 'expired') return { label: 'Expired', tone: 'danger' };
  if (s === 'cancelled') return { label: 'Cancelled', tone: 'danger' };
  if (planId === 'studio_trial') return { label: 'Trial active', tone: 'gold' };
  if (planId === 'individual_free') return { label: 'Free', tone: 'muted' };
  return { label: 'Active', tone: 'ok' };
}

function formatEventLabel(eventType = '') {
  const map = {
    payment: 'Payment',
    renewal: 'Renewal',
    upgrade: 'Upgrade',
    downgrade: 'Downgrade',
    coupon_redeemed: 'Coupon redeemed',
    coupon_revoked: 'Coupon revoked',
    trial_started: 'Trial started',
    manual_grant: 'Manual grant',
    refund: 'Refund'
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
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function openReviewAccountModal({ profile, session, initialTab = 'account', onProfileRefresh } = {}) {
  let tab = initialTab === 'billing' ? 'billing' : 'account';
  let historyState = { loading: false, loaded: false, error: '', snapshot: null, events: [] };
  let couponInput = '';
  let couponStatus = null; // { ok, text }
  let redeeming = false;

  const effPlan = profile?.workspace?.plan || profile?.plan || 'individual_free';
  const effStatusRaw = profile?.workspace?.plan_status || profile?.plan_status || 'active';
  const effCycle = profile?.workspace?.billing_cycle || profile?.billing_cycle || '';
  const effExpiresAt = profile?.workspace?.plan_expires_at || profile?.plan_expires_at || '';
  const effLastPlan = profile?.workspace?.last_plan_name || profile?.last_plan_name || '';
  const effLastEnded = profile?.workspace?.last_plan_ended_at || profile?.last_plan_ended_at || '';
  const effBetaCode = profile?.workspace?.beta_code_used || profile?.beta_code_used || '';
  const isCuratorOrAdmin = profile?.role === 'wedhub_admin' || profile?.role === 'curator';

  const loadHistory = async (force = false) => {
    if (historyState.loading || (historyState.loaded && !force)) return;
    historyState = { ...historyState, loading: true, error: '' };
    render();
    const res = await getMyPlanHistory();
    historyState = {
      loading: false,
      loaded: true,
      error: res.ok ? '' : res.error || 'Could not load plan history.',
      snapshot: res.snapshot || null,
      events: Array.isArray(res.events) ? res.events : []
    };
    render();
  };

  const render = () => {
    const planName = formatReviewPlanName(effPlan);
    const badge = formatPlanStatus(effStatusRaw, effPlan);
    const studioName = profile?.workspace?.name || profile?.agency || '—';

    const bodyHtml =
      tab === 'account'
        ? `
        <div class="review-account-grid">
          <div class="review-account-field">
            <span class="review-account-label">Name</span>
            <span class="review-account-val">${escapeHtml(profile?.name || '—')}</span>
          </div>
          <div class="review-account-field">
            <span class="review-account-label">Email</span>
            <span class="review-account-val">${escapeHtml(profile?.email || session?.user?.email || '—')}</span>
          </div>
          <div class="review-account-field">
            <span class="review-account-label">Role</span>
            <span class="review-account-val">${escapeHtml(formatReviewRoleLabel(profile?.role))}</span>
          </div>
          <div class="review-account-field">
            <span class="review-account-label">Workspace / Studio</span>
            <span class="review-account-val">${escapeHtml(studioName)}</span>
          </div>
          <div class="review-account-field">
            <span class="review-account-label">Current Plan</span>
            <span class="review-account-val">${escapeHtml(planName)}</span>
          </div>
          <div class="review-account-field">
            <span class="review-account-label">Phone</span>
            <span class="review-account-val">${escapeHtml(profile?.phone || '—')}</span>
          </div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
          <button type="button" class="review-btn" id="rev-acc-goto-billing">Manage Plan</button>
          <button type="button" class="review-btn review-btn--primary" id="rev-acc-close">Done</button>
        </div>`
        : `
        <div class="review-plan-summary">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
            <div>
              <div class="review-account-label">Current Plan</div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px;">
                <span style="font-size:18px;font-weight:700;color:#f5f5f5;">${escapeHtml(planName)}</span>
                <span class="review-plan-badge is-${badge.tone}">${escapeHtml(badge.label)}</span>
              </div>
            </div>
            <span class="mini-tag">${escapeHtml(formatBillingCycle(effCycle))}</span>
          </div>
          <div class="review-plan-meta-grid">
            <div>
              <div class="review-account-label">Expiry Date</div>
              <div class="review-account-val">${effPlan === 'individual_free' ? 'No expiry' : isCuratorOrAdmin ? 'Lifetime / Active' : escapeHtml(formatDate(effExpiresAt))}</div>
            </div>
            <div>
              <div class="review-account-label">Last Plan</div>
              <div class="review-account-val">${effLastPlan ? `${escapeHtml(effLastPlan)}${effLastEnded ? ` · ended ${escapeHtml(formatDate(effLastEnded))}` : ''}` : '—'}</div>
            </div>
            <div>
              <div class="review-account-label">Coupon Used</div>
              <div class="review-account-val">${effBetaCode ? escapeHtml(effBetaCode) : '—'}</div>
            </div>
          </div>
        </div>

        ${
          !isCuratorOrAdmin
            ? `
          <form id="rev-coupon-form" class="review-plan-card">
            <div style="font-weight:700;font-size:13.5px;color:#f0f0f0;margin-bottom:4px;">Coupon Code</div>
            <div style="font-size:12px;color:#9a9a9a;margin-bottom:10px;">Have a coupon code? Enter it below to unlock your Pro plan.</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <input class="field-input" id="rev-coupon-input" value="${escapeHtml(couponInput)}" placeholder="Enter coupon code" style="flex:1;min-width:170px;text-transform:uppercase;" autocomplete="off" required />
              <button type="submit" class="review-btn review-btn--primary" ${redeeming ? 'disabled' : ''}>${redeeming ? 'Applying...' : 'Apply Coupon'}</button>
            </div>
            ${
              couponStatus
                ? `<div style="margin-top:8px;font-size:12px;font-weight:600;color:${couponStatus.ok ? '#34d399' : '#f87171'};">${escapeHtml(couponStatus.text)}</div>`
                : ''
            }
          </form>`
            : ''
        }

        <div class="review-plan-tiers">
          ${PLAN_SUMMARIES.map((p) => {
            const isActive = effPlan === p.id || (p.id === 'studio_paid' && effPlan === 'studio_trial');
            return `
              <div class="review-plan-tier-row ${isActive ? 'is-active' : ''}">
                <div>
                  <div style="font-weight:700;font-size:13.5px;color:#f0f0f0;">${escapeHtml(p.name)}</div>
                  <div style="font-size:12px;color:#9a9a9a;margin-top:2px;">${escapeHtml(p.summary)}</div>
                </div>
                <span class="review-plan-tier-state ${isActive ? 'is-active' : ''}">${isActive ? 'Active' : 'Coming Soon'}</span>
              </div>`;
          }).join('')}
        </div>

        <div class="review-plan-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
            <div style="font-weight:700;font-size:13.5px;color:#f0f0f0;">Plan &amp; Payment History</div>
            <button type="button" class="review-text-action" id="rev-refresh-history">${historyState.loading ? 'Refreshing...' : 'Refresh'}</button>
          </div>
          ${
            historyState.loading && !historyState.loaded
              ? `<div style="font-size:12.5px;color:#9a9a9a;">Loading plan history...</div>`
              : historyState.error
                ? `<div style="font-size:12.5px;color:#f87171;">${escapeHtml(historyState.error)}</div>`
                : historyState.events.length === 0
                  ? `<div style="font-size:12.5px;color:#9a9a9a;">No plan or payment events recorded yet.</div>`
                  : `<div class="review-history-list">
                      ${historyState.events
                        .map(
                          (ev) => `
                        <div class="review-billing-row">
                          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            <strong style="color:#f0f0f0;font-size:12.5px;">${escapeHtml(formatEventLabel(ev.event_type))}</strong>
                            <span style="font-size:12px;color:#9a9a9a;">· ${escapeHtml(ev.plan_label || formatReviewPlanName(ev.plan))} · ${escapeHtml(formatBillingCycle(ev.billing_cycle))}</span>
                            ${ev.is_previous_account ? `<span class="review-prev-account-badge">Previous account</span>` : ''}
                          </div>
                          <div class="review-billing-meta">
                            <span>${escapeHtml(formatInr(ev.amount_inr))}</span>
                            ${ev.gateway_payment_id || ev.discount_code ? `<span class="review-billing-ref">${escapeHtml(ev.gateway_payment_id || ev.discount_code)}</span>` : ''}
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
      <div class="review-account-tabs" role="tablist">
        <button type="button" class="review-account-tab ${tab === 'account' ? 'is-active' : ''}" id="rev-tab-account" role="tab">Profile / Workspace</button>
        <button type="button" class="review-account-tab ${tab === 'billing' ? 'is-active' : ''}" id="rev-tab-billing" role="tab">Manage Plan</button>
      </div>
      ${bodyHtml}
    `,
      { wide: true }
    );

    document.getElementById('rev-tab-account')?.addEventListener('click', () => {
      tab = 'account';
      render();
    });
    document.getElementById('rev-tab-billing')?.addEventListener('click', () => {
      tab = 'billing';
      render();
      loadHistory(false);
    });
    document.getElementById('rev-acc-goto-billing')?.addEventListener('click', () => {
      tab = 'billing';
      render();
      loadHistory(false);
    });
    document.getElementById('rev-acc-close')?.addEventListener('click', closeReviewModal);
    document.getElementById('rev-refresh-history')?.addEventListener('click', () => loadHistory(true));

    document.getElementById('rev-coupon-input')?.addEventListener('input', (e) => {
      couponInput = e.target.value;
    });
    document.getElementById('rev-coupon-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = String(couponInput || '').trim().toUpperCase();
      if (!code || redeeming) return;
      redeeming = true;
      couponStatus = null;
      render();
      const res = await redeemReviewCoupon({ code, studioName: profile?.workspace?.name || profile?.agency || '' });
      redeeming = false;
      if (!res.ok) {
        couponStatus = { ok: false, text: res.error || 'Could not apply coupon.' };
        render();
        return;
      }
      couponStatus = { ok: true, text: 'Coupon applied! Plan updated.' };
      couponInput = '';
      showToast('Coupon applied.', 'success');
      await onProfileRefresh?.();
      loadHistory(true);
      render();
    });
  };

  render();
  if (tab === 'billing') loadHistory(false);
}

export function openReviewReportIssueModal({ session, profile = null } = {}) {
  let busy = false;
  let errMsg = '';
  const userId = session?.user?.id || '';

  const render = () => {
    mountReviewModal(`
      <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:#f0f0f0;">Report an Issue</h2>
      <p style="margin:0 0 14px;font-size:13px;color:#9a9a9a;">Tell us what went wrong and we'll look into it right away.</p>
      ${errMsg ? `<div style="padding:9px 11px;border-radius:8px;background:rgba(239,68,68,0.14);border:1px solid rgba(248,113,113,0.35);color:#fecaca;font-size:12.5px;margin-bottom:12px;">${escapeHtml(errMsg)}</div>` : ''}
      <form id="rev-issue-form">
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">What happened?</label>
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
      const planLabel = formatReviewPlanName(profile?.workspace?.plan || profile?.plan || 'individual_free');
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
