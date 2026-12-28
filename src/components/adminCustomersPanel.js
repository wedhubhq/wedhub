import { escapeHtml } from './trackRow.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import {
  formatBillingCycle,
  formatBillingEventLabel,
  formatInr,
  formatPaymentMethodLabel,
  formatPlanLabel,
  formatPlanStatus,
  formatShortDate
} from '../utils/planEntitlements.js';

let loadedForUserId = '';
let state = { loaded: false, loading: false, error: '', rows: [] };
let searchQuery = '';
let planFilter = 'all';
let statusFilter = 'all';
const expandedUserIds = new Set();
let eventDrawerUserId = null;
let eventDrawerStatus = null;

function syncCacheIdentity() {
  const uid = store.userId || '';
  if (loadedForUserId !== uid) {
    loadedForUserId = uid;
    state = { loaded: false, loading: false, error: '', rows: [] };
    expandedUserIds.clear();
    eventDrawerUserId = null;
    eventDrawerStatus = null;
  }
}

export async function loadAdminCustomers(force = false) {
  syncCacheIdentity();
  if (!store.userId || !store.isWedHubAdmin() || state.loading) return;
  if (state.loaded && !force) return;
  state.loading = true;
  state.error = '';
  try {
    const res = await store.fetchAdminCustomerHistories();
    if (res?.error) state.error = res.error;
    else state.rows = Array.isArray(res?.customers) ? res.customers : [];
    state.loaded = true;
  } catch (err) {
    state.error = err?.message || 'Could not load customer histories.';
    state.loaded = true;
  } finally {
    state.loading = false;
    if (store.state.currentRoute === 'site-settings' || store.state.currentRoute === 'admin') {
      store.notify({ backgroundSync: true });
    }
  }
}

function normalizeFilterPlan(plan) {
  if (plan === 'studio_trial' || plan === 'studio_paid') return 'studio_paid';
  if (plan === 'individual_paid') return 'individual_paid';
  return 'individual_free';
}

