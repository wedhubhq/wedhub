import {
  addAdminCustomerEvent,
  createAdminCoupon,
  deleteAdminCoupon,
  deleteAdminFeedback,
  fetchAdminCoupons,
  fetchAdminCustomers,
  fetchAdminFeedback,
  revokeAdminCoupon,
  saveAdminSettings,
  uploadAdminMedia
} from './api.js';
import { closeReviewModal, mountReviewModal, openReviewSignInModal, showToast } from './components.js';
import {
  DEFAULT_DELIVERABLE_TYPES,
  escapeHtml,
  getDeliverableTypesFromSettings,
  preserveScroll,
  safeHttpUrl
} from './utils.js';

const DEFAULT_TAGLINE = 'timecoded wedding film review for filmmakers';
const DEFAULT_BRIEF =
  'Share cuts without scattered feedback. Upload drafts or paste unlisted links, collect frame-accurate timecode notes, compare versions, and track final approvals with couples through PIN-protected links.';
const DEFAULT_FEATURE_CHIPS = [
  'Stream Links & Uploads',
  'Timecoded Comments',
  'Version Stacking',
  'PIN-Protected Review Links'
];
const DEFAULT_FOOTER_LEFT = 'ESTD. 2026';
const DEFAULT_FOOTER_RIGHT_TOP = 'BUILT BY ARTISTS';
const DEFAULT_FOOTER_RIGHT_BOTTOM = 'FOR ARTISTS';
const DEFAULT_DRAFT_EXPIRY_DAYS = 60;

const TABS = [
  { id: 'general', label: 'General' },
  { id: 'customers', label: 'Customers' },
  { id: 'feedback', label: 'Feedback' },
  { id: 'coupons', label: 'Coupons' }
];

const ui = {
  activeTab: 'general',
  hydratedFromUpdatedAt: null,
  savingSettings: false,
  uploadingKind: '',
  media: {
    logoLightUrl: '',
    logoDarkUrl: '',
    faviconUrl: ''
  },
  general: {
    tagline: '',
    heroSubheading: '',
    featureChipsText: '',
    footerLeft: '',
    footerRightTop: '',
    footerRightBottom: '',
    defaultDraftExpiryDays: DEFAULT_DRAFT_EXPIRY_DAYS,
    allowlistText: ''
  },
  deliverableTypes: [...DEFAULT_DELIVERABLE_TYPES],
  newDeliverableType: '',
  customers: {
    loaded: false,
    loading: false,
    error: '',
    items: [],
    search: '',
    planFilter: 'all',
    statusFilter: 'all',
    originFilter: 'all'
  },
  feedback: {
    loaded: false,
    loading: false,
    error: '',
    items: [],
    deletingId: ''
  },
  coupons: {
    loaded: false,
    loading: false,
    error: '',
    items: [],
    creating: false,
    busyId: '',
    form: {
      code: '',
      planKey: 'studio_pro',
      maxRedemptions: '10',
      durationDays: '30',
      note: ''
    }
  }
};

function hydrateGeneralDraft(settings, { force = false } = {}) {
  if (!settings) return;
  const sig = `${settings.updated_at || ''}:${settings.site_title || ''}`;
  if (!force && ui.hydratedFromUpdatedAt === sig) return;
  ui.hydratedFromUpdatedAt = sig;
  const flags = settings.feature_flags && typeof settings.feature_flags === 'object' ? settings.feature_flags : {};
  const chips = Array.isArray(flags.landingFeatureChips) && flags.landingFeatureChips.length
    ? flags.landingFeatureChips
    : DEFAULT_FEATURE_CHIPS;
  ui.media = {
    logoLightUrl: String(flags.logoLightUrl || ''),
    logoDarkUrl: String(flags.logoDarkUrl || settings.logo_url || ''),
    faviconUrl: String(settings.favicon_url || '')
  };
  ui.general = {
    tagline: String(settings.tagline || DEFAULT_TAGLINE),
    heroSubheading: String(settings.hero_subheading || DEFAULT_BRIEF),
    featureChipsText: chips.join(', '),
    footerLeft: String(flags.footerLeft || DEFAULT_FOOTER_LEFT),
    footerRightTop: String(flags.footerRightTop || DEFAULT_FOOTER_RIGHT_TOP),
    footerRightBottom: String(flags.footerRightBottom || DEFAULT_FOOTER_RIGHT_BOTTOM),
    defaultDraftExpiryDays: Number(flags.defaultDraftExpiryDays) || DEFAULT_DRAFT_EXPIRY_DAYS,
    allowlistText: Array.isArray(settings.admin_allowlist_emails) ? settings.admin_allowlist_emails.join(', ') : ''
  };
  ui.deliverableTypes = getDeliverableTypesFromSettings(settings);
}

function formatPlanBadge(plan = '') {
  const key = String(plan || '').toLowerCase();
  if (key === 'studio_pro' || key === 'studio_paid') return 'Studio Pro';
  if (key === 'freelancer_pro' || key === 'individual_pro' || key === 'individual_paid') return 'Freelancer Pro';
  if (key === 'beta') return 'Beta';
  return 'Free';
}

