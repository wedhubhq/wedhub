import { openSignInModal } from '../components/modals.js';
import { escapeHtml } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { brandLogo, icons, renderThemeToggleBtn } from '../utils/icons.js';

export function renderLandingPage() {
  const cfg = store.state.siteConfig;
  const hasPortals = store.state.couplePortals.length > 0;

  return `
    <div class="landing-page">
      <div class="landing-top">
        <span></span>
        <div style="display:flex;align-items:center;gap:10px;">
          ${
            hasPortals
              ? `<button class="btn-pill-outline btn-sm" id="landing-couple-demo">Couple Portal</button>`
              : ''
          }
          ${renderThemeToggleBtn()}
        </div>
      </div>

      <main class="landing-center">
        ${brandLogo('hero')}
        <div class="tagline-pill">${escapeHtml(cfg.tagline)}</div>
        <p class="landing-brief">${escapeHtml(cfg.landingBrief)}</p>

        ${
          store.state.sessionNotice
            ? `
          <div class="session-revoked-notice" role="status" aria-live="polite">
            <span>${escapeHtml(store.state.sessionNotice)}</span>
            <button type="button" class="session-revoked-dismiss" id="dismiss-session-notice" aria-label="Dismiss notice">✕</button>
          </div>`
            : ''
        }

        <div class="landing-actions">
          <button class="btn-pill-dark" id="get-started-btn">
            <span>GET STARTED</span>
            ${icons.arrowRight}
          </button>
        </div>

        <div class="landing-features-strip">
          ${(cfg.featureChips || [])
            .map((chip) => `<span class="feature-chip">${escapeHtml(chip)}</span>`)
            .join('')}
        </div>
      </main>

      <footer class="landing-footer">
        <div class="landing-footer-left">
          <span>${escapeHtml(cfg.footerLeft)}</span>
          <a href="https://www.instagram.com/wedhubhq/" target="_blank" rel="noopener noreferrer" class="landing-footer-icon-link" title="Instagram (@wedhubhq)" aria-label="WedHub on Instagram">
            ${icons.instagram}
          </a>
          <a href="mailto:support@wedhubhq.com" class="landing-footer-icon-link" title="Email support@wedhubhq.com" aria-label="Email support@wedhubhq.com">
            ${icons.mail}
          </a>
        </div>
        <div class="landing-footer-right">
          <div>${escapeHtml(cfg.footerRightTop)}</div>
          <div>${escapeHtml(cfg.footerRightBottom)}</div>
        </div>
      </footer>
    </div>
  `;
}

export function bindLandingEvents() {
  document.getElementById('get-started-btn')?.addEventListener('click', () => {
    openSignInModal();
  });

  document.getElementById('dismiss-session-notice')?.addEventListener('click', () => {
    store.dismissSessionNotice();
  });

  document.getElementById('landing-couple-demo')?.addEventListener('click', () => {
    store.navigate('couple-view', { coupleSlug: store.state.couplePortals[0]?.slug || '' });
  });
}
