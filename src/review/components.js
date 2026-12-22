import { supabase } from '../services/supabaseClient.js';
import { escapeHtml, formatStatusLabel, safeHttpUrl } from './utils.js';

export const reviewIcons = {
  arrowRight: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M13 6l6 6-6 6"/></svg>`,
  instagram: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="5" ry="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"/></svg>`,
  mail: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>`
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

export function mountReviewModal(innerHtml, { wide = false, blurLanding = false } = {}) {
  const root = document.getElementById('review-modal-root');
  if (!root) return;
  if (blurLanding) {
    const landing = document.querySelector('.landing-page');
    if (landing) landing.classList.add('is-blurred');
  }
  root.innerHTML = `
    <div class="modal-backdrop" id="review-modal-backdrop">
      <div class="modal-card modal-card--dark modal-card--settled ${wide ? 'modal-card--wide' : ''}" role="dialog" aria-modal="true">
        <button type="button" class="modal-close-btn" id="review-modal-close" aria-label="Close">✕</button>
        <div id="review-modal-body">${innerHtml}</div>
      </div>
    </div>
  `;
  document.getElementById('review-modal-close')?.addEventListener('click', closeReviewModal);
  document.getElementById('review-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'review-modal-backdrop') closeReviewModal();
  });
}

export function openReviewSignInModal({
  title = 'Sign in to WedHub Review',
  subtitle = 'Continue with Google or request a one-time email code.',
  blurLanding = false,
  onSuccess = null
} = {}) {
  let otpSent = false;
  let sending = false;
  let email = '';
  let errorMsg = '';

  const render = () => {
    mountReviewModal(
      `
      <div style="text-align:center;margin-bottom:18px;">
        <h2 style="margin:0;font-size:20px;font-weight:700;color:#f0f0f0;">${escapeHtml(title)}</h2>
        <p style="margin:6px 0 0;font-size:13px;color:#9a9a9a;">${escapeHtml(subtitle)}</p>
      </div>
      ${errorMsg ? `<div style="padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.16);border:1px solid rgba(248,113,113,0.35);color:#fecaca;font-size:12.5px;margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <button type="button" id="rev-google-btn" class="btn-pill-dark" style="width:100%;margin-bottom:12px;" ${sending ? 'disabled' : ''}>
        Continue with Google
      </button>
      <div style="text-align:center;font-size:11px;color:#767676;margin:8px 0 12px;text-transform:uppercase;letter-spacing:0.08em;">or</div>
      <form id="rev-otp-form">
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Email Address</label>
          <input class="field-input" type="email" id="rev-otp-email" value="${escapeHtml(email)}" placeholder="you@studio.com" required />
        </div>
        ${
          otpSent
            ? `
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">One-Time Code</label>
            <input class="field-input" type="text" inputmode="numeric" id="rev-otp-code" maxlength="8" placeholder="6-digit code" autocomplete="one-time-code" required />
          </div>`
            : ''
        }
        <button type="submit" class="review-btn" style="width:100%;" ${sending ? 'disabled' : ''}>
          ${sending ? 'Please wait...' : otpSent ? 'Verify Code' : 'Send Email Code'}
        </button>
      </form>
    `,
      { blurLanding }
    );

    document.getElementById('rev-google-btn')?.addEventListener('click', () => {
      window.location.assign('/api/auth/google');
    });

    document.getElementById('rev-otp-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (sending) return;
      errorMsg = '';
      email = String(document.getElementById('rev-otp-email')?.value || '').trim();
      if (!email) return;

      sending = true;
      render();

      try {
        if (!otpSent) {
          const { error } = await supabase.auth.signInWithOtp({ email });
          if (error) throw error;
          otpSent = true;
          showToast('Verification code sent to your email.', 'success');
        } else {
          const token = String(document.getElementById('rev-otp-code')?.value || '').trim();
          const { error } = await supabase.auth.verifyOtp({ email, token, type: 'email' });
          if (error) throw error;
          closeReviewModal();
          showToast('Signed in.', 'success');
          if (typeof onSuccess === 'function') onSuccess();
          return;
        }
      } catch (err) {
        errorMsg = err?.message || 'Could not sign in. Please try again.';
      } finally {
        sending = false;
        render();
      }
    });
  };

  render();
}

export function renderPinGateCard({
  title = 'Review Link',
  subtitle = 'Enter your 4-digit PIN to watch and leave feedback.',
  error = '',
  locked = false
} = {}) {
  return `
    <div class="pin-gate-card">
      <h1 style="margin:0 0 8px;font-size:24px;font-weight:700;color:#f0f0f0;">${escapeHtml(title)}</h1>
      <p style="margin:0 0 18px;font-size:13px;color:#9a9a9a;">${escapeHtml(subtitle)}</p>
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
          maxlength="8"
          placeholder="••••"
          style="text-align:center;font-size:22px;font-weight:700;letter-spacing:0.35em;max-width:190px;margin:0 auto 14px;background:#141414;border-color:#2f2f32;color:#f0f0f0;"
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
