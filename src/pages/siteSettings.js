import { escapeHtml } from '../components/trackRow.js';
import { FONT_OPTIONS } from '../data/seed.js';
import { store } from '../services/store.js';
import { compressImageFile } from '../utils/imageCompress.js';

let draftLogoUrl = '';
let betaStats = {
  loaded: false,
  loading: false,
  error: '',
  individualClaimed: 0,
  studioClaimed: 0,
  coupons: []
};

async function loadBetaStats(force = false) {
  if (!store.isWedHubAdmin()) return;
  if (betaStats.loading) return;
  if (betaStats.loaded && !force) return;
  betaStats.loading = true;
  betaStats.error = '';
  const res = await store.fetchBetaCouponStats();
  betaStats.loading = false;
  betaStats.loaded = true;
  if (res?.error) {
    betaStats.error = res.error;
  } else {
    betaStats.individualClaimed = Number(res?.individualClaimed || 0);
    betaStats.studioClaimed = Number(res?.studioClaimed || 0);
    betaStats.coupons = Array.isArray(res?.coupons) ? res.coupons : [];
  }
  if (store.state.currentRoute === 'site-settings') {
    store.notify();
  }
}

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
  const indCap = Number(cfg.maxBetaIndividualPro ?? 25);
  const stuCap = Number(cfg.maxBetaStudioPro ?? 25);
  const indRem = Math.max(0, indCap - betaStats.individualClaimed);
  const stuRem = Math.max(0, stuCap - betaStats.studioClaimed);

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
              <div style="padding:10px 14px;border-radius:10px;background:rgba(255,255,255,0.75);border:1px solid var(--line-soft);">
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

      <div class="section-header" style="margin:24px 0 12px;">
        <h3 class="section-title" style="font-size:16px;">Beta Testing Caps &amp; Invite Codes</h3>
        <button type="button" class="btn-pill-outline btn-sm" id="refresh-beta-stats-btn">${betaStats.loading ? 'Refreshing...' : 'Refresh'}</button>
      </div>

      <div class="card-surface" style="margin-bottom:18px;">
        <form id="beta-caps-form">
          <div class="grid-2" style="gap:12px;">
            <div class="field-group" style="margin-bottom:6px;">
              <label class="field-label">Max Beta Individual Pro</label>
              <input class="field-input" type="number" min="0" max="10000" id="cfg-beta-ind-cap" value="${indCap}" required />
              <div style="font-size:11.5px;color:var(--ink-soft);margin-top:5px;font-variant-numeric:tabular-nums;">
                ${betaStats.individualClaimed} claimed · ${indRem} remaining
              </div>
            </div>
            <div class="field-group" style="margin-bottom:6px;">
              <label class="field-label">Max Beta Studio Pro</label>
              <input class="field-input" type="number" min="0" max="10000" id="cfg-beta-stu-cap" value="${stuCap}" required />
              <div style="font-size:11.5px;color:var(--ink-soft);margin-top:5px;font-variant-numeric:tabular-nums;">
                ${betaStats.studioClaimed} claimed · ${stuRem} remaining
              </div>
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end;margin-top:10px;">
            <button type="submit" class="btn-pill-dark btn-sm">Save Beta Caps</button>
          </div>
        </form>
      </div>

      <div class="card-surface">
        <div style="font-weight:700;font-size:14px;margin-bottom:10px;">Beta Invite Codes (1 use per user/workspace)</div>
        ${betaStats.error ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(betaStats.error)}</div>` : ''}
        <form id="create-beta-coupon-form" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:14px;">
          <input class="field-input" id="cpn-code" placeholder="CODE (e.g. BETA25)" style="flex:1.2;min-width:130px;text-transform:uppercase;" required />
          <select class="field-select" id="cpn-plan" style="width:auto;">
            <option value="studio_paid">Studio (Pro)</option>
            <option value="individual_paid">Individual (Pro)</option>
          </select>
          <input class="field-input" id="cpn-max-uses" type="number" min="1" max="5000" value="25" placeholder="Max uses" style="width:96px;" required />
          <input class="field-input" id="cpn-label" placeholder="Batch label (optional)" style="flex:1;min-width:130px;" />
          <button type="submit" class="btn-pill-dark btn-sm">+ Add Code</button>
        </form>

        ${
          betaStats.coupons.length === 0
            ? `<div style="font-size:13px;color:var(--ink-soft);">No beta invite codes configured.</div>`
            : `<div style="display:flex;flex-direction:column;gap:8px;">
                ${betaStats.coupons
                  .map(
                    (c) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:9px 12px;border-radius:10px;background:rgba(255,255,255,0.68);border:1px solid var(--line-soft);">
                    <div>
                      <div style="font-weight:700;font-size:13px;font-variant-numeric:tabular-nums;">
                        ${escapeHtml(c.code)}
                        <span class="mini-tag">${c.plan_unlocked === 'studio_paid' ? 'Studio Pro' : 'Individual Pro'}</span>
                        <span class="mini-tag" style="color:${c.active ? 'var(--success)' : 'var(--ink-muted)'};">${c.active ? 'Active' : 'Paused'}</span>
                      </div>
                      <div style="font-size:11.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">
                        ${Number(c.used_count || 0)} / ${Number(c.max_uses || 0)} claimed${c.label ? ` · ${escapeHtml(c.label)}` : ''}
                      </div>
                    </div>
                    <div style="display:flex;gap:6px;">
                      <button type="button" class="btn-pill-outline btn-sm toggle-cpn-btn" data-id="${c.id}" data-next-active="${c.active ? '0' : '1'}">${c.active ? 'Pause' : 'Activate'}</button>
                      <button type="button" class="btn-pill-outline btn-sm delete-cpn-btn" data-id="${c.id}" style="color:var(--danger);">Delete</button>
                    </div>
                  </div>
                `
                  )
                  .join('')}
              </div>`
        }
      </div>
    </div>
  `;
}

export function bindSiteSettingsEvents() {
  if (store.isWedHubAdmin() && !betaStats.loaded && !betaStats.loading) {
    loadBetaStats(false);
  }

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

  document.getElementById('beta-caps-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const indCap = Math.max(0, Number(document.getElementById('cfg-beta-ind-cap').value) || 0);
    const stuCap = Math.max(0, Number(document.getElementById('cfg-beta-stu-cap').value) || 0);
    store.updateSiteConfig({
      maxBetaIndividualPro: indCap,
      maxBetaStudioPro: stuCap
    });
  });

  document.getElementById('refresh-beta-stats-btn')?.addEventListener('click', () => {
    loadBetaStats(true);
  });

  document.getElementById('create-beta-coupon-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = document.getElementById('cpn-code')?.value.trim() || '';
    const planUnlocked = document.getElementById('cpn-plan')?.value || 'studio_paid';
    const maxUses = Number(document.getElementById('cpn-max-uses')?.value) || 25;
    const label = document.getElementById('cpn-label')?.value.trim() || '';
    const res = await store.saveBetaCoupon({ code, planUnlocked, maxUses, label, active: true });
    if (res?.ok) {
      await loadBetaStats(true);
    }
  });

  document.querySelectorAll('.toggle-cpn-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await store.toggleBetaCoupon(btn.dataset.id, btn.dataset.nextActive === '1');
      if (res?.ok) await loadBetaStats(true);
    });
  });

  document.querySelectorAll('.delete-cpn-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await store.deleteBetaCoupon(btn.dataset.id);
      if (res?.ok) await loadBetaStats(true);
    });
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
