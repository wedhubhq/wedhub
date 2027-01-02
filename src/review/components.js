import { supabase } from '../services/supabaseClient.js';
import { escapeHtml, formatStatusLabel, safeHttpUrl } from './utils.js';

export const reviewIcons = {
  arrowRight: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M13 6l6 6-6 6"/></svg>`,
  instagram: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="5" ry="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"/></svg>`,
  mail: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>`,
  menu: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/></svg>`,
  users: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  couple: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/></svg>`,
  shield: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
  sliders: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>`,
  search: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>`,
  copy: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  film: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/><line x1="17" y1="17" x2="22" y2="17"/></svg>`
};

export function renderReviewLogo({ size = 'nav', logoUrl = '' } = {}) {
  const isHero = size === 'hero';
  const safeLogo = safeHttpUrl(logoUrl);
  const src = safeLogo || '/assets/logo-black-trimmed.png';
  const autoClass = safeLogo ? '' : 'brand-mark-img--auto-invert';
  return `
    <span class="brand-lockup ${isHero ? 'brand-lockup--hero' : ''}">
      <img
        src="${escapeHtml(src)}"
        alt="wedhub review logo"
        class="brand-mark-img ${isHero ? 'brand-mark-img--hero' : 'brand-mark-img--nav'} ${autoClass}"
      />
      <span class="brand-wordmark ${isHero ? 'brand-wordmark--hero' : 'brand-wordmark--nav'}" aria-label="wedhub review">wedhub<span class="brand-sublabel" aria-hidden="true">review</span></span>
    </span>
  `;
}

export function renderStatusBadge(status = 'pending') {
  const safeStatus = String(status || 'pending').replace(/[^a-z_]/gi, '').toLowerCase() || 'pending';
  return `<span class="review-status-pill review-status-pill--${escapeHtml(safeStatus)}">${escapeHtml(formatStatusLabel(safeStatus))}</span>`;
}

export function showToast(message = '', type = 'info') {
  const root = document.getElementById('review-toast-root');
  if (!root || !message) return;
  const el = document.createElement('div');
  el.className = 'toast-item';
  if (type === 'error') el.style.borderLeft = '3px solid #f87171';
  if (type === 'success') el.style.borderLeft = '3px solid #34d399';
  el.textContent = String(message);
  root.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3600);
}

export function closeReviewModal() {
  const root = document.getElementById('review-modal-root');
  if (root) root.innerHTML = '';
  const landing = document.querySelector('.landing-page');
  if (landing) landing.classList.remove('is-blurred');
}

export function mountReviewModal(innerHtml, { wide = false, blurLanding = false, dismissible = true } = {}) {
  const root = document.getElementById('review-modal-root');
  if (!root) return;
  if (blurLanding) {
    const landing = document.querySelector('.landing-page');
    if (landing) landing.classList.add('is-blurred');
  }

  const existingBody = document.getElementById('review-modal-body');
  const existingCard = document.getElementById('review-modal-card');
  const existingBackdrop = document.getElementById('review-modal-backdrop');
  if (existingBody && existingCard && existingBackdrop && existingBackdrop.dataset.dismissible === String(dismissible)) {
    existingCard.className = `modal-card modal-card--settled modal-card--dark ${wide ? 'modal-card--wide' : ''}`;
    existingBody.innerHTML = innerHtml;
    return;
  }

  root.innerHTML = `
    <div class="modal-backdrop" id="review-modal-backdrop" data-dismissible="${dismissible ? 'true' : 'false'}">
      <div id="review-modal-card" class="modal-card modal-card--dark ${wide ? 'modal-card--wide' : ''}" role="dialog" aria-modal="true">
        ${dismissible ? `<button type="button" class="modal-close-btn" id="review-modal-close" aria-label="Close">✕</button>` : ''}
        <div id="review-modal-body">${innerHtml}</div>
      </div>
    </div>
  `;
  if (dismissible) {
    document.getElementById('review-modal-close')?.addEventListener('click', closeReviewModal);
    document.getElementById('review-modal-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'review-modal-backdrop') closeReviewModal();
    });
  }
}

export function openReviewSignInModal({
  title = 'Sign in to WedHub',
  subtitle = 'Continue with Google or enter your email for a one-time code.',
  blurLanding = false,
  inviteToken = '',
  onSuccess = null
} = {}) {
  const effectiveTitle = inviteToken ? 'Accept Studio Invite' : title;
  const effectiveSubtitle = inviteToken
    ? 'Sign in with your invited email to join this studio on WedHub Review.'
    : subtitle;
  const getInviteRedirectUrl = () =>
    inviteToken
      ? `${window.location.origin}/?invite=${encodeURIComponent(inviteToken)}`
      : window.location.origin;
  let showEmailOtp = false;
  let otpSent = false;
  let sending = false;
  let typedEmail = '';
  let errorMsg = '';

  const render = () => {
    mountReviewModal(
      `
      <div style="text-align:center;margin-bottom:18px;">
        <h2 style="margin:0;font-size:22px;font-weight:700;letter-spacing:-0.02em;">${escapeHtml(effectiveTitle)}</h2>
        <p style="margin:6px 0 0;font-size:13px;opacity:0.75;">${escapeHtml(effectiveSubtitle)}</p>
      </div>

      ${
        errorMsg
          ? `
        <div style="padding:10px 12px;border-radius:10px;background:rgba(239,68,68,0.18);border:1px solid rgba(248,113,113,0.4);color:#fee2e2;font-size:12.5px;line-height:1.45;margin-bottom:14px;">
          ${escapeHtml(errorMsg)}
        </div>`
          : ''
      }

      <button type="button" id="rev-google-btn" class="btn-pill-dark" style="width:100%;display:flex;align-items:center;justify-content:center;gap:10px;margin-bottom:14px;" ${sending ? 'disabled' : ''}>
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
      <form id="rev-otp-form">
        <div class="field-group">
          <label class="field-label">Email Address</label>
          <div style="display:flex;gap:8px;">
            <input class="field-input" type="email" id="rev-otp-email" value="${escapeHtml(typedEmail)}" placeholder="you@studio.com" required />
            ${
              otpSent
                ? `<button type="button" class="btn-pill-outline btn-sm" id="rev-resend-otp-btn">Resend</button>`
                : ''
            }
          </div>
        </div>
        ${
          otpSent
            ? `
          <div class="field-group">
            <label class="field-label">One-Time Code</label>
            <input class="field-input" type="text" inputmode="numeric" id="rev-otp-code" maxlength="8" placeholder="Enter 6-digit code from email" autocomplete="one-time-code" required />
            <div style="font-size:11.5px;opacity:0.72;margin-top:6px;">
              Check your inbox (and spam folder) and enter the verification code.
            </div>
          </div>`
            : ''
        }
        <button type="submit" class="btn-pill-dark" id="rev-auth-submit-btn" style="width:100%;margin-top:6px;" ${sending ? 'disabled' : ''}>
          ${sending ? 'Please wait...' : otpSent ? 'Verify & Continue' : 'Send Login Code'}
        </button>
      </form>`
          : `
      <button type="button" id="rev-show-email-otp-btn" class="btn-pill-outline btn-sm" style="width:100%;height:40px;" ${sending ? 'disabled' : ''}>
        Sign in with Email OTP
      </button>`
      }
      `,
      { blurLanding }
    );

    document.getElementById('rev-show-email-otp-btn')?.addEventListener('click', () => {
      showEmailOtp = true;
      render();
      document.getElementById('rev-otp-email')?.focus();
    });

    document.getElementById('rev-google-btn')?.addEventListener('click', () => {
      if (sending) return;
      sending = true;
      errorMsg = '';
      render();
      window.location.assign(
        inviteToken
          ? `/api/auth/google?invite=${encodeURIComponent(inviteToken)}`
          : '/api/auth/google'
      );
    });

    const requestOtp = async (email) => {
      if (!email || sending) return;
      errorMsg = '';
      sending = true;
      render();
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: {
          shouldCreateUser: true,
          emailRedirectTo: getInviteRedirectUrl()
        }
      });
      sending = false;
      if (error) {
        errorMsg = error.message || 'Could not send login email.';
        showToast(errorMsg, 'error');
        render();
        return;
      }
      otpSent = true;
      showToast(`Verification code sent to ${email}.`, 'success');
      render();
    };

    document.getElementById('rev-resend-otp-btn')?.addEventListener('click', () => {
      typedEmail = document.getElementById('rev-otp-email')?.value.trim() || typedEmail;
      requestOtp(typedEmail);
    });

    document.getElementById('rev-otp-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      typedEmail = document.getElementById('rev-otp-email')?.value.trim() || '';
      if (!otpSent) {
        await requestOtp(typedEmail);
        return;
      }
      const token = (document.getElementById('rev-otp-code')?.value || '').replace(/\s+/g, '');
      if (!token) return;
      sending = true;
      errorMsg = '';
      render();

      try {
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
        if (error || !data?.session) throw error || new Error('Invalid or expired verification code.');
        closeReviewModal();
        showToast('Signed in.', 'success');
        if (typeof onSuccess === 'function') onSuccess();
      } catch (err) {
        sending = false;
        errorMsg = err?.message || 'Invalid or expired verification code.';
        showToast(errorMsg, 'error');
        render();
      }
    });
  };

  render();
}

