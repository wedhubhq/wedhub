import { resetOnboardingDraft } from '../pages/onboarding.js';
import { store } from '../services/store.js';
import { supabase } from '../services/supabaseClient.js';
import { ANIMATED_CHARACTERS, renderUserAvatar } from '../utils/avatars.js';
import { icons } from '../utils/icons.js';
import { compressImageFile } from '../utils/imageCompress.js';
import { escapeHtml } from './trackRow.js';

const modalRoot = () => document.getElementById('modal-root');

export function closeModal() {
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
}

export function openSignInModal({ staffMode = false, initialEmail = '', inviteToken = '' } = {}) {
  let otpSent = false;
  let sending = false;
  let routeError = '';
  let typedEmail = initialEmail || (staffMode ? 'wedhubhq@gmail.com' : '');
  if (inviteToken) {
    store.setPendingInviteToken(inviteToken);
  }

  const renderInner = () => {
    mountModal(
      `
      <div style="text-align:center;margin-bottom:20px;">
        <h2 style="margin:0;font-size:22px;font-weight:700;letter-spacing:-0.02em;">
          ${staffMode ? 'WedHub Team Sign In' : inviteToken ? 'Accept Studio Invite' : 'Sign in to WedHub'}
        </h2>
        <p style="margin:6px 0 0;font-size:13px;opacity:0.75;">
          ${
            inviteToken
              ? 'Sign in with your invited email to join your team automatically.'
              : staffMode
              ? 'Enter your invited WedHub team email for a login code.'
              : 'Enter your email to receive a one-time code or login link.'
          }
        </p>
      </div>

      ${
        routeError
          ? `
        <div style="padding:12px 14px;border-radius:10px;background:rgba(245,158,11,0.16);border:1px solid rgba(251,191,36,0.35);color:#fef3c7;font-size:12.5px;line-height:1.5;margin-bottom:14px;">
          <div>${escapeHtml(routeError)}</div>
          <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">
            ${
              !staffMode
                ? `<button type="button" class="btn-pill-dark btn-sm" id="switch-to-staff-login" style="background:#ffffff;color:#14161b;border-color:#ffffff;">Use Staff Login</button>`
                : `<button type="button" class="btn-pill-dark btn-sm" id="switch-to-customer-login" style="background:#ffffff;color:#14161b;border-color:#ffffff;">Use Get Started</button>`
            }
          </div>
        </div>`
          : ''
      }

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
        <button type="submit" class="btn-pill-dark" id="auth-submit-btn" style="width:100%;margin-top:6px;background:#ffffff;color:#14161b;border-color:#ffffff;" ${sending ? 'disabled' : ''}>
          ${sending ? 'Please wait...' : otpSent ? 'Verify & Continue' : 'Send Login Code'}
        </button>
      </form>
      `,
      { blurLanding: true, dark: true }
    );

    document.getElementById('switch-to-staff-login')?.addEventListener('click', () => {
      openSignInModal({ staffMode: true, initialEmail: typedEmail, inviteToken });
    });
    document.getElementById('switch-to-customer-login')?.addEventListener('click', () => {
      openSignInModal({ staffMode: false, initialEmail: '', inviteToken: '' });
    });

    const requestOtp = async (email) => {
      if (!email || sending) return;
      routeError = '';
      sending = true;
      renderInner();

      const staffCheck = await store.checkStaffLoginRoute(email);
      if (!staffMode && !inviteToken && staffCheck?.is_staff) {
        sending = false;
        routeError =
          'This email is registered as Wedhub Curator Staff. Please use the Staff Login portal. To create a customer studio account, sign up with a different email.';
        renderInner();
        return;
      }
      if (staffMode && staffCheck && !staffCheck.is_staff) {
        sending = false;
        routeError =
          'This email is not registered as WedHub Curator Staff. Please use Get Started to sign in as a customer or studio.';
        renderInner();
        return;
      }

      try {
        if (staffMode) sessionStorage.setItem('wedhub_staff_login', '1');
        else sessionStorage.removeItem('wedhub_staff_login');
      } catch {
        // Ignore storage restrictions
      }

      const redirectUrl = inviteToken
        ? `${window.location.origin}/?${staffMode ? 'staff=1&' : ''}invite=${encodeURIComponent(inviteToken)}`
        : staffMode
        ? `${window.location.origin}/?staff=1`
        : window.location.origin;
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: {
          shouldCreateUser: true,
          emailRedirectTo: redirectUrl
        }
      });
      sending = false;
      if (error) {
        store.toast(error.message || 'Could not send login email.');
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
        sending = false;
        store.toast(error?.message || 'Invalid or expired code.');
        renderInner();
        return;
      }
      resetOnboardingDraft();
      const hydrated = await store.hydrateFromSupabase(data.session);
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

export function openAccountModal(initialTab = 'account') {
  let tab = initialTab;
  let draftAvatar = { ...(store.state.user.avatar || { type: 'character', value: 'char-director' }) };
  let draftStudioLogo = store.state.user.studioLogoUrl || '';
  let deleteConfirmOpen = false;
  let deleteConfirmText = '';
  let deleteError = '';
  let deletingAccount = false;
  let betaCodeInput = '';
  let betaCodeStatus = null;
  let redeemingCode = false;

  const render = () => {
    const { user } = store.state;
    const plan = store.getPlan();
    const plans = store.getAllPlans();
    const canEditStudioLogo = user.role === 'studio_admin' || user.role === 'individual_editor' || store.isWedHubAdmin();

    mountModal(
      `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:18px;padding-right:32px;">
        <div>
          <h2 style="margin:0;font-size:20px;font-weight:700;">Account &amp; Plan</h2>
          <p style="margin:4px 0 0;font-size:12.5px;color:var(--ink-soft);">${escapeHtml(user.email)} · ${escapeHtml(store.getRoleLabel())}</p>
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
            ${renderUserAvatar({ name: user.name, avatar: draftAvatar }, 56)}
          </div>
          <div style="flex:1;min-width:200px;">
            <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
              Upload Photo
              <input type="file" id="acc-avatar-upload" accept="image/*" style="display:none;" />
            </label>
            <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">
              ${ANIMATED_CHARACTERS.map(
                (ch) => `
                <button type="button" class="char-mini-btn ${draftAvatar.type === 'character' && draftAvatar.value === ch.id ? 'is-selected' : ''}" data-char-id="${ch.id}">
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
              <input class="field-input" id="acc-name" value="${escapeHtml(user.name)}" required />
            </div>
            <div class="field-group">
              <label class="field-label">Phone Number</label>
              <input class="field-input" id="acc-phone" value="${escapeHtml(user.phone)}" />
            </div>
          </div>
          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label">Email</label>
              <input class="field-input" id="acc-email" value="${escapeHtml(user.email)}" disabled />
            </div>
            <div class="field-group">
              <label class="field-label">Studio / Brand</label>
              <input class="field-input" id="acc-agency" value="${escapeHtml(user.agency)}" />
            </div>
          </div>
          <div class="field-group">
            <label class="field-label">Current Plan</label>
            <input class="field-input" value="${escapeHtml(plan.name)}" disabled />
          </div>
          ${
            canEditStudioLogo
              ? `
            <div class="field-group">
              <label class="field-label">Studio Logo</label>
              <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                ${
                  draftStudioLogo
                    ? `<img src="${escapeHtml(draftStudioLogo)}" alt="Studio logo" style="height:36px;width:36px;object-fit:cover;border-radius:8px;border:1px solid var(--line-soft);" />`
                    : `<span style="font-size:12px;color:var(--ink-soft);">No studio logo uploaded</span>`
                }
                <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
                  Upload Studio Logo
                  <input type="file" id="acc-studio-logo-upload" accept="image/*" style="display:none;" />
                </label>
              </div>
            </div>`
              : ''
          }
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
              This permanently removes your login, profile, personal playlists, and favourites. Studio owners must remove other team members before deleting.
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
        <div class="card-surface" style="margin-bottom:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--ink-soft);">Active Plan</div>
              <div style="font-size:17px;font-weight:700;margin-top:2px;">${escapeHtml(plan.name)}</div>
              <div style="font-size:12.5px;color:var(--ink-soft);margin-top:4px;">${escapeHtml(plan.summary)}</div>
            </div>
            <span class="mini-tag">${escapeHtml(user.billing?.status || plan.shortLabel)}</span>
          </div>
        </div>

        ${
          !store.isCurator()
            ? `
          <form id="redeem-beta-code-form" class="card-surface" style="margin-bottom:14px;padding:14px;">
            <div style="font-weight:700;font-size:13.5px;margin-bottom:4px;">Beta Invite Code</div>
            <div style="font-size:12px;color:var(--ink-soft);margin-bottom:10px;">Have a beta invite code? Enter it below to unlock your Pro beta tier.</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <input class="field-input" id="beta-code-input" value="${escapeHtml(betaCodeInput)}" placeholder="Enter invite code" style="flex:1;min-width:170px;text-transform:uppercase;" autocomplete="off" required />
              <button type="submit" class="btn-pill-dark btn-sm" ${redeemingCode ? 'disabled' : ''}>${redeemingCode ? 'Applying...' : 'Redeem Code'}</button>
            </div>
            ${
              betaCodeStatus
                ? `<div style="margin-top:8px;font-size:12px;font-weight:600;color:${betaCodeStatus.ok ? 'var(--success)' : 'var(--danger)'};">${escapeHtml(betaCodeStatus.text)}</div>`
                : ''
            }
          </form>`
            : ''
        }

        <div style="display:flex;flex-direction:column;gap:10px;">
          ${Object.values(plans)
            .map((p) => {
              const isActive = user.plan === p.id;
              return `
            <div class="card-surface" style="padding:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;${isActive ? 'border-color:#14161b;background:rgba(255,255,255,0.85);' : ''}">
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

    document.querySelectorAll('.char-mini-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        draftAvatar = { type: 'character', value: btn.dataset.charId };
        render();
      });
    });

    document.getElementById('acc-avatar-upload')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const compressed = await compressImageFile(file, 240, 0.8);
        draftAvatar = { type: 'upload', value: compressed };
        render();
      } catch {
        store.toast('Could not load image.');
      }
    });

    document.getElementById('acc-studio-logo-upload')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        draftStudioLogo = await compressImageFile(file, 320, 0.85);
        render();
      } catch {
        store.toast('Could not load studio logo.');
      }
    });

    document.getElementById('account-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      store.updateAccount({
        name: document.getElementById('acc-name').value.trim(),
        phone: document.getElementById('acc-phone').value.trim(),
        agency: document.getElementById('acc-agency').value.trim(),
        avatar: draftAvatar,
        studioLogoUrl: draftStudioLogo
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
      if (res?.ok) {
        betaCodeInput = '';
        betaCodeStatus = { ok: true, text: 'Beta invite code applied. Your plan is now active.' };
      } else {
        betaCodeStatus = { ok: false, text: res?.error || 'Could not apply invite code.' };
      }
      render();
    });
  };

  render();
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

  if (!track) return;

  let selectedClientId = presetClient?.clientId || store.state.clients[0]?.id || '';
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
    const events = store.state.taxonomies.events;
    const activeClient = clients.find((c) => c.id === selectedClientId);
    const couples = activeClient?.couples || [];
    if (!couples.some((cp) => cp.id === selectedCoupleId)) {
      selectedCoupleId = couples[0]?.id || '';
    }

    if (selectedClientId && serverHistoryKey !== `${track.id}:${selectedClientId}`) {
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
    const limits = store.getLimits();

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
        !loggedEntry
          ? clients.length === 0
            ? `
          <div class="card-surface" style="text-align:center;padding:24px;">
            <p style="margin:0 0 12px;font-size:13.5px;color:var(--ink-soft);">Add a client in <strong>Studio</strong> first so we can log which project uses this track.</p>
            <button type="button" class="btn-pill-dark btn-sm" id="goto-studio-for-client">Go to Studio</button>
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
                  <strong style="color:var(--danger);">Red Alert · Used ${effectiveDays} days ago for ${escapeHtml(activeClient?.name || 'this client')}.</strong>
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
                  <strong>Amber Notice · Used ${effectiveDays} days ago for ${escapeHtml(activeClient?.name || 'this client')}.</strong>
                  <div style="font-size:12px;margin-top:2px;">Logged on ${escapeHtml(latestMatch.usedAt)} (${escapeHtml(latestMatch.event)}).</div>
                </div>
              </div>
            </div>`
              : clientUsages.length > 0
              ? `
            <div class="alert-banner alert-banner--success" style="margin-bottom:14px;">
              <div><strong>Green · Safe to reuse</strong> — last used ${effectiveDays ?? '90+'} days ago (${clientUsages.length} past log${clientUsages.length > 1 ? 's' : ''}) for <strong>${escapeHtml(activeClient?.name)}</strong>.</div>
            </div>`
              : `
            <div class="alert-banner alert-banner--success" style="margin-bottom:14px;">
              <div><strong>Green</strong> — Not used before for <strong>${escapeHtml(activeClient?.name || 'this client')}</strong>.</div>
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
                    return `
                      <div style="font-size:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;padding-bottom:5px;border-bottom:1px solid rgba(22,24,29,0.08);">
                        <div><strong>${escapeHtml(cl?.name || 'Client')}</strong>${cp ? ` · ${escapeHtml(cp.names)}` : ''} <span style="color:var(--ink-soft);">(${escapeHtml(u.event)}${u.filmNote ? ` — ${escapeHtml(u.filmNote)}` : ''})</span></div>
                        <div style="display:flex;align-items:center;gap:6px;white-space:nowrap;">
                          <span style="color:var(--ink-muted);">${escapeHtml(u.usedAt)}</span>
                          <button type="button" class="btn-pill-outline btn-sm edit-usage-btn" data-usage-id="${u.id}" data-note="${escapeHtml(u.filmNote || '')}" style="padding:2px 6px;font-size:10.5px;">Edit</button>
                          <button type="button" class="btn-pill-outline btn-sm delete-usage-btn" data-usage-id="${u.id}" style="padding:2px 6px;font-size:10.5px;color:var(--danger);">Delete</button>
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
    document.querySelectorAll('.delete-usage-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.deleteUsageLog(btn.dataset.usageId);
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
              return `
                <button type="button" class="card-surface add-pl-pick" data-kind="user" data-pl-id="${pl.id}" data-pl-name="${escapeHtml(pl.name)}" style="padding:11px 14px;display:flex;justify-content:space-between;align-items:center;text-align:left;width:100%;">
                  <div>
                    <div style="font-weight:700;font-size:13.5px;">${escapeHtml(pl.name)}</div>
                    <div style="font-size:11.5px;color:var(--ink-soft);text-transform:uppercase;">${pl.type} · ${pl.trackIds.length} tracks</div>
                  </div>
                  <span class="mini-tag ${added ? 'mini-tag--repeat' : ''}">${added ? 'Added' : '+ Add'}</span>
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
          <div class="field-label" style="margin-bottom:8px;">Pre-Built Playlists (WedHub)</div>
          ${
            prebuilt.length === 0
              ? `<div style="font-size:12.5px;color:var(--ink-soft);margin-bottom:8px;">No pre-built playlists yet.</div>`
              : `<div style="display:flex;flex-direction:column;gap:8px;">
                  ${prebuilt
                    .map((pl) => {
                      const added = pl.trackIds.includes(track.id);
                      return `
                        <button type="button" class="card-surface add-pl-pick" data-kind="prebuilt" data-pl-id="${pl.id}" data-pl-name="${escapeHtml(pl.title)}" style="padding:11px 14px;display:flex;justify-content:space-between;align-items:center;text-align:left;width:100%;">
                          <div>
                            <div style="font-weight:700;font-size:13.5px;">${escapeHtml(pl.title)}</div>
                            <div style="font-size:11.5px;color:var(--ink-soft);">PRE-BUILT · ${pl.trackIds.length} tracks</div>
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
        <label class="field-label">${isAdmin ? 'Create Personal or Pre-Built Playlist' : 'Create New Personal Playlist'}</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input class="field-input" id="quick-pl-name" placeholder="Playlist name..." style="flex:1;min-width:160px;" required />
          ${
            isAdmin
              ? `<select class="field-select" id="quick-pl-kind" style="width:auto;">
                  <option value="personal">Personal</option>
                  <option value="prebuilt">Pre-Built</option>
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
      if (kind === 'prebuilt' && isAdmin) {
        const res = store.curatePrebuiltPlaylist({ title: name, tag: 'CURATED', trackIds: [track.id] });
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
          ? `<div class="card-surface">No couple portals yet. Add a client &amp; couple in <strong>Studio</strong>, then create a portal in <strong>Couple Portal</strong>.</div>`
          : `
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${portals
            .map((cp) => {
              const inList =
                cp.wishlistTrackIds.includes(track.id) ||
                (cp.proposedTracks || []).some((p) => p.trackId === track.id);
              return `
                <button type="button" class="card-surface add-cp-pick" data-cp-id="${cp.id}" style="padding:12px 14px;display:flex;justify-content:space-between;align-items:center;text-align:left;width:100%;">
                  <div>
                    <div style="font-weight:700;font-size:14px;">${escapeHtml(cp.coupleNames)}</div>
                    <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(cp.clientName)} · PIN ${escapeHtml(cp.pin)}</div>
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

export function openPrebuiltPlaylistModal(playlistId) {
  const pl = store.state.prebuiltPlaylists.find((p) => p.id === playlistId);
  if (!pl) return;

  const render = () => {
    const current = store.state.prebuiltPlaylists.find((p) => p.id === playlistId);
    if (!current) {
      closeModal();
      return;
    }
    const tracks = current.trackIds.map((id) => store.state.tracks.find((t) => t.id === id)).filter(Boolean);
    const isCurator = store.isCurator();

    mountModal(
      `
      <div style="display:flex;align-items:center;gap:16px;margin-bottom:18px;padding-right:28px;">
        <div style="width:76px;height:76px;border-radius:14px;background:${current.gradient};overflow:hidden;flex-shrink:0;">
          ${current.thumbnail ? `<img src="${escapeHtml(current.thumbnail)}" alt="" style="width:100%;height:100%;object-fit:cover;" />` : ''}
        </div>
        <div>
          <span class="mini-tag">${escapeHtml(current.tag)}</span>
          <h2 style="margin:6px 0 2px;font-size:20px;font-weight:700;">${escapeHtml(current.title)}</h2>
          <div style="font-size:12.5px;color:var(--ink-soft);">${tracks.length} track(s)</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        ${
          tracks.length === 0
            ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">No tracks in this playlist yet.${isCurator ? ' Add songs from Explore Tracks using the + button.' : ''}</div>`
            : tracks
                .map(
                  (t) => `
              <div class="card-surface" style="padding:10px 14px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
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
        store.openNowPlaying(btn.dataset.trackId);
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
