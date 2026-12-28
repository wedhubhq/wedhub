import { escapeHtml } from '../components/trackRow.js';
import {
  bindAdminCustomersEvents,
  renderAdminCustomersPanel
} from '../components/adminCustomersPanel.js';
import { FONT_OPTIONS } from '../data/seed.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import {
  MAX_COUPON_DURATION_DAYS,
  deriveCouponStatus,
  formatCouponDate,
  formatCouponDurationLabel,
  formatDurationDays,
  formatRedemptionValidity,
  parseCustomCouponDurationDays
} from '../utils/couponStatus.js';
import { optimizeImageForUpload } from '../utils/imageCompress.js';

let draftLogoUrl = '';
let draftDarkLogoUrl = '';
let draftFaviconUrl = '';
let draftLogoError = '';
let draftDarkLogoError = '';
let draftFaviconError = '';
let activeAdminTab = 'settings'; // settings | users | feedback | coupons
let usersSearchQuery = '';
let loadedForUserId = '';
let couponDurationMode = '30';
let couponCustomDays = '';
let couponFormError = '';

let adminUsersState = { loaded: false, loading: false, error: '', rows: [] };
let adminFeedbackState = { loaded: false, loading: false, error: '', rows: [] };
let betaStats = { loaded: false, loading: false, error: '', coupons: [] };

function syncAdminCacheIdentity() {
  const uid = store.userId || '';
  if (loadedForUserId !== uid) {
    loadedForUserId = uid;
    adminUsersState = { loaded: false, loading: false, error: '', rows: [] };
    adminFeedbackState = { loaded: false, loading: false, error: '', rows: [] };
    betaStats = { loaded: false, loading: false, error: '', coupons: [] };
  }
}

async function loadBetaStats(force = false) {
  syncAdminCacheIdentity();
  if (!store.userId || !store.isWedHubAdmin() || betaStats.loading) return;
  if (betaStats.loaded && !force) return;
  betaStats.loading = true;
  betaStats.error = '';
  try {
    const res = await store.fetchBetaCouponStats();
    if (res?.error) betaStats.error = res.error;
    else {
      betaStats.coupons = Array.isArray(res?.coupons) ? res.coupons : [];
    }
    betaStats.loaded = true;
  } catch (err) {
    betaStats.error = err?.message || 'Could not load coupon stats.';
    betaStats.loaded = true;
  } finally {
    betaStats.loading = false;
    if (store.state.currentRoute === 'site-settings') store.notify();
  }
}

async function loadAdminUsers(force = false) {
  syncAdminCacheIdentity();
  if (!store.userId || !store.isWedHubAdmin() || adminUsersState.loading) return;
  if (adminUsersState.loaded && !force) return;
  adminUsersState.loading = true;
  adminUsersState.error = '';
  try {
    const res = await store.fetchAdminUsers();
    if (res?.error) adminUsersState.error = res.error;
    else adminUsersState.rows = Array.isArray(res?.users) ? res.users : [];
    adminUsersState.loaded = true;
  } catch (err) {
    adminUsersState.error = err?.message || 'Could not load users.';
    adminUsersState.loaded = true;
  } finally {
    adminUsersState.loading = false;
    if (store.state.currentRoute === 'site-settings') store.notify();
  }
}

async function loadAdminFeedback(force = false) {
  syncAdminCacheIdentity();
  if (!store.userId || !store.isWedHubAdmin() || adminFeedbackState.loading) return;
  if (adminFeedbackState.loaded && !force) return;
  adminFeedbackState.loading = true;
  adminFeedbackState.error = '';
  try {
    const res = await store.fetchAdminFeedback();
    if (res?.error) adminFeedbackState.error = res.error;
    else adminFeedbackState.rows = Array.isArray(res?.items) ? res.items : [];
    adminFeedbackState.loaded = true;
  } catch (err) {
    adminFeedbackState.error = err?.message || 'Could not load feedback.';
    adminFeedbackState.loaded = true;
  } finally {
    adminFeedbackState.loading = false;
    if (store.state.currentRoute === 'site-settings') store.notify();
  }
}

