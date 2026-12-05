import { escapeHtml } from '../components/trackRow.js';
import { FONT_OPTIONS } from '../data/seed.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import { compressImageFile } from '../utils/imageCompress.js';

let draftLogoUrl = '';
let activeAdminTab = 'settings'; // settings | users | feedback | coupons
let usersSearchQuery = '';

let adminUsersState = { loaded: false, loading: false, error: '', rows: [] };
let adminFeedbackState = { loaded: false, loading: false, error: '', rows: [] };
let betaStats = { loaded: false, loading: false, error: '', individualClaimed: 0, studioClaimed: 0, coupons: [] };

async function loadBetaStats(force = false) {
  if (!store.isWedHubAdmin() || betaStats.loading) return;
  if (betaStats.loaded && !force) return;
  betaStats.loading = true;
  betaStats.error = '';
  const res = await store.fetchBetaCouponStats();
  betaStats.loading = false;
  betaStats.loaded = true;
  if (res?.error) betaStats.error = res.error;
  else {
    betaStats.individualClaimed = Number(res?.individualClaimed || 0);
    betaStats.studioClaimed = Number(res?.studioClaimed || 0);
    betaStats.coupons = Array.isArray(res?.coupons) ? res.coupons : [];
  }
  if (store.state.currentRoute === 'site-settings') store.notify();
}

async function loadAdminUsers(force = false) {
  if (!store.isWedHubAdmin() || adminUsersState.loading) return;
  if (adminUsersState.loaded && !force) return;
  adminUsersState.loading = true;
  adminUsersState.error = '';
  const res = await store.fetchAdminUsers();
  adminUsersState.loading = false;
  adminUsersState.loaded = true;
  if (res?.error) adminUsersState.error = res.error;
  else adminUsersState.rows = Array.isArray(res?.users) ? res.users : [];
  if (store.state.currentRoute === 'site-settings') store.notify();
}

async function loadAdminFeedback(force = false) {
  if (!store.isWedHubAdmin() || adminFeedbackState.loading) return;
  if (adminFeedbackState.loaded && !force) return;
  adminFeedbackState.loading = true;
  adminFeedbackState.error = '';
  const res = await store.fetchAdminFeedback();
  adminFeedbackState.loading = false;
  adminFeedbackState.loaded = true;
  if (res?.error) adminFeedbackState.error = res.error;
  else adminFeedbackState.rows = Array.isArray(res?.items) ? res.items : [];
  if (store.state.currentRoute === 'site-settings') store.notify();
}

function renderGeneralTab() {
  const cfg = store.state.siteConfig;
  const activeLogo = draftLogoUrl || cfg.customLogoUrl || './assets/logo-black-trimmed.png';

  return `
    <div class="card-surface">
      <form id="site-settings-form">
        <div class="field-group">
          <label class="field-label">Brand Logo Mark</label>
          <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
            <div style="padding:10px 14px;border-radius:9px;background:rgba(255,255,255,0.75);border:1px solid var(--line-soft);">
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
            <label class="field-label">Onboarding Intro Video URL (Optional)</label>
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
  `;
}

