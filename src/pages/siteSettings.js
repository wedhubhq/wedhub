import { escapeHtml } from '../components/trackRow.js';
import { FONT_OPTIONS } from '../data/seed.js';
import { store } from '../services/store.js';
import { compressImageFile } from '../utils/imageCompress.js';

let draftLogoUrl = '';

export function renderSiteSettingsPage() {
  if (!store.isWedHubAdmin()) {
    return `
      <div class="card-surface" style="text-align:center;padding:38px;">
        <h2 style="margin:0 0 8px;">WedHub Admin Only</h2>
        <p style="margin:0;color:var(--ink-soft);">Only WedHub Admin can manage Site Settings.</p>
      </div>
    `;
  }

  const cfg = store.state.siteConfig;
  const activeLogo = draftLogoUrl || cfg.customLogoUrl || './assets/logo-black-trimmed.png';

  return `
    <div style="max-width:760px;">
      <div class="section-header" style="margin-bottom:16px;">
        <h2 class="section-title" style="font-size:18px;">Site Settings</h2>
      </div>

      <div class="card-surface">
        <form id="site-settings-form">
          <div class="field-group">
            <label class="field-label">Brand Logo Mark</label>
            <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
              <div style="padding:10px 14px;border-radius:12px;background:rgba(255,255,255,0.75);border:1px solid var(--line-soft);">
                <img src="${escapeHtml(activeLogo)}" alt="Brand logo" style="height:26px;width:auto;display:block;" />
              </div>
              <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
                Upload New Logo
                <input type="file" id="cfg-logo-upload" accept="image/*" style="display:none;" />
              </label>
              ${
                cfg.customLogoUrl || draftLogoUrl
                  ? `<button type="button" class="btn-pill-outline btn-sm" id="cfg-logo-reset">Use Default Logo</button>`
                  : ''
              }
            </div>
          </div>

          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label">Site Font</label>
              <select class="field-select" id="cfg-font">
                ${FONT_OPTIONS.map((f) => `<option value="${escapeHtml(f.id)}" ${cfg.fontFamily === f.id ? 'selected' : ''}>${escapeHtml(f.label)}</option>`).join('')}
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">Home Initial Tiles Count</label>
              <input class="field-input" type="number" min="2" max="12" id="cfg-home-count" value="${cfg.homeInitialCount || 4}" />
            </div>
          </div>

          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label">Landing Tagline Pill</label>
              <input class="field-input" id="cfg-tagline" value="${escapeHtml(cfg.tagline)}" required />
            </div>
            <div class="field-group">
              <label class="field-label">Onboarding Intro Video URL</label>
              <input class="field-input" id="cfg-video" value="${escapeHtml(cfg.onboardingVideoUrl || '')}" placeholder="YouTube, Loom, or .mp4 URL" />
            </div>
          </div>

          <div class="field-group">
            <label class="field-label">Landing Product Brief</label>
            <textarea class="field-textarea" id="cfg-brief" rows="2">${escapeHtml(cfg.landingBrief)}</textarea>
          </div>

          <div class="field-group">
            <label class="field-label">Landing Feature Chips (comma-separated)</label>
            <input class="field-input" id="cfg-chips" value="${escapeHtml((cfg.featureChips || []).join(', '))}" />
          </div>

          <div class="grid-3" style="gap:10px;">
            <div class="field-group">
              <label class="field-label">Footer Left</label>
              <input class="field-input" id="cfg-fl" value="${escapeHtml(cfg.footerLeft)}" />
            </div>
            <div class="field-group">
              <label class="field-label">Footer Right Top</label>
              <input class="field-input" id="cfg-fr1" value="${escapeHtml(cfg.footerRightTop)}" />
            </div>
            <div class="field-group">
              <label class="field-label">Footer Right Bottom</label>
              <input class="field-input" id="cfg-fr2" value="${escapeHtml(cfg.footerRightBottom)}" />
            </div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:8px;flex-wrap:wrap;">
            <button type="button" class="btn-pill-outline btn-sm" id="reset-workspace-btn" style="color:var(--danger);">Reset All Data</button>
            <button type="submit" class="btn-pill-dark">Save Site Settings</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

export function bindSiteSettingsEvents() {
  document.getElementById('cfg-logo-upload')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      draftLogoUrl = await compressImageFile(file, 320, 0.85);
      store.notify();
    } catch {
      store.toast('Could not load logo image.');
    }
  });

  document.getElementById('cfg-logo-reset')?.addEventListener('click', () => {
    draftLogoUrl = '';
    store.updateSiteConfig({ customLogoUrl: '' });
  });

  document.getElementById('site-settings-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const chips = document
      .getElementById('cfg-chips')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const patch = {
      fontFamily: document.getElementById('cfg-font').value,
      homeInitialCount: Number(document.getElementById('cfg-home-count').value) || 4,
      tagline: document.getElementById('cfg-tagline').value.trim(),
      onboardingVideoUrl: document.getElementById('cfg-video').value.trim(),
      landingBrief: document.getElementById('cfg-brief').value.trim(),
      featureChips: chips,
      footerLeft: document.getElementById('cfg-fl').value.trim(),
      footerRightTop: document.getElementById('cfg-fr1').value.trim(),
      footerRightBottom: document.getElementById('cfg-fr2').value.trim()
    };
    if (draftLogoUrl) {
      patch.customLogoUrl = draftLogoUrl;
      draftLogoUrl = '';
    }
    store.updateSiteConfig(patch);
  });

  document.getElementById('reset-workspace-btn')?.addEventListener('click', async () => {
    const confirmation = window.prompt(
      'PLATFORM ADMIN ONLY: Type CONFIRM_RESET_ALL_DATA to wipe all studio workspaces, clients, couples, playlists, and usage logs (curated tracks & site settings are preserved):'
    );
    if (confirmation !== 'CONFIRM_RESET_ALL_DATA') {
      if (confirmation !== null) store.toast('Reset cancelled — confirmation did not match.');
      return;
    }
    draftLogoUrl = '';
    await store.resetAllData(confirmation);
  });
}
