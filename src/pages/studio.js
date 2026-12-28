import {
  openAccountModal,
  openAddClientModal,
  openAddCoupleModal,
  openDeleteClientModal,
  openDeleteCoupleModal,
  openEditClientModal,
  openEditCouplePortalModal
} from '../components/modals.js';
import { escapeHtml } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

let activeStudioTab = 'clients';
let studioSearchQuery = '';
let studioFilterClientId = '';
let studioFilterYear = '';
let studioFilterMonth = '';
const studioCollapsedClientIds = new Set();

function renderCoupleRowHtml(client, couple, portal, { canManageClients }) {
  const monthFromPortal = portal?.weddingMonth ? MONTH_LABELS[Number(portal.weddingMonth) - 1] || '' : '';
  const dateLabel = portal
    ? [monthFromPortal, portal.weddingYear].filter(Boolean).join(' ')
    : [couple.weddingMonth, couple.weddingYear].filter(Boolean).join(' ');

  return `
    <div class="open-list-row" data-studio-couple-row="${couple.id}">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">
        <strong style="font-size:14px;">${escapeHtml(couple.names)}</strong>
        ${dateLabel ? `<span class="inline-meta-muted">· ${escapeHtml(dateLabel)}</span>` : ''}
        ${
          portal
            ? `<span class="inline-meta-muted" aria-hidden="true">·</span><button type="button" class="open-inline-link studio-open-portal-btn" title="Open in Couple Music Portal">Portal Active →</button>`
            : ''
        }
      </div>
      <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
        ${
          canManageClients
            ? `<button type="button" class="btn-ghost-action studio-edit-couple-btn" data-client-id="${client.id}" data-couple-id="${couple.id}">Edit</button>
               <button type="button" class="btn-ghost-action btn-ghost-danger studio-delete-couple-btn" data-client-id="${client.id}" data-couple-id="${couple.id}">Delete</button>`
            : ''
        }
      </div>
    </div>
  `;
}