function renderUsersTab() {
  const q = usersSearchQuery.trim().toLowerCase();
  const filtered = adminUsersState.rows.filter((u) => {
    if (!q) return true;
    return `${u.name || ''} ${u.email || ''} ${u.phone || ''} ${u.role || ''} ${u.plan || ''} ${u.coupon_code_used || ''} ${(u.invoice_refs || []).join(' ')}`.toLowerCase().includes(q);
  });

  return `
    <div>
      <div class="section-header" style="margin-bottom:12px;flex-wrap:wrap;gap:10px;">
        <div class="search-pill-wrap" style="max-width:340px;margin:0;">
          ${icons.search}
          <input class="search-pill-input" id="admin-users-search" value="${escapeHtml(usersSearchQuery)}" placeholder="Search name, email, plan, coupon, invoice..." />
          ${usersSearchQuery ? `<button type="button" class="search-clear-btn" id="clear-admin-users-search">✕</button>` : ''}
        </div>
        <button type="button" class="btn-pill-outline btn-sm" id="refresh-admin-users-btn">${adminUsersState.loading ? 'Refreshing...' : 'Refresh Users'}</button>
      </div>

      ${adminUsersState.error ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(adminUsersState.error)}</div>` : ''}

      <div class="card-surface" style="overflow-x:auto;">
        ${
          !adminUsersState.loaded && adminUsersState.loading
            ? `<div style="font-size:13px;color:var(--ink-soft);">Loading registered users...</div>`
            : filtered.length === 0
            ? `<div style="font-size:13px;color:var(--ink-soft);">No matching users found.</div>`
            : `
          <table class="data-table" style="width:100%;font-size:12.5px;">
            <thead>
              <tr>
                <th>User</th>
                <th>Contact</th>
                <th>Joined</th>
                <th>Role / Plan</th>
                <th>Code &amp; Invoice IDs</th>
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map(
                  (u) => `
                <tr>
                  <td>
                    <div style="font-weight:700;">${escapeHtml(u.name || '—')}</div>
                    <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(u.email)}</div>
                  </td>
                  <td style="font-variant-numeric:tabular-nums;">${escapeHtml(u.phone || '—')}</td>
                  <td style="font-variant-numeric:tabular-nums;white-space:nowrap;">${escapeHtml(String(u.created_at || '').slice(0, 10))}</td>
                  <td>
                    <span class="mini-tag">${escapeHtml(u.role === 'studio_admin' ? 'Studio Manager' : u.role)}</span>
                    <div style="font-size:11px;color:var(--ink-soft);margin-top:4px;">${escapeHtml(u.plan)} · ${escapeHtml(u.wedding_focus === 'south_asian' ? 'South Asian' : 'Western')}</div>
                    ${
                      u.pending_manual_refund
                        ? `<div style="margin-top:6px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                             <span class="mini-tag" style="background:var(--warn-bg);color:var(--warn-amber);">Pending Manual Refund</span>
                             <button type="button" class="btn-pill-outline btn-sm resolve-refund-btn" data-user-id="${u.id}" style="padding:2px 8px;font-size:10.5px;">Mark Resolved</button>
                           </div>`
                        : ''
                    }
                  </td>
                  <td>
                    <div style="font-size:11.5px;">${u.coupon_code_used ? `Code: <strong>${escapeHtml(u.coupon_code_used)}</strong>` : '<span style="color:var(--ink-muted);">No code</span>'}</div>
                    <div style="font-size:11px;color:var(--ink-soft);margin-top:3px;font-variant-numeric:tabular-nums;">
                      ${Array.isArray(u.invoice_refs) && u.invoice_refs.length ? `Invoices: ${escapeHtml(u.invoice_refs.join(', '))}` : 'No billing refs'}
                    </div>
                  </td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>`
        }
      </div>
    </div>
  `;
}