export function bindFourDigitPinInput(inputEl) {
  if (!inputEl) return;
  const clamp = () => {
    const cleaned = String(inputEl.value || '').replace(/\D/g, '').slice(0, 4);
    if (inputEl.value !== cleaned) inputEl.value = cleaned;
  };
  inputEl.addEventListener('input', clamp);
  clamp();
}

export function renderPinGateCard({
  title = 'Review Link',
  subtitle = 'Enter your 4-digit PIN to watch and leave feedback.',
  error = '',
  locked = false
} = {}) {
  return `
    <div class="pin-gate-card">
      <h1 style="margin:0 0 8px;font-size:24px;font-weight:700;color:var(--ink,#f0f0f0);">${escapeHtml(title)}</h1>
      <p style="margin:0 0 18px;font-size:13px;color:var(--ink-soft,#9a9a9a);">${escapeHtml(subtitle)}</p>
      ${
        error
          ? `<div style="padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.16);border:1px solid rgba(248,113,113,0.35);color:#fecaca;font-size:12.5px;margin-bottom:14px;">${escapeHtml(error)}</div>`
          : ''
      }
      <form id="review-pin-form">
        <input
          class="field-input"
          id="review-pin-input"
          type="password"
          inputmode="numeric"
          pattern="[0-9]{4}"
          autocomplete="one-time-code"
          maxlength="4"
          placeholder="••••"
          style="text-align:center;font-size:22px;font-weight:700;letter-spacing:0.35em;max-width:210px;margin:0 auto 14px;"
          ${locked ? 'disabled' : 'required'}
        />
        <div>
          <button type="submit" class="review-btn review-btn--primary" ${locked ? 'disabled' : ''}>
            ${locked ? 'Temporarily Paused' : 'Unlock Cut'}
          </button>
        </div>
      </form>
    </div>
  `;
}
