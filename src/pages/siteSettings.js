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
  const pricing = {
    individual_free: '$0 / mo',
    individual_paid: '$14 / mo',
    studio_trial: 'Free 14 days, then $39 / mo',
    studio_paid: '$39 / mo',
    ...(cfg.planPricing || {})
  };
  const coupons = cfg.coupons || [];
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

      <div class="card-surface" style="margin-top:18px;">
        <h3 style="margin:0 0 12px;font-size:15px;font-weight:700;">Plan Pricing &amp; Beta Coupons</h3>
        <form id="pricing-form" style="margin-bottom:18px;padding-bottom:16px;border-bottom:1px solid var(--line-soft);">
          <div class="grid-3" style="gap:10px;">
            <div class="field-group" style="margin:0;">
              <label class="field-label">Individual (Pro) Price</label>
              <input class="field-input" id="prc-ind-pro" value="${escapeHtml(pricing.individual_paid)}" placeholder="e.g. ₹499 / mo" />
            </div>
            <div class="field-group" style="margin:0;">
              <label class="field-label">Studio (Trial) Label</label>
              <input class="field-input" id="prc-stu-trial" value="${escapeHtml(pricing.studio_trial)}" placeholder="Free 14 days..." />
            </div>
            <div class="field-group" style="margin:0;">
              <label class="field-label">Studio (Pro) Price</label>
              <input class="field-input" id="prc-stu-pro" value="${escapeHtml(pricing.studio_paid)}" placeholder="e.g. ₹1,499 / mo" />
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end;margin-top:10px;">
            <button type="submit" class="btn-pill-outline btn-sm">Save Plan Pricing</button>
          </div>
        </form>

        <div style="font-weight:700;font-size:13.5px;margin-bottom:8px;">Invite &amp; Beta Coupon Codes</div>
        <form id="add-coupon-form" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
          <input class="field-input" id="cpn-code" placeholder="Code (e.g. BETA100)" style="flex:1;min-width:130px;text-transform:uppercase;" required />
          <select class="field-select" id="cpn-plan" style="width:auto;">
            <option value="studio_paid">Unlocks Studio (Pro)</option>
            <option value="individual_paid">Unlocks Individual (Pro)</option>
          </select>
          <input class="field-input" id="cpn-label" placeholder="Note (e.g. Friends Testing)" style="flex:1.2;min-width:160px;" />
          <button type="submit" class="btn-pill-dark btn-sm">+ Add Coupon</button>
        </form>

        <div style="display:flex;flex-direction:column;gap:8px;">
          ${
            coupons.length === 0
              ? `<div style="font-size:12.5px;color:var(--ink-soft);">No coupons created yet. Add one above for your team or friends.</div>`
              : coupons
                  .map(
                    (c) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 12px;border-radius:12px;background:rgba(255,255,255,0.68);border:1px solid var(--line-soft);flex-wrap:wrap;">
                    <div>
                      <strong style="font-size:13.5px;letter-spacing:0.04em;">${escapeHtml(c.code)}</strong>
                      <span class="mini-tag" style="margin-left:6px;">${c.plan === 'individual_paid' ? 'Individual Pro' : 'Studio Pro'}</span>
                      <span class="mini-tag" style="${c.active === false ? 'color:var(--danger);' : 'color:var(--success);'}">${c.active === false ? 'Paused' : 'Active'}</span>
                      ${c.label ? `<div style="font-size:11.5px;color:var(--ink-soft);margin-top:2px;">${escapeHtml(c.label)}</div>` : ''}
                    </div>
                    <div style="display:flex;gap:6px;">
                      <button type="button" class="btn-pill-outline btn-sm toggle-coupon-btn" data-code="${escapeHtml(c.code)}">${c.active === false ? 'Enable' : 'Pause'}</button>
                      <button type="button" class="btn-pill-outline btn-sm remove-coupon-btn" data-code="${escapeHtml(c.code)}" style="color:var(--danger);">Remove</button>
                    </div>
                  </div>
                `
                  )
                  .join('')
          }
        </div>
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

  document.getElementById('reset-workspace-btn')?.addEventListener('click', () => {
    if (!window.confirm('Clear local browser cache and sign out? Your Supabase database records will stay intact.')) {
      return;
    }
    draftLogoUrl = '';
    store.resetAllData();
  });

  document.getElementById('pricing-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    store.updateSiteConfig({
      planPricing: {
        ...(store.state.siteConfig.planPricing || {}),
        individual_free: '$0 / mo',
        individual_paid: document.getElementById('prc-ind-pro').value.trim() || '$14 / mo',
        studio_trial: document.getElementById('prc-stu-trial').value.trim() || 'Free 14 days, then $39 / mo',
        studio_paid: document.getElementById('prc-stu-pro').value.trim() || '$39 / mo'
      }
    });
  });

  document.getElementById('add-coupon-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = document.getElementById('cpn-code').value.trim().toUpperCase().replace(/\s+/g, '');
    if (!code) return;
    const plan = document.getElementById('cpn-plan').value;
    const label = document.getElementById('cpn-label').value.trim();
    const existing = store.state.siteConfig.coupons || [];
    if (existing.some((c) => c.code.toUpperCase() === code)) {
      store.toast(`Coupon "${code}" already exists.`);
      return;
    }
    store.updateSiteConfig({
      coupons: [{ code, plan, label, active: true }, ...existing]
    });
    e.target.reset();
  });

  document.querySelectorAll('.toggle-coupon-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.code;
      const next = (store.state.siteConfig.coupons || []).map((c) =>
        c.code === code ? { ...c, active: c.active === false } : c
      );
      store.updateSiteConfig({ coupons: next });
    });
  });

  document.querySelectorAll('.remove-coupon-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.code;
      const next = (store.state.siteConfig.coupons || []).filter((c) => c.code !== code);
      store.updateSiteConfig({ coupons: next });
    });
  });
}