export function renderAdminCustomersPanel() {
  syncCacheIdentity();
  if (!store.isWedHubAdmin()) {
    return `<div class="card-surface" style="padding:28px;text-align:center;color:var(--ink-soft);">WedHub Admin access required.</div>`;
  }

  const q = searchQuery.trim().toLowerCase();
  const filtered = state.rows.filter((c) => {
    const isDeleted = c.account_status === 'Deleted';
    if (planFilter !== 'all' && normalizeFilterPlan(c.current_plan || c.plan) !== planFilter) {
      return false;
    }
    if (statusFilter === 'deleted') {
      if (!isDeleted) return false;
    } else if (statusFilter !== 'all') {
      if (isDeleted) return false;
      if (String(c.plan_status || 'active') !== statusFilter) return false;
    }
    if (!q) return true;
    const refs = (c.billing_events || [])
      .map((ev) => `${ev.gateway_payment_id || ''} ${ev.discount_code || ''} ${ev.admin_note || ''}`)
      .join(' ');
    return `${c.name || ''} ${c.email || ''} ${c.phone || ''} ${c.workspace_name || ''} ${c.agency || ''} ${c.beta_code_used || ''} ${c.coupon_code_used || ''} ${formatPlanLabel(c.current_plan || c.plan)} ${refs}`
      .toLowerCase()
      .includes(q);
  });

  const activeCount = state.rows.filter((c) => c.account_status !== 'Deleted').length;
  const totalRevenueInr = state.rows.reduce((sum, c) => sum + (Number(c.total_paid_inr) || 0), 0);

  return `
    <div class="admin-customers-panel">
      <div class="section-header" style="margin-bottom:12px;flex-wrap:wrap;gap:10px;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <div class="search-pill-wrap" style="max-width:300px;margin:0;">
            ${icons.search}
            <input class="search-pill-input" id="admin-customers-search" value="${escapeHtml(searchQuery)}" placeholder="Search name, email, workspace, code, ref..." />
            ${searchQuery ? `<button type="button" class="search-clear-btn" id="clear-admin-customers-search">✕</button>` : ''}
          </div>
          <select class="field-select" id="admin-customers-plan-filter" style="width:auto;padding:7px 10px;font-size:12.5px;">
            <option value="all" ${planFilter === 'all' ? 'selected' : ''}>All Plans</option>
            <option value="individual_free" ${planFilter === 'individual_free' ? 'selected' : ''}>Solo (Basic)</option>
            <option value="individual_paid" ${planFilter === 'individual_paid' ? 'selected' : ''}>Solo (Pro)</option>
            <option value="studio_paid" ${planFilter === 'studio_paid' ? 'selected' : ''}>Studio Pro</option>
          </select>
          <select class="field-select" id="admin-customers-status-filter" style="width:auto;padding:7px 10px;font-size:12.5px;">
            <option value="all" ${statusFilter === 'all' ? 'selected' : ''}>All Statuses</option>
            <option value="active" ${statusFilter === 'active' ? 'selected' : ''}>Active</option>
            <option value="grace_period" ${statusFilter === 'grace_period' ? 'selected' : ''}>Grace Period</option>
            <option value="expired" ${statusFilter === 'expired' ? 'selected' : ''}>Expired</option>
            <option value="cancelled" ${statusFilter === 'cancelled' ? 'selected' : ''}>Cancelled</option>
            <option value="deleted" ${statusFilter === 'deleted' ? 'selected' : ''}>Deleted</option>
          </select>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <span class="inline-meta-muted" style="font-variant-numeric:tabular-nums;">${activeCount} active · Total Paid: ${escapeHtml(formatInr(totalRevenueInr))}</span>
          <button type="button" class="btn-pill-outline btn-sm" id="refresh-admin-customers-btn">${state.loading ? 'Refreshing...' : 'Refresh'}</button>
        </div>
      </div>

      ${state.error ? `<div class="alert-banner alert-banner--danger" style="margin-bottom:12px;">${escapeHtml(state.error)}</div>` : ''}
      ${eventDrawerStatus ? `<div class="alert-banner ${eventDrawerStatus.ok ? 'alert-banner--info' : 'alert-banner--danger'}" style="margin-bottom:12px;">${escapeHtml(eventDrawerStatus.text)}</div>` : ''}

      <div class="customer-history-list">
        ${
          !state.loaded && state.loading
            ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">Loading customer histories...</div>`
            : filtered.length === 0
            ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">No matching customers found.</div>`
            : filtered
                .map((c) => {
                  const isDeleted = c.account_status === 'Deleted';
                  const effPlan = c.current_plan || c.plan || 'individual_free';
                  const planLabel = formatPlanLabel(effPlan);
                  const statusMeta = formatPlanStatus(c.plan_status || (isDeleted ? 'cancelled' : 'active'));
                  const events = Array.isArray(c.billing_events) ? c.billing_events : [];
                  const isExpanded = expandedUserIds.has(c.id);
                  const isDrawerOpen = eventDrawerUserId === c.id;
                  const betaWindow =
                    c.beta_started_at || c.beta_ended_at
                      ? `${c.beta_started_at ? formatShortDate(c.beta_started_at) : '—'} → ${c.beta_ended_at ? formatShortDate(c.beta_ended_at) : 'Active'}`
                      : '—';
                  const betaCode = c.beta_code_used || c.coupon_code_used || '';

                  return `
                    <article class="customer-history-card ${isDeleted ? 'is-deleted' : ''}" data-customer-id="${escapeHtml(c.id)}">
                      <div class="customer-history-top">
                        <div class="customer-history-identity">
                          <div class="customer-history-name-line">
                            <strong>${escapeHtml(c.name || '—')}</strong>
                            <span class="plan-status-badge is-${isDeleted ? 'danger' : statusMeta.tone}">${isDeleted ? 'Deleted' : escapeHtml(statusMeta.label)}</span>
                            <span class="customer-plan-pill">${escapeHtml(planLabel)}</span>
                            ${
                              !isDeleted && c.pending_manual_refund
                                ? `<span class="plan-status-badge is-warn">Pending Refund</span>`
                                : ''
                            }
                          </div>
                          <div class="customer-history-meta">
                            <span>${escapeHtml(c.email || '—')}</span>
                            ${c.workspace_name ? `<span>· ${escapeHtml(c.workspace_name)}</span>` : ''}
                            <span>· Joined ${escapeHtml(formatShortDate(c.joined_at))}</span>
                            ${c.plan_expires_at ? `<span>· Expires ${escapeHtml(formatShortDate(c.plan_expires_at))}</span>` : ''}
                            ${betaCode ? `<span>· Code: <strong>${escapeHtml(betaCode)}</strong></span>` : ''}
                          </div>
                        </div>

                        <div class="customer-history-right">
                          <div class="customer-total-paid">
                            <span class="customer-total-label">Total Paid</span>
                            <strong style="font-variant-numeric:tabular-nums;">${escapeHtml(formatInr(c.total_paid_inr || 0))}</strong>
                          </div>
                          <button type="button" class="btn-pill-outline btn-sm toggle-customer-timeline-btn" data-user-id="${escapeHtml(c.id)}">
                            ${isExpanded ? 'Hide Timeline' : `History (${events.length})`}
                          </button>
                          ${
                            !isDeleted
                              ? `<button type="button" class="btn-ghost-action open-customer-event-drawer-btn" data-user-id="${escapeHtml(c.id)}">${isDrawerOpen ? 'Close' : '+ Event'}</button>`
                              : ''
                          }
                          ${
                            !isDeleted && c.pending_manual_refund
                              ? `<button type="button" class="btn-pill-outline btn-sm resolve-refund-btn" data-user-id="${escapeHtml(c.id)}">Resolve Refund</button>`
                              : ''
                          }
                        </div>
                      </div>

                      <div class="customer-history-milestones">
                        <span>Cycle: <strong>${escapeHtml(formatBillingCycle(c.billing_cycle))}</strong></span>
                        <span>Beta: <strong>${escapeHtml(betaWindow)}</strong></span>
                        <span>Feedback: <strong>${c.beta_feedback_submitted ? 'Submitted' : 'No'}</strong></span>
                        ${Number(c.previous_accounts_count) > 0 ? `<span>Prior Accounts: <strong>${Number(c.previous_accounts_count)}</strong></span>` : ''}
                        ${c.last_plan_name ? `<span>Last Plan: <strong>${escapeHtml(c.last_plan_name)}</strong>${c.last_plan_ended_at ? ` (${escapeHtml(formatShortDate(c.last_plan_ended_at))})` : ''}</span>` : ''}
                        ${c.grace_period_ends_at ? `<span>Grace Until: <strong>${escapeHtml(formatShortDate(c.grace_period_ends_at))}</strong></span>` : ''}
                      </div>

                      ${
                        isDrawerOpen && !isDeleted
                          ? `
                        <form class="customer-event-form" data-user-id="${escapeHtml(c.id)}">
                          <div class="customer-event-form-title">Record Manual Plan Event / Extension</div>
                          <div class="grid-3" style="gap:8px;margin-bottom:8px;">
                            <select class="field-select" name="eventType" required>
                              <option value="manual_extension">Manual Extension</option>
                              <option value="upgraded">Upgraded</option>
                              <option value="downgraded">Downgraded</option>
                              <option value="payment_succeeded">Payment Succeeded</option>
                              <option value="refund">Refund</option>
                              <option value="beta_started">Beta Started</option>
                              <option value="beta_ended">Beta Ended</option>
                            </select>
                            <select class="field-select" name="plan">
                              <option value="individual_free" ${effPlan === 'individual_free' ? 'selected' : ''}>Solo (Basic)</option>
                              <option value="individual_paid" ${effPlan === 'individual_paid' ? 'selected' : ''}>Solo (Pro)</option>
                              <option value="studio_paid" ${effPlan === 'studio_paid' || effPlan === 'studio_trial' ? 'selected' : ''}>Studio Pro</option>
                            </select>
                            <select class="field-select" name="billingCycle">
                              <option value="beta">Beta</option>
                              <option value="monthly">Monthly</option>
                              <option value="annual">Annual</option>
                              <option value="free">Free</option>
                            </select>
                          </div>
                          <div class="grid-3" style="gap:8px;margin-bottom:8px;">
                            <input class="field-input" type="number" name="durationDays" min="1" placeholder="Extend days (e.g. 30)" />
                            <input class="field-input" type="number" step="0.01" name="amountInr" placeholder="Amount (₹)" />
                            <select class="field-select" name="paymentMethodType">
                              <option value="admin_grant">Admin Grant</option>
                              <option value="upi">UPI</option>
                              <option value="card">Card</option>
                              <option value="netbanking">Netbanking</option>
                              <option value="manual_transfer">Manual Transfer</option>
                              <option value="coupon">Coupon Code</option>
                              <option value="beta">Beta Access</option>
                            </select>
                          </div>
                          <div class="grid-2" style="gap:8px;margin-bottom:8px;">
                            <input class="field-input" name="gatewayPaymentId" placeholder="Gateway / Reference ID (optional)" />
                            <input class="field-input" name="discountCode" placeholder="Discount / Beta Code (optional)" />
                          </div>
                          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                            <input class="field-input" name="adminNote" placeholder="Admin note (visible in customer history)" style="flex:1;min-width:180px;" />
                            <button type="submit" class="btn-pill-dark btn-sm">Save Event</button>
                          </div>
                        </form>`
                          : ''
                      }

                      ${
                        isExpanded
                          ? `
                        <div class="customer-timeline">
                          ${
                            events.length === 0
                              ? `<div style="font-size:12px;color:var(--ink-soft);">No billing or plan events logged yet.</div>`
                              : events
                                  .map(
                                    (ev) => `
                                <div class="billing-event-row">
                                  <div class="billing-event-main">
                                    <strong>${escapeHtml(formatBillingEventLabel(ev.event_type))}</strong>
                                    <span class="inline-meta-muted">· ${escapeHtml(ev.plan_label || formatPlanLabel(ev.plan))} · ${escapeHtml(formatBillingCycle(ev.billing_cycle))}</span>
                                    ${ev.is_previous_account ? `<span class="billing-prev-account-badge">Previous account</span>` : ''}
                                    ${ev.admin_note ? `<div class="billing-event-note">${escapeHtml(ev.admin_note)}</div>` : ''}
                                  </div>
                                  <div class="billing-event-meta">
                                    <span style="font-variant-numeric:tabular-nums;">${escapeHtml(formatInr(ev.amount_inr))}</span>
                                    <span>${escapeHtml(formatPaymentMethodLabel(ev.payment_method_type))}</span>
                                    ${ev.gateway_payment_id || ev.discount_code ? `<span class="billing-event-ref">${escapeHtml(ev.gateway_payment_id || ev.discount_code)}</span>` : ''}
                                    <span style="font-variant-numeric:tabular-nums;">${escapeHtml(formatShortDate(ev.created_at))}</span>
                                  </div>
                                </div>`
                                  )
                                  .join('')
                          }
                        </div>`
                          : ''
                      }
                    </article>
                  `;
                })
                .join('')
        }
      </div>
    </div>
  `;
}

export function bindAdminCustomersEvents() {
  if (!store.isWedHubAdmin()) return;
  if (!state.loaded && !state.loading) loadAdminCustomers(false);

  const searchInput = document.getElementById('admin-customers-search');
  searchInput?.addEventListener('input', (e) => {
    const val = e.target.value;
    searchQuery = val;
    store.notify();
    requestAnimationFrame(() => {
      const next = document.getElementById('admin-customers-search');
      if (next) {
        next.focus();
        next.setSelectionRange(val.length, val.length);
      }
    });
  });

  document.getElementById('clear-admin-customers-search')?.addEventListener('click', () => {
    searchQuery = '';
    store.notify();
  });

  document.getElementById('admin-customers-plan-filter')?.addEventListener('change', (e) => {
    planFilter = e.target.value;
    store.notify();
  });

  document.getElementById('admin-customers-status-filter')?.addEventListener('change', (e) => {
    statusFilter = e.target.value;
    store.notify();
  });

  document.getElementById('refresh-admin-customers-btn')?.addEventListener('click', () => {
    eventDrawerStatus = null;
    loadAdminCustomers(true);
  });

  document.querySelectorAll('.toggle-customer-timeline-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = btn.dataset.userId;
      if (!uid) return;
      if (expandedUserIds.has(uid)) expandedUserIds.delete(uid);
      else expandedUserIds.add(uid);
      store.notify();
    });
  });

  document.querySelectorAll('.open-customer-event-drawer-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = btn.dataset.userId;
      eventDrawerUserId = eventDrawerUserId === uid ? null : uid;
      eventDrawerStatus = null;
      store.notify();
    });
  });

  document.querySelectorAll('.customer-event-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const userId = form.dataset.userId;
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      const res = await store.adminRecordManualPlanEvent({
        userId,
        eventType: String(fd.get('eventType') || 'manual_extension'),
        plan: String(fd.get('plan') || ''),
        billingCycle: String(fd.get('billingCycle') || ''),
        durationDays: fd.get('durationDays') ? Number(fd.get('durationDays')) : null,
        amountInr: fd.get('amountInr') ? Number(fd.get('amountInr')) : null,
        paymentMethodType: String(fd.get('paymentMethodType') || ''),
        gatewayPaymentId: String(fd.get('gatewayPaymentId') || ''),
        discountCode: String(fd.get('discountCode') || ''),
        adminNote: String(fd.get('adminNote') || '')
      });
      if (res?.ok) {
        eventDrawerUserId = null;
        eventDrawerStatus = { ok: true, text: 'Plan event recorded and ledger updated.' };
        expandedUserIds.add(userId);
        await loadAdminCustomers(true);
      } else {
        eventDrawerStatus = { ok: false, text: res?.error || 'Could not record plan event.' };
        store.notify();
      }
    });
  });

  document.querySelectorAll('.resolve-refund-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await store.markManualRefundResolved(btn.dataset.userId);
      if (res?.ok) {
        store.toast('Marked manual refund resolved.');
        await loadAdminCustomers(true);
      }
    });
  });
}
