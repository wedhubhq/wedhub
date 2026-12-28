import { resetOnboardingDraft } from '../pages/onboarding.js';
import { generateCryptoPin, store } from '../services/store.js';
import { clearPendingFreshLogin, getAppOrigin, markPendingFreshLogin, supabase } from '../services/supabaseClient.js';
import { checkAuthProviderForOtp } from '../services/supabaseSync.js';
import { ANIMATED_CHARACTERS, renderUserAvatar } from '../utils/avatars.js';
import { icons } from '../utils/icons.js';
import {
  formatBillingCycle,
  formatBillingEventLabel,
  formatInr,
  formatPaymentMethodLabel,
  formatPlanLabel,
  formatPlanStatus,
  formatShortDate
} from '../utils/planEntitlements.js';
import { validateSongRequestInput } from '../utils/songRequest.js';
import { escapeHtml } from './trackRow.js';

const modalRoot = () => document.getElementById('modal-root');
let activeModalEscHandler = null;
let activeModalAutoCloseTimer = null;

function clearModalLifecycle() {
  if (activeModalAutoCloseTimer) {
    window.clearTimeout(activeModalAutoCloseTimer);
    activeModalAutoCloseTimer = null;
  }
  if (activeModalEscHandler && typeof document !== 'undefined') {
    document.removeEventListener('keydown', activeModalEscHandler);
    activeModalEscHandler = null;
  }
}

export function closeModal() {
  clearModalLifecycle();
  const root = modalRoot();
  if (root) root.innerHTML = '';
  const landing = document.querySelector('.landing-page');
  if (landing) landing.classList.remove('is-blurred');
}