function renderFeedbackTab() {
  return `
    <div>
      <div class="section-header" style="margin-bottom:12px;">
        <div style="font-size:13px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">${adminFeedbackState.rows.length} feedback submission(s)</div>
        <button type="button" class="btn-pill-outline btn-sm" id="refresh-admin-feedback-btn">${adminFeedbackState.loading ? 'Refreshing...' : 'Refresh Feedback'}</button>
      </div>
      ${adminFeedbackState.error ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(adminFeedbackState.error)}</div>` : ''}
      ${
        !adminFeedbackState.loaded && adminFeedbackState.loading
          ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">Loading feedback...</div>`
          : adminFeedbackState.rows.length === 0
          ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">No feedback submitted yet.</div>`
          : `
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${adminFeedbackState.rows
            .map(
              (fb) => `
            <div class="card-surface" style="padding:14px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
                <div>
                  <strong>${escapeHtml(fb.user_name || 'User')}</strong>
                  <span style="font-size:12px;color:var(--ink-soft);margin-left:6px;">${escapeHtml(fb.user_email)}</span>
                  <span class="mini-tag" style="margin-left:6px;">${escapeHtml(fb.plan)}</span>
                </div>
                <div style="font-size:11.5px;color:var(--ink-muted);font-variant-numeric:tabular-nums;">
                  ${escapeHtml(String(fb.created_at || '').replace('T', ' ').slice(0, 16))} · ${escapeHtml(fb.page_url || '/')}
                </div>
              </div>
              <div style="font-size:13px;line-height:1.55;white-space:pre-wrap;">${escapeHtml(fb.comment)}</div>
            </div>
          `
            )
            .join('')}
        </div>`
      }
    </div>
  `;
}

function renderCouponsTab() {
  const cfg = store.state.siteConfig;
  const indCap = Number(cfg.maxBetaIndividualPro ?? 25);
  const stuCap = Number(cfg.maxBetaStudioPro ?? 25);
  const indRem = Math.max(0, indCap - betaStats.individualClaimed);
  const stuRem = Math.max(0, stuCap - betaStats.studioClaimed);

  return `
    <div>
      <div class="section-header" style="margin:0 0 12px;">
        <h3 class="section-title" style="font-size:16px;">Beta Testing Caps</h3>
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
        <div style="font-weight:700;font-size:14px;margin-bottom:10px;">Promo &amp; Beta Invite Codes</div>
        ${betaStats.error ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(betaStats.error)}</div>` : ''}
        <form id="create-beta-coupon-form" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:14px;">
          <input class="field-input" id="cpn-code" placeholder="CODE NAME (e.g. BETA25)" style="flex:1.2;min-width:140px;text-transform:uppercase;" required />
          <select class="field-select" id="cpn-plan" style="width:auto;">
            <option value="individual_paid">Individual (Pro)</option>
            <option value="studio_paid">Studio (Pro)</option>
          </select>
          <input class="field-input" id="cpn-max-uses" type="number" min="1" max="5000" value="25" placeholder="Max users" style="width:105px;" required />
          <input class="field-input" id="cpn-label" placeholder="Note (optional)" style="flex:1;min-width:130px;" />
          <button type="submit" class="btn-pill-dark btn-sm">+ Create Coupon</button>
        </form>

        ${
          betaStats.coupons.length === 0
            ? `<div style="font-size:13px;color:var(--ink-soft);">No coupons created yet.</div>`
            : `<div style="display:flex;flex-direction:column;gap:10px;">
                ${betaStats.coupons
                  .map((c) => {
                    const redemptions = Array.isArray(c.redemptions) ? c.redemptions : [];
                    return `
                  <div style="padding:11px 13px;border-radius:9px;background:rgba(255,255,255,0.68);border:1px solid var(--line-soft);">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                      <div>
                        <div style="font-weight:700;font-size:13.5px;font-variant-numeric:tabular-nums;">
                          ${escapeHtml(c.code)}
                          <span class="mini-tag">${c.plan_unlocked === 'studio_paid' ? 'Studio Pro' : 'Individual Pro'}</span>
                          <span class="mini-tag" style="color:${c.active ? 'var(--success)' : 'var(--ink-muted)'};">${c.active ? 'Active' : 'Paused'}</span>
                        </div>
                        <div style="font-size:11.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;margin-top:2px;">
                          ${Number(c.used_count || 0)} / ${Number(c.max_uses || 0)} used${c.label ? ` · ${escapeHtml(c.label)}` : ''}
                        </div>
                      </div>
                      <div style="display:flex;gap:6px;">
                        <button type="button" class="btn-pill-outline btn-sm toggle-cpn-btn" data-id="${c.id}" data-next-active="${c.active ? '0' : '1'}">${c.active ? 'Deactivate' : 'Activate'}</button>
                        <button type="button" class="btn-pill-outline btn-sm delete-cpn-btn" data-id="${c.id}" style="color:var(--danger);">Remove</button>
                      </div>
                    </div>
                    ${
                      redemptions.length > 0
                        ? `
                      <div style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(22,24,29,0.08);display:flex;flex-wrap:wrap;gap:6px;">
                        ${redemptions
                          .map(
                            (r) => `
                          <span class="mini-tag" style="display:inline-flex;align-items:center;gap:6px;text-transform:none;">
                            ${escapeHtml(r.user_email || r.user_id)}
                            <button type="button" class="revoke-redemption-btn" data-redemption-id="${r.id}" title="Revoke access for this email" style="background:none;border:none;color:var(--danger);font-weight:800;padding:0;cursor:pointer;">✕</button>
                          </span>
                        `
                          )
                          .join('')}
                      </div>`
                        : ''
                    }
                  </div>
                `;
                  })
                  .join('')}
              </div>`
        }
      </div>
    </div>
  `;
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

  return `
    <div style="max-width:860px;">
      <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;gap:12px;">
        <h2 class="section-title" style="font-size:18px;">Site Settings &amp; Admin</h2>
        <div class="segmented-tabs">
          <button type="button" class="segmented-tab ${activeAdminTab === 'settings' ? 'is-active' : ''}" data-admin-subtab="settings">General</button>
          <button type="button" class="segmented-tab ${activeAdminTab === 'users' ? 'is-active' : ''}" data-admin-subtab="users">Users</button>
          <button type="button" class="segmented-tab ${activeAdminTab === 'feedback' ? 'is-active' : ''}" data-admin-subtab="feedback">Feedback</button>
          <button type="button" class="segmented-tab ${activeAdminTab === 'coupons' ? 'is-active' : ''}" data-admin-subtab="coupons">Coupons</button>
        </div>
      </div>

      ${
        activeAdminTab === 'users'
          ? renderUsersTab()
          : activeAdminTab === 'feedback'
          ? renderFeedbackTab()
          : activeAdminTab === 'coupons'
          ? renderCouponsTab()
          : renderGeneralTab()
      }
    </div>
  `;
}

