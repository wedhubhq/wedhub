import { openSignInModal } from '../components/modals.js';
import { escapeHtml } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { brandLogo, icons } from '../utils/icons.js';

export function renderLandingPage() {
  const cfg = store.state.siteConfig;
  const hasPortals = store.state.couplePortals.length > 0;

  return `
    <div class="landing-page">
      <div class="landing-top">
        <span></span>
        ${
          hasPortals
            ? `<button class="btn-pill-outline btn-sm" id="landing-couple-demo">Couple Portal</button>`
            : `<span></span>`
        }
      </div>

      <main class="landing-center">
        ${brandLogo('hero')}
        <div class="tagline-pill">${escapeHtml(cfg.tagline)}</div>
        <p class="landing-brief">${escapeHtml(cfg.landingBrief)}</p>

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
        <div>
          <span>${escapeHtml(cfg.footerLeft)}</span>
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

  document.getElementById('landing-couple-demo')?.addEventListener('click', () => {
    store.navigate('couple-view', { coupleSlug: store.state.couplePortals[0]?.slug || '' });
  });
}