function mountModal(html, { blurLanding = false, dark = false, wide = false } = {}) {
  const root = modalRoot();
  if (!root) return;

  if (blurLanding) {
    const landing = document.querySelector('.landing-page');
    if (landing) landing.classList.add('is-blurred');
  }

  const existingBody = document.getElementById('modal-body');
  const existingCard = document.getElementById('modal-card');

  if (existingBody && existingCard) {
    existingCard.className = `modal-card modal-card--settled ${dark ? 'modal-card--dark' : 'modal-card--light'} ${wide ? 'modal-card--wide' : ''}`;
    existingBody.innerHTML = html;
    return;
  }

  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div id="modal-card" class="modal-card ${dark ? 'modal-card--dark' : 'modal-card--light'} ${wide ? 'modal-card--wide' : ''}" role="dialog" aria-modal="true">
        <button class="modal-close-btn" id="modal-close-x" aria-label="Close">✕</button>
        <div id="modal-body">${html}</div>
      </div>
    </div>
  `;
  document.getElementById('modal-close-x')?.addEventListener('click', closeModal);
  document.getElementById('modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });
  if (activeModalEscHandler && typeof document !== 'undefined') {
    document.removeEventListener('keydown', activeModalEscHandler);
  }
  if (typeof document !== 'undefined') {
    activeModalEscHandler = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    };
    document.addEventListener('keydown', activeModalEscHandler);
  }
}

export function openSignInModal({ initialEmail = '', inviteToken = '', initialError = '' } = {}) {
  let otpSent = false;
  let sending = false;
  let authError = initialError || '';
  let typedEmail = initialEmail || '';
  let showEmailOtp = Boolean(
    initialEmail ||
      (authError && !/google\s+sign-in|google_oauth|unavailable/i.test(authError))
  );
  if (inviteToken) {
    store.setPendingInviteToken(inviteToken);
  }

  const getRedirectUrl = () => {
    const origin = getAppOrigin();
    return inviteToken
      ? `${origin}/?invite=${encodeURIComponent(inviteToken)}`
      : origin;
  };

  const renderInner = () => {
    mountModal(
      `
      <div style="text-align:center;margin-bottom:18px;">
        <h2 style="margin:0;font-size:22px;font-weight:700;letter-spacing:-0.02em;">
          ${inviteToken ? 'Accept Studio Invite' : 'Sign in to WedHub'}
        </h2>
        <p style="margin:6px 0 0;font-size:13px;opacity:0.75;">
          ${
            inviteToken
              ? 'Sign in with your invited email to review and accept your studio invite.'
              : 'Continue with Google or enter your email for a one-time code.'
          }
        </p>
      </div>

      ${
        authError
          ? `
        <div style="padding:10px 12px;border-radius:10px;background:rgba(239,68,68,0.18);border:1px solid rgba(248,113,113,0.4);color:#fee2e2;font-size:12.5px;line-height:1.45;margin-bottom:14px;">
          ${escapeHtml(authError)}
        </div>`
          : ''
      }

      <button type="button" id="google-oauth-btn" class="btn-pill-dark" style="width:100%;display:flex;align-items:center;justify-content:center;gap:10px;background:#ffffff;color:#14161b;border-color:#ffffff;margin-bottom:14px;" ${sending ? 'disabled' : ''}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#4285F4" d="M23.52 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.46a5.52 5.52 0 0 1-2.4 3.62v3.01h3.88c2.27-2.09 3.58-5.17 3.58-8.84z"/>
          <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.88-3.01c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.96H1.28v3.11A12 12 0 0 0 12 24z"/>
          <path fill="#FBBC05" d="M5.28 14.27A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.27V6.62H1.28a12 12 0 0 0 0 10.76l4-3.11z"/>
          <path fill="#EA4335" d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.62l4 3.11c.95-2.85 3.6-4.96 6.72-4.96z"/>
        </svg>
        <span>Continue with Google</span>
      </button>

      <div style="display:flex;align-items:center;gap:10px;margin:4px 0 14px;opacity:0.45;font-size:11px;text-transform:uppercase;letter-spacing:0.08em;">
        <span style="flex:1;height:1px;background:rgba(255,255,255,0.35);"></span>
        <span>or</span>
        <span style="flex:1;height:1px;background:rgba(255,255,255,0.35);"></span>
      </div>

      ${
        showEmailOtp || otpSent
          ? `
      <form id="signin-form">
        <div class="field-group">
          <label class="field-label">Email Address</label>
          <div style="display:flex;gap:8px;">
            <input class="field-input" type="email" id="auth-email" value="${escapeHtml(typedEmail)}" placeholder="you@studio.com" required />
            ${
              otpSent
                ? `<button type="button" class="btn-pill-outline btn-sm" id="send-otp-btn" style="color:#fff;border-color:rgba(255,255,255,0.35);">Resend</button>`
                : ''
            }
          </div>
        </div>
        ${
          otpSent
            ? `
          <div class="field-group">
            <label class="field-label">One-Time Code</label>
            <input class="field-input" type="text" inputmode="numeric" id="auth-otp" maxlength="8" placeholder="Enter 6-digit code from email" autocomplete="one-time-code" required />
            <div style="font-size:11.5px;opacity:0.72;margin-top:6px;">
              Check your inbox (and spam folder) and enter the verification code.
            </div>
          </div>`
            : ''
        }
        <button type="submit" class="btn-pill-dark" id="auth-submit-btn" style="width:100%;margin-top:6px;background:rgba(255,255,255,0.14);color:#ffffff;border-color:rgba(255,255,255,0.35);" ${sending ? 'disabled' : ''}>
          ${sending ? 'Please wait...' : otpSent ? 'Verify & Continue' : 'Send Login Code'}
        </button>
      </form>`
          : `
      <button type="button" id="show-email-otp-btn" class="btn-pill-outline btn-sm" style="width:100%;height:40px;color:rgba(255,255,255,0.88);border-color:rgba(255,255,255,0.24);background:rgba(255,255,255,0.06);" ${sending ? 'disabled' : ''}>
        Sign in with Email OTP
      </button>`
      }
      `,
      { blurLanding: true, dark: true }
    );

    document.getElementById('show-email-otp-btn')?.addEventListener('click', () => {
      showEmailOtp = true;
      renderInner();
      document.getElementById('auth-email')?.focus();
    });

    document.getElementById('google-oauth-btn')?.addEventListener('click', () => {
      if (sending) return;
      sending = true;
      authError = '';
      renderInner();
      markPendingFreshLogin();
      const targetUrl = inviteToken
        ? `/api/auth/google?invite=${encodeURIComponent(inviteToken)}`
        : '/api/auth/google';
      window.location.assign(targetUrl);
    });

    const requestOtp = async (email) => {
      if (!email || sending) return;
      authError = '';
      sending = true;
      renderInner();
      const providerCheck = await checkAuthProviderForOtp(email);
      if (!providerCheck?.allowOtp) {
        sending = false;
        authError =
          providerCheck?.message ||
          'This email is registered with Google. Please continue with Google instead.';
        store.toast(authError);
        renderInner();
        return;
      }
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: {
          shouldCreateUser: true,
          emailRedirectTo: getRedirectUrl()
        }
      });
      sending = false;
      if (error) {
        authError = error.message || 'Could not send login email.';
        store.toast(authError);
        renderInner();
        return;
      }
      otpSent = true;
      store.toast(`Verification code sent to ${email}.`);
      renderInner();
    };

    document.getElementById('send-otp-btn')?.addEventListener('click', () => {
      typedEmail = document.getElementById('auth-email')?.value.trim() || typedEmail;
      requestOtp(typedEmail);
    });

    document.getElementById('signin-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      typedEmail = document.getElementById('auth-email')?.value.trim() || '';
      if (!otpSent) {
        await requestOtp(typedEmail);
        return;
      }
      const token = (document.getElementById('auth-otp')?.value || '').replace(/\s+/g, '');
      if (!token) return;
      sending = true;
      renderInner();
      markPendingFreshLogin();
      let { data, error } = await supabase.auth.verifyOtp({
        email: typedEmail,
        token,
        type: 'email'
      });
      if (error || !data?.session) {
        const retry = await supabase.auth.verifyOtp({
          email: typedEmail,
          token,
          type: 'signup'
        });
        if (!retry.error && retry.data?.session) {
          data = retry.data;
          error = null;
        }
      }
      if (error || !data?.session) {
        clearPendingFreshLogin();
        sending = false;
        store.toast(error?.message || 'Invalid or expired code.');
        renderInner();
        return;
      }
      resetOnboardingDraft();
      const hydrated = await store.hydrateFromSupabase(data.session, { isFreshLogin: true });
      sending = false;
      if (hydrated) {
        closeModal();
      } else {
        renderInner();
      }
    });
  };

  renderInner();
}

export function openAccountModal(initialTab = 'account', initialBetaCode = '') {
  const initialUser = store.state.user || {};
  let tab = initialTab;
  let draftAvatar =
    initialUser.avatar?.type === 'character' && initialUser.avatar?.value
      ? { ...initialUser.avatar }
      : { type: 'character', value: 'char-director' };
  let draftName = initialUser.name || '';
  let draftPhone = initialUser.phone || '';
  const initialEffectiveRole = store.getEffectiveRole();
  const rawInitialAgency = String(initialUser.agency || '').trim();
  let draftAgency =
    initialEffectiveRole === 'individual_editor' && (!rawInitialAgency || rawInitialAgency === 'Wedding Studio')
      ? 'Freelance Filmmaker'
      : rawInitialAgency;
  let deleteConfirmOpen = false;
  let deleteConfirmText = '';
  let deleteError = '';
  let deletingAccount = false;
  let betaCodeInput = String(initialBetaCode || '').trim().toUpperCase();
  let betaCodeStatus = null;
  let redeemingCode = false;
  let planHistoryState = { loaded: false, loading: false, error: '', snapshot: null, events: [] };

  const loadPlanHistory = async (force = false) => {
    if (!store.userId || planHistoryState.loading) return;
    if (planHistoryState.loaded && !force) return;
    planHistoryState = { ...planHistoryState, loading: true, error: '' };
    const res = await store.fetchMyPlanHistory();
    planHistoryState = {
      loaded: true,
      loading: false,
      error: res?.ok ? '' : res?.error || 'Could not load billing history.',
      snapshot: res?.snapshot || null,
      events: Array.isArray(res?.events) ? res.events : []
    };
    if (document.getElementById('acc-tab-billing')?.classList.contains('is-active')) {
      render();
    }
  };

  const render = () => {
    const { user } = store.state;
    const plan = store.getPlan();
    const plans = store.getAllPlans();
    const effectiveRole = store.getEffectiveRole();
    const snap = planHistoryState.snapshot || {};
    const effStatus = formatPlanStatus(snap.plan_status || user.planStatus || 'active');
    const effCycle = snap.billing_cycle || user.billingCycle || (store.isFreePlan() ? 'free' : 'beta');
    const effExpiresAt = snap.plan_expires_at || user.planExpiresAt || null;
    const effLastPlanName = snap.last_plan_name || user.lastPlanName || null;
    const effLastPlanEndedAt = snap.last_plan_ended_at || user.lastPlanEndedAt || null;
    const effBetaCode = snap.beta_code_used || user.betaCodeUsed || user.couponCodeUsed || '';

    if (tab === 'billing' && !planHistoryState.loaded && !planHistoryState.loading && store.userId) {
      loadPlanHistory(false);
    }

    mountModal(
      `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:18px;padding-right:32px;">
        <div>
          <h2 style="margin:0;font-size:20px;font-weight:700;">Account &amp; Plan</h2>
          <p style="margin:4px 0 0;font-size:12.5px;color:var(--ink-soft);">${escapeHtml(user.email)} · ${escapeHtml(store.getRoleLabel())} · ${escapeHtml(plan.name)}</p>
        </div>
      </div>

      <div class="segmented-tabs" style="margin-bottom:18px;">
        <button type="button" class="segmented-tab ${tab === 'account' ? 'is-active' : ''}" id="acc-tab-details">Account Details</button>
        <button type="button" class="segmented-tab ${tab === 'billing' ? 'is-active' : ''}" id="acc-tab-billing">Billing &amp; Plans</button>
      </div>

      ${
        tab === 'account'
          ? `
        <div style="display:flex;align-items:center;gap:14px;margin-bottom:14px;flex-wrap:wrap;">
          <div class="avatar-preview-ring">
            ${renderUserAvatar({ name: draftName || user.name, avatar: draftAvatar }, 56)}
          </div>
          <div style="flex:1;min-width:200px;">
            <div style="font-size:11.5px;font-weight:700;color:var(--ink-soft);margin-bottom:6px;">Choose Profile Icon</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${ANIMATED_CHARACTERS.map(
                (ch) => `
                <button type="button" class="char-mini-btn ${draftAvatar.type === 'character' && draftAvatar.value === ch.id ? 'is-selected' : ''}" data-char-id="${ch.id}" title="${escapeHtml(ch.label)}">
                  <span class="avatar-char-wrap" style="width:32px;height:32px;background:${ch.bg};">${ch.svg}</span>
                </button>
              `
              ).join('')}
            </div>
          </div>
        </div>

        <form id="account-form">
          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label">Name</label>
              <input class="field-input" id="acc-name" value="${escapeHtml(draftName)}" required />
            </div>
            <div class="field-group">
              <label class="field-label">Phone Number</label>
              <input class="field-input" id="acc-phone" value="${escapeHtml(draftPhone)}" />
            </div>
          </div>
          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label">Email</label>
              <input class="field-input" id="acc-email" value="${escapeHtml(user.email)}" disabled />
            </div>
            <div class="field-group">
              <label class="field-label">${effectiveRole === 'individual_editor' ? 'Brand / Freelance Name' : 'Studio / Brand'}</label>
              <input class="field-input" id="acc-agency" value="${escapeHtml(draftAgency)}" placeholder="${effectiveRole === 'individual_editor' ? 'Freelance Filmmaker' : 'Wedding Studio'}" ${effectiveRole === 'studio_editor' ? 'disabled readonly' : ''} />
              ${effectiveRole === 'studio_editor' ? '<div style="font-size:11px;color:var(--ink-soft);margin-top:4px;">Managed by Studio Owner</div>' : ''}
            </div>
          </div>
          <div class="field-group">
            <label class="field-label">Current Plan</label>
            <input class="field-input" value="${escapeHtml(plan.name)}" disabled />
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:8px;flex-wrap:wrap;">
            <button type="button" class="btn-pill-outline btn-sm" id="delete-account-btn" style="color:var(--danger);">Delete Account</button>
            <button type="submit" class="btn-pill-dark">Save Changes</button>
          </div>
        </form>
        ${
          deleteConfirmOpen
            ? `
          <div id="delete-account-panel" class="alert-banner alert-banner--danger" style="margin-top:14px;display:block;">
            <div style="font-weight:700;font-size:13px;margin-bottom:4px;">Delete Account Permanently</div>
            <div style="font-size:12px;line-height:1.45;margin-bottom:10px;">
              ${
                effectiveRole === 'studio_admin'
                  ? 'This permanently removes your login, profile, studio workspace, personal playlists, and favourites. Any remaining Studio Editors will be automatically detached back to Solo (Basic).'
                  : effectiveRole === 'studio_editor'
                  ? 'This permanently removes your login, profile, personal playlists, and favourites. Songs you added to Team Playlists and Studio Client logs remain intact for your Studio.'
                  : 'This permanently removes your login, profile, personal playlists, and favourites.'
              }
            </div>
            ${deleteError ? `<div style="font-size:12px;font-weight:700;margin-bottom:8px;">${escapeHtml(deleteError)}</div>` : ''}
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <input class="field-input" id="delete-account-confirm-input" value="${escapeHtml(deleteConfirmText)}" placeholder="Type DELETE to confirm" style="flex:1;min-width:170px;" autocomplete="off" />
              <button type="button" class="btn-pill-dark btn-sm" id="confirm-delete-account-btn" style="background:var(--danger);border-color:var(--danger);" ${deletingAccount || deleteConfirmText.trim() !== 'DELETE' ? 'disabled' : ''}>
                ${deletingAccount ? 'Deleting...' : 'Confirm Delete'}
              </button>
              <button type="button" class="btn-pill-outline btn-sm" id="cancel-delete-account-btn" ${deletingAccount ? 'disabled' : ''}>Cancel</button>
            </div>
          </div>`
            : ''
        }
        `
          : `
        <div class="card-surface manage-plan-summary" style="margin-bottom:14px;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
            <div>
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--ink-soft);">Manage Plan</div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px;">
                <span style="font-size:18px;font-weight:700;">${escapeHtml(plan.name)}</span>
                <span class="plan-status-badge is-${effStatus.tone}">${escapeHtml(effStatus.label)}</span>
              </div>
              <div style="font-size:12.5px;color:var(--ink-soft);margin-top:4px;">${escapeHtml(plan.summary)}</div>
            </div>
            <span class="mini-tag">${escapeHtml(formatBillingCycle(effCycle))}</span>
          </div>
          <div class="manage-plan-meta-grid">
            <div>
              <div class="manage-plan-meta-label">Expiry Date</div>
              <div class="manage-plan-meta-value">${!store.isFreePlan() && !store.isCurator() && effExpiresAt ? escapeHtml(formatShortDate(effExpiresAt)) : store.isFreePlan() ? 'No expiry' : 'Lifetime / Active'}</div>
            </div>
            <div>
              <div class="manage-plan-meta-label">Last Plan</div>
              <div class="manage-plan-meta-value">${effLastPlanName ? `${escapeHtml(effLastPlanName)}${effLastPlanEndedAt ? ` · ended ${escapeHtml(formatShortDate(effLastPlanEndedAt))}` : ''}` : '—'}</div>
            </div>
            <div>
              <div class="manage-plan-meta-label">Beta Code Used</div>
              <div class="manage-plan-meta-value">${effBetaCode ? escapeHtml(effBetaCode) : '—'}</div>
            </div>
          </div>
        </div>

        ${
          !store.isCurator()
            ? `
          <form id="redeem-beta-code-form" class="card-surface" style="margin-bottom:14px;padding:14px;">
            <div style="font-weight:700;font-size:13.5px;margin-bottom:4px;">Coupon Code</div>
            <div style="font-size:12px;color:var(--ink-soft);margin-bottom:10px;">Have a coupon code? Enter it below to unlock your Pro plan.</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <input class="field-input" id="beta-code-input" value="${escapeHtml(betaCodeInput)}" placeholder="Enter coupon code" style="flex:1;min-width:170px;text-transform:uppercase;" autocomplete="off" required />
              <button type="submit" class="btn-pill-dark btn-sm" ${redeemingCode ? 'disabled' : ''}>${redeemingCode ? 'Applying...' : 'Apply Coupon'}</button>
            </div>
            ${
              betaCodeStatus
                ? `<div style="margin-top:8px;font-size:12px;font-weight:600;color:${betaCodeStatus.ok ? 'var(--success)' : 'var(--danger)'};">${escapeHtml(betaCodeStatus.text)}</div>`
                : ''
            }
          </form>`
            : ''
        }

        <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:16px;">
          ${Object.values(plans)
            .filter((p) => !p.hiddenInBilling)
            .map((p) => {
              const effPlanId = store.getEffectivePlanId();
              const isActive =
                effPlanId === p.id || (p.id === 'studio_paid' && effPlanId === 'studio_trial');
              return `
            <div class="card-surface" style="padding:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;${isActive ? 'border-color:var(--accent);background:var(--surface-strong);' : ''}">
              <div>
                <div style="font-weight:700;font-size:14px;">${escapeHtml(p.name)}</div>
                <div style="font-size:12px;color:var(--ink-soft);margin-top:2px;">${escapeHtml(p.summary)}</div>
              </div>
              <div style="display:flex;gap:6px;flex-shrink:0;">
                ${
                  isActive
                    ? `<button type="button" class="btn-pill-outline btn-sm" disabled>Active</button>`
                    : `<button type="button" class="btn-pill-outline btn-sm" disabled>Coming Soon</button>`
                }
              </div>
            </div>
          `;
            })
            .join('')}
        </div>

        <div class="card-surface manage-plan-history-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
            <div style="font-weight:700;font-size:13.5px;">Plan &amp; Payment History</div>
            <button type="button" class="btn-ghost-action" id="refresh-plan-history-btn">${planHistoryState.loading ? 'Refreshing...' : 'Refresh'}</button>
          </div>
          ${
            planHistoryState.loading && !planHistoryState.loaded
              ? `<div style="font-size:12.5px;color:var(--ink-soft);">Loading plan history...</div>`
              : planHistoryState.error
              ? `<div style="font-size:12.5px;color:var(--danger);">${escapeHtml(planHistoryState.error)}</div>`
              : planHistoryState.events.length === 0
              ? `<div style="font-size:12.5px;color:var(--ink-soft);">No plan or payment events recorded yet.</div>`
              : `<div class="plan-history-list">
                  ${planHistoryState.events
                    .map(
                      (ev) => `
                    <div class="billing-event-row">
                      <div class="billing-event-main">
                        <strong>${escapeHtml(formatBillingEventLabel(ev.event_type))}</strong>
                        <span class="inline-meta-muted">· ${escapeHtml(ev.plan_label || formatPlanLabel(ev.plan))} · ${escapeHtml(formatBillingCycle(ev.billing_cycle))}</span>
                        ${ev.is_previous_account ? `<span class="billing-prev-account-badge">Previous account</span>` : ''}
                      </div>
                      <div class="billing-event-meta">
                        <span style="font-variant-numeric:tabular-nums;">${escapeHtml(formatInr(ev.amount_inr))}</span>
                        <span>${escapeHtml(formatPaymentMethodLabel(ev.payment_method_type))}</span>
                        ${ev.gateway_payment_id || ev.discount_code ? `<span class="billing-event-ref">${escapeHtml(ev.gateway_payment_id || ev.discount_code)}</span>` : ''}
                        <span style="font-variant-numeric:tabular-nums;">${escapeHtml(formatShortDate(ev.created_at))}</span>
                      </div>
                    </div>`
                    )
                    .join('')}
                </div>`
          }
        </div>
        `
      }
      `,
      { wide: true }
    );

    document.getElementById('acc-tab-details')?.addEventListener('click', () => {
      tab = 'account';
      render();
    });
    document.getElementById('acc-tab-billing')?.addEventListener('click', () => {
      tab = 'billing';
      render();
    });

    document.getElementById('refresh-plan-history-btn')?.addEventListener('click', () => {
      loadPlanHistory(true);
    });

    document.getElementById('acc-name')?.addEventListener('input', (e) => {
      draftName = e.target.value;
    });
    document.getElementById('acc-phone')?.addEventListener('input', (e) => {
      draftPhone = e.target.value;
    });
    document.getElementById('acc-agency')?.addEventListener('input', (e) => {
      draftAgency = e.target.value;
    });

    document.querySelectorAll('.char-mini-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        draftAvatar = { type: 'character', value: btn.dataset.charId };
        render();
      });
    });

    document.getElementById('account-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const canEditAgency = store.getEffectiveRole() !== 'studio_editor';
      store.updateAccount({
        name: draftName.trim(),
        phone: draftPhone.trim(),
        ...(canEditAgency ? { agency: draftAgency.trim() } : {}),
        avatar: draftAvatar
      });
      closeModal();
    });

    document.getElementById('delete-account-btn')?.addEventListener('click', () => {
      deleteConfirmOpen = !deleteConfirmOpen;
      deleteConfirmText = '';
      deleteError = '';
      render();
    });

    document.getElementById('cancel-delete-account-btn')?.addEventListener('click', () => {
      deleteConfirmOpen = false;
      deleteConfirmText = '';
      deleteError = '';
      render();
    });

    document.getElementById('delete-account-confirm-input')?.addEventListener('input', (e) => {
      deleteConfirmText = e.target.value || '';
      const confirmBtn = document.getElementById('confirm-delete-account-btn');
      if (confirmBtn) confirmBtn.disabled = deletingAccount || deleteConfirmText.trim() !== 'DELETE';
    });

    document.getElementById('confirm-delete-account-btn')?.addEventListener('click', async () => {
      if (deletingAccount || deleteConfirmText.trim() !== 'DELETE') return;
      deletingAccount = true;
      deleteError = '';
      render();
      const res = await store.deleteMyAccount(deleteConfirmText);
      deletingAccount = false;
      if (res?.ok) {
        closeModal();
      } else {
        deleteError = res?.error || 'Could not delete account.';
        render();
      }
    });

    document.getElementById('redeem-beta-code-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (redeemingCode) return;
      betaCodeInput = document.getElementById('beta-code-input')?.value.trim() || '';
      if (!betaCodeInput) return;
      redeemingCode = true;
      betaCodeStatus = null;
      render();
      const res = await store.redeemCoupon(betaCodeInput);
      redeemingCode = false;
      if (res?.needsStudioSetup) {
        openStudioUpgradeSetupModal(res.code || betaCodeInput);
        return;
      }
      if (res?.ok) {
        betaCodeInput = '';
        planHistoryState = { loaded: false, loading: false, error: '', snapshot: null, events: [] };
        const expText = res.expires_at
          ? ` (active until ${new Date(res.expires_at).toLocaleDateString('en-US', {
              year: 'numeric',
              month: 'short',
              day: 'numeric'
            })})`
          : '';
        betaCodeStatus = { ok: true, text: `Coupon applied. Your plan is now active${expText}.` };
      } else {
        betaCodeStatus = { ok: false, text: res?.error || 'Could not apply coupon code.' };
      }
      render();
    });
  };

  render();
}

export function openBetaEndedModal() {
  const user = store.state.user || {};
  const endedLabel = user.betaEndedAt ? formatShortDate(user.betaEndedAt) : '';
  const lastPlanLabel = user.lastPlanName || 'Beta Pro';
  let dismissed = false;

  const dismissOnce = () => {
    if (dismissed) return;
    dismissed = true;
    store.dismissBetaEndedModal().catch(() => {});
  };

  const closeAndDismiss = () => {
    dismissOnce();
    closeModal();
  };

  mountModal(
    `
    <div class="beta-ended-modal-body">
      <div class="beta-ended-badge">BETA ACCESS ENDED</div>
      <h2 style="margin:8px 0 8px;font-size:21px;font-weight:700;color:var(--text);">Thank you for joining the WedHub Beta</h2>
      <p style="margin:0 0 14px;font-size:13.5px;line-height:1.55;color:var(--ink-soft);">
        Your <strong>${escapeHtml(lastPlanLabel)}</strong> access${endedLabel ? ` ended on <strong>${escapeHtml(endedLabel)}</strong>` : ' has ended'}.
        Your account is now on <strong>Solo (Basic)</strong> — every playlist, client record, and couple portal you created is safely preserved.
      </p>

      <div class="beta-ended-offer-box">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:var(--accent-text);">Founding Member Offer</div>
        <div style="font-size:13px;color:var(--text);margin-top:4px;">Special Founding Member discount for beta users coming soon. Keep an eye on your email or open Manage Plan anytime.</div>
      </div>

      <div class="beta-ended-actions">
        <button type="button" class="btn-pill-outline" id="beta-ended-continue-btn">Continue on Solo (Basic)</button>
        <button type="button" class="btn-pill-dark" id="beta-ended-view-plans-btn">View Plans / Claim Beta Offer</button>
      </div>
    </div>
    `,
    { dark: true }
  );

  // Override close handlers so Esc, backdrop click, and X all dismiss persistently
  const closeBtn = document.getElementById('modal-close-x');
  if (closeBtn) {
    closeBtn.replaceWith(closeBtn.cloneNode(true));
    document.getElementById('modal-close-x')?.addEventListener('click', closeAndDismiss);
  }
  const backdrop = document.getElementById('modal-backdrop');
  backdrop?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') dismissOnce();
  });
  if (activeModalEscHandler && typeof document !== 'undefined') {
    document.removeEventListener('keydown', activeModalEscHandler);
  }
  if (typeof document !== 'undefined') {
    activeModalEscHandler = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAndDismiss();
      }
    };
    document.addEventListener('keydown', activeModalEscHandler);
  }

  document.getElementById('beta-ended-continue-btn')?.addEventListener('click', closeAndDismiss);
  document.getElementById('beta-ended-view-plans-btn')?.addEventListener('click', () => {
    dismissOnce();
    openAccountModal('billing');
  });
}

// PLACEHOLDER DRAFT LEGAL TEXT — have legal counsel review before general release.
export function openLegalDocumentModal(section = 'terms') {
  let activeSection = section === 'privacy' ? 'privacy' : 'terms';
  const renderLegal = () => {
    mountModal(
      `
      <div style="margin-bottom:14px;padding-right:28px;">
        <h2 style="margin:0;font-size:20px;font-weight:700;">WedHub Beta Legal &amp; Privacy</h2>
        <p style="margin:4px 0 0;font-size:12px;color:var(--ink-soft);">Draft Beta Terms &amp; Privacy Policy</p>
      </div>
      <div class="segmented-tabs" style="margin-bottom:14px;">
        <button type="button" class="segmented-tab ${activeSection === 'terms' ? 'is-active' : ''}" id="legal-tab-terms">Terms &amp; Beta Agreement</button>
        <button type="button" class="segmented-tab ${activeSection === 'privacy' ? 'is-active' : ''}" id="legal-tab-privacy">Privacy Policy</button>
      </div>
      <div class="card-surface" style="max-height:360px;overflow-y:auto;font-size:13px;line-height:1.6;color:var(--ink);">
        ${
          activeSection === 'terms'
            ? `
          <h4 style="margin:0 0 6px;">1. Copyright &amp; Music Licensing Disclaimer</h4>
          <p style="margin:0 0 12px;color:var(--ink-soft);">
            WedHub is strictly a music discovery, workflow, and client-history organization tool.
            Logging, previewing, bookmarking, or selecting a track inside WedHub (or via a Couple Portal) does
            <strong>not</strong> grant copyright ownership or commercial synchronization, master, or public-performance licenses.
            Individual filmmakers and studios remain solely responsible for acquiring valid music licenses directly from rights holders or licensing platforms before publishing films.
          </p>
          <h4 style="margin:0 0 6px;">2. Beta Testing Terms</h4>
          <p style="margin:0;color:var(--ink-soft);">
            WedHub is provided <strong>"as-is"</strong> and <strong>"as-available"</strong> during beta testing.
            Features, catalog tracks, plan limits, pricing, and access tokens may be modified, reset, or discontinued at any time without prior notice or liability.
          </p>`
            : `
          <h4 style="margin:0 0 6px;">Data &amp; Privacy</h4>
          <p style="margin:0 0 12px;color:var(--ink-soft);">
            We collect only the information needed to operate WedHub: your account details (name, email, optional phone number),
            studio/client/couple workspace metadata, playlists, song usage history, couple portal wishlists, and payment gateway invoice or beta code references.
          </p>
          <p style="margin:0 0 12px;color:var(--ink-soft);">
            WedHub does <strong>not</strong> store raw credit card numbers, UPI handles, or bank account details on our servers.
          </p>
          <p style="margin:0;color:var(--ink-soft);">
            We never sell user, studio, client, or couple data to third parties. For privacy or billing requests, contact <strong>support@wedhubhq.com</strong>.
          </p>`
        }
      </div>
      `,
      { wide: true }
    );
    document.getElementById('legal-tab-terms')?.addEventListener('click', () => {
      activeSection = 'terms';
      renderLegal();
    });
    document.getElementById('legal-tab-privacy')?.addEventListener('click', () => {
      activeSection = 'privacy';
      renderLegal();
    });
  };
  renderLegal();
}

export function openStudioUpgradeSetupModal(code) {
  let studioName = store.state.user.agency && !store.state.user.agency.endsWith('Workspace') ? store.state.user.agency : '';
  let weddingFocus = store.state.user.weddingFocus || 'both';
  let errorMsg = '';
  let submitting = false;

  const renderSetup = () => {
    mountModal(`
      <h2 style="margin:0 0 6px;font-size:20px;font-weight:700;">Complete Your Studio Setup</h2>
      <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft);">
        Code <strong>${escapeHtml(code)}</strong> upgrades your account to <strong>Studio Manager (Pro)</strong>. Tell us about your studio before activating.
      </p>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="studio-setup-upgrade-form">
        <div class="field-group">
          <label class="field-label">Studio Name</label>
          <input class="field-input" id="su-studio-name" value="${escapeHtml(studioName)}" placeholder="e.g. Knot &amp; Frame Studios" required />
        </div>
        <div class="field-group">
          <label class="field-label">Primary Wedding Focus</label>
          <select class="field-select" id="su-wedding-focus">
            <option value="western" ${weddingFocus === 'western' ? 'selected' : ''}>Western Weddings</option>
            <option value="south_asian" ${weddingFocus === 'south_asian' ? 'selected' : ''}>Indian Weddings</option>
            <option value="both" ${weddingFocus === 'both' ? 'selected' : ''}>Both (Indian &amp; Western)</option>
          </select>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
          <button type="button" class="btn-pill-outline btn-sm" id="su-cancel-btn">Cancel</button>
          <button type="submit" class="btn-pill-dark" ${submitting ? 'disabled' : ''}>${submitting ? 'Upgrading...' : 'Activate Studio Pro'}</button>
        </div>
      </form>
    `);

    document.getElementById('su-cancel-btn')?.addEventListener('click', closeModal);
    document.getElementById('studio-setup-upgrade-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;
      studioName = document.getElementById('su-studio-name')?.value.trim() || '';
      weddingFocus = document.getElementById('su-wedding-focus')?.value || 'western';
      if (!studioName) {
        errorMsg = 'Please enter a Studio Name.';
        renderSetup();
        return;
      }
      submitting = true;
      errorMsg = '';
      renderSetup();
      const res = await store.redeemCoupon(code, studioName, weddingFocus);
      submitting = false;
      if (res?.ok) {
        store.toast('Studio Pro activated! Welcome, Studio Manager.');
        closeModal();
      } else {
        errorMsg = res?.error || 'Could not complete Studio upgrade.';
        renderSetup();
      }
    });
  };
  renderSetup();
}

export function openAcceptInviteModal(pendingInvite) {
  if (!pendingInvite?.token) return;
  let submitting = false;
  let errorMsg = '';

  const renderInvite = () => {
    const roleLabel = pendingInvite.role === 'studio_admin' ? 'Studio Manager' : 'Studio Editor';
    mountModal(`
      <h2 style="margin:0 0 6px;font-size:20px;font-weight:700;">Studio Invitation</h2>
      <p style="margin:0 0 14px;font-size:13.5px;color:var(--ink-soft);">
        You've been invited to join <strong>${escapeHtml(pendingInvite.studioName)}</strong> as <strong>${roleLabel}</strong>.
      </p>
      ${
        pendingInvite.wouldCancelIndividualPro
          ? `
        <div class="alert-banner alert-banner--warn" style="margin-bottom:14px;">
          <div>
            <strong>Subscription Notice:</strong> Accepting this invite will join <strong>${escapeHtml(pendingInvite.studioName)}</strong> as ${roleLabel},
            automatically cancel your personal <strong>Solo (Pro)</strong> subscription, and mark your pro-rata refund as <strong>pending manual refund</strong>.
          </div>
        </div>`
          : ''
      }
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
        <button type="button" class="btn-pill-outline btn-sm" id="decline-inv-btn" ${submitting ? 'disabled' : ''}>Not Now</button>
        <button type="button" class="btn-pill-dark" id="confirm-accept-inv-btn" ${submitting ? 'disabled' : ''}>
          ${submitting ? 'Joining...' : 'Accept Invite'}
        </button>
      </div>
    `);

    document.getElementById('decline-inv-btn')?.addEventListener('click', () => {
      store.dismissPendingInvite();
      closeModal();
    });

    document.getElementById('confirm-accept-inv-btn')?.addEventListener('click', async () => {
      if (submitting) return;
      submitting = true;
      errorMsg = '';
      renderInvite();
      const res = await store.acceptPendingInvite(pendingInvite.token);
      submitting = false;
      if (res?.ok) {
        mountModal(`
          <h2 style="margin:0 0 6px;font-size:20px;font-weight:700;">Welcome to ${escapeHtml(res.studioName || pendingInvite.studioName)}</h2>
          <p style="margin:0 0 16px;font-size:13.5px;color:var(--ink-soft);">
            You have joined as <strong>${roleLabel}</strong>.${
              res.cancelledPro
                ? ' Your personal Solo (Pro) plan has been cancelled and queued for manual pro-rata refund.'
                : ''
            }
          </p>
          <div style="display:flex;justify-content:flex-end;">
            <button type="button" class="btn-pill-dark" id="inv-done-ok">Continue</button>
          </div>
        `);
        document.getElementById('inv-done-ok')?.addEventListener('click', closeModal);
      } else {
        errorMsg = res?.error || 'Could not accept studio invite.';
        renderInvite();
      }
    });
  };
  renderInvite();
}

export function openFeedbackModal() {
  let sending = false;
  let errorMsg = '';

  const renderFeedback = () => {
    mountModal(`
      <h2 style="margin:0 0 6px;font-size:20px;font-weight:700;">Report an Issue / Share Feedback</h2>
      <div class="alert-banner alert-banner--info" style="margin:10px 0 14px;font-size:12.5px;">
        <div>
          This form is for product feedback and bug reports. For urgent complaints or billing support, email us at <strong>support@wedhubhq.com</strong>.
        </div>
      </div>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="feedback-submit-form">
        <div class="field-group">
          <label class="field-label">Your Feedback</label>
          <textarea class="field-textarea" id="fb-comment-input" rows="4" placeholder="Tell us what happened or what could work better..." required></textarea>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn-pill-outline btn-sm" id="fb-cancel-btn">Cancel</button>
          <button type="submit" class="btn-pill-dark" ${sending ? 'disabled' : ''}>${sending ? 'Submitting...' : 'Submit Feedback'}</button>
        </div>
      </form>
    `);
    document.getElementById('fb-cancel-btn')?.addEventListener('click', closeModal);
    document.getElementById('feedback-submit-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (sending) return;
      const comment = document.getElementById('fb-comment-input')?.value.trim() || '';
      if (!comment) return;
      sending = true;
      errorMsg = '';
      renderFeedback();
      const res = await store.submitFeedback(comment);
      sending = false;
      if (res?.ok) {
        closeModal();
      } else {
        errorMsg = res?.error || 'Could not submit feedback.';
        renderFeedback();
      }
    });
  };
  renderFeedback();
}

export function openRequestSongModal({ initialTitle = '', searchQuery = '' } = {}) {
  let title = String(initialTitle || searchQuery || '').trim();
  let artist = '';
  let referenceUrl = '';
  let notes = '';
  const origQuery = String(searchQuery || '').trim();
  let sending = false;
  let errorMsg = '';
  let submitted = false;

  const renderRequestModal = () => {
    if (submitted) {
      mountModal(
        `
        <div class="request-song-confirm">
          <div class="request-song-confirm-icon" aria-hidden="true">${icons.checkCircle}</div>
          <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;">Song requested</h2>
          <p style="margin:0 0 18px;font-size:13.5px;line-height:1.5;color:var(--text-muted);">
            Thanks! We've added this to our curation queue.
          </p>
          <button type="button" class="btn-pill-dark btn-sm" id="rs-done-btn" style="min-width:110px;">Done</button>
        </div>
        `,
        { dark: true }
      );
      document.getElementById('rs-done-btn')?.addEventListener('click', closeModal);
      if (activeModalAutoCloseTimer) window.clearTimeout(activeModalAutoCloseTimer);
      activeModalAutoCloseTimer = window.setTimeout(() => {
        activeModalAutoCloseTimer = null;
        closeModal();
      }, 3200);
      return;
    }

    mountModal(
      `
      <h2 style="margin:0 0 4px;font-size:20px;font-weight:700;">Request a song</h2>
      <p style="margin:0 0 16px;font-size:13px;color:var(--text-muted);line-height:1.45;">
        Share a track you'd love to see in the WedHub catalogue.
      </p>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="request-song-form" novalidate>
        <div class="field-group">
          <label class="field-label" for="rs-title">Song / Track Title <span style="color:var(--accent-text);">*</span></label>
          <input class="field-input" id="rs-title" maxlength="200" value="${escapeHtml(title)}" placeholder="e.g. Ranjha" required />
        </div>
        <div class="field-group">
          <label class="field-label" for="rs-artist">Artist / Composer</label>
          <input class="field-input" id="rs-artist" maxlength="200" value="${escapeHtml(artist)}" placeholder="Optional" />
        </div>
        <div class="field-group">
          <label class="field-label" for="rs-url">YouTube or Spotify Link</label>
          <input class="field-input" type="url" id="rs-url" maxlength="500" value="${escapeHtml(referenceUrl)}" placeholder="https://youtube.com/... or https://open.spotify.com/..." />
        </div>
        <div class="field-group">
          <label class="field-label" for="rs-notes">Language / Event Vibe / Notes</label>
          <textarea class="field-textarea" id="rs-notes" rows="2" maxlength="500" placeholder="Marathi Haldi, slow emotional">${escapeHtml(notes)}</textarea>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
          <button type="button" class="btn-pill-outline btn-sm" id="rs-cancel-btn" ${sending ? 'disabled' : ''}>Cancel</button>
          <button type="submit" class="btn-pill-dark btn-sm" id="request-song-submit" ${sending ? 'disabled' : ''}>${sending ? 'Submitting...' : 'Request Song'}</button>
        </div>
      </form>
      `,
      { dark: true }
    );

    const titleEl = document.getElementById('rs-title');
    if (titleEl && !errorMsg && !title) titleEl.focus();

    titleEl?.addEventListener('input', (e) => {
      title = e.target.value;
    });
    document.getElementById('rs-artist')?.addEventListener('input', (e) => {
      artist = e.target.value;
    });
    document.getElementById('rs-url')?.addEventListener('input', (e) => {
      referenceUrl = e.target.value;
    });
    document.getElementById('rs-notes')?.addEventListener('input', (e) => {
      notes = e.target.value;
    });
    document.getElementById('rs-cancel-btn')?.addEventListener('click', closeModal);
    document.getElementById('request-song-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (sending) return;
      const checked = validateSongRequestInput({
        title,
        artist,
        referenceUrl,
        notes,
        searchQuery: origQuery
      });
      if (!checked.ok) {
        errorMsg = checked.error;
        renderRequestModal();
        return;
      }
      sending = true;
      errorMsg = '';
      renderRequestModal();
      const res = await store.submitSongRequest(checked.payload);
      sending = false;
      if (res?.ok) {
        submitted = true;
        renderRequestModal();
      } else {
        errorMsg = res?.error || 'Could not submit song request.';
        renderRequestModal();
      }
    });
  };

  renderRequestModal();
}

// Supports both catalogue tracks (trackId) AND client-added custom links (customTrack object)
export function openUseTrackModal(trackIdOrObj, presetClient = null) {
  const isCustom = typeof trackIdOrObj === 'object' && trackIdOrObj !== null;
  const track = isCustom
    ? {
        id: trackIdOrObj.id || `custom-${Date.now()}`,
        title: trackIdOrObj.title,
        artist: trackIdOrObj.meta?.artist || 'Couple Link',
        duration: trackIdOrObj.meta?.duration || '',
        source: trackIdOrObj.meta?.source || 'Link',
        url: trackIdOrObj.url,
        events: [trackIdOrObj.event || 'General']
      }
    : store.state.tracks.find((t) => t.id === trackIdOrObj);

  let selectedClientId = presetClient?.clientId || store.state.clients[0]?.id || '';
  if (!track) return;
  if (track.contentType === 'sfx') {
    const extUrl = store.getTrackExternalUrl(track);
    if (extUrl) {
      window.open(extUrl, '_blank', 'noopener,noreferrer');
    } else {
      store.toast('No external link saved for this SFX.');
    }
    return;
  }

  let selectedCoupleId = presetClient?.coupleId || store.state.clients[0]?.couples[0]?.id || '';
  let loggedEntry = null;
  let serverHistory = null;
  let serverHistoryKey = '';

  const loadServerHistory = async (clientId) => {
    const key = `${track.id}:${clientId}`;
    if (!clientId || serverHistoryKey === key) return;
    serverHistoryKey = key;
    const res = await store.fetchServerTrackHistory(track.id, clientId);
    if (res && serverHistoryKey === key) {
      serverHistory = res;
      if (document.getElementById('use-track-form')) render();
    }
  };

  const render = () => {
    const clients = store.state.clients;
    const seenEventNames = new Set();
    const events = (store.state.taxonomies.events || []).filter((ev) => {
      const lower = String(ev?.id || '').trim().toLowerCase();
      if (!lower || seenEventNames.has(lower)) return false;
      seenEventNames.add(lower);
      return true;
    });
    const limits = store.getLimits();
    const canTrackClients = limits.clientTracking || store.isCurator();
    if (!clients.some((c) => c.id === selectedClientId)) {
      selectedClientId = clients[0]?.id || '';
    }
    const activeClient = clients.find((c) => c.id === selectedClientId);
    const couples = activeClient?.couples || [];
    if (!couples.some((cp) => cp.id === selectedCoupleId)) {
      selectedCoupleId = couples[0]?.id || '';
    }

    if (canTrackClients && selectedClientId && serverHistoryKey !== `${track.id}:${selectedClientId}`) {
      loadServerHistory(selectedClientId);
    }

    const clientUsages =
      serverHistory && serverHistoryKey === `${track.id}:${selectedClientId}` && Array.isArray(serverHistory.usages) && serverHistory.usages.length > 0
        ? serverHistory.usages
        : selectedClientId
        ? store.getClientUsageForTrack(track, selectedClientId)
        : [];
    const allUsages = store.getClientUsageForTrack(track);
    const latestMatch = clientUsages[0] || null;
    const repeatEval = latestMatch ? store.isRecentRepeat(latestMatch.usedAt) : null;
    const effectiveStatus =
      serverHistory && serverHistoryKey === `${track.id}:${selectedClientId}` && serverHistory.status
        ? serverHistory.status
        : repeatEval?.status || 'green';
    const effectiveDays =
      serverHistory && serverHistoryKey === `${track.id}:${selectedClientId}` && serverHistory.days_ago !== null && serverHistory.days_ago !== undefined
        ? serverHistory.days_ago
        : repeatEval?.daysAgo;

    const ytLink = track.youtubeUrl || (track.source === 'YouTube' ? track.url : '');
    const spLink = track.spotifyUrl || (track.source === 'Spotify' ? track.url : '');
    const scLink = track.soundcloudUrl || (track.source === 'SoundCloud' ? track.url : '');
    const fallbackLink = !ytLink && !spLink && !scLink ? track.url : '';

    mountModal(
      `
      <div style="padding-right:28px;">
        <h2 style="margin:0 0 2px;font-size:20px;font-weight:700;">${escapeHtml(track.title)}</h2>
        <div style="font-size:13px;color:var(--ink-soft);margin-bottom:16px;">${escapeHtml(track.artist)}${track.duration ? ` · ${escapeHtml(track.duration)}` : ''}</div>
      </div>

      ${
        !canTrackClients
          ? `
        <div class="card-surface" style="text-align:center;padding:24px;margin-bottom:16px;">
          <div style="font-weight:700;font-size:15px;margin-bottom:6px;">${icons.lock} Client Song Tracking</div>
          <p style="margin:0 0 14px;font-size:13.5px;color:var(--ink-soft);">
            Upgrade to <strong>Solo (Pro)</strong> or <strong>Studio Pro</strong> to track songs used per client and avoid repeat tracks across films.
          </p>
          ${
            allUsages.length > 0
              ? `<div style="font-size:12px;color:var(--ink-muted);margin-bottom:14px;">${allUsages.length} past usage record${allUsages.length === 1 ? ' is' : 's are'} preserved safely — upgrade to view &amp; log client song history.</div>`
              : ''
          }
          <button type="button" class="btn-pill-dark btn-sm" id="use-upgrade-btn">Upgrade Plan</button>
        </div>`
          : !loggedEntry
          ? clients.length === 0
            ? `
          <div class="card-surface" style="padding:18px;margin-bottom:14px;">
            <div style="font-weight:700;font-size:14.5px;margin-bottom:4px;">Add Your First Client</div>
            <p style="margin:0 0 12px;font-size:13px;color:var(--ink-soft);">Create a client &amp; couple right here to start logging which project uses this track.</p>
            <form id="quick-add-client-form" style="display:flex;flex-direction:column;gap:8px;">
              <input class="field-input" id="quick-client-name" placeholder="Client / Wedding Planner Name" required />
              <input class="field-input" id="quick-couple-names" placeholder="Couple Names (e.g. Maya &amp; Rohan)" />
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;">
                <button type="submit" class="btn-pill-dark btn-sm">+ Create Client &amp; Continue</button>
                <button type="button" class="btn-pill-outline btn-sm" id="goto-studio-for-client">Open Studio</button>
              </div>
            </form>
          </div>`
            : `
        <form id="use-track-form">
          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label">Client</label>
              <select class="field-select" id="use-client-select" required>
                ${clients.map((c) => `<option value="${c.id}" ${c.id === selectedClientId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">Couple</label>
              <select class="field-select" id="use-couple-select">
                ${
                  couples.length
                    ? couples.map((cp) => `<option value="${cp.id}" ${cp.id === selectedCoupleId ? 'selected' : ''}>${escapeHtml(cp.names)}</option>`).join('')
                    : '<option value="">General Project</option>'
                }
              </select>
            </div>
          </div>

          ${
            !limits.repeatAvoidance
              ? ''
              : latestMatch && effectiveStatus === 'red'
              ? `
            <div class="alert-banner alert-banner--warn" style="margin-bottom:14px;border-color:var(--danger);background:rgba(217,45,32,0.08);">
              <div style="display:flex;gap:10px;align-items:flex-start;">
                <span style="margin-top:2px;color:var(--danger);">${icons.warn}</span>
                <div>
                  <strong style="color:var(--danger);">Used ${effectiveDays} days ago for ${escapeHtml(activeClient?.name || 'this client')}.</strong>
                  <div style="font-size:12px;margin-top:2px;">Logged${latestMatch.coupleNames ? ` for ${escapeHtml(latestMatch.coupleNames)}` : ''} on ${escapeHtml(latestMatch.usedAt)} (${escapeHtml(latestMatch.event)}).</div>
                </div>
              </div>
            </div>`
              : latestMatch && effectiveStatus === 'amber'
              ? `
            <div class="alert-banner alert-banner--warn" style="margin-bottom:14px;">
              <div style="display:flex;gap:10px;align-items:flex-start;">
                <span style="margin-top:2px;">${icons.warn}</span>
                <div>
                  <strong>Used ${effectiveDays} days ago for ${escapeHtml(activeClient?.name || 'this client')}.</strong>
                  <div style="font-size:12px;margin-top:2px;">Logged on ${escapeHtml(latestMatch.usedAt)} (${escapeHtml(latestMatch.event)}).</div>
                </div>
              </div>
            </div>`
              : clientUsages.length > 0
              ? `
            <div class="alert-banner alert-banner--success" style="margin-bottom:14px;">
              <div><strong>Can be used for ${escapeHtml(activeClient?.name || 'this client')}</strong> — last used ${effectiveDays ?? '90+'} days ago (${clientUsages.length} past log${clientUsages.length > 1 ? 's' : ''}).</div>
            </div>`
              : `
            <div class="alert-banner alert-banner--success" style="margin-bottom:14px;">
              <div>Can be used for <strong>${escapeHtml(activeClient?.name || 'this client')}</strong>.</div>
            </div>`
          }

          ${
            allUsages.length > 0
              ? `
            <div class="card-surface" style="padding:12px;margin-bottom:14px;">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--ink-soft);margin-bottom:6px;">
                Previous Uses (${allUsages.length})
              </div>
              <div style="display:flex;flex-direction:column;gap:6px;max-height:130px;overflow-y:auto;">
                ${allUsages
                  .map((u) => {
                    const cl = clients.find((c) => c.id === u.clientId);
                    const cp = cl?.couples.find((x) => x.id === u.coupleId);
                    const byName = u.usedBy || 'Former Member';
                    return `
                      <div style="font-size:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;padding-bottom:5px;border-bottom:1px solid rgba(22,24,29,0.08);">
                        <div><strong>${escapeHtml(cl?.name || 'Client')}</strong>${cp ? ` · ${escapeHtml(cp.names)}` : ''} <span style="color:var(--ink-soft);">(${escapeHtml(u.event || 'General')}${u.filmNote ? ` — ${escapeHtml(u.filmNote)}` : ''} · ${escapeHtml(byName)})</span></div>
                        <div style="display:flex;align-items:center;gap:6px;white-space:nowrap;">
                          <span style="color:var(--ink-muted);">${escapeHtml(u.usedAt)}</span>
                          <button type="button" class="btn-pill-outline btn-sm edit-usage-btn" data-usage-id="${u.id}" data-note="${escapeHtml(u.filmNote || '')}" style="padding:2px 6px;font-size:10.5px;">Edit</button>
                        </div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            </div>`
              : ''
          }

          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label">Event</label>
              <select class="field-select" id="use-event-select">
                ${events.map((ev) => `<option value="${escapeHtml(ev.id)}" ${track.events.includes(ev.id) ? 'selected' : ''}>${escapeHtml(ev.id)}</option>`).join('')}
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">Note (Optional)</label>
              <input class="field-input" id="use-note-input" placeholder="e.g. Teaser intro" />
            </div>
          </div>

          <button type="submit" class="btn-pill-dark" style="width:100%;margin-top:4px;">
            Log &amp; Get Track Links
          </button>
        </form>
        `
          : `
        <div class="alert-banner alert-banner--success" style="margin-bottom:16px;">
          <div>Logged for <strong>${escapeHtml(activeClient?.name || 'Client')}</strong> (${escapeHtml(loggedEntry.event)}).</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${[
            { label: 'Spotify', url: spLink },
            { label: 'SoundCloud', url: scLink },
            { label: 'YouTube', url: ytLink },
            { label: 'Track Link', url: fallbackLink }
          ]
            .filter((item) => Boolean(item.url))
            .map(
              (item) => `
            <div class="card-surface" style="padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;font-size:13px;">${item.label}</div>
                <div style="font-size:11.5px;color:var(--ink-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(item.url)}</div>
              </div>
              <div style="display:flex;gap:8px;">
                <a class="btn-pill-dark btn-sm" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Open ${item.label} ${icons.external}</a>
                <button type="button" class="btn-pill-outline btn-sm copy-link-btn" data-url="${escapeHtml(item.url)}">${icons.copy} Copy</button>
              </div>
            </div>`
            )
            .join('')}
        </div>
        `
      }
      `,
      { wide: true }
    );

    document.getElementById('use-upgrade-btn')?.addEventListener('click', () => {
      closeModal();
      openAccountModal('billing');
    });
    document.getElementById('quick-add-client-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const cName = document.getElementById('quick-client-name')?.value?.trim() || '';
      const cpNames = document.getElementById('quick-couple-names')?.value?.trim() || '';
      if (!cName) return;
      const res = await store.addClient({ name: cName });
      if (res?.error || !res?.client) return;
      selectedClientId = res.client.id;
      if (cpNames) {
        const cpRes = await store.addCoupleToClient(res.client.id, {
          names: cpNames,
          weddingMonth: 'Dec',
          weddingYear: '2026'
        });
        if (cpRes?.couple) selectedCoupleId = cpRes.couple.id;
      }
      serverHistoryKey = '';
      render();
    });
    document.getElementById('goto-studio-for-client')?.addEventListener('click', () => {
      closeModal();
      store.navigate('studio');
    });
    document.getElementById('use-client-select')?.addEventListener('change', (e) => {
      selectedClientId = e.target.value;
      render();
    });
    document.getElementById('use-couple-select')?.addEventListener('change', (e) => {
      selectedCoupleId = e.target.value;
    });
    document.getElementById('use-track-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      loggedEntry = store.logTrackUsage({
        trackId: track.id,
        trackObj: track,
        clientId: selectedClientId,
        coupleId: selectedCoupleId,
        event: document.getElementById('use-event-select')?.value,
        filmNote: document.getElementById('use-note-input')?.value
      });
      serverHistoryKey = '';
      render();
    });
    document.querySelectorAll('.edit-usage-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextNote = window.prompt('Update film note:', btn.dataset.note || '');
        if (nextNote === null) return;
        store.updateUsageLog(btn.dataset.usageId, { filmNote: nextNote.trim() });
        serverHistoryKey = '';
        render();
      });
    });
    document.querySelectorAll('.copy-link-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigator.clipboard?.writeText(btn.dataset.url).catch(() => {});
        store.toast('Track link copied.');
      });
    });
  };

  render();
}

export function openAddToPlaylistModal(trackId) {
  const track = store.state.tracks.find((t) => t.id === trackId);
  if (!track) return;

  let pendingDuplicate = null;

  const render = () => {
    const limits = store.getLimits();
    const isCurator = store.isCurator();
    const isAdmin = store.isWedHubAdmin();
    const plEnt = store.getPlaylistEntitlements();
    const lockMap = new Map([
      ...plEnt.personalWithState.map((x) => [x.playlist.id, x]),
      ...plEnt.sharedWithState.map((x) => [x.playlist.id, x])
    ]);
    const available = store.state.playlists.filter(
      (p) => p.type === 'personal' || (p.type === 'shared' && limits.sharedPlaylists)
    );
    const prebuilt = isCurator ? store.state.prebuiltPlaylists : [];

    mountModal(`
      <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;">Add to Playlist</h2>
      <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft);">${escapeHtml(track.title)} — ${escapeHtml(track.artist)}</p>

      ${
        pendingDuplicate
          ? `
        <div class="alert-banner alert-banner--warn" style="margin-bottom:14px;">
          <div>
            <strong>Already in ${escapeHtml(pendingDuplicate.name)}:</strong> Do you want to add this track again?
            <div style="display:flex;gap:8px;margin-top:10px;">
              <button type="button" class="btn-pill-dark btn-sm" id="confirm-dup-pl">Add Anyway</button>
              <button type="button" class="btn-pill-outline btn-sm" id="cancel-dup-pl">Cancel</button>
            </div>
          </div>
        </div>`
          : ''
      }

      ${
        available.length > 0
          ? `
        <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
          ${available
            .map((pl) => {
              const added = pl.trackIds.includes(track.id);
              const isLockedPl = Boolean(lockMap.get(pl.id)?.locked);
              const isAtCap =
                !isCurator &&
                pl.type === 'personal' &&
                Number.isFinite(limits.maxTracksPerPlaylist) &&
                pl.trackIds.length >= limits.maxTracksPerPlaylist;
              const isDisabled = isLockedPl || isAtCap;
              return `
                <button type="button" class="open-list-row open-list-row--btn add-pl-pick ${isDisabled ? 'is-pl-disabled' : ''}" data-kind="user" data-pl-id="${pl.id}" data-pl-name="${escapeHtml(pl.name)}" style="padding:10px 8px;" ${isDisabled ? 'disabled' : ''}>
                  <div>
                    <div style="font-weight:600;font-size:13.5px;">${escapeHtml(pl.name)}</div>
                    <div class="inline-meta-muted">${escapeHtml(pl.type === 'shared' ? 'Team' : pl.type)} · ${pl.trackIds.length}${!isCurator && pl.type === 'personal' && Number.isFinite(limits.maxTracksPerPlaylist) ? ` / ${limits.maxTracksPerPlaylist}` : ''} tracks</div>
                  </div>
                  <span class="mini-tag ${added ? 'mini-tag--repeat' : ''}">${isLockedPl ? `${icons.lock} Locked` : isAtCap ? `${icons.lock} Full (${limits.maxTracksPerPlaylist})` : added ? 'Added' : '+ Add'}</span>
                </button>
              `;
            })
            .join('')}
        </div>`
          : ''
      }

      ${
        isCurator
          ? `
        <div style="margin-bottom:14px;">
          <div class="field-label" style="margin-bottom:8px;">Handcrafted Playlists (WedHub)</div>
          ${
            prebuilt.length === 0
              ? `<div style="font-size:12.5px;color:var(--ink-soft);margin-bottom:8px;">No handcrafted playlists yet.</div>`
              : `<div style="display:flex;flex-direction:column;gap:8px;">
                  ${prebuilt
                    .map((pl) => {
                      const added = pl.trackIds.includes(track.id);
                      const focusLbl = pl.catalogStyle === 'south_asian' ? 'Indian' : pl.catalogStyle === 'western' ? 'Western' : 'Both';
                      return `
                        <button type="button" class="open-list-row open-list-row--btn add-pl-pick" data-kind="prebuilt" data-pl-id="${pl.id}" data-pl-name="${escapeHtml(pl.title)}" style="padding:10px 8px;">
                          <div>
                            <div style="font-weight:600;font-size:13.5px;">${escapeHtml(pl.title)}</div>
                            <div class="inline-meta-muted">Handcrafted · ${focusLbl} · ${pl.trackIds.length} tracks</div>
                          </div>
                          <span class="mini-tag ${added ? 'mini-tag--repeat' : ''}">${added ? 'Added' : '+ Add'}</span>
                        </button>
                      `;
                    })
                    .join('')}
                </div>`
          }
        </div>`
          : ''
      }

      <form id="quick-create-pl-form" style="border-top:1px solid var(--line-soft);padding-top:14px;">
        <label class="field-label">${isAdmin ? 'Create Personal or Handcrafted Playlist' : 'Create New Personal Playlist'}</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input class="field-input" id="quick-pl-name" placeholder="Playlist name..." style="flex:1;min-width:160px;" required />
          ${
            isAdmin
              ? `<select class="field-select" id="quick-pl-kind" style="width:auto;">
                  <option value="personal">Personal</option>
                  <option value="prebuilt">Handcrafted</option>
                </select>
                <select class="field-select" id="quick-pre-style" style="width:auto;" title="Focus for Handcrafted playlist">
                  <option value="both">Both</option>
                  <option value="western">Western</option>
                  <option value="south_asian">Indian</option>
                </select>`
              : ''
          }
          <button type="submit" class="btn-pill-dark btn-sm">Create &amp; Add</button>
        </div>
      </form>
    `);

    document.querySelectorAll('.add-pl-pick').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.kind;
        const res =
          kind === 'prebuilt'
            ? store.addTrackToPrebuiltPlaylist(btn.dataset.plId, track.id)
            : store.addTrackToPlaylist(btn.dataset.plId, track.id);
        if (res.duplicate) {
          pendingDuplicate = { kind, id: btn.dataset.plId, name: btn.dataset.plName };
          render();
          return;
        }
        closeModal();
      });
    });

    document.getElementById('confirm-dup-pl')?.addEventListener('click', () => {
      if (!pendingDuplicate) return;
      if (pendingDuplicate.kind === 'prebuilt') {
        store.addTrackToPrebuiltPlaylist(pendingDuplicate.id, track.id, { allowRepeat: true });
      } else {
        store.addTrackToPlaylist(pendingDuplicate.id, track.id, { allowRepeat: true });
      }
      closeModal();
    });
    document.getElementById('cancel-dup-pl')?.addEventListener('click', () => {
      pendingDuplicate = null;
      render();
    });

    document.getElementById('quick-create-pl-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('quick-pl-name').value;
      const kind = document.getElementById('quick-pl-kind')?.value || 'personal';
      const catalogStyle = document.getElementById('quick-pre-style')?.value || 'both';
      if (kind === 'prebuilt' && isAdmin) {
        const res = store.curatePrebuiltPlaylist({ title: name, tag: 'CURATED', catalogStyle, trackIds: [track.id] });
        if (res.playlist) closeModal();
      } else {
        const res = store.createPlaylist({ name, type: 'personal' });
        if (res.playlist) {
          store.addTrackToPlaylist(res.playlist.id, track.id);
          closeModal();
        }
      }
    });
  };

  render();
}

export function openAddToCoupleListModal(trackId) {
  const track = store.state.tracks.find((t) => t.id === trackId);
  if (!track) return;
  if (track.contentType === 'sfx') {
    store.toast('Sound effects (SFX) cannot be added to Couple Portals.');
    return;
  }

  let pendingDuplicate = null;

  const render = () => {
    const portals = store.state.couplePortals;

    mountModal(`
      <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;">Send to Couple for Approval</h2>
      <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft);">${escapeHtml(track.title)} — ${escapeHtml(track.artist)}</p>

      ${
        pendingDuplicate
          ? `
        <div class="alert-banner alert-banner--warn" style="margin-bottom:14px;">
          <div>
            <strong>Already shared with ${escapeHtml(pendingDuplicate.coupleNames)}:</strong> Send it again anyway?
            <div style="display:flex;gap:8px;margin-top:10px;">
              <button type="button" class="btn-pill-dark btn-sm" id="confirm-dup-cp">Send Anyway</button>
              <button type="button" class="btn-pill-outline btn-sm" id="cancel-dup-cp">Cancel</button>
            </div>
          </div>
        </div>`
          : ''
      }

      ${
        portals.length === 0
          ? `<div class="card-surface">No couple portals yet. Add a client &amp; couple in <strong>Studio</strong>, then create a portal in <strong>Couple Music Portal</strong>.</div>`
          : `
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${portals
            .map((cp) => {
              const inList =
                cp.wishlistTrackIds.includes(track.id) ||
                (cp.proposedTracks || []).some((p) => p.trackId === track.id);
              return `
                <button type="button" class="open-list-row open-list-row--btn add-cp-pick" data-cp-id="${cp.id}" style="padding:10px 8px;">
                  <div>
                    <div style="font-weight:600;font-size:14px;">${escapeHtml(cp.coupleNames)}</div>
                    <div class="inline-meta-muted">${escapeHtml(cp.clientName)} · PIN ${escapeHtml(cp.pin)}</div>
                  </div>
                  <span class="mini-tag ${inList ? 'mini-tag--repeat' : ''}">${inList ? 'Already Shared' : '+ Send'}</span>
                </button>
              `;
            })
            .join('')}
        </div>`
      }
    `);

    document.querySelectorAll('.add-cp-pick').forEach((btn) => {
      btn.addEventListener('click', () => {
        const res = store.proposeTrackForCouple(btn.dataset.cpId, track.id);
        if (res.duplicate) {
          pendingDuplicate = { id: btn.dataset.cpId, coupleNames: res.coupleNames };
          render();
          return;
        }
        closeModal();
      });
    });

    document.getElementById('confirm-dup-cp')?.addEventListener('click', () => {
      if (pendingDuplicate) {
        store.proposeTrackForCouple(pendingDuplicate.id, track.id, { allowRepeat: true });
        closeModal();
      }
    });
    document.getElementById('cancel-dup-cp')?.addEventListener('click', () => {
      pendingDuplicate = null;
      render();
    });
  };

  render();
}

export function openWishlistNoteModal(portalSlug, track) {
  if (!portalSlug || !track) return;
  mountModal(`
    <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;">Add to Wishlist</h2>
    <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft);">${escapeHtml(track.title)} — ${escapeHtml(track.artist)}</p>
    <form id="wishlist-note-form">
      <div class="field-group">
        <label class="field-label">Where should we use it?</label>
        <input class="field-input" id="wl-note-input" placeholder="Optional note (e.g. bridal entry or teaser)" />
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
        <button type="button" class="btn-pill-outline btn-sm" id="wl-note-cancel">Cancel</button>
        <button type="submit" class="btn-pill-dark btn-sm">+ Add to Wishlist</button>
      </div>
    </form>
  `);
  document.getElementById('wl-note-cancel')?.addEventListener('click', closeModal);
  document.getElementById('wishlist-note-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const note = document.getElementById('wl-note-input')?.value.trim() || '';
    store.toggleCoupleWishlistTrack(portalSlug, track.id, note);
    store.toast('Added to wishlist.');
    closeModal();
  });
}

export function openAddClientModal() {
  let name = '';
  let contact = '';
  let saving = false;
  let errorMsg = '';

  const renderModal = () => {
    mountModal(`
      <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;">Add Client</h2>
      <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft);">Add a client or planner so you can create couples, track song usage, and share portal links.</p>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="add-client-modal-form">
        <div class="field-group">
          <label class="field-label">Client Name</label>
          <input class="field-input" id="ac-name" value="${escapeHtml(name)}" placeholder="e.g. M-Studios" required />
        </div>
        <div class="field-group">
          <label class="field-label">Email Address (Optional)</label>
          <input class="field-input" id="ac-email" type="email" value="${escapeHtml(contact)}" placeholder="client@example.com" />
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
          <button type="button" class="btn-pill-outline btn-sm" id="ac-cancel" ${saving ? 'disabled' : ''}>Cancel</button>
          <button type="submit" class="btn-pill-dark btn-sm" id="ac-submit" ${saving ? 'disabled' : ''}>${saving ? 'Adding...' : '+ Add Client'}</button>
        </div>
      </form>
    `);

    document.getElementById('ac-cancel')?.addEventListener('click', closeModal);
    document.getElementById('ac-name')?.addEventListener('input', (e) => (name = e.target.value));
    document.getElementById('ac-email')?.addEventListener('input', (e) => (contact = e.target.value));
    document.getElementById('ac-name')?.focus();

    document.getElementById('add-client-modal-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (saving) return;
      saving = true;
      errorMsg = '';
      renderModal();
      const res = await store.addClient({ name, contact });
      saving = false;
      if (res?.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      closeModal();
    });
  };

  renderModal();
}

export function openEditClientModal(client) {
  if (!client) return;
  let name = String(client.name || '');
  let contact = String(client.contact || '');
  let saving = false;
  let errorMsg = '';

  const renderModal = () => {
    mountModal(`
      <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;">Edit Client</h2>
      <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft);">Update client details across your Studio workspace.</p>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="edit-client-modal-form">
        <div class="field-group">
          <label class="field-label">Client Name</label>
          <input class="field-input" id="ec-name" value="${escapeHtml(name)}" placeholder="e.g. M-Studios" required />
        </div>
        <div class="field-group">
          <label class="field-label">Email Address (Optional)</label>
          <input class="field-input" id="ec-email" type="email" value="${escapeHtml(contact)}" placeholder="client@example.com" />
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
          <button type="button" class="btn-pill-outline btn-sm" id="ec-cancel" ${saving ? 'disabled' : ''}>Cancel</button>
          <button type="submit" class="btn-pill-dark btn-sm" id="ec-submit" ${saving ? 'disabled' : ''}>${saving ? 'Saving...' : 'Save Changes'}</button>
        </div>
      </form>
    `);

    document.getElementById('ec-cancel')?.addEventListener('click', closeModal);
    document.getElementById('ec-name')?.addEventListener('input', (e) => (name = e.target.value));
    document.getElementById('ec-email')?.addEventListener('input', (e) => (contact = e.target.value));
    document.getElementById('ec-name')?.focus();

    document.getElementById('edit-client-modal-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (saving) return;
      saving = true;
      errorMsg = '';
      renderModal();
      const res = await store.updateClient(client.id, { name, contact });
      saving = false;
      if (res?.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      closeModal();
    });
  };

  renderModal();
}

export function openAddCoupleModal(clientId, { existingCouple = null, coupleOnly = false, onSuccess = null } = {}) {
  const client = (store.state.clients || []).find((c) => c.id === clientId);
  if (!client) return;
  const canGeneratePortal = !coupleOnly && Boolean(store.getLimits().couplePortal || store.isCurator());
  const MONTHS_OPT = [
    ['1', 'Jan'], ['2', 'Feb'], ['3', 'Mar'], ['4', 'Apr'], ['5', 'May'], ['6', 'Jun'],
    ['7', 'Jul'], ['8', 'Aug'], ['9', 'Sep'], ['10', 'Oct'], ['11', 'Nov'], ['12', 'Dec']
  ];
  const YEARS_OPT = ['2025', '2026', '2027', '2028', '2029'];
  const monthIdx = existingCouple?.weddingMonth
    ? String(
        MONTHS_OPT.find(([, lbl]) => lbl.toLowerCase() === String(existingCouple.weddingMonth).toLowerCase())?.[0] ||
          '12'
      )
    : '12';

  let coupleNames = existingCouple?.names || '';
  let catalogStyle = store.state.user?.weddingFocus || 'western';
  let weddingMonth = monthIdx;
  let weddingYear = String(existingCouple?.weddingYear || '2026');
  let editorMessage = 'Review our song suggestions below, explore songs, or share links you love!';
  let saving = false;
  let errorMsg = '';

  const renderModal = () => {
    const titleText = existingCouple
      ? `Generate Portal Link`
      : canGeneratePortal
      ? `Add Couple & Generate Portal`
      : `Add Couple`;
    mountModal(`
      <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;">${titleText}</h2>
      <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft);">
        Client: <strong>${escapeHtml(client.name)}</strong>${
          canGeneratePortal
            ? ' · Automatically generates a 4-digit PIN and shareable Couple Portal link.'
            : ''
        }
      </p>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="add-couple-modal-form">
        <div class="field-group">
          <label class="field-label">Couple Name</label>
          <input class="field-input" id="acp-names" value="${escapeHtml(coupleNames)}" placeholder="e.g. Maya &amp; Rohan" ${existingCouple ? 'readonly' : 'required'} />
        </div>
        <div class="${canGeneratePortal ? 'grid-3' : 'grid-2'}" style="gap:10px;">
          ${
            canGeneratePortal
              ? `
          <div class="field-group">
            <label class="field-label">Music Style</label>
            <select class="field-select" id="acp-style">
              <option value="western" ${catalogStyle === 'western' ? 'selected' : ''}>Western</option>
              <option value="south_asian" ${catalogStyle === 'south_asian' ? 'selected' : ''}>Indian</option>
              <option value="both" ${catalogStyle === 'both' ? 'selected' : ''}>Both</option>
            </select>
          </div>`
              : ''
          }
          <div class="field-group">
            <label class="field-label">Wedding Month</label>
            <select class="field-select" id="acp-month">
              ${MONTHS_OPT.map(([num, lbl]) => `<option value="${num}" ${weddingMonth === num ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
          </div>
          <div class="field-group">
            <label class="field-label">Wedding Year</label>
            <select class="field-select" id="acp-year">
              ${YEARS_OPT.map((y) => `<option value="${y}" ${weddingYear === y ? 'selected' : ''}>${y}</option>`).join('')}
            </select>
          </div>
        </div>
        ${
          canGeneratePortal
            ? `
          <div class="field-group">
            <label class="field-label">Welcome Note for Couple (Optional)</label>
            <input class="field-input" id="acp-msg" value="${escapeHtml(editorMessage)}" />
          </div>`
            : ''
        }
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
          <button type="button" class="btn-pill-outline btn-sm" id="acp-cancel" ${saving ? 'disabled' : ''}>Cancel</button>
          <button type="submit" class="btn-pill-dark btn-sm" id="acp-submit" ${saving ? 'disabled' : ''}>${
            saving
              ? 'Creating...'
              : existingCouple
              ? 'Generate Link &amp; PIN'
              : canGeneratePortal
              ? 'Create Couple &amp; Portal Link'
              : '+ Add Couple'
          }</button>
        </div>
      </form>
    `);

    document.getElementById('acp-cancel')?.addEventListener('click', closeModal);
    document.getElementById('acp-names')?.addEventListener('input', (e) => (coupleNames = e.target.value));
    document.getElementById('acp-style')?.addEventListener('change', (e) => (catalogStyle = e.target.value));
    document.getElementById('acp-month')?.addEventListener('change', (e) => (weddingMonth = e.target.value));
    document.getElementById('acp-year')?.addEventListener('change', (e) => (weddingYear = e.target.value));
    document.getElementById('acp-msg')?.addEventListener('input', (e) => (editorMessage = e.target.value));
    if (!existingCouple) document.getElementById('acp-names')?.focus();

    document.getElementById('add-couple-modal-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (saving) return;
      saving = true;
      errorMsg = '';
      renderModal();

      let res;
      if (canGeneratePortal) {
        res = await store.createCouplePortal({
          clientId: client.id,
          coupleId: existingCouple?.id || '',
          newCoupleNames: existingCouple ? '' : coupleNames,
          weddingMonth,
          weddingYear,
          catalogStyle,
          pin: generateCryptoPin(),
          editorMessage
        });
      } else {
        const monthLabel = MONTHS_OPT.find(([num]) => num === weddingMonth)?.[1] || 'Dec';
        res = await store.addCoupleToClient(client.id, {
          names: coupleNames,
          weddingMonth: monthLabel,
          weddingYear
        });
      }

      saving = false;
      if (res?.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      if (typeof onSuccess === 'function') onSuccess(client.id);
      closeModal();
    });
  };

  renderModal();
}