function renderClientsSectionHtml() {
  const { clients, couplePortals } = store.state;
  const limits = store.getLimits();
  const isCurator = store.isCurator();
  const canTrackClients = limits.clientTracking || isCurator;
  const canManageClients = store.canManageClientsAndCouples();

  if (!canTrackClients) {
    const preservedHtml =
      (clients || []).length > 0
        ? `
          <div class="card-surface preserved-readonly-card" style="padding:16px;margin-top:12px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
              <strong style="font-size:14px;">Preserved Clients &amp; Couples (${clients.length})</strong>
              <span class="plan-status-badge is-muted">${icons.lock} Preserved · Read-only</span>
            </div>
            <div style="display:flex;flex-direction:column;">
              ${clients
                .map(
                  (c) => `
                <div class="open-list-row" style="opacity:0.78;">
                  <div>
                    <strong style="font-size:13.5px;">${escapeHtml(c.name)}</strong>
                    <span class="inline-meta-muted">· ${(c.couples || []).length} ${(c.couples || []).length === 1 ? 'Couple' : 'Couples'}${(c.couples || []).length ? ` (${escapeHtml((c.couples || []).map((cp) => cp.names).join(', '))})` : ''}</span>
                  </div>
                  <span class="inline-meta-muted">${icons.lock}</span>
                </div>`
                )
                .join('')}
            </div>
          </div>`
        : '';

    return `
      <div class="alert-banner alert-banner--warn" style="margin-bottom:18px;">
        <div>
          <strong>${icons.lock} Clients &amp; Couples:</strong> ${(clients || []).length > 0 ? 'All existing clients, couples, and song history are safely preserved. ' : ''}Upgrade to <strong>Solo (Pro)</strong> to manage clients &amp; couples and avoid repeat songs, or <strong>Studio Pro</strong> to also share PIN-protected Couple Portals and invite editors.
        </div>
        <button type="button" class="btn-pill-dark btn-sm studio-upgrade-btn">Upgrade</button>
      </div>
      ${preservedHtml}
    `;
  }

  const portalByCoupleId = new Map();
  (couplePortals || []).forEach((p) => {
    if (p.coupleId) portalByCoupleId.set(p.coupleId, p);
  });

  const yearsSet = new Set();
  (clients || []).forEach((c) => {
    (c.couples || []).forEach((cp) => {
      const p = portalByCoupleId.get(cp.id);
      const yr = String(p?.weddingYear || cp.weddingYear || '').trim();
      if (yr) yearsSet.add(yr);
    });
  });
  const yearsList = Array.from(yearsSet).sort();

  const q = studioSearchQuery.trim().toLowerCase();
  const hasActiveFilter = Boolean(q || studioFilterClientId || studioFilterYear || studioFilterMonth);

  const visibleClientEntries = (clients || [])
    .filter((client) => !studioFilterClientId || client.id === studioFilterClientId)
    .map((client) => {
      const clientMatchesQ =
        !q ||
        String(client.name || '').toLowerCase().includes(q) ||
        String(client.contact || '').toLowerCase().includes(q);
      const filteredCouples = (client.couples || []).filter((couple) => {
        const portal = portalByCoupleId.get(couple.id);
        const yr = String(portal?.weddingYear || couple.weddingYear || '').trim();
        const moRaw = portal?.weddingMonth
          ? String(portal.weddingMonth)
          : String(
              MONTH_LABELS.findIndex((m) => m.toLowerCase() === String(couple.weddingMonth || '').toLowerCase()) + 1 || ''
            );
        if (studioFilterYear && yr !== studioFilterYear) return false;
        if (studioFilterMonth && moRaw !== studioFilterMonth) return false;
        if (q && !clientMatchesQ) {
          return String(couple.names || '').toLowerCase().includes(q);
        }
        return true;
      });
      if (hasActiveFilter && filteredCouples.length === 0 && !clientMatchesQ) return null;
      if ((studioFilterYear || studioFilterMonth) && filteredCouples.length === 0) return null;
      return {
        client,
        couples: q && clientMatchesQ && !studioFilterYear && !studioFilterMonth ? client.couples || [] : filteredCouples
      };
    })
    .filter(Boolean);

  const clientCardsHtml =
    clients.length === 0
      ? `
        <div class="card-surface" style="text-align:center;padding:38px 20px;">
          <div style="font-weight:700;font-size:15px;margin-bottom:6px;">No clients added yet</div>
          <div style="font-size:13px;color:var(--ink-soft);margin-bottom:14px;">
            Create your shared Clients &amp; Couples directory here—every WedHub app uses this list automatically.
          </div>
          <button type="button" class="btn-pill-dark btn-sm" id="studio-empty-add-client-btn">+ Add Client</button>
        </div>`
      : visibleClientEntries.length === 0
      ? `
        <div class="card-surface" style="text-align:center;padding:34px;color:var(--ink-soft);">
          No clients or couples match your current search or filters.
        </div>`
      : visibleClientEntries
          .map(({ client, couples }) => {
            const totalClientCouples = (client.couples || []).length;
            const isExpanded = hasActiveFilter || !studioCollapsedClientIds.has(client.id);
            const showCouplesList = couples.length > 0 && isExpanded;
            return `
              <div class="card-surface" style="padding:16px;margin-bottom:12px;" data-studio-client-card="${client.id}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:${showCouplesList ? '12px' : '0'};">
                  <button type="button" class="cp-client-toggle" data-studio-toggle-client="${client.id}" aria-expanded="${isExpanded ? 'true' : 'false'}">
                    <h3 style="margin:0;font-size:16px;font-weight:700;">${escapeHtml(client.name)}</h3>
                    ${client.contact ? `<span class="inline-meta-muted">· ${escapeHtml(client.contact)}</span>` : ''}
                    <span class="inline-meta-muted">· ${totalClientCouples} ${totalClientCouples === 1 ? 'Couple' : 'Couples'}</span>
                  </button>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                    <button type="button" class="btn-pill-outline btn-sm studio-add-couple-btn" data-client-id="${client.id}">+ Add Couple</button>
                    ${
                      canManageClients
                        ? `<button type="button" class="btn-ghost-action studio-edit-client-btn" data-client-id="${client.id}">Edit</button>
                           <button type="button" class="btn-ghost-action btn-ghost-danger studio-delete-client-btn" data-client-id="${client.id}">Delete</button>`
                        : ''
                    }
                  </div>
                </div>
                ${
                  showCouplesList
                    ? `<div style="display:flex;flex-direction:column;border-top:1px solid var(--border-subtle);padding-top:4px;">
                        ${couples
                          .map((cp) =>
                            renderCoupleRowHtml(client, cp, portalByCoupleId.get(cp.id) || null, { canManageClients })
                          )
                          .join('')}
                      </div>`
                    : ''
                }
              </div>
            `;
          })
          .join('');

  return `
    ${
      clients.length > 0
        ? `
      <div class="card-surface" style="padding:12px 14px;margin-bottom:14px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;">
        <div class="search-pill-wrap" style="max-width:300px;margin:0;flex:1;min-width:200px;">
          ${icons.search}
          <input
            class="search-pill-input"
            id="studio-client-search"
            type="text"
            placeholder="Search client, email, or couple..."
            value="${escapeHtml(studioSearchQuery)}"
          />
          ${studioSearchQuery ? `<button type="button" class="search-clear-btn" id="studio-clear-search">✕</button>` : ''}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
          <select class="field-select" id="studio-flt-client" style="width:auto;padding:7px 10px;font-size:12.5px;">
            <option value="">All Clients</option>
            ${(clients || []).map((c) => `<option value="${escapeHtml(c.id)}" ${studioFilterClientId === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <select class="field-select" id="studio-flt-year" style="width:auto;padding:7px 10px;font-size:12.5px;">
            <option value="">All Years</option>
            ${yearsList.map((yr) => `<option value="${escapeHtml(yr)}" ${studioFilterYear === yr ? 'selected' : ''}>${escapeHtml(yr)}</option>`).join('')}
          </select>
          <select class="field-select" id="studio-flt-month" style="width:auto;padding:7px 10px;font-size:12.5px;">
            <option value="">All Months</option>
            ${MONTH_LABELS.map((lbl, idx) => `<option value="${idx + 1}" ${studioFilterMonth === String(idx + 1) ? 'selected' : ''}>${lbl}</option>`).join('')}
          </select>
        </div>
      </div>`
        : ''
    }
    ${clientCardsHtml}
  `;
}

function renderTeamSectionHtml() {
  const { team, user } = store.state;
  const limits = store.getLimits();
  const isStudioAdmin = user.role === 'studio_admin' || user.role === 'wedhub_admin';

  return `
    <div style="max-width:740px;">
      <div class="card-surface">
        ${
          !limits.studioTeam
            ? `
          <div class="alert-banner alert-banner--info" style="margin-bottom:${team.length > 0 ? '14px' : '0'};">
            <div><strong>${icons.lock} Studio Team:</strong> ${team.length > 0 ? 'You keep your Studio workspace, while invited editor seats have reverted to <strong>Solo (Basic)</strong> (their personal logins stay intact). Upgrade to <strong>Studio Pro</strong> to restore team access.' : 'Upgrade to <strong>Studio Pro</strong> to invite Studio Editors and use Team playlists.'}</div>
            <button type="button" class="btn-pill-dark btn-sm studio-upgrade-btn">Upgrade</button>
          </div>
          ${
            team.length > 0
              ? `<div style="display:flex;flex-direction:column;">
                  ${team
                    .map(
                      (m) => `
                    <div class="open-list-row" style="opacity:0.78;">
                      <div>
                        <div style="font-weight:600;font-size:13.5px;">${escapeHtml(m.name)} <span class="inline-meta-muted">· ${escapeHtml(m.role === 'Studio Admin' ? 'Studio Manager' : m.role)}</span></div>
                        <div class="inline-meta-muted">${escapeHtml(m.email)}</div>
                      </div>
                      <span class="plan-status-badge is-muted">${escapeHtml(m.status === 'Active' ? 'Reverted to Solo (Basic)' : m.status)}</span>
                    </div>`
                    )
                    .join('')}
                </div>`
              : ''
          }`
            : `
          ${
            team.length === 0
              ? `<div style="font-size:13px;color:var(--ink-soft);margin-bottom:14px;">No studio editors added yet.</div>`
              : `<div style="display:flex;flex-direction:column;margin-bottom:16px;">
                  ${team
                    .map(
                      (m) => `
                    <div class="open-list-row">
                      <div>
                        <div style="font-weight:600;font-size:13.5px;">${escapeHtml(m.name)} <span class="inline-meta-muted">· ${escapeHtml(m.role === 'Studio Admin' ? 'Studio Manager' : m.role)}</span></div>
                        <div class="inline-meta-muted">${escapeHtml(m.email)}</div>
                      </div>
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        ${
                          m.status === 'Active'
                            ? `<span class="mini-tag mini-tag--status-success">Joined</span>`
                            : isStudioAdmin
                            ? `<button type="button" class="btn-pill-outline btn-sm copy-tm-invite-btn" data-email="${escapeHtml(m.email)}" data-role="${escapeHtml(m.role)}">${icons.copy} Invite Link</button>`
                            : `<span class="mini-tag mini-tag--status-warn">Pending</span>`
                        }
                        ${isStudioAdmin ? `<button type="button" class="btn-ghost-action btn-ghost-danger remove-tm-btn" data-id="${m.id}">Remove</button>` : ''}
                      </div>
                    </div>
                  `
                    )
                    .join('')}
                </div>`
          }
          ${
            isStudioAdmin
              ? `
            <div style="border-top:1px solid var(--line-soft);padding-top:14px;">
              <div style="font-weight:700;font-size:13.5px;margin-bottom:4px;">Invite Studio Editor</div>
              <div style="font-size:12px;color:var(--ink-soft);margin-bottom:10px;">
                Invited users keep full confirmation before joining. Any existing Solo (Pro) plan is cancelled with a manual pro-rata refund notice upon acceptance.
              </div>
              <form id="invite-team-form" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                <input class="field-input" id="tm-name" placeholder="Editor name" style="flex:1;min-width:140px;" required />
                <input class="field-input" id="tm-email" type="email" placeholder="editor@studio.com" style="flex:1.5;min-width:170px;" required />
                <button type="submit" class="btn-pill-dark btn-sm">+ Send Invite</button>
              </form>
            </div>`
              : `<div style="font-size:12px;color:var(--ink-muted);">Only Studio Managers can invite or remove team members.</div>`
          }`
        }
      </div>
    </div>
  `;
}

export function renderStudioPage() {
  const { team, clients } = store.state;
  const limits = store.getLimits();
  const isCurator = store.isCurator();
  const canTrackClients = limits.clientTracking || isCurator;
  const clientLimitLabel = limits.maxClients === Infinity ? '∞' : limits.maxClients;
  const totalCouples = (clients || []).reduce((acc, c) => acc + (c.couples?.length || 0), 0);

  const subtitle =
    activeStudioTab === 'team'
      ? limits.studioTeam
        ? `${team.length} Members · ${limits.betaUnlimitedSeats ? `Beta Unlimited (${limits.teamSeatsIncluded || 3} included)` : `${limits.teamSeatsIncluded || 3} seats included`}`
        : 'Invite and manage Studio Editors for your workspace.'
      : `${clients.length}/${clientLimitLabel} Clients · ${totalCouples} Couple${totalCouples === 1 ? '' : 's'}`;

  return `
    <div>
      <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;gap:12px;">
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
          <div>
            <h2 class="section-title" style="font-size:18px;">Studio</h2>
            <div style="font-size:12.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">
              ${escapeHtml(subtitle)}
            </div>
          </div>
          <div class="segmented-tabs" role="tablist" aria-label="Studio sections">
            <button type="button" class="segmented-tab ${activeStudioTab === 'clients' ? 'is-active' : ''}" data-studio-tab="clients">Clients &amp; Couples</button>
            <button type="button" class="segmented-tab ${activeStudioTab === 'team' ? 'is-active' : ''}" data-studio-tab="team">Team (${team.length})</button>
          </div>
        </div>
        ${
          activeStudioTab === 'clients' && canTrackClients
            ? `<button type="button" class="btn-pill-dark btn-sm" id="studio-add-client-btn">+ Add Client</button>`
            : ''
        }
      </div>

      ${activeStudioTab === 'team' ? renderTeamSectionHtml() : renderClientsSectionHtml()}
    </div>
  `;
}

export function bindStudioEvents() {
  document.querySelectorAll('[data-studio-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.studioTab;
      if (next === 'clients' || next === 'team') {
        activeStudioTab = next;
        store.notify();
      }
    });
  });

  document.querySelectorAll('.studio-upgrade-btn').forEach((btn) => {
    btn.addEventListener('click', () => openAccountModal('billing'));
  });

  document.getElementById('studio-add-client-btn')?.addEventListener('click', () => openAddClientModal());
  document.getElementById('studio-empty-add-client-btn')?.addEventListener('click', () => openAddClientModal());

  document.querySelectorAll('[data-studio-toggle-client]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.dataset.studioToggleClient;
      if (!cid) return;
      if (studioCollapsedClientIds.has(cid)) {
        studioCollapsedClientIds.delete(cid);
      } else {
        studioCollapsedClientIds.add(cid);
      }
      store.notify();
    });
  });

  document.querySelectorAll('.studio-add-couple-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      openAddCoupleModal(btn.dataset.clientId, {
        coupleOnly: true,
        onSuccess: (cid) => studioCollapsedClientIds.delete(cid)
      });
    });
  });

  document.querySelectorAll('.studio-edit-client-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = store.state.clients.find((c) => c.id === btn.dataset.clientId);
      if (client) openEditClientModal(client);
    });
  });

  document.querySelectorAll('.studio-delete-client-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = store.state.clients.find((c) => c.id === btn.dataset.clientId);
      if (client) openDeleteClientModal(client);
    });
  });

  document.querySelectorAll('.studio-edit-couple-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = store.state.clients.find((c) => c.id === btn.dataset.clientId) || null;
      const couple = client?.couples?.find((cp) => cp.id === btn.dataset.coupleId) || null;
      if (client && couple) {
        openEditCouplePortalModal({ client, couple, portal: null });
      }
    });
  });

  document.querySelectorAll('.studio-delete-couple-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = store.state.clients.find((c) => c.id === btn.dataset.clientId) || null;
      const couple = client?.couples?.find((cp) => cp.id === btn.dataset.coupleId) || null;
      const portal = store.state.couplePortals.find((p) => p.coupleId === btn.dataset.coupleId) || null;
      if (client && couple) {
        openDeleteCoupleModal(client, couple, portal);
      }
    });
  });

  document.querySelectorAll('.studio-open-portal-btn').forEach((btn) => {
    btn.addEventListener('click', () => store.navigate('couple-portal'));
  });

  const searchInput = document.getElementById('studio-client-search');
  searchInput?.addEventListener('input', (e) => {
    const val = e.target.value;
    studioSearchQuery = val;
    store.notify();
    requestAnimationFrame(() => {
      const next = document.getElementById('studio-client-search');
      if (next) {
        next.focus();
        next.setSelectionRange(val.length, val.length);
      }
    });
  });

  document.getElementById('studio-clear-search')?.addEventListener('click', () => {
    studioSearchQuery = '';
    store.notify();
  });

  document.getElementById('studio-flt-client')?.addEventListener('change', (e) => {
    studioFilterClientId = e.target.value;
    store.notify();
  });
  document.getElementById('studio-flt-year')?.addEventListener('change', (e) => {
    studioFilterYear = e.target.value;
    store.notify();
  });
  document.getElementById('studio-flt-month')?.addEventListener('change', (e) => {
    studioFilterMonth = e.target.value;
    store.notify();
  });

  document.getElementById('invite-team-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await store.inviteTeamMember({
      name: document.getElementById('tm-name').value,
      email: document.getElementById('tm-email').value,
      role: 'Studio Editor'
    });
    if (res.error) {
      store.toast(res.error);
      return;
    }
    e.target.reset();
  });

  document.querySelectorAll('.copy-tm-invite-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dbRole = btn.dataset.role === 'Studio Admin' || btn.dataset.role === 'Studio Manager' ? 'studio_admin' : 'studio_editor';
      store.copyMemberInviteLink(btn.dataset.email, dbRole);
    });
  });

  document.querySelectorAll('.remove-tm-btn').forEach((btn) => {
    btn.addEventListener('click', () => store.removeTeamMember(btn.dataset.id));
  });
}