function renderGeneralTab() {
  const cfg = store.state.siteConfig;
  const activeLogo = draftLogoUrl || cfg.customLogoUrl || '/assets/logo-black-trimmed.png';
  const hasCustomDarkLogo = Boolean(draftDarkLogoUrl || cfg.darkLogoUrl);
  const activeDarkLogo = draftDarkLogoUrl || cfg.darkLogoUrl || activeLogo;
  const activeFavicon = draftFaviconUrl || cfg.faviconUrl || '/favicon.png?v=2';

  return `
    <div class="card-surface">
      <form id="site-settings-form">
        <div class="grid-2" style="gap:12px;">
          <div class="field-group">
            <label class="field-label">Light Mode Logo (Max 100 KB · SVG, PNG, WebP)</label>
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
              <div style="padding:10px 14px;border-radius:8px;background:#faf8f4;border:1px solid #e8e2d7;">
                <img src="${escapeHtml(activeLogo)}" alt="Light mode logo" style="height:26px;width:auto;display:block;" />
              </div>
              <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
                Upload Light Logo
                <input type="file" id="cfg-logo-upload" accept="image/svg+xml,image/png,image/webp,image/jpeg,.svg" style="display:none;" />
              </label>
              ${
                cfg.customLogoUrl || draftLogoUrl
                  ? `<button type="button" class="btn-pill-outline btn-sm" id="cfg-logo-reset">Use Default Logo</button>`
                  : ''
              }
            </div>
            ${draftLogoError ? `<div id="cfg-logo-error" role="alert" style="font-size:11.5px;color:var(--danger);margin-top:6px;">${escapeHtml(draftLogoError)}</div>` : ''}
          </div>

          <div class="field-group">
            <label class="field-label">Dark Mode Logo (Optional · Max 100 KB)</label>
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
              <div style="padding:10px 14px;border-radius:8px;background:#141414;border:1px solid #262626;">
                <img src="${escapeHtml(activeDarkLogo)}" alt="Dark mode logo" class="${!hasCustomDarkLogo ? 'brand-mark-img--auto-invert' : ''}" style="height:26px;width:auto;display:block;" />
              </div>
              <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
                Upload Dark Logo
                <input type="file" id="cfg-dark-logo-upload" accept="image/svg+xml,image/png,image/webp,image/jpeg,.svg" style="display:none;" />
              </label>
              ${
                hasCustomDarkLogo
                  ? `<button type="button" class="btn-pill-outline btn-sm" id="cfg-dark-logo-reset">Remove Dark Logo</button>`
                  : `<span style="font-size:11px;color:var(--ink-soft);">Auto-inverted until a dark logo is uploaded</span>`
              }
            </div>
            ${draftDarkLogoError ? `<div id="cfg-dark-logo-error" role="alert" style="font-size:11.5px;color:var(--danger);margin-top:6px;">${escapeHtml(draftDarkLogoError)}</div>` : ''}
          </div>
        </div>

        <div class="grid-2" style="gap:12px;">
          <div class="field-group">
            <label class="field-label">Browser Tab Favicon (Max 100 KB · PNG, SVG, ICO, WebP)</label>
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
              <div style="padding:10px;border-radius:8px;background:var(--surface);border:1px solid var(--border);">
                <img src="${escapeHtml(activeFavicon)}" alt="Favicon preview" style="height:24px;width:24px;object-fit:contain;display:block;" />
              </div>
              <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
                Upload Favicon
                <input type="file" id="cfg-favicon-upload" accept="image/png,image/svg+xml,image/webp,image/x-icon,.svg,.ico" style="display:none;" />
              </label>
              ${
                cfg.faviconUrl || draftFaviconUrl
                  ? `<button type="button" class="btn-pill-outline btn-sm" id="cfg-favicon-reset">Use Default</button>`
                  : ''
              }
            </div>
            ${draftFaviconError ? `<div id="cfg-favicon-error" role="alert" style="font-size:11.5px;color:var(--danger);margin-top:6px;">${escapeHtml(draftFaviconError)}</div>` : ''}
          </div>
          <div class="field-group">
            <label class="field-label">Site Font</label>
            <select class="field-select" id="cfg-font">
              ${FONT_OPTIONS.map((f) => `<option value="${escapeHtml(f.id)}" ${cfg.fontFamily === f.id ? 'selected' : ''}>${escapeHtml(f.label)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="grid-2" style="gap:12px;">
          <div class="field-group">
            <label class="field-label">Home Initial Tiles Count</label>
            <input class="field-input" type="number" min="2" max="12" id="cfg-home-count" value="${cfg.homeInitialCount || 4}" />
          </div>
          <div class="field-group">
            <label class="field-label">Landing Tagline Pill</label>
            <input class="field-input" id="cfg-tagline" value="${escapeHtml(cfg.tagline)}" required />
          </div>
        </div>
        <div class="field-group">
          <label class="field-label">Onboarding Intro Video URL (Optional)</label>
          <input class="field-input" id="cfg-video" value="${escapeHtml(cfg.onboardingVideoUrl || '')}" placeholder="YouTube, Loom, or .mp4 URL" />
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

        <div style="display:flex;justify-content:flex-end;align-items:center;gap:12px;margin-top:8px;flex-wrap:wrap;">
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
    return `${u.name || ''} ${u.email || ''} ${u.phone || ''} ${u.role || ''} ${u.plan || ''} ${u.account_status || ''} ${u.coupon_code_used || ''} ${(u.invoice_refs || []).join(' ')}`.toLowerCase().includes(q);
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
                <th>Status</th>
                <th>Contact</th>
                <th>Joined</th>
                <th>Role / Plan</th>
                <th>Code &amp; Invoice IDs</th>
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map(
                  (u) => {
                    const isDeleted = u.account_status === 'Deleted';
                    return `
                <tr style="${isDeleted ? 'opacity:0.78;' : ''}">
                  <td>
                    <div style="font-weight:700;">${escapeHtml(u.name || '—')}</div>
                    <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(u.email)}</div>
                  </td>
                  <td style="white-space:nowrap;">
                    <span class="mini-tag ${isDeleted ? 'mini-tag--status-danger' : 'mini-tag--status-success'}">
                      ${isDeleted ? 'Deleted' : 'Active'}
                    </span>
                    ${isDeleted && u.deleted_at ? `<div style="font-size:10.5px;color:var(--ink-muted);margin-top:3px;font-variant-numeric:tabular-nums;">${escapeHtml(String(u.deleted_at).slice(0, 10))}</div>` : ''}
                  </td>
                  <td style="font-variant-numeric:tabular-nums;">${escapeHtml(u.phone || '—')}</td>
                  <td style="font-variant-numeric:tabular-nums;white-space:nowrap;">${escapeHtml(String(u.created_at || '').slice(0, 10))}</td>
                  <td>
                    <div class="inline-meta-muted" style="font-weight:600;color:var(--text);">${escapeHtml(u.role === 'studio_admin' ? 'Studio Manager' : u.role)}</div>
                    <div class="inline-meta-muted" style="margin-top:2px;">${escapeHtml(u.plan)} · ${escapeHtml(u.wedding_focus === 'south_asian' ? 'Indian' : 'Western')}</div>
                    ${
                      !isDeleted && u.pending_manual_refund
                        ? `<div style="margin-top:6px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                             <span class="mini-tag mini-tag--status-warn">Pending Manual Refund</span>
                             <button type="button" class="btn-pill-outline btn-sm resolve-refund-btn" data-user-id="${u.id}" style="padding:2px 8px;font-size:10.5px;">Mark Resolved</button>
                           </div>`
                        : ''
                    }
                  </td>
                  <td>
                    <div style="font-size:11.5px;">${u.coupon_code_used ? `Code: <strong>${escapeHtml(u.coupon_code_used)}</strong>` : '<span style="color:var(--ink-muted);">No code</span>'}</div>
                    ${
                      u.plan_expires_at
                        ? `<div style="font-size:10.5px;color:var(--ink-soft);margin-top:2px;font-variant-numeric:tabular-nums;">Expires ${escapeHtml(String(u.plan_expires_at).slice(0, 10))}</div>`
                        : ''
                    }
                    <div style="font-size:11px;color:var(--ink-soft);margin-top:3px;font-variant-numeric:tabular-nums;">
                      ${Array.isArray(u.invoice_refs) && u.invoice_refs.length ? `Invoices: ${escapeHtml(u.invoice_refs.join(', '))}` : 'No billing refs'}
                    </div>
                  </td>
                </tr>
              `;
                  }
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
  const isCustomDuration = couponDurationMode === 'custom';
  const customPreview =
    isCustomDuration && couponCustomDays.trim()
      ? parseCustomCouponDurationDays('custom', couponCustomDays)
      : null;

  return `
    <div>
      <div class="section-header" style="margin:0 0 12px;">
        <div>
          <h3 class="section-title" style="font-size:16px;">Coupons</h3>
          <div style="font-size:12px;color:var(--ink-soft);">Create coupon codes &amp; access durations for Pro plans.</div>
        </div>
        <button type="button" class="btn-pill-outline btn-sm" id="refresh-beta-stats-btn">${betaStats.loading ? 'Refreshing...' : 'Refresh'}</button>
      </div>

      <div class="card-surface" style="margin-bottom:16px;">
        ${betaStats.error ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(betaStats.error)}</div>` : ''}
        ${couponFormError ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(couponFormError)}</div>` : ''}
        <form id="create-beta-coupon-form">
          <div class="grid-2" style="gap:10px;">
            <div class="field-group" style="margin-bottom:8px;">
              <label class="field-label">Coupon Code</label>
              <input class="field-input" id="cpn-code" placeholder="e.g. PRO30" style="text-transform:uppercase;" required />
            </div>
            <div class="field-group" style="margin-bottom:8px;">
              <label class="field-label">Plan</label>
              <select class="field-select" id="cpn-plan">
                <option value="individual_paid">Solo (Pro)</option>
                <option value="studio_paid">Studio Pro</option>
              </select>
            </div>
          </div>
          <div class="grid-2" style="gap:10px;">
            <div class="field-group" style="margin-bottom:8px;">
              <label class="field-label">Max Redemptions</label>
              <input class="field-input" id="cpn-max-uses" type="number" min="1" max="5000" value="25" required />
            </div>
            <div class="field-group" style="margin-bottom:8px;">
              <label class="field-label">Access Duration (After Redemption)</label>
              <select class="field-select" id="cpn-duration">
                <option value="7" ${couponDurationMode === '7' ? 'selected' : ''}>7 Days</option>
                <option value="14" ${couponDurationMode === '14' ? 'selected' : ''}>14 Days</option>
                <option value="30" ${couponDurationMode === '30' ? 'selected' : ''}>1 Month (30 Days)</option>
                <option value="90" ${couponDurationMode === '90' ? 'selected' : ''}>3 Months (90 Days)</option>
                <option value="180" ${couponDurationMode === '180' ? 'selected' : ''}>6 Months (180 Days)</option>
                <option value="365" ${couponDurationMode === '365' ? 'selected' : ''}>1 Year (365 Days)</option>
                <option value="custom" ${isCustomDuration ? 'selected' : ''}>Custom (Enter Days)</option>
                <option value="" ${couponDurationMode === '' ? 'selected' : ''}>Lifetime (No Expiry)</option>
              </select>
              ${
                isCustomDuration
                  ? `<div id="cpn-custom-days-wrap">
                      <input
                        class="field-input"
                        id="cpn-custom-days"
                        type="number"
                        min="1"
                        max="${MAX_COUPON_DURATION_DAYS}"
                        step="1"
                        value="${escapeHtml(couponCustomDays)}"
                        placeholder="Enter days (e.g. 1, 2, 45)"
                        required
                      />
                      <div class="cpn-custom-days-hint" id="cpn-custom-days-hint">
                        ${
                          customPreview?.ok
                            ? `Expires ${escapeHtml(formatDurationDays(customPreview.durationDays))} after redemption`
                            : customPreview && !customPreview.ok
                            ? escapeHtml(customPreview.error)
                            : `Whole days between 1 and ${MAX_COUPON_DURATION_DAYS}`
                        }
                      </div>
                    </div>`
                  : ''
              }
            </div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:6px;">
            <input class="field-input" id="cpn-label" placeholder="Note (optional)" style="flex:1;min-width:180px;" />
            <button type="submit" class="btn-pill-dark btn-sm">Create Coupon</button>
          </div>
        </form>
      </div>

      <div class="card-surface">
        <div style="font-weight:700;font-size:14px;margin-bottom:10px;">Created Coupons</div>
        ${
          betaStats.coupons.length === 0
            ? `<div style="font-size:13px;color:var(--ink-soft);">No coupons created yet.</div>`
            : `<div class="coupon-list">
                ${betaStats.coupons
                  .map((c) => {
                    const redemptions = Array.isArray(c.redemptions) ? c.redemptions : [];
                    const durationLabel = formatCouponDurationLabel(c.duration_days);
                    const statusInfo = deriveCouponStatus(c);
                    const metaParts = [`${statusInfo.usedCount} / ${statusInfo.maxUses} redeemed`];
                    if (c.expires_at) {
                      metaParts.push(`Code ${statusInfo.codeExpired ? 'expired' : 'expires'} ${formatCouponDate(c.expires_at)}`);
                    }
                    if (c.label) {
                      metaParts.push(c.label);
                    }
                    return `
                  <article class="coupon-row-card" data-coupon-id="${escapeHtml(c.id || '')}" data-effective-status="${statusInfo.key}">
                    <div class="coupon-row-top">
                      <div class="coupon-row-main">
                        <div class="coupon-code-line">
                          <span class="coupon-code">${escapeHtml(c.code)}</span>
                          <span class="inline-meta-muted">· ${c.plan_unlocked === 'studio_paid' ? 'Studio Pro' : 'Solo (Pro)'} · ${escapeHtml(durationLabel)}</span>
                          <span class="coupon-status-badge is-${statusInfo.key}">${escapeHtml(statusInfo.label)}</span>
                        </div>
                        <div class="coupon-meta-line">${escapeHtml(metaParts.join(' · '))}</div>
                      </div>
                      <div class="coupon-row-actions">
                        <button type="button" class="btn-pill-outline btn-sm copy-cpn-code-btn" data-code="${escapeHtml(c.code)}">${icons.copy} Copy Code</button>
                        <button type="button" class="btn-ghost-action toggle-cpn-btn" data-id="${c.id}" data-next-active="${c.active ? '0' : '1'}">${c.active ? 'Revoke' : 'Reactivate'}</button>
                        <button type="button" class="btn-ghost-action btn-ghost-danger delete-cpn-btn" data-id="${c.id}">Remove</button>
                      </div>
                    </div>
                    ${
                      redemptions.length > 0
                        ? `
                      <div class="coupon-redemptions-list">
                        ${redemptions
                          .map((r) => {
                            const validity = formatRedemptionValidity(r, c.duration_days);
                            const redeemerLabel =
                              r.user_name && r.user_email
                                ? `${r.user_name} (${r.user_email})`
                                : r.user_name || r.user_email || r.user_id || 'Unknown user';
                            return `
                          <div class="coupon-redemption-row">
                            <div class="coupon-redemption-who">
                              <span class="coupon-redemption-label">Redeemed by</span>
                              <span class="coupon-redemption-user">${escapeHtml(redeemerLabel)}</span>
                            </div>
                            <div class="coupon-redemption-dates">
                              <span>Redeemed ${escapeHtml(formatCouponDate(r.redeemed_at))}</span>
                              <span class="coupon-validity-pill is-${validity.state}">${escapeHtml(validity.label)}</span>
                              <button type="button" class="revoke-redemption-btn" data-redemption-id="${r.id}" title="Revoke access for this user" aria-label="Revoke access for ${escapeHtml(redeemerLabel)}">✕</button>
                            </div>
                          </div>`;
                          })
                          .join('')}
                      </div>`
                        : ''
                    }
                  </article>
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
        <h2 class="section-title" style="font-size:18px;">Site Settings</h2>
        <div class="segmented-tabs">
          <button type="button" class="segmented-tab ${activeAdminTab === 'settings' ? 'is-active' : ''}" data-admin-subtab="settings">General</button>
          <button type="button" class="segmented-tab ${activeAdminTab === 'users' ? 'is-active' : ''}" data-admin-subtab="users">Customers</button>
          <button type="button" class="segmented-tab ${activeAdminTab === 'feedback' ? 'is-active' : ''}" data-admin-subtab="feedback">Feedback</button>
          <button type="button" class="segmented-tab ${activeAdminTab === 'coupons' ? 'is-active' : ''}" data-admin-subtab="coupons">Coupons</button>
        </div>
      </div>

      ${
        activeAdminTab === 'users'
          ? renderAdminCustomersPanel()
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
  if (activeAdminTab === 'users') bindAdminCustomersEvents();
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
    draftLogoError = '';
    try {
      draftLogoUrl = await optimizeImageForUpload(file, {
        maxDim: 600,
        quality: 0.85,
        maxBytes: 100 * 1024,
        preserveAlpha: true,
        allowSvg: true
      });
      store.notify();
    } catch (err) {
      draftLogoError = err?.message || 'Logo image exceeds 100 KB or is invalid.';
      store.toast(draftLogoError);
      e.target.value = '';
      store.notify();
    }
  });

  document.getElementById('cfg-logo-reset')?.addEventListener('click', () => {
    draftLogoUrl = '';
    draftLogoError = '';
    store.updateSiteConfig({ customLogoUrl: '' });
  });

  document.getElementById('cfg-dark-logo-upload')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    draftDarkLogoError = '';
    try {
      draftDarkLogoUrl = await optimizeImageForUpload(file, {
        maxDim: 600,
        quality: 0.85,
        maxBytes: 100 * 1024,
        preserveAlpha: true,
        allowSvg: true
      });
      store.notify();
    } catch (err) {
      draftDarkLogoError = err?.message || 'Dark logo image exceeds 100 KB or is invalid.';
      store.toast(draftDarkLogoError);
      e.target.value = '';
      store.notify();
    }
  });

  document.getElementById('cfg-dark-logo-reset')?.addEventListener('click', () => {
    draftDarkLogoUrl = '';
    draftDarkLogoError = '';
    store.updateSiteConfig({ darkLogoUrl: '' });
  });

  document.getElementById('cfg-favicon-upload')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    draftFaviconError = '';
    try {
      draftFaviconUrl = await optimizeImageForUpload(file, {
        maxDim: 256,
        quality: 0.85,
        maxBytes: 100 * 1024,
        preserveAlpha: true,
        allowSvg: true,
        allowIco: true
      });
      store.notify();
    } catch (err) {
      draftFaviconError = err?.message || 'Favicon exceeds 100 KB or is invalid.';
      store.toast(draftFaviconError);
      e.target.value = '';
      store.notify();
    }
  });

  document.getElementById('cfg-favicon-reset')?.addEventListener('click', () => {
    draftFaviconUrl = '';
    draftFaviconError = '';
    store.updateSiteConfig({ faviconUrl: '' });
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
    if (draftDarkLogoUrl) {
      patch.darkLogoUrl = draftDarkLogoUrl;
      draftDarkLogoUrl = '';
    }
    if (draftFaviconUrl) {
      patch.faviconUrl = draftFaviconUrl;
      draftFaviconUrl = '';
    }
    store.updateSiteConfig(patch);
  });

  document.getElementById('cpn-duration')?.addEventListener('change', (e) => {
    couponDurationMode = e.target.value;
    couponFormError = '';
    if (couponDurationMode !== 'custom') {
      couponCustomDays = '';
    }
    store.notify();
    if (couponDurationMode === 'custom') {
      requestAnimationFrame(() => document.getElementById('cpn-custom-days')?.focus());
    }
  });

  document.getElementById('cpn-custom-days')?.addEventListener('input', (e) => {
    couponCustomDays = e.target.value;
    couponFormError = '';
    const hint = document.getElementById('cpn-custom-days-hint');
    if (hint) {
      const check = couponCustomDays.trim()
        ? parseCustomCouponDurationDays('custom', couponCustomDays)
        : null;
      hint.textContent = check?.ok
        ? `Expires ${formatDurationDays(check.durationDays)} after redemption`
        : check && !check.ok
        ? check.error
        : `Whole days between 1 and ${MAX_COUPON_DURATION_DAYS}`;
    }
  });

  document.getElementById('create-beta-coupon-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = document.getElementById('cpn-code')?.value.trim() || '';
    const planUnlocked = document.getElementById('cpn-plan')?.value || 'individual_paid';
    const maxUses = Number(document.getElementById('cpn-max-uses')?.value) || 25;
    const durationRaw = document.getElementById('cpn-duration')?.value ?? '30';
    const customInputVal = document.getElementById('cpn-custom-days')?.value ?? couponCustomDays;
    const parsedDur = parseCustomCouponDurationDays(durationRaw, customInputVal);
    if (!parsedDur.ok) {
      couponFormError = parsedDur.error;
      store.notify();
      return;
    }
    couponFormError = '';
    const label = document.getElementById('cpn-label')?.value.trim() || '';
    const res = await store.saveBetaCoupon({
      code,
      planUnlocked,
      maxUses,
      label,
      active: true,
      durationDays: parsedDur.durationDays
    });
    if (res?.ok) {
      couponDurationMode = '30';
      couponCustomDays = '';
      e.target.reset();
      const durEl = document.getElementById('cpn-duration');
      if (durEl) durEl.value = '30';
      await loadBetaStats(true);
    }
  });

  document.querySelectorAll('.copy-cpn-code-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.code || '';
      navigator.clipboard?.writeText(code).catch(() => {});
      store.toast(`Copied coupon code: ${code}`);
    });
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
}