export function openCreateCoupleLinkModal({ defaultClientId = '', defaultCoupleId = '' } = {}) {
  const MONTHS_OPT = [
    ['1', 'Jan'], ['2', 'Feb'], ['3', 'Mar'], ['4', 'Apr'], ['5', 'May'], ['6', 'Jun'],
    ['7', 'Jul'], ['8', 'Aug'], ['9', 'Sep'], ['10', 'Oct'], ['11', 'Nov'], ['12', 'Dec']
  ];
  const YEARS_OPT = ['2025', '2026', '2027', '2028', '2029'];

  const initialClients = store.state.clients || [];
  const initialPortalCoupleIds = new Set((store.state.couplePortals || []).map((p) => p.coupleId));
  let selectedClientId =
    defaultClientId && initialClients.some((c) => c.id === defaultClientId)
      ? defaultClientId
      : initialClients[0]?.id || '';
  const initialClient = initialClients.find((c) => c.id === selectedClientId);
  const prefilledCouple =
    defaultCoupleId &&
    (initialClient?.couples || []).find((cp) => cp.id === defaultCoupleId && !initialPortalCoupleIds.has(cp.id));
  const initialUnlinkedCouple =
    prefilledCouple || (initialClient?.couples || []).find((cp) => !initialPortalCoupleIds.has(cp.id));
  let selectedCoupleId = initialUnlinkedCouple?.id || '';

  let addingClient = initialClients.length === 0;
  let inlineClientName = '';
  let inlineClientEmail = '';
  let savingClient = false;

  let addingCouple = false;
  let inlineCoupleName = '';
  let savingCouple = false;

  const prefilledMonthNum = prefilledCouple?.weddingMonth
    ? MONTHS_OPT.find(([, lbl]) => lbl.toLowerCase() === String(prefilledCouple.weddingMonth).trim().toLowerCase())?.[0] || ''
    : '';
  const prefilledYear =
    prefilledCouple?.weddingYear && YEARS_OPT.includes(String(prefilledCouple.weddingYear))
      ? String(prefilledCouple.weddingYear)
      : '';
  const hasSavedDate = Boolean(prefilledMonthNum && prefilledYear);
  const isRowMode = Boolean(defaultClientId && defaultCoupleId && initialClient && prefilledCouple);
  if (isRowMode) {
    addingClient = false;
    addingCouple = false;
  }

  let weddingMonth = prefilledMonthNum || '12';
  let weddingYear = prefilledYear || '2026';
  let catalogStyle = prefilledCouple?.catalogStyle || store.state.user?.weddingFocus || 'western';
  let pin = generateCryptoPin();
  let editorMessage = 'Review our song suggestions below, explore songs, or share links you love!';
  let errorMsg = '';
  let submitting = false;

  const renderModal = (focusId = '') => {
    const clients = store.state.clients || [];
    const existingPortalCoupleIds = new Set((store.state.couplePortals || []).map((p) => p.coupleId));
    if (selectedClientId && !clients.some((c) => c.id === selectedClientId)) {
      selectedClientId = clients[0]?.id || '';
    }
    const activeClient = clients.find((c) => c.id === selectedClientId) || null;
    const couples = activeClient?.couples || [];
    if (
      !activeClient ||
      (selectedCoupleId && !couples.some((cp) => cp.id === selectedCoupleId && !existingPortalCoupleIds.has(cp.id)))
    ) {
      const nextUnlinked = couples.find((cp) => !existingPortalCoupleIds.has(cp.id));
      selectedCoupleId = nextUnlinked?.id || '';
    }
    const activeCouple = couples.find((cp) => cp.id === selectedCoupleId) || null;
    const unlinkedCouples = couples.filter((cp) => !existingPortalCoupleIds.has(cp.id));
    const savedDateLabel =
      isRowMode && hasSavedDate && activeCouple
        ? [activeCouple.weddingMonth, activeCouple.weddingYear].filter(Boolean).join(' ')
        : '';

    const identityBlockHtml =
      isRowMode && activeClient && activeCouple
        ? `
        <div id="ccl-locked-summary" style="display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:0 0 12px;margin-bottom:14px;border-bottom:1px solid var(--border-subtle);">
          <div style="font-size:14px;font-weight:600;">
            ${escapeHtml(activeClient.name)} <span class="inline-meta-muted">·</span> ${escapeHtml(activeCouple.names)}${savedDateLabel ? ` <span class="inline-meta-muted">· ${escapeHtml(savedDateLabel)}</span>` : ''}
          </div>
        </div>`
        : `
        <div class="grid-2" style="gap:12px;align-items:start;">
          <div class="field-group">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:5px;">
              <label class="field-label" style="margin:0;" for="ccl-client-select">Client</label>
              <button type="button" class="btn-link-inline" id="ccl-inline-client-toggle" style="background:none;border:0;padding:0;font-size:12px;font-weight:600;color:var(--ink-soft);cursor:pointer;" ${savingClient || submitting ? 'disabled' : ''}>
                ${addingClient ? 'Cancel' : '+ New Client'}
              </button>
            </div>
            <select class="field-select" id="ccl-client-select" ${clients.length === 0 ? 'disabled' : ''}>
              ${
                clients.length === 0
                  ? `<option value="">No clients yet</option>`
                  : `<option value="">Select a client...</option>${clients
                      .map(
                        (c) =>
                          `<option value="${escapeHtml(c.id)}" ${c.id === selectedClientId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
                      )
                      .join('')}`
              }
            </select>
            ${
              addingClient
                ? `
              <div style="margin-top:8px;padding:10px;border-radius:8px;background:var(--surface-elevated);border:1px solid var(--border-subtle);display:flex;flex-direction:column;gap:8px;">
                <input class="field-input" id="ccl-inline-client-name" value="${escapeHtml(inlineClientName)}" placeholder="Client / Photographer / Studio name" ${savingClient ? 'disabled' : ''} />
                <input class="field-input" id="ccl-inline-client-email" type="email" value="${escapeHtml(inlineClientEmail)}" placeholder="Email address (optional)" ${savingClient ? 'disabled' : ''} />
                <div style="display:flex;justify-content:flex-end;gap:6px;">
                  <button type="button" class="btn-pill-outline btn-sm" id="ccl-inline-client-cancel" ${savingClient ? 'disabled' : ''}>Cancel</button>
                  <button type="button" class="btn-pill-dark btn-sm" id="ccl-inline-client-save" ${savingClient ? 'disabled' : ''}>${savingClient ? 'Saving...' : 'Save Client'}</button>
                </div>
              </div>`
                : ''
            }
          </div>

          <div class="field-group">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:5px;">
              <label class="field-label" style="margin:0;" for="ccl-couple-select">Couple</label>
              <button type="button" class="btn-link-inline" id="ccl-inline-couple-toggle" style="background:none;border:0;padding:0;font-size:12px;font-weight:600;color:var(--ink-soft);cursor:${!selectedClientId ? 'not-allowed' : 'pointer'};opacity:${!selectedClientId ? '0.45' : '1'};" ${!selectedClientId || savingCouple || submitting ? 'disabled' : ''}>
                ${addingCouple ? 'Cancel' : '+ New Couple'}
              </button>
            </div>
            <select class="field-select" id="ccl-couple-select" ${!selectedClientId || couples.length === 0 ? 'disabled' : ''}>
              ${
                !selectedClientId
                  ? `<option value="">Select a client first</option>`
                  : couples.length === 0
                  ? `<option value="">No couples yet</option>`
                  : `${unlinkedCouples.length === 0 ? `<option value="">All couples already have portals</option>` : `<option value="">Select a couple...</option>`}${couples
                      .map((cp) => {
                        const hasPortal = existingPortalCoupleIds.has(cp.id);
                        return `<option value="${escapeHtml(cp.id)}" ${cp.id === selectedCoupleId ? 'selected' : ''} ${hasPortal ? 'disabled' : ''}>${escapeHtml(cp.names)}${hasPortal ? ' (Portal already exists)' : ''}</option>`;
                      })
                      .join('')}`
              }
            </select>
            ${
              addingCouple && selectedClientId
                ? `
              <div style="margin-top:8px;padding:10px;border-radius:8px;background:var(--surface-elevated);border:1px solid var(--border-subtle);display:flex;flex-direction:column;gap:8px;">
                <input class="field-input" id="ccl-inline-couple-name" value="${escapeHtml(inlineCoupleName)}" placeholder="e.g. Aarav &amp; Meera" ${savingCouple ? 'disabled' : ''} />
                <div style="display:flex;justify-content:flex-end;gap:6px;">
                  <button type="button" class="btn-pill-outline btn-sm" id="ccl-inline-couple-cancel" ${savingCouple ? 'disabled' : ''}>Cancel</button>
                  <button type="button" class="btn-pill-dark btn-sm" id="ccl-inline-couple-save" ${savingCouple ? 'disabled' : ''}>${savingCouple ? 'Saving...' : 'Save Couple'}</button>
                </div>
              </div>`
                : ''
            }
          </div>
        </div>`;

    const fieldsBlockHtml =
      isRowMode && hasSavedDate
        ? `
        <div class="grid-2" style="gap:10px;">
          <div class="field-group">
            <label class="field-label" for="ccl-style">Wedding Music Style</label>
            <select class="field-select" id="ccl-style">
              <option value="western" ${catalogStyle === 'western' ? 'selected' : ''}>Western</option>
              <option value="south_asian" ${catalogStyle === 'south_asian' ? 'selected' : ''}>Indian</option>
              <option value="both" ${catalogStyle === 'both' ? 'selected' : ''}>Both</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="ccl-pin">4-Digit PIN</label>
            <input class="field-input" id="ccl-pin" maxlength="4" pattern="\\d{4}" value="${escapeHtml(pin)}" required />
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="ccl-msg">Note for Couple</label>
          <input class="field-input" id="ccl-msg" value="${escapeHtml(editorMessage)}" />
        </div>`
        : `
        <div class="grid-3" style="gap:10px;">
          <div class="field-group">
            <label class="field-label" for="ccl-style">Wedding Music Style</label>
            <select class="field-select" id="ccl-style">
              <option value="western" ${catalogStyle === 'western' ? 'selected' : ''}>Western</option>
              <option value="south_asian" ${catalogStyle === 'south_asian' ? 'selected' : ''}>Indian</option>
              <option value="both" ${catalogStyle === 'both' ? 'selected' : ''}>Both</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="ccl-month">Wedding Month</label>
            <select class="field-select" id="ccl-month">
              ${MONTHS_OPT.map(([num, lbl]) => `<option value="${num}" ${weddingMonth === num ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="ccl-year">Wedding Year</label>
            <select class="field-select" id="ccl-year">
              ${YEARS_OPT.map((y) => `<option value="${y}" ${weddingYear === y ? 'selected' : ''}>${y}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="grid-2" style="gap:10px;">
          <div class="field-group">
            <label class="field-label" for="ccl-pin">4-Digit PIN</label>
            <input class="field-input" id="ccl-pin" maxlength="4" pattern="\\d{4}" value="${escapeHtml(pin)}" required />
          </div>
          <div class="field-group">
            <label class="field-label" for="ccl-msg">Note for Couple</label>
            <input class="field-input" id="ccl-msg" value="${escapeHtml(editorMessage)}" />
          </div>
        </div>`;

    mountModal(
      `
      <h2 style="margin:0 0 4px;font-size:20px;font-weight:700;">Couple Music Portal</h2>
      <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft);">${
        isRowMode
          ? 'Generate a PIN-protected music portal for this couple.'
          : 'Pick a Client &amp; Couple from Studio—or create them inline—to generate a PIN-protected portal link.'
      }</p>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="create-couple-link-modal-form">
        ${identityBlockHtml}
        ${fieldsBlockHtml}

        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
          <button type="button" class="btn-pill-outline btn-sm" id="ccl-cancel" ${submitting ? 'disabled' : ''}>Cancel</button>
          <button type="submit" class="btn-pill-dark btn-sm" id="ccl-submit" ${submitting || savingClient || savingCouple ? 'disabled' : ''}>${submitting ? 'Generating...' : 'Generate Link &amp; PIN'}</button>
        </div>
      </form>
      `,
      { wide: !isRowMode }
    );

    if (focusId) {
      document.getElementById(focusId)?.focus();
    }

    const saveInlineClient = async () => {
      if (savingClient) return;
      const cleanName = inlineClientName.trim();
      if (!cleanName) {
        errorMsg = 'Please enter a Client Name.';
        renderModal('ccl-inline-client-name');
        return;
      }
      errorMsg = '';
      savingClient = true;
      renderModal();
      const res = await store.addClient({ name: cleanName, contact: inlineClientEmail.trim() });
      savingClient = false;
      if (res?.error || !res?.client) {
        errorMsg = res?.error || 'Could not save client.';
        renderModal('ccl-inline-client-name');
        return;
      }
      addingClient = false;
      inlineClientName = '';
      inlineClientEmail = '';
      selectedClientId = res.client.id;
      selectedCoupleId = '';
      addingCouple = true;
      inlineCoupleName = '';
      renderModal('ccl-inline-couple-name');
    };

    const saveInlineCouple = async () => {
      if (savingCouple) return;
      if (!selectedClientId) {
        errorMsg = 'Please select or create a Client first.';
        renderModal();
        return;
      }
      const cleanNames = inlineCoupleName.trim();
      if (!cleanNames) {
        errorMsg = 'Please enter Couple Names.';
        renderModal('ccl-inline-couple-name');
        return;
      }
      errorMsg = '';
      savingCouple = true;
      renderModal();
      const monthLabel = MONTHS_OPT.find(([num]) => num === weddingMonth)?.[1] || 'Dec';
      const res = await store.addCoupleToClient(selectedClientId, {
        names: cleanNames,
        weddingMonth: monthLabel,
        weddingYear
      });
      savingCouple = false;
      if (res?.error || !res?.couple) {
        errorMsg = res?.error || 'Could not save couple.';
        renderModal('ccl-inline-couple-name');
        return;
      }
      addingCouple = false;
      inlineCoupleName = '';
      selectedCoupleId = res.couple.id;
      renderModal();
    };

    document.getElementById('ccl-cancel')?.addEventListener('click', closeModal);
    document.getElementById('ccl-client-select')?.addEventListener('change', (e) => {
      selectedClientId = e.target.value;
      addingCouple = false;
      inlineCoupleName = '';
      errorMsg = '';
      const latestClients = store.state.clients || [];
      const latestPortalCoupleIds = new Set((store.state.couplePortals || []).map((p) => p.coupleId));
      const cli = latestClients.find((c) => c.id === selectedClientId);
      const unlinked = (cli?.couples || []).find((cp) => !latestPortalCoupleIds.has(cp.id));
      selectedCoupleId = unlinked?.id || '';
      if (unlinked) {
        const mNum = MONTHS_OPT.find(([, lbl]) => lbl.toLowerCase() === String(unlinked.weddingMonth || '').trim().toLowerCase())?.[0] || '';
        if (mNum) weddingMonth = mNum;
        if (unlinked.weddingYear && YEARS_OPT.includes(String(unlinked.weddingYear))) {
          weddingYear = String(unlinked.weddingYear);
        }
      }
      renderModal();
    });
    document.getElementById('ccl-couple-select')?.addEventListener('change', (e) => {
      selectedCoupleId = e.target.value;
      errorMsg = '';
      const latestClients = store.state.clients || [];
      const cli = latestClients.find((c) => c.id === selectedClientId);
      const cp = (cli?.couples || []).find((item) => item.id === selectedCoupleId);
      if (cp) {
        const mNum = MONTHS_OPT.find(([, lbl]) => lbl.toLowerCase() === String(cp.weddingMonth || '').trim().toLowerCase())?.[0] || '';
        if (mNum) weddingMonth = mNum;
        if (cp.weddingYear && YEARS_OPT.includes(String(cp.weddingYear))) {
          weddingYear = String(cp.weddingYear);
        }
      }
      renderModal();
    });

    document.getElementById('ccl-inline-client-toggle')?.addEventListener('click', () => {
      addingClient = !addingClient;
      errorMsg = '';
      if (!addingClient) {
        inlineClientName = '';
        inlineClientEmail = '';
      }
      renderModal(addingClient ? 'ccl-inline-client-name' : '');
    });
    document.getElementById('ccl-inline-client-cancel')?.addEventListener('click', () => {
      addingClient = false;
      inlineClientName = '';
      inlineClientEmail = '';
      errorMsg = '';
      renderModal();
    });
    document.getElementById('ccl-inline-client-save')?.addEventListener('click', saveInlineClient);
    document.getElementById('ccl-inline-client-name')?.addEventListener('input', (e) => (inlineClientName = e.target.value));
    document.getElementById('ccl-inline-client-email')?.addEventListener('input', (e) => (inlineClientEmail = e.target.value));
    ['ccl-inline-client-name', 'ccl-inline-client-email'].forEach((id) => {
      document.getElementById(id)?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveInlineClient();
        }
      });
    });

    document.getElementById('ccl-inline-couple-toggle')?.addEventListener('click', () => {
      if (!selectedClientId) return;
      addingCouple = !addingCouple;
      errorMsg = '';
      if (!addingCouple) {
        inlineCoupleName = '';
      }
      renderModal(addingCouple ? 'ccl-inline-couple-name' : '');
    });
    document.getElementById('ccl-inline-couple-cancel')?.addEventListener('click', () => {
      addingCouple = false;
      inlineCoupleName = '';
      errorMsg = '';
      renderModal();
    });
    document.getElementById('ccl-inline-couple-save')?.addEventListener('click', saveInlineCouple);
    document.getElementById('ccl-inline-couple-name')?.addEventListener('input', (e) => (inlineCoupleName = e.target.value));
    document.getElementById('ccl-inline-couple-name')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveInlineCouple();
      }
    });

    document.getElementById('ccl-style')?.addEventListener('change', (e) => (catalogStyle = e.target.value));
    document.getElementById('ccl-month')?.addEventListener('change', (e) => (weddingMonth = e.target.value));
    document.getElementById('ccl-year')?.addEventListener('change', (e) => (weddingYear = e.target.value));
    document.getElementById('ccl-pin')?.addEventListener('input', (e) => (pin = e.target.value));
    document.getElementById('ccl-msg')?.addEventListener('input', (e) => (editorMessage = e.target.value));

    document.getElementById('create-couple-link-modal-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting || savingClient || savingCouple) return;
      if (!selectedClientId) {
        errorMsg = 'Please select or create a Client first.';
        renderModal(addingClient ? 'ccl-inline-client-name' : '');
        return;
      }
      if (!selectedCoupleId) {
        errorMsg = 'Please select or create a Couple first.';
        renderModal(addingCouple ? 'ccl-inline-couple-name' : '');
        return;
      }
      errorMsg = '';
      submitting = true;
      renderModal();
      const res = await store.createCouplePortal({
        clientId: selectedClientId,
        coupleId: selectedCoupleId,
        weddingMonth,
        weddingYear,
        catalogStyle,
        pin,
        editorMessage
      });
      submitting = false;
      if (res?.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      closeModal();
    });
  };

  renderModal(addingClient ? 'ccl-inline-client-name' : '');
}

export function openEditCouplePortalModal(portalOrOpts) {
  if (!portalOrOpts) return;
  const hasOptsObj = portalOrOpts && ('portal' in portalOrOpts || 'couple' in portalOrOpts || 'client' in portalOrOpts);
  const portal = hasOptsObj ? portalOrOpts.portal || null : portalOrOpts;
  const client =
    (hasOptsObj ? portalOrOpts.client : null) ||
    (store.state.clients || []).find((c) => c.id === portal?.clientId) ||
    null;
  const couple =
    (hasOptsObj ? portalOrOpts.couple : null) ||
    client?.couples?.find((cp) => cp.id === portal?.coupleId) ||
    null;
  if (!portal && !couple) return;

  const MONTHS_OPT = [
    ['1', 'Jan'], ['2', 'Feb'], ['3', 'Mar'], ['4', 'Apr'], ['5', 'May'], ['6', 'Jun'],
    ['7', 'Jul'], ['8', 'Aug'], ['9', 'Sep'], ['10', 'Oct'], ['11', 'Nov'], ['12', 'Dec']
  ];
  const YEARS_OPT = ['2025', '2026', '2027', '2028', '2029'];
  const coupleMonthNum = couple?.weddingMonth
    ? String(MONTHS_OPT.find(([, lbl]) => lbl.toLowerCase() === String(couple.weddingMonth).toLowerCase())?.[0] || '12')
    : '12';

  const canManageMasterCouple = store.canManageClientsAndCouples();
  let coupleNames = portal?.coupleNames || couple?.names || '';
  let catalogStyle = portal?.catalogStyle || store.state.user?.weddingFocus || 'western';
  let weddingMonth = String(portal?.weddingMonth || coupleMonthNum || '12');
  let weddingYear = String(portal?.weddingYear || couple?.weddingYear || '2026');
  let editorMessage = portal?.editorMessage || '';
  let pin = portal?.pin && portal.pin !== '****' ? String(portal.pin) : '';
  let saving = false;
  let errorMsg = '';

  const renderModal = () => {
    mountModal(`
      <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;">${portal ? 'Edit Couple Music Portal' : 'Edit Couple'}</h2>
      <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft);">Update couple details.</p>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="edit-couple-portal-form">
        <div class="field-group">
          <label class="field-label">Couple Name</label>
          <input class="field-input" id="ecp-name" value="${escapeHtml(coupleNames)}" ${portal && !canManageMasterCouple ? 'disabled readonly' : 'required'} />
          ${portal && !canManageMasterCouple ? '<div style="font-size:11px;color:var(--ink-soft);margin-top:4px;">Managed by Studio Owner</div>' : ''}
        </div>
        <div class="grid-3" style="gap:10px;">
          <div class="field-group">
            <label class="field-label">Music Style</label>
            <select class="field-select" id="ecp-style" ${!portal ? 'disabled' : ''}>
              <option value="western" ${catalogStyle === 'western' ? 'selected' : ''}>Western</option>
              <option value="south_asian" ${catalogStyle === 'south_asian' ? 'selected' : ''}>Indian</option>
              <option value="both" ${catalogStyle === 'both' ? 'selected' : ''}>Both</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label">Month</label>
            <select class="field-select" id="ecp-month">
              ${MONTHS_OPT.map(([num, lbl]) => `<option value="${num}" ${weddingMonth === num ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
          </div>
          <div class="field-group">
            <label class="field-label">Year</label>
            <select class="field-select" id="ecp-year">
              ${YEARS_OPT.map((y) => `<option value="${y}" ${weddingYear === y ? 'selected' : ''}>${y}</option>`).join('')}
            </select>
          </div>
        </div>
        ${
          portal
            ? `
          <div class="grid-2" style="gap:10px;">
            <div class="field-group">
              <label class="field-label" for="ecp-pin">4-Digit PIN</label>
              <input class="field-input" id="ecp-pin" maxlength="4" pattern="\\d{4}" value="${escapeHtml(pin)}" required />
            </div>
            <div class="field-group">
              <label class="field-label" for="ecp-msg">Note for Couple</label>
              <input class="field-input" id="ecp-msg" value="${escapeHtml(editorMessage)}" />
            </div>
          </div>`
            : ''
        }
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:14px;">
          ${
            client && couple && canManageMasterCouple
              ? `<button type="button" class="btn-pill-outline btn-sm" id="ecp-delete-couple" style="color:var(--danger);" ${saving ? 'disabled' : ''}>Delete Couple</button>`
              : '<div></div>'
          }
          <div style="display:flex;gap:8px;align-items:center;margin-left:auto;">
            <button type="button" class="btn-pill-outline btn-sm" id="ecp-cancel" ${saving ? 'disabled' : ''}>Cancel</button>
            <button type="submit" class="btn-pill-dark btn-sm" id="ecp-save" ${saving ? 'disabled' : ''}>${saving ? 'Saving...' : 'Save Changes'}</button>
          </div>
        </div>
      </form>
    `);

    document.getElementById('ecp-cancel')?.addEventListener('click', closeModal);
    document.getElementById('ecp-name')?.addEventListener('input', (e) => (coupleNames = e.target.value));
    document.getElementById('ecp-style')?.addEventListener('change', (e) => (catalogStyle = e.target.value));
    document.getElementById('ecp-month')?.addEventListener('change', (e) => (weddingMonth = e.target.value));
    document.getElementById('ecp-year')?.addEventListener('change', (e) => (weddingYear = e.target.value));
    document.getElementById('ecp-pin')?.addEventListener('input', (e) => {
      pin = e.target.value.replace(/\D/g, '').slice(0, 4);
      e.target.value = pin;
    });
    document.getElementById('ecp-msg')?.addEventListener('input', (e) => (editorMessage = e.target.value));

    document.getElementById('ecp-delete-couple')?.addEventListener('click', () => {
      if (client && couple) openDeleteCoupleModal(client, couple, portal);
    });

    document.getElementById('edit-couple-portal-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (saving) return;
      saving = true;
      errorMsg = '';
      renderModal();
      let res;
      if (portal) {
        res = await store.editCouplePortal(portal.id, {
          coupleNames,
          weddingMonth,
          weddingYear,
          editorMessage,
          catalogStyle,
          pin
        });
      } else if (client && couple) {
        const monthLbl = MONTHS_OPT.find(([num]) => num === weddingMonth)?.[1] || 'Dec';
        res = store.updateCouple(client.id, couple.id, {
          names: coupleNames,
          weddingMonth: monthLbl,
          weddingYear
        });
      }
      saving = false;
      if (res?.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      closeModal();
    });
  };

  renderModal();
}

export function openDeleteCouplePortalModal(portal) {
  if (!portal) return;
  let deleting = false;
  let errorMsg = '';

  const renderModal = () => {
    mountModal(`
      <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:var(--danger);">Delete Portal Link?</h2>
      <p style="margin:0 0 12px;font-size:13px;color:var(--ink-soft);line-height:1.5;">
        This will permanently remove the Couple Portal link for <strong>${escapeHtml(portal.coupleNames)}</strong> (${escapeHtml(portal.slug)}), including their portal wishlist and submissions.
      </p>
      <p style="margin:0 0 12px;font-size:12.5px;color:var(--ink-soft);line-height:1.45;">
        The Couple, parent Client, and logged song usage history will stay intact so you can regenerate a portal link later.
      </p>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
        <button type="button" class="btn-pill-outline btn-sm" id="dcp-cancel" ${deleting ? 'disabled' : ''}>Cancel</button>
        <button type="button" class="btn-pill-dark btn-sm" id="dcp-confirm" style="background:var(--danger);border-color:var(--danger);" ${deleting ? 'disabled' : ''}>${deleting ? 'Deleting...' : 'Delete Portal Link'}</button>
      </div>
    `);

    document.getElementById('dcp-cancel')?.addEventListener('click', closeModal);
    document.getElementById('dcp-confirm')?.addEventListener('click', async () => {
      if (deleting) return;
      deleting = true;
      errorMsg = '';
      renderModal();
      const res = await store.deleteCouplePortal(portal.id);
      deleting = false;
      if (res?.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      closeModal();
    });
  };

  renderModal();
}

export function openRegenerateCouplePortalModal(portal) {
  if (!portal) return;
  let working = false;
  let errorMsg = '';

  const renderModal = () => {
    mountModal(`
      <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;">Regenerate Portal Link?</h2>
      <p style="margin:0 0 12px;font-size:13px;color:var(--ink-soft);line-height:1.5;">
        Generate a brand-new link and 4-digit PIN for <strong>${escapeHtml(portal.coupleNames)}</strong>? The existing link and PIN will stop working immediately, while wishlist items remain intact.
      </p>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
        <button type="button" class="btn-pill-outline btn-sm" id="rcp-cancel" ${working ? 'disabled' : ''}>Cancel</button>
        <button type="button" class="btn-pill-dark btn-sm" id="rcp-confirm" ${working ? 'disabled' : ''}>${working ? 'Regenerating...' : 'Regenerate Link &amp; PIN'}</button>
      </div>
    `);

    document.getElementById('rcp-cancel')?.addEventListener('click', closeModal);
    document.getElementById('rcp-confirm')?.addEventListener('click', async () => {
      if (working) return;
      working = true;
      errorMsg = '';
      renderModal();
      const res = await store.regenerateCouplePortal(portal.id);
      working = false;
      if (res?.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      closeModal();
    });
  };

  renderModal();
}

export function openDeleteCoupleModal(client, couple, portal = null) {
  if (!client || !couple) return;
  let deleting = false;
  let errorMsg = '';

  const renderModal = () => {
    mountModal(`
      <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:var(--danger);">Delete Couple?</h2>
      <p style="margin:0 0 12px;font-size:13px;color:var(--ink-soft);line-height:1.5;">
        This will permanently delete <strong>${escapeHtml(couple.names)}</strong> under <strong>${escapeHtml(client.name)}</strong>${
          portal ? `, revoke their Couple Portal link (${escapeHtml(portal.slug)}) and wishlist` : ''
        }, and <strong>wipe all song usage history logged for this couple</strong>.
      </p>
      <p style="margin:0 0 12px;font-size:12.5px;color:var(--ink-soft);">
        Re-adding a couple with the same name later will start fresh with zero leftover song history.
      </p>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
        <button type="button" class="btn-pill-outline btn-sm" id="dcpl-cancel" ${deleting ? 'disabled' : ''}>Cancel</button>
        <button type="button" class="btn-pill-dark btn-sm" id="dcpl-confirm" style="background:var(--danger);border-color:var(--danger);" ${deleting ? 'disabled' : ''}>${deleting ? 'Deleting...' : 'Delete Couple &amp; History'}</button>
      </div>
    `);

    document.getElementById('dcpl-cancel')?.addEventListener('click', closeModal);
    document.getElementById('dcpl-confirm')?.addEventListener('click', async () => {
      if (deleting) return;
      deleting = true;
      errorMsg = '';
      renderModal();
      const res = await store.deleteCouple(client.id, couple.id);
      deleting = false;
      if (res?.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      closeModal();
    });
  };

  renderModal();
}

export function openDeleteClientModal(client) {
  if (!client) return;
  let deleting = false;
  let errorMsg = '';
  const coupleCount = (client.couples || []).length;

  const renderModal = () => {
    mountModal(`
      <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:var(--danger);">Delete Client?</h2>
      <p style="margin:0 0 12px;font-size:13px;color:var(--ink-soft);line-height:1.5;">
        This will permanently delete <strong>${escapeHtml(client.name)}</strong>, <strong>all ${coupleCount} couple${coupleCount === 1 ? '' : 's'}</strong> under this client, all their Couple Portal links &amp; wishlists, and <strong>all song usage history tied to this client</strong>.
      </p>
      <p style="margin:0 0 12px;font-size:12.5px;color:var(--ink-soft);">
        If you add a client with the same name later, they will start completely fresh with zero leftover song history.
      </p>
      ${errorMsg ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
        <button type="button" class="btn-pill-outline btn-sm" id="dcli-cancel" ${deleting ? 'disabled' : ''}>Cancel</button>
        <button type="button" class="btn-pill-dark btn-sm" id="dcli-confirm" style="background:var(--danger);border-color:var(--danger);" ${deleting ? 'disabled' : ''}>${deleting ? 'Deleting...' : 'Delete Client &amp; All Data'}</button>
      </div>
    `);

    document.getElementById('dcli-cancel')?.addEventListener('click', closeModal);
    document.getElementById('dcli-confirm')?.addEventListener('click', async () => {
      if (deleting) return;
      deleting = true;
      errorMsg = '';
      renderModal();
      const res = await store.deleteClient(client.id);
      deleting = false;
      if (res?.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      closeModal();
    });
  };

  renderModal();
}

export function openPrebuiltPlaylistModal(playlistId) {
  const pl = store.state.prebuiltPlaylists.find((p) => p.id === playlistId);
  if (!pl) return;
  let lastHydrationKey = '';

  const render = () => {
    const current = store.state.prebuiltPlaylists.find((p) => p.id === playlistId);
    if (!current) {
      closeModal();
      return;
    }
    const missingIds = (current.trackIds || []).filter((id) => id && !store.state.tracks.some((t) => t.id === id));
    if (missingIds.length && !store.isCurator() && store.userId) {
      const hKey = `${playlistId}:${missingIds.slice().sort().join(',')}`;
      if (lastHydrationKey !== hKey) {
        lastHydrationKey = hKey;
        store.ensureTracksByIds(missingIds).then((res) => {
          if (res?.added > 0) render();
        }).catch(() => {});
      }
    }
    const tracks = current.trackIds.map((id) => store.state.tracks.find((t) => t.id === id)).filter(Boolean);
    const isCurator = store.isCurator();

    mountModal(
      `
      <div style="display:flex;align-items:center;gap:16px;margin-bottom:18px;padding-right:28px;">
        <div style="width:76px;height:76px;border-radius:8px;background:${current.gradient};overflow:hidden;flex-shrink:0;">
          ${current.thumbnail ? `<img src="${escapeHtml(current.thumbnail)}" alt="" loading="lazy" decoding="async" style="width:100%;height:100%;object-fit:cover;" />` : ''}
        </div>
        <div>
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-soft);">${escapeHtml(current.tag)}</div>
          <h2 style="margin:4px 0 2px;font-size:20px;font-weight:700;">${escapeHtml(current.title)}</h2>
          <div class="inline-meta-muted">${tracks.length} track(s)</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;">
        ${
          tracks.length === 0
            ? `<div style="font-size:13px;color:var(--ink-soft);padding:14px 0;">No tracks in this playlist yet.${isCurator ? ' Add songs from Explore Tracks using the + button.' : ''}</div>`
            : tracks
                .map(
                  (t) => `
              <div class="open-list-row" style="padding:10px 6px;">
                <div>
                  <div style="font-weight:700;font-size:13.5px;">${escapeHtml(t.title)}</div>
                  <div style="font-size:12px;color:var(--ink-soft);">${escapeHtml(t.artist)} · ${escapeHtml(t.duration)}</div>
                </div>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="btn-pill-outline btn-sm prebuilt-play-btn" data-track-id="${t.id}">Play</button>
                  <button type="button" class="btn-pill-dark btn-sm prebuilt-use-btn" data-track-id="${t.id}">Use</button>
                  ${isCurator ? `<button type="button" class="btn-pill-outline btn-sm prebuilt-rem-btn" data-track-id="${t.id}" style="color:var(--danger);">✕</button>` : ''}
                </div>
              </div>
            `
                )
                .join('')
        }
      </div>
    `,
      { wide: true }
    );

    document.querySelectorAll('.prebuilt-play-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        closeModal();
        store.openNowPlaying(btn.dataset.trackId, 'auto', { handcraftedPlaylistId: playlistId });
      });
    });

    document.querySelectorAll('.prebuilt-use-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        openUseTrackModal(btn.dataset.trackId);
      });
    });

    document.querySelectorAll('.prebuilt-rem-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.removeTrackFromPrebuiltPlaylist(playlistId, btn.dataset.trackId);
        render();
      });
    });
  };

  render();
}