export function bindSiteSettingsEvents() {
  if (!store.isWedHubAdmin()) return;

  if (activeAdminTab === 'coupons' && !betaStats.loaded && !betaStats.loading) loadBetaStats(false);
  if (activeAdminTab === 'users' && !adminUsersState.loaded && !adminUsersState.loading) loadAdminUsers(false);
  if (activeAdminTab === 'feedback' && !adminFeedbackState.loaded && !adminFeedbackState.loading) loadAdminFeedback(false);

  document.querySelectorAll('[data-admin-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeAdminTab = btn.dataset.adminSubtab;
      store.notify();
    });
  });

  const userSearchInput = document.getElementById('admin-users-search');
  userSearchInput?.addEventListener('input', (e) => {
    const val = e.target.value;
    usersSearchQuery = val;
    store.notify();
    requestAnimationFrame(() => {
      const next = document.getElementById('admin-users-search');
      if (next) {
        next.focus();
        next.setSelectionRange(val.length, val.length);
      }
    });
  });

  document.getElementById('clear-admin-users-search')?.addEventListener('click', () => {
    usersSearchQuery = '';
    store.notify();
  });

  document.getElementById('refresh-admin-users-btn')?.addEventListener('click', () => loadAdminUsers(true));
  document.getElementById('refresh-admin-feedback-btn')?.addEventListener('click', () => loadAdminFeedback(true));
  document.getElementById('refresh-beta-stats-btn')?.addEventListener('click', () => loadBetaStats(true));

  document.querySelectorAll('.resolve-refund-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await store.markManualRefundResolved(btn.dataset.userId);
      if (res?.ok) {
        store.toast('Marked manual refund resolved.');
        await loadAdminUsers(true);
      }
    });
  });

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

  document.getElementById('create-beta-coupon-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = document.getElementById('cpn-code')?.value.trim() || '';
    const planUnlocked = document.getElementById('cpn-plan')?.value || 'individual_paid';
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

  document.querySelectorAll('.revoke-redemption-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await store.revokeCouponRedemption(btn.dataset.redemptionId);
      if (res?.ok) {
        store.toast('Coupon redemption revoked for user.');
        await loadBetaStats(true);
      } else if (res?.error) {
        store.toast(res.error);
      }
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