function formatShortDate(raw = '') {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatDateTime(raw = '') {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function renderBrandAssetField({ kind, label, uploadText, hint, currentUrl, previewClass, isFavicon = false }) {
  const safeUrl = safeHttpUrl(currentUrl);
  const busy = ui.uploadingKind === kind;
  const isCustom = Boolean(safeUrl);
  const previewSrc = safeUrl || (isFavicon ? '/favicon.png?v=2' : '/assets/logo-black-trimmed.png');
  return `
    <div class="review-ss-field">
      <label class="review-ss-label">${escapeHtml(label)}</label>
      <div class="review-ss-brand-row">
        <div class="review-ss-brand-preview ${previewClass}">
          <img
            src="${escapeHtml(previewSrc)}"
            alt="${escapeHtml(label)}"
            class="${!isCustom && kind === 'logo_dark' ? 'brand-mark-img--auto-invert' : ''}"
          />
        </div>
        <label class="review-ss-btn-outline ${busy ? 'is-disabled' : ''}">
          <input type="file" accept="image/png,image/jpeg,image/webp,image/x-icon" data-ss-upload="${escapeHtml(kind)}" hidden ${busy ? 'disabled' : ''} />
          ${busy ? 'Uploading...' : escapeHtml(uploadText)}
        </label>
        ${
          isCustom
            ? `<button type="button" class="review-ss-btn-outline" data-ss-reset-media="${escapeHtml(kind)}" ${busy ? 'disabled' : ''}>Use Default</button>`
            : hint
              ? `<span class="review-ss-muted">${escapeHtml(hint)}</span>`
              : ''
        }
      </div>
    </div>
  `;
}

function renderDeliverableTypesRowsHtml() {
  const types = ui.deliverableTypes;
  return types
    .map((label, idx) => {
      const isCustom = label.toLowerCase() === 'custom';
      return `
        <div class="review-ss-type-row">
          <span class="review-ss-type-name">${escapeHtml(label)}${isCustom ? ' <span class="review-ss-muted">(locked)</span>' : ''}</span>
          <div class="review-ss-type-actions">
            <button type="button" class="review-ss-text-btn" data-ss-type-up="${idx}" ${idx === 0 ? 'disabled' : ''}>Up</button>
            <button type="button" class="review-ss-text-btn" data-ss-type-down="${idx}" ${idx >= types.length - 1 ? 'disabled' : ''}>Down</button>
            ${isCustom ? '' : `<button type="button" class="review-ss-text-btn is-danger" data-ss-type-del="${idx}">Remove</button>`}
          </div>
        </div>
      `;
    })
    .join('');
}

function renderGeneralTab() {
  return `
    <div class="review-ss-card">
      <section class="review-ss-section">
        <div class="review-ss-brand-grid">
          ${renderBrandAssetField({
            kind: 'logo_light',
            label: 'LIGHT MODE LOGO (MAX 2 MB · PNG, JPG, WEBP)',
            uploadText: 'Upload Light Logo',
            hint: '',
            currentUrl: ui.media.logoLightUrl,
            previewClass: 'is-light-bg'
          })}
          ${renderBrandAssetField({
            kind: 'logo_dark',
            label: 'DARK MODE LOGO (OPTIONAL · MAX 2 MB)',
            uploadText: 'Upload Dark Logo',
            hint: 'Auto-inverted until a dark logo is uploaded',
            currentUrl: ui.media.logoDarkUrl,
            previewClass: 'is-dark-bg'
          })}
          ${renderBrandAssetField({
            kind: 'favicon',
            label: 'BROWSER TAB FAVICON (MAX 2 MB · PNG, ICO, WEBP)',
            uploadText: 'Upload Favicon',
            hint: '',
            currentUrl: ui.media.faviconUrl,
            previewClass: 'is-favicon',
            isFavicon: true
          })}
        </div>
      </section>

      <section class="review-ss-section">
        <h2 class="review-ss-section-title">Landing Page Copy</h2>
        <div class="review-ss-form-grid">
          <div class="review-ss-field review-ss-field--full">
            <label class="review-ss-label" for="ss-tagline">LANDING TAGLINE PILL</label>
            <input class="review-input" id="ss-tagline" type="text" maxlength="160" value="${escapeHtml(ui.general.tagline)}" />
          </div>
          <div class="review-ss-field review-ss-field--full">
            <label class="review-ss-label" for="ss-brief">LANDING PRODUCT BRIEF</label>
            <textarea class="review-textarea review-textarea--wide" id="ss-brief" rows="3" maxlength="360">${escapeHtml(ui.general.heroSubheading)}</textarea>
          </div>
          <div class="review-ss-field review-ss-field--full">
            <label class="review-ss-label" for="ss-chips">LANDING FEATURE CHIPS (COMMA-SEPARATED)</label>
            <input class="review-input" id="ss-chips" type="text" value="${escapeHtml(ui.general.featureChipsText)}" placeholder="Stream Links & Uploads, Timecoded Comments, ..." />
          </div>
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-footer-left">FOOTER LEFT</label>
            <input class="review-input" id="ss-footer-left" type="text" maxlength="80" value="${escapeHtml(ui.general.footerLeft)}" />
          </div>
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-footer-rt">FOOTER RIGHT TOP</label>
            <input class="review-input" id="ss-footer-rt" type="text" maxlength="60" value="${escapeHtml(ui.general.footerRightTop)}" />
          </div>
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-footer-rb">FOOTER RIGHT BOTTOM</label>
            <input class="review-input" id="ss-footer-rb" type="text" maxlength="60" value="${escapeHtml(ui.general.footerRightBottom)}" />
          </div>
        </div>
      </section>

      <section class="review-ss-section">
        <h2 class="review-ss-section-title">Review Operations</h2>
        <div class="review-ss-form-grid">
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-expiry-days">DEFAULT DRAFT EXPIRY (DAYS)</label>
            <input class="review-input" id="ss-expiry-days" type="number" min="1" max="365" value="${escapeHtml(String(ui.general.defaultDraftExpiryDays))}" />
          </div>
          <div class="review-ss-field review-ss-field--wide">
            <label class="review-ss-label" for="ss-allowlist">ADMIN ALLOWLIST EMAILS (COMMA-SEPARATED)</label>
            <input class="review-input" id="ss-allowlist" type="text" value="${escapeHtml(ui.general.allowlistText)}" placeholder="admin@studio.com, owner@wedhubhq.com" />
          </div>
        </div>
      </section>

      <section class="review-ss-section">
        <h2 class="review-ss-section-title">Deliverable Types</h2>
        <p class="review-ss-section-desc">Options shown when creating a new deliverable. “Custom” always remains available.</p>
        <div class="review-ss-types-list" id="ss-types-list">
          ${renderDeliverableTypesRowsHtml()}
        </div>
        <div class="review-ss-type-add">
          <input class="review-input" id="ss-new-type" type="text" maxlength="48" placeholder="Add deliverable type (e.g. Pre-Wedding Film)" value="${escapeHtml(ui.newDeliverableType)}" />
          <button type="button" class="review-ss-btn-outline" id="ss-add-type-btn">+ Add Type</button>
        </div>
      </section>

      <div class="review-ss-save-bar">
        <button type="button" class="review-ss-btn-gold" id="ss-save-btn" ${ui.savingSettings ? 'disabled' : ''}>
          ${ui.savingSettings ? 'Saving...' : 'Save Site Settings'}
        </button>
      </div>
    </div>
  `;
}

function formatInr(amount = 0) {
  const n = Number(amount) || 0;
  try {
    return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  } catch {
    return `₹${n}`;
  }
}

function formatCustomerPlanLabel(planKey = '') {
  const key = String(planKey || '').toLowerCase();
  if (key === 'studio_pro' || key === 'studio_paid') return 'Studio Pro';
  if (key === 'freelancer_pro' || key === 'individual_pro' || key === 'individual_paid') return 'Freelancer (Pro)';
  return 'Freelancer (Basic)';
}

function formatEventTypeLabel(eventType = '') {
  const map = {
    payment: 'Payment',
    plan_change: 'Plan Change',
    beta_grant: 'Beta Grant',
    coupon_redeemed: 'Coupon Redeemed',
    note: 'Note',
    account_deleted: 'Account Deleted'
  };
  return map[eventType] || eventType || 'Event';
}

function getFilteredCustomers() {
  const q = ui.customers.search.trim().toLowerCase();
  return ui.customers.items.filter((c) => {
    const planKey = String(c.planKey || 'freelancer_basic').toLowerCase();
    if (ui.customers.planFilter !== 'all' && planKey !== ui.customers.planFilter) return false;
    const statusKey = String(c.status || 'active').toLowerCase();
    if (ui.customers.statusFilter !== 'all' && statusKey !== ui.customers.statusFilter) return false;
    const originKey = c.firstRegisteredSite === 'music' ? 'music' : 'review';
    if (ui.customers.originFilter !== 'all' && originKey !== ui.customers.originFilter) return false;
    if (q) {
      const hay = `${c.name || ''} ${c.email || ''} ${c.workspaceName || ''} ${c.couponCode || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function openCustomerHistoryModal(customer) {
  const events = Array.isArray(customer?.events) ? customer.events : [];
  mountReviewModal(
    `
    <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;color:var(--ink,#f0f0f0);">History — ${escapeHtml(customer?.name || customer?.email || 'Customer')}</h2>
    <p style="margin:0 0 14px;font-size:12.5px;color:var(--ink-soft,#9a9a9a);">
      ${escapeHtml(customer?.email || '')}${customer?.firstRegisteredSite ? ` · Origin: ${customer.firstRegisteredSite === 'music' ? 'Music' : 'Review'}` : ''} · Total Paid: ${escapeHtml(formatInr(customer?.totalPaidInr || 0))}
    </p>
    ${
      events.length === 0
        ? `<div class="review-ss-empty" style="padding:24px 8px;">No events logged for this customer yet.</div>`
        : `<div class="review-ss-event-list">
            ${events
              .map(
                (ev) => `
              <div class="review-ss-event-row">
                <div class="review-ss-event-main">
                  <div class="review-ss-event-title">
                    <span>${escapeHtml(ev.title || formatEventTypeLabel(ev.event_type))}</span>
                    <span class="review-ss-event-type">${escapeHtml(formatEventTypeLabel(ev.event_type))}</span>
                  </div>
                  ${ev.note ? `<div class="review-ss-event-note">${escapeHtml(ev.note)}</div>` : ''}
                </div>
                <div class="review-ss-event-meta">
                  ${Number(ev.amount_inr) ? `<strong style="color:var(--ink,#ededed);">${escapeHtml(formatInr(ev.amount_inr))}</strong>` : ''}
                  ${ev.plan_label ? `<span>${escapeHtml(ev.plan_label)}</span>` : ''}
                  <span>${escapeHtml(formatDateTime(ev.created_at))}</span>
                </div>
              </div>`
              )
              .join('')}
          </div>`
    }
    <div style="display:flex;justify-content:flex-end;margin-top:16px;">
      <button type="button" class="review-ss-btn-outline" id="ss-hist-close">Close</button>
    </div>
    `,
    { wide: true }
  );
  document.getElementById('ss-hist-close')?.addEventListener('click', closeReviewModal);
}

function openAddCustomerEventModal(customer, onReloadAdmin) {
  let busy = false;
  let errMsg = '';
  const currentPlan = customer?.planKey || 'freelancer_basic';
  const currentCycle = customer?.billingCycle || 'Free';

  const renderModal = () => {
    mountReviewModal(
      `
      <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;color:var(--ink,#f0f0f0);">Add Event — ${escapeHtml(customer?.name || customer?.email || 'Customer')}</h2>
      <p style="margin:0 0 14px;font-size:12.5px;color:var(--ink-soft,#9a9a9a);">Record a payment, plan change, beta grant, coupon, or note on this customer's Review ledger.</p>
      ${errMsg ? `<div class="review-ss-error">${escapeHtml(errMsg)}</div>` : ''}
      <form id="ss-cust-event-form">
        <div class="review-ss-coupon-grid-2">
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-ev-type">EVENT TYPE</label>
            <select class="review-select" id="ss-ev-type" required>
              <option value="payment">Payment</option>
              <option value="plan_change">Plan Change</option>
              <option value="beta_grant">Beta Grant</option>
              <option value="coupon_redeemed">Coupon Redeemed</option>
              <option value="note">Note</option>
              <option value="account_deleted">Account Deleted</option>
            </select>
          </div>
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-ev-amount">AMOUNT (₹)</label>
            <input class="review-input" id="ss-ev-amount" type="number" step="0.01" placeholder="0" value="0" />
          </div>
        </div>
        <div class="review-ss-field" style="margin-top:10px;">
          <label class="review-ss-label" for="ss-ev-title">EVENT TITLE</label>
          <input class="review-input" id="ss-ev-title" type="text" maxlength="180" placeholder="e.g. Monthly Studio Pro Renewal" required />
        </div>
        <div class="review-ss-coupon-grid-2" style="margin-top:10px;">
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-ev-plan">PLAN (OPTIONAL)</label>
            <select class="review-select" id="ss-ev-plan">
              <option value="">Keep current (${escapeHtml(formatCustomerPlanLabel(currentPlan))})</option>
              <option value="freelancer_basic">Freelancer (Basic)</option>
              <option value="freelancer_pro">Freelancer (Pro)</option>
              <option value="studio_pro">Studio Pro</option>
            </select>
          </div>
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-ev-cycle">BILLING CYCLE</label>
            <select class="review-select" id="ss-ev-cycle">
              <option value="">Keep current (${escapeHtml(currentCycle)})</option>
              <option value="Free">Free</option>
              <option value="Monthly">Monthly</option>
              <option value="Yearly">Yearly</option>
              <option value="Beta">Beta</option>
            </select>
          </div>
        </div>
        <div class="review-ss-coupon-grid-2" style="margin-top:10px;">
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-ev-beta-start">BETA START (OPTIONAL)</label>
            <input class="review-input" id="ss-ev-beta-start" type="date" />
          </div>
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-ev-beta-end">BETA END (OPTIONAL)</label>
            <input class="review-input" id="ss-ev-beta-end" type="date" />
          </div>
        </div>
        <div class="review-ss-field" style="margin-top:10px;">
          <label class="review-ss-label" for="ss-ev-coupon">COUPON CODE (OPTIONAL)</label>
          <input class="review-input" id="ss-ev-coupon" type="text" maxlength="40" style="text-transform:uppercase;" placeholder="E.G. PRO30" />
        </div>
        <div class="review-ss-field" style="margin-top:10px;">
          <label class="review-ss-label" for="ss-ev-note">NOTE (OPTIONAL)</label>
          <textarea class="review-textarea" id="ss-ev-note" rows="2" maxlength="1000" placeholder="Payment reference or admin note..."></textarea>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
          <button type="button" class="review-btn" id="ss-ev-cancel" ${busy ? 'disabled' : ''}>Cancel</button>
          <button type="submit" class="review-btn review-btn--primary" id="ss-ev-save" ${busy ? 'disabled' : ''}>${busy ? 'Saving...' : 'Save Event'}</button>
        </div>
      </form>
      `,
      { wide: true }
    );

    document.getElementById('ss-ev-cancel')?.addEventListener('click', closeReviewModal);
    document.getElementById('ss-cust-event-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = String(document.getElementById('ss-ev-title')?.value || '').trim();
      if (!title) return;
      const payload = {
        customerId: customer.id,
        eventType: document.getElementById('ss-ev-type')?.value || 'note',
        title,
        amountInr: Number(document.getElementById('ss-ev-amount')?.value || 0),
        planKey: document.getElementById('ss-ev-plan')?.value || '',
        billingCycle: document.getElementById('ss-ev-cycle')?.value || '',
        betaStartAt: document.getElementById('ss-ev-beta-start')?.value || undefined,
        betaEndAt: document.getElementById('ss-ev-beta-end')?.value || undefined,
        couponCode: String(document.getElementById('ss-ev-coupon')?.value || '').trim().toUpperCase(),
        note: String(document.getElementById('ss-ev-note')?.value || '').trim()
      };
      busy = true;
      errMsg = '';
      renderModal();
      const res = await addAdminCustomerEvent(payload);
      busy = false;
      if (!res.ok) {
        errMsg = res.error || 'Could not save event.';
        renderModal();
        return;
      }
      const updated = res.customer || {};
      ui.customers.items = ui.customers.items.map((c) => {
        if (c.id !== customer.id) return c;
        return {
          ...c,
          status: updated.status || c.status,
          planKey: updated.plan_key || c.planKey,
          billingCycle: updated.billing_cycle || c.billingCycle,
          betaStartAt: updated.beta_start_at !== undefined ? updated.beta_start_at : c.betaStartAt,
          betaEndAt: updated.beta_end_at !== undefined ? updated.beta_end_at : c.betaEndAt,
          couponCode: updated.coupon_code !== undefined ? updated.coupon_code || '' : c.couponCode,
          lastPlanLabel: updated.last_plan_label !== undefined ? updated.last_plan_label || '' : c.lastPlanLabel,
          lastPlanEndedAt: updated.last_plan_ended_at !== undefined ? updated.last_plan_ended_at : c.lastPlanEndedAt,
          totalPaidInr: updated.total_paid_inr !== undefined ? Number(updated.total_paid_inr) || 0 : c.totalPaidInr,
          events: [res.event, ...(Array.isArray(c.events) ? c.events : [])]
        };
      });
      closeReviewModal();
      showToast('Event recorded.', 'success');
      onReloadAdmin({ renderOnly: true });
    });
  };

  renderModal();
}

function renderCustomersTab() {
  const { loading, error, items } = ui.customers;
  const filtered = getFilteredCustomers();
  const activeCount = items.filter((c) => c.status !== 'deleted').length;
  const totalPaidSum = items.reduce((sum, c) => sum + (Number(c.totalPaidInr) || 0), 0);

  return `
    <div class="review-ss-toolbar review-ss-cust-toolbar">
      <div class="review-ss-cust-filters">
        <input class="review-search-input review-ss-search" type="text" id="ss-cust-search" placeholder="Search name, email, workspace, code..." value="${escapeHtml(ui.customers.search)}" />
        <select class="review-select" id="ss-cust-plan">
          <option value="all" ${ui.customers.planFilter === 'all' ? 'selected' : ''}>All Plans</option>
          <option value="freelancer_basic" ${ui.customers.planFilter === 'freelancer_basic' ? 'selected' : ''}>Freelancer (Basic)</option>
          <option value="freelancer_pro" ${ui.customers.planFilter === 'freelancer_pro' ? 'selected' : ''}>Freelancer (Pro)</option>
          <option value="studio_pro" ${ui.customers.planFilter === 'studio_pro' ? 'selected' : ''}>Studio Pro</option>
        </select>
        <select class="review-select" id="ss-cust-status">
          <option value="all" ${ui.customers.statusFilter === 'all' ? 'selected' : ''}>All Statuses</option>
          <option value="active" ${ui.customers.statusFilter === 'active' ? 'selected' : ''}>Active</option>
          <option value="deleted" ${ui.customers.statusFilter === 'deleted' ? 'selected' : ''}>Deleted</option>
        </select>
        <select class="review-select" id="ss-cust-origin">
          <option value="all" ${ui.customers.originFilter === 'all' ? 'selected' : ''}>All Origins</option>
          <option value="music" ${ui.customers.originFilter === 'music' ? 'selected' : ''}>Music</option>
          <option value="review" ${ui.customers.originFilter === 'review' ? 'selected' : ''}>Review</option>
        </select>
      </div>
      <div class="review-ss-cust-summary">
        <span class="review-ss-count">${activeCount} active · Total Paid: ${escapeHtml(formatInr(totalPaidSum))}</span>
        <button type="button" class="review-ss-btn-outline" id="ss-cust-refresh" ${loading ? 'disabled' : ''}>
          ${loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>
    </div>

    ${error ? `<div class="review-ss-error">${escapeHtml(error)}</div>` : ''}
    ${
      loading && !items.length
        ? `<div class="review-ss-empty">Loading Review customers...</div>`
        : !filtered.length
          ? `<div class="review-ss-empty">No Review customers match these filters.</div>`
          : `
      <div class="review-ss-cust-list">
        ${filtered
          .map((c) => {
            const isDeleted = c.status === 'deleted';
            const events = Array.isArray(c.events) ? c.events : [];
            const originLabel = c.firstRegisteredSite === 'music' ? 'Music' : 'Review';
            const betaWindow =
              c.betaStartAt || c.betaEndAt
                ? `${c.betaStartAt ? formatShortDate(c.betaStartAt) : '—'} → ${c.betaEndAt ? formatShortDate(c.betaEndAt) : 'Active'}`
                : '—';
            return `
              <article class="review-ss-cust-card ${isDeleted ? 'is-deleted' : ''}" data-customer-id="${escapeHtml(c.id)}">
                <div class="review-ss-cust-top">
                  <div class="review-ss-cust-identity">
                    <div class="review-ss-cust-name-line">
                      <strong>${escapeHtml(c.name)}</strong>
                      <span class="review-ss-badge ${isDeleted ? 'is-danger' : 'is-success'}">${isDeleted ? 'Deleted' : 'Active'}</span>
                      <span class="review-ss-plan-text">${escapeHtml(formatCustomerPlanLabel(c.planKey))}</span>
                    </div>
                    <div class="review-ss-cust-meta">
                      <span>${escapeHtml(c.email || '—')}</span>
                      ${c.workspaceName ? `<span>· ${escapeHtml(c.workspaceName)}</span>` : ''}
                      <span>· Joined ${escapeHtml(formatShortDate(c.joinedAt))}</span>
                      ${c.couponCode ? `<span>· Code: <strong>${escapeHtml(c.couponCode)}</strong></span>` : ''}
                      <span>· Origin: <strong>${escapeHtml(originLabel)}</strong></span>
                    </div>
                  </div>

                  <div class="review-ss-cust-right">
                    <div class="review-ss-total-paid">
                      <span class="review-ss-total-label">TOTAL PAID</span>
                      <strong>${escapeHtml(formatInr(c.totalPaidInr || 0))}</strong>
                    </div>
                    <button type="button" class="review-ss-btn-outline" data-ss-cust-history="${escapeHtml(c.id)}">History (${events.length})</button>
                    ${
                      isDeleted
                        ? ''
                        : `<button type="button" class="review-ss-text-btn" data-ss-cust-add-event="${escapeHtml(c.id)}">+ Event</button>`
                    }
                  </div>
                </div>

                <div class="review-ss-cust-milestones">
                  <span>Cycle: <strong>${escapeHtml(c.billingCycle || 'Free')}</strong></span>
                  <span>Beta: <strong>${escapeHtml(betaWindow)}</strong></span>
                  <span>Feedback: <strong>${c.feedbackSubmitted ? 'Submitted' : 'No'}</strong></span>
                  ${c.lastPlanLabel ? `<span>Last Plan: <strong>${escapeHtml(c.lastPlanLabel)}</strong>${c.lastPlanEndedAt ? ` (${escapeHtml(formatShortDate(c.lastPlanEndedAt))})` : ''}</span>` : ''}
                  ${Number(c.priorAccountsCount) > 0 ? `<span>Prior Accounts: <strong>${Number(c.priorAccountsCount)}</strong></span>` : ''}
                  <span class="review-ss-cust-usage"><strong>${Number(c.deliverableCount) || 0} Deliverables · ${Number(c.versionCount) || 0} Versions · Storage: ${escapeHtml(c.storageLabel || 'R2 Ready')}</strong></span>
                </div>
              </article>
            `;
          })
          .join('')}
      </div>`
    }
  `;
}

function renderFeedbackTab() {
  const { loading, error, items, deletingId } = ui.feedback;
  const countLabel = `${items.length} feedback submission${items.length === 1 ? '' : 's'}`;
  return `
    <div class="review-ss-toolbar review-ss-toolbar--spread">
      <span class="review-ss-count-strong">${escapeHtml(countLabel)}</span>
      <button type="button" class="review-ss-btn-outline" id="ss-fb-refresh" ${loading ? 'disabled' : ''}>
        ${loading ? 'Refreshing...' : 'Refresh Feedback'}
      </button>
    </div>

    ${error ? `<div class="review-ss-error">${escapeHtml(error)}</div>` : ''}
    ${
      loading && !items.length
        ? `<div class="review-ss-empty">Loading feedback...</div>`
        : !items.length
          ? `<div class="review-ss-empty">No Review feedback submissions yet.</div>`
          : `
      <div class="review-ss-list">
        ${items
          .map((item) => {
            const name = item.user_name || item.user_email || 'Anonymous User';
            const meta = [item.user_email, item.plan_label || 'Free', formatDateTime(item.created_at), item.page_route]
              .filter(Boolean)
              .join(' · ');
            return `
              <div class="review-ss-row review-ss-row--stack">
                <div class="review-ss-row-top">
                  <div class="review-ss-row-main">
                    <div class="review-ss-row-title">${escapeHtml(name)}</div>
                    <div class="review-ss-row-meta">${escapeHtml(meta)}</div>
                  </div>
                  <button type="button" class="review-ss-text-btn is-danger" data-ss-fb-del="${escapeHtml(item.id)}" ${deletingId === item.id ? 'disabled' : ''}>
                    ${deletingId === item.id ? 'Deleting...' : 'Delete'}
                  </button>
                </div>
                <p class="review-ss-fb-msg">${escapeHtml(item.message || '')}</p>
              </div>
            `;
          })
          .join('')}
      </div>`
    }
  `;
}

function getCouponStatusLabel(coupon) {
  if (coupon.status === 'revoked') return 'Revoked';
  if ((Number(coupon.redeemed_count) || 0) >= (Number(coupon.max_redemptions) || 1)) return 'Used';
  return 'Active';
}

function renderCouponsTab() {
  const { loading, error, items, creating, busyId, form } = ui.coupons;
  return `
    <div class="review-ss-toolbar review-ss-toolbar--spread">
      <span class="review-ss-count-strong">Coupons</span>
      <button type="button" class="review-ss-btn-outline" id="ss-cpn-refresh" ${loading ? 'disabled' : ''}>
        ${loading ? 'Refreshing...' : 'Refresh'}
      </button>
    </div>

    <div class="review-ss-card review-ss-card--spaced">
      ${error ? `<div class="review-ss-error">${escapeHtml(error)}</div>` : ''}
      <form id="ss-coupon-form">
        <div class="review-ss-coupon-grid-2">
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-cpn-code">COUPON CODE</label>
            <input class="review-input" id="ss-cpn-code" type="text" maxlength="40" placeholder="E.G. PRO30" style="text-transform:uppercase;" value="${escapeHtml(form.code)}" required />
          </div>
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-cpn-plan">PLAN</label>
            <select class="review-select" id="ss-cpn-plan">
              <option value="freelancer_pro" ${form.planKey === 'freelancer_pro' ? 'selected' : ''}>Freelancer Pro</option>
              <option value="studio_pro" ${form.planKey === 'studio_pro' ? 'selected' : ''}>Studio Pro</option>
            </select>
          </div>
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-cpn-max">MAX REDEMPTIONS</label>
            <input class="review-input" id="ss-cpn-max" type="number" min="1" max="10000" value="${escapeHtml(form.maxRedemptions)}" required />
          </div>
          <div class="review-ss-field">
            <label class="review-ss-label" for="ss-cpn-days">ACCESS DURATION (AFTER REDEMPTION)</label>
            <select class="review-select" id="ss-cpn-days">
              ${[2, 7, 14, 30, 90]
                .map((d) => `<option value="${d}" ${String(form.durationDays) === String(d) ? 'selected' : ''}>${d} Days</option>`)
                .join('')}
            </select>
          </div>
        </div>
        <div class="review-ss-coupon-note-row">
          <input class="review-input" id="ss-cpn-note" type="text" maxlength="240" placeholder="Note (optional)" value="${escapeHtml(form.note)}" />
          <button type="submit" class="review-ss-btn-outline" id="ss-cpn-create-btn" ${creating ? 'disabled' : ''}>
            ${creating ? 'Creating...' : 'Create Coupon'}
          </button>
        </div>
      </form>
    </div>

    <div class="review-ss-card">
      <div class="review-ss-card-title">Created Coupons (${items.length})</div>
      ${
        loading && !items.length
          ? `<div class="review-ss-empty">Loading coupons...</div>`
          : !items.length
            ? `<div class="review-ss-empty">No Review coupons created yet.</div>`
            : `
        <div class="review-ss-list">
          ${items
            .map((c) => {
              const statusLabel = getCouponStatusLabel(c);
              const isRevoked = c.status === 'revoked';
              const planLabel = c.plan_key === 'studio_pro' ? 'Studio Pro' : 'Freelancer Pro';
              const redemptions = Array.isArray(c.redemptions) ? c.redemptions : [];
              const meta = [
                planLabel,
                `${Number(c.duration_days) || 30} Days`,
                `${Number(c.redeemed_count) || 0} / ${Number(c.max_redemptions) || 1} redeemed`,
                c.note || ''
              ]
                .filter(Boolean)
                .join(' · ');
              return `
                <div class="review-ss-row review-ss-row--stack">
                  <div class="review-ss-row-top">
                    <div class="review-ss-row-main">
                      <div class="review-ss-row-title-line">
                        <span class="review-ss-coupon-code">${escapeHtml(c.code)}</span>
                        <span class="review-ss-dot">·</span>
                        <span class="review-ss-coupon-status is-${statusLabel.toLowerCase()}">${escapeHtml(statusLabel)}</span>
                      </div>
                      <div class="review-ss-row-meta">${escapeHtml(meta)}</div>
                    </div>
                    <div class="review-ss-coupon-actions">
                      <button type="button" class="review-ss-text-btn" data-ss-cpn-copy="${escapeHtml(c.code)}">Copy Code</button>
                      ${
                        isRevoked
                          ? ''
                          : `<button type="button" class="review-ss-text-btn" data-ss-cpn-revoke="${escapeHtml(c.id)}" ${busyId === c.id ? 'disabled' : ''}>Revoke</button>`
                      }
                      <button type="button" class="review-ss-text-btn is-danger" data-ss-cpn-remove="${escapeHtml(c.id)}" ${busyId === c.id ? 'disabled' : ''}>Remove</button>
                    </div>
                  </div>
                  ${
                    redemptions.length
                      ? `
                    <div class="review-ss-redemptions">
                      ${redemptions
                        .map((r) => {
                          const who = r.user_name || r.user_email || 'Unknown';
                          const exp = r.expires_at ? ` · expires ${formatShortDate(r.expires_at)}` : '';
                          return `<div class="review-ss-redemption-line">${escapeHtml(who)}${r.user_email && r.user_name ? ` (${escapeHtml(r.user_email)})` : ''} · redeemed ${escapeHtml(formatShortDate(r.redeemed_at))}${escapeHtml(exp)}</div>`;
                        })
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
  `;
}

export function renderAdminView({ session, adminState }) {
  if (!session) {
    return `
      <main class="review-shell review-ss-shell">
        <h1 class="review-ss-title" style="margin:0 0 8px;">Site Settings</h1>
        <p style="margin:0 0 20px;font-size:13.5px;color:var(--ink-soft,#9a9a9a);">Sign in with a WedHub Admin account to manage Review site settings.</p>
        <button type="button" class="review-ss-btn-gold" id="ss-signin-btn">Sign in</button>
      </main>
    `;
  }

  if (adminState?.loading) {
    return `
      <main class="review-shell review-ss-shell">
        <div class="review-ss-header">
          <h1 class="review-ss-title">Site Settings</h1>
        </div>
        <div class="review-ss-empty">Loading Site Settings...</div>
      </main>
    `;
  }

  if (adminState?.error) {
    return `
      <main class="review-shell review-ss-shell">
        <div class="review-ss-header">
          <h1 class="review-ss-title">Site Settings</h1>
        </div>
        <div class="review-ss-error">${escapeHtml(adminState.error)}</div>
        <button type="button" class="review-ss-btn-outline" id="ss-back-projects">Back to Projects</button>
      </main>
    `;
  }

  const s = adminState?.settings || {};
  hydrateGeneralDraft(s);

  let tabBody = '';
  if (ui.activeTab === 'customers') tabBody = renderCustomersTab();
  else if (ui.activeTab === 'feedback') tabBody = renderFeedbackTab();
  else if (ui.activeTab === 'coupons') tabBody = renderCouponsTab();
  else tabBody = renderGeneralTab();

  return `
    <main class="review-shell review-ss-shell">
      <header class="review-ss-header">
        <h1 class="review-ss-title">Site Settings</h1>
        <nav class="review-ss-tabs" role="tablist" aria-label="Site Settings sections">
          ${TABS.map(
            (t) => `
            <button
              type="button"
              role="tab"
              aria-selected="${ui.activeTab === t.id ? 'true' : 'false'}"
              class="review-ss-tab ${ui.activeTab === t.id ? 'is-active' : ''}"
              data-ss-tab="${t.id}"
            >${escapeHtml(t.label)}</button>`
          ).join('')}
        </nav>
      </header>

      <div class="review-ss-body">
        ${tabBody}
      </div>
    </main>
  `;
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(file);
  });
}

function syncGeneralInputsFromDom() {
  const getVal = (id) => document.getElementById(id)?.value;
  const tagline = getVal('ss-tagline');
  if (tagline !== undefined) ui.general.tagline = tagline;
  const brief = getVal('ss-brief');
  if (brief !== undefined) ui.general.heroSubheading = brief;
  const chips = getVal('ss-chips');
  if (chips !== undefined) ui.general.featureChipsText = chips;
  const fl = getVal('ss-footer-left');
  if (fl !== undefined) ui.general.footerLeft = fl;
  const frt = getVal('ss-footer-rt');
  if (frt !== undefined) ui.general.footerRightTop = frt;
  const frb = getVal('ss-footer-rb');
  if (frb !== undefined) ui.general.footerRightBottom = frb;
  const exp = getVal('ss-expiry-days');
  if (exp !== undefined) ui.general.defaultDraftExpiryDays = Number(exp) || DEFAULT_DRAFT_EXPIRY_DAYS;
  const allow = getVal('ss-allowlist');
  if (allow !== undefined) ui.general.allowlistText = allow;
  const newType = getVal('ss-new-type');
  if (newType !== undefined) ui.newDeliverableType = newType;
}

async function loadTabData(tabId, onReloadAdmin, { force = false } = {}) {
  if (tabId === 'customers' && (force || (!ui.customers.loaded && !ui.customers.loading && !ui.customers.error))) {
    ui.customers.loading = true;
    ui.customers.error = '';
    onReloadAdmin({ renderOnly: true });
    const res = await fetchAdminCustomers();
    ui.customers.loading = false;
    if (!res.ok) {
      ui.customers.error = res.error || 'Could not load customers.';
    } else {
      ui.customers.loaded = true;
      ui.customers.items = Array.isArray(res.customers) ? res.customers : [];
    }
    onReloadAdmin({ renderOnly: true });
  } else if (tabId === 'feedback' && (force || (!ui.feedback.loaded && !ui.feedback.loading && !ui.feedback.error))) {
    ui.feedback.loading = true;
    ui.feedback.error = '';
    onReloadAdmin({ renderOnly: true });
    const res = await fetchAdminFeedback();
    ui.feedback.loading = false;
    if (!res.ok) {
      ui.feedback.error = res.error || 'Could not load feedback.';
    } else {
      ui.feedback.loaded = true;
      ui.feedback.items = Array.isArray(res.feedback) ? res.feedback : [];
    }
    onReloadAdmin({ renderOnly: true });
  } else if (tabId === 'coupons' && (force || (!ui.coupons.loaded && !ui.coupons.loading && !ui.coupons.error))) {
    ui.coupons.loading = true;
    ui.coupons.error = '';
    onReloadAdmin({ renderOnly: true });
    const res = await fetchAdminCoupons();
    ui.coupons.loading = false;
    if (!res.ok) {
      ui.coupons.error = res.error || 'Could not load coupons.';
    } else {
      ui.coupons.loaded = true;
      ui.coupons.items = Array.isArray(res.coupons) ? res.coupons : [];
    }
    onReloadAdmin({ renderOnly: true });
  }
}

export function bindAdminEvents({ onBack, onReloadAdmin, onSettingsUpdated }) {
  document.getElementById('ss-signin-btn')?.addEventListener('click', () => {
    openReviewSignInModal({ onSuccess: () => onReloadAdmin() });
  });
  document.getElementById('ss-back-projects')?.addEventListener('click', onBack);

  document.querySelectorAll('[data-ss-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (ui.activeTab === 'general') syncGeneralInputsFromDom();
      const next = btn.dataset.ssTab;
      if (!next || next === ui.activeTab) return;
      ui.activeTab = next;
      onReloadAdmin({ renderOnly: true });
      loadTabData(next, onReloadAdmin);
    });
  });

  // Trigger lazy load if the active tab needs data right after mount
  if (ui.activeTab !== 'general') {
    loadTabData(ui.activeTab, onReloadAdmin);
  }

  // ---- General Tab ----
  document.querySelectorAll('[data-ss-upload]').forEach((input) => {
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      const kind = input.dataset.ssUpload;
      if (!file || !kind) return;
      syncGeneralInputsFromDom();
      ui.uploadingKind = kind;
      onReloadAdmin({ renderOnly: true });
      try {
        const dataBase64 = await readFileAsBase64(file);
        const res = await uploadAdminMedia({ kind, contentType: file.type, dataBase64 });
        if (!res.ok) {
          showToast(res.error || 'Upload failed.', 'error');
        } else {
          if (kind === 'logo_light') ui.media.logoLightUrl = res.url;
          if (kind === 'logo_dark') ui.media.logoDarkUrl = res.url;
          if (kind === 'favicon') ui.media.faviconUrl = res.url;
          showToast('Image uploaded. Click Save Site Settings to publish.', 'success');
        }
      } catch (err) {
        showToast(err.message || 'Upload failed.', 'error');
      } finally {
        ui.uploadingKind = '';
        onReloadAdmin({ renderOnly: true });
      }
    });
  });

  document.querySelectorAll('[data-ss-reset-media]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncGeneralInputsFromDom();
      const kind = btn.dataset.ssResetMedia;
      if (kind === 'logo_light') ui.media.logoLightUrl = '';
      if (kind === 'logo_dark') ui.media.logoDarkUrl = '';
      if (kind === 'favicon') ui.media.faviconUrl = '';
      onReloadAdmin({ renderOnly: true });
    });
  });

  function bindDeliverableTypesListEvents() {
    const listEl = document.getElementById('ss-types-list');
    if (!listEl) return;

    listEl.querySelectorAll('[data-ss-type-up]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.ssTypeUp);
        if (idx > 0 && idx < ui.deliverableTypes.length) {
          [ui.deliverableTypes[idx - 1], ui.deliverableTypes[idx]] = [ui.deliverableTypes[idx], ui.deliverableTypes[idx - 1]];
          updateDeliverableTypesInPlace();
        }
      });
    });

    listEl.querySelectorAll('[data-ss-type-down]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.ssTypeDown);
        if (idx >= 0 && idx < ui.deliverableTypes.length - 1) {
          [ui.deliverableTypes[idx], ui.deliverableTypes[idx + 1]] = [ui.deliverableTypes[idx + 1], ui.deliverableTypes[idx]];
          updateDeliverableTypesInPlace();
        }
      });
    });

    listEl.querySelectorAll('[data-ss-type-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.ssTypeDel);
        if (idx >= 0 && idx < ui.deliverableTypes.length && ui.deliverableTypes[idx].toLowerCase() !== 'custom') {
          ui.deliverableTypes.splice(idx, 1);
          updateDeliverableTypesInPlace();
        }
      });
    });
  }

  function updateDeliverableTypesInPlace({ focusInput = false } = {}) {
    preserveScroll(() => {
      const listEl = document.getElementById('ss-types-list');
      if (listEl) {
        listEl.innerHTML = renderDeliverableTypesRowsHtml();
        bindDeliverableTypesListEvents();
      }
      if (focusInput) {
        const inputEl = document.getElementById('ss-new-type');
        if (inputEl) {
          inputEl.value = '';
          inputEl.focus({ preventScroll: true });
        }
      }
    });
  }

  function handleAddDeliverableType() {
    const inputEl = document.getElementById('ss-new-type');
    const label = String(inputEl?.value ?? ui.newDeliverableType ?? '').trim().slice(0, 48);
    if (!label) return;
    if (ui.deliverableTypes.some((t) => t.toLowerCase() === label.toLowerCase())) {
      showToast('That deliverable type already exists.', 'error');
      return;
    }
    if (ui.deliverableTypes.length >= 25) {
      showToast('Maximum 25 deliverable types allowed.', 'error');
      return;
    }
    const customIdx = ui.deliverableTypes.findIndex((t) => t.toLowerCase() === 'custom');
    if (customIdx >= 0) ui.deliverableTypes.splice(customIdx, 0, label);
    else ui.deliverableTypes.push(label);
    ui.newDeliverableType = '';
    updateDeliverableTypesInPlace({ focusInput: true });
  }

  document.getElementById('ss-add-type-btn')?.addEventListener('click', handleAddDeliverableType);
  document.getElementById('ss-new-type')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddDeliverableType();
    }
  });
  bindDeliverableTypesListEvents();

  document.getElementById('ss-save-btn')?.addEventListener('click', async () => {
    syncGeneralInputsFromDom();
    const allowlist = ui.general.allowlistText
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    const chips = ui.general.featureChipsText
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    const expiryDays = Math.max(1, Math.min(365, Math.round(Number(ui.general.defaultDraftExpiryDays) || DEFAULT_DRAFT_EXPIRY_DAYS)));

    const patch = {
      tagline: ui.general.tagline.trim(),
      hero_subheading: ui.general.heroSubheading.trim(),
      logo_url: ui.media.logoDarkUrl.trim(),
      favicon_url: ui.media.faviconUrl.trim(),
      admin_allowlist_emails: allowlist,
      deliverable_types: ui.deliverableTypes,
      feature_flags: {
        logoLightUrl: ui.media.logoLightUrl.trim(),
        logoDarkUrl: ui.media.logoDarkUrl.trim(),
        landingFeatureChips: chips,
        footerLeft: ui.general.footerLeft.trim(),
        footerRightTop: ui.general.footerRightTop.trim(),
        footerRightBottom: ui.general.footerRightBottom.trim(),
        defaultDraftExpiryDays: expiryDays
      }
    };

    ui.savingSettings = true;
    onReloadAdmin({ renderOnly: true });
    const res = await saveAdminSettings(patch, { dryRun: false });
    ui.savingSettings = false;
    if (!res.ok) {
      showToast(res.error || 'Could not save site settings.', 'error');
      onReloadAdmin({ renderOnly: true });
      return;
    }
    hydrateGeneralDraft(res.settings, { force: true });
    showToast('Site settings saved.', 'success');
    onSettingsUpdated(res.settings);
  });

  // ---- Customers Tab ----
  document.getElementById('ss-cust-search')?.addEventListener('input', (e) => {
    ui.customers.search = e.target.value;
    const caret = e.target.selectionStart;
    onReloadAdmin({ renderOnly: true });
    const next = document.getElementById('ss-cust-search');
    if (next) {
      next.focus({ preventScroll: true });
      if (typeof caret === 'number') next.setSelectionRange(caret, caret);
    }
  });
  document.getElementById('ss-cust-plan')?.addEventListener('change', (e) => {
    ui.customers.planFilter = e.target.value;
    onReloadAdmin({ renderOnly: true });
  });
  document.getElementById('ss-cust-status')?.addEventListener('change', (e) => {
    ui.customers.statusFilter = e.target.value;
    onReloadAdmin({ renderOnly: true });
  });
  document.getElementById('ss-cust-origin')?.addEventListener('change', (e) => {
    ui.customers.originFilter = e.target.value;
    onReloadAdmin({ renderOnly: true });
  });
  document.getElementById('ss-cust-refresh')?.addEventListener('click', () => {
    loadTabData('customers', onReloadAdmin, { force: true });
  });
  document.querySelectorAll('[data-ss-cust-history]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cust = ui.customers.items.find((c) => c.id === btn.dataset.ssCustHistory);
      if (cust) openCustomerHistoryModal(cust);
    });
  });
  document.querySelectorAll('[data-ss-cust-add-event]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cust = ui.customers.items.find((c) => c.id === btn.dataset.ssCustAddEvent);
      if (cust) openAddCustomerEventModal(cust, onReloadAdmin);
    });
  });

  // ---- Feedback Tab ----
  document.getElementById('ss-fb-refresh')?.addEventListener('click', () => {
    loadTabData('feedback', onReloadAdmin, { force: true });
  });
  document.querySelectorAll('[data-ss-fb-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.ssFbDel;
      if (!id) return;
      ui.feedback.deletingId = id;
      onReloadAdmin({ renderOnly: true });
      const res = await deleteAdminFeedback(id);
      ui.feedback.deletingId = '';
      if (!res.ok) {
        showToast(res.error || 'Could not delete feedback.', 'error');
      } else {
        ui.feedback.items = ui.feedback.items.filter((i) => i.id !== id);
        showToast('Feedback deleted.', 'success');
      }
      onReloadAdmin({ renderOnly: true });
    });
  });

  // ---- Coupons Tab ----
  document.getElementById('ss-cpn-refresh')?.addEventListener('click', () => {
    loadTabData('coupons', onReloadAdmin, { force: true });
  });
  document.getElementById('ss-coupon-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    ui.coupons.form = {
      code: String(document.getElementById('ss-cpn-code')?.value || '').trim().toUpperCase(),
      planKey: document.getElementById('ss-cpn-plan')?.value || 'studio_pro',
      maxRedemptions: String(document.getElementById('ss-cpn-max')?.value || '1'),
      durationDays: String(document.getElementById('ss-cpn-days')?.value || '30'),
      note: String(document.getElementById('ss-cpn-note')?.value || '').trim()
    };
    ui.coupons.creating = true;
    onReloadAdmin({ renderOnly: true });
    const res = await createAdminCoupon({
      code: ui.coupons.form.code,
      plan_key: ui.coupons.form.planKey,
      max_redemptions: Number(ui.coupons.form.maxRedemptions),
      duration_days: Number(ui.coupons.form.durationDays),
      note: ui.coupons.form.note
    });
    ui.coupons.creating = false;
    if (!res.ok) {
      showToast(res.error || 'Could not create coupon.', 'error');
    } else {
      ui.coupons.items = [res.coupon, ...ui.coupons.items];
      ui.coupons.form = { ...ui.coupons.form, code: '', note: '' };
      showToast(`Coupon ${res.coupon.code} created.`, 'success');
    }
    onReloadAdmin({ renderOnly: true });
  });

  document.querySelectorAll('[data-ss-cpn-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = btn.dataset.ssCpnCopy || '';
      try {
        await navigator.clipboard.writeText(code);
        showToast(`Copied ${code}.`, 'success');
      } catch {
        showToast(code, 'info');
      }
    });
  });

  document.querySelectorAll('[data-ss-cpn-revoke]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.ssCpnRevoke;
      if (!id) return;
      ui.coupons.busyId = id;
      onReloadAdmin({ renderOnly: true });
      const res = await revokeAdminCoupon(id);
      ui.coupons.busyId = '';
      if (!res.ok) {
        showToast(res.error || 'Could not revoke coupon.', 'error');
      } else {
        ui.coupons.items = ui.coupons.items.map((c) => (c.id === id ? { ...c, status: 'revoked' } : c));
        showToast('Coupon revoked.', 'success');
      }
      onReloadAdmin({ renderOnly: true });
    });
  });

  document.querySelectorAll('[data-ss-cpn-remove]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.ssCpnRemove;
      if (!id) return;
      ui.coupons.busyId = id;
      onReloadAdmin({ renderOnly: true });
      const res = await deleteAdminCoupon(id);
      ui.coupons.busyId = '';
      if (!res.ok) {
        showToast(res.error || 'Could not remove coupon.', 'error');
      } else {
        ui.coupons.items = ui.coupons.items.filter((c) => c.id !== id);
        showToast('Coupon removed.', 'success');
      }
      onReloadAdmin({ renderOnly: true });
    });
  });
}
