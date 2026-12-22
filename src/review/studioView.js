import {
  createWorkspaceClient,
  createWorkspaceCouple,
  deleteWorkspaceClient,
  deleteWorkspaceCouple,
  updateWorkspaceClient,
  updateWorkspaceCouple
} from './api.js';
import { closeReviewModal, mountReviewModal, reviewIcons, showToast } from './components.js';
import { escapeHtml } from './utils.js';

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YEAR_OPTIONS = ['2025', '2026', '2027', '2028', '2029', '2030'];

let studioSearchQuery = '';
let studioFilterClientId = '';
let studioFilterYear = '';
let studioFilterMonth = '';
const studioCollapsedClientIds = new Set();

function canManageStudio(profile) {
  const role = String(profile?.role || '');
  return role !== 'studio_editor';
}

function openAddClientModal({ profile, onSaved }) {
  mountReviewModal(`
    <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;color:#f0f0f0;">Add Client</h2>
    <p style="margin:0 0 16px;font-size:13px;color:#9a9a9a;">Photographer or filmmaking studio added to your shared directory.</p>
    <form id="rev-st-add-client-form">
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Client / Studio Name</label>
        <input class="field-input" id="rst-cli-name" placeholder="e.g. Knot &amp; Frame Studio" maxlength="160" required />
      </div>
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Contact Email (Optional)</label>
        <input class="field-input" type="email" id="rst-cli-email" placeholder="hello@studio.com" maxlength="200" />
      </div>
      <div id="rst-cli-err" style="display:none;color:#f87171;font-size:12.5px;margin-bottom:10px;"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="review-btn" id="rst-cli-cancel">Cancel</button>
        <button type="submit" class="review-btn review-btn--primary" id="rst-cli-submit">Add Client</button>
      </div>
    </form>
  `);
  document.getElementById('rst-cli-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rst-cli-name')?.focus();
  document.getElementById('rev-st-add-client-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('rst-cli-err');
    const btn = document.getElementById('rst-cli-submit');
    const name = String(document.getElementById('rst-cli-name')?.value || '').trim();
    const contactEmail = String(document.getElementById('rst-cli-email')?.value || '').trim();
    if (btn) btn.disabled = true;
    const res = await createWorkspaceClient({
      workspaceId: profile.workspace_id,
      ownerId: profile.id,
      name,
      contactEmail
    });
    if (btn) btn.disabled = false;
    if (res.error) {
      if (errEl) {
        errEl.textContent = res.error;
        errEl.style.display = 'block';
      }
      return;
    }
    closeReviewModal();
    showToast(`Added client "${res.client.name}".`, 'success');
    onSaved?.(res.client);
  });
}

function openEditClientModal({ client, onSaved }) {
  mountReviewModal(`
    <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;color:#f0f0f0;">Edit Client</h2>
    <p style="margin:0 0 16px;font-size:13px;color:#9a9a9a;">Updates reflect across your shared Studio directory.</p>
    <form id="rev-st-edit-client-form">
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Client / Studio Name</label>
        <input class="field-input" id="rst-ecli-name" value="${escapeHtml(client.name)}" maxlength="160" required />
      </div>
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Contact Email (Optional)</label>
        <input class="field-input" type="email" id="rst-ecli-email" value="${escapeHtml(client.contact_email || '')}" maxlength="200" />
      </div>
      <div id="rst-ecli-err" style="display:none;color:#f87171;font-size:12.5px;margin-bottom:10px;"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="review-btn" id="rst-ecli-cancel">Cancel</button>
        <button type="submit" class="review-btn review-btn--primary" id="rst-ecli-submit">Save Changes</button>
      </div>
    </form>
  `);
  document.getElementById('rst-ecli-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rev-st-edit-client-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('rst-ecli-err');
    const btn = document.getElementById('rst-ecli-submit');
    const name = String(document.getElementById('rst-ecli-name')?.value || '').trim();
    const contactEmail = String(document.getElementById('rst-ecli-email')?.value || '').trim();
    if (btn) btn.disabled = true;
    const res = await updateWorkspaceClient(client.id, { name, contactEmail });
    if (btn) btn.disabled = false;
    if (res.error) {
      if (errEl) {
        errEl.textContent = res.error;
        errEl.style.display = 'block';
      }
      return;
    }
    closeReviewModal();
    showToast(`Updated client "${res.client.name}".`, 'success');
    onSaved?.();
  });
}

function openDeleteClientModal({ client, coupleCount, deliverableCount, onDeleted }) {
  mountReviewModal(`
    <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:#f0f0f0;">Delete Client?</h2>
    <p style="margin:0 0 16px;font-size:13px;color:#b5b5b5;line-height:1.5;">
      Deleting <strong>${escapeHtml(client.name)}</strong> removes ${coupleCount} couple${coupleCount === 1 ? '' : 's'}
      and ${deliverableCount} review deliverable${deliverableCount === 1 ? '' : 's'} across your shared workspace. This cannot be undone.
    </p>
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      <button type="button" class="review-btn" id="rst-dcli-cancel">Cancel</button>
      <button type="button" class="review-btn" id="rst-dcli-confirm" style="background:rgba(239,68,68,0.18);border-color:rgba(248,113,113,0.4);color:#fecaca;">Delete Client</button>
    </div>
  `);
  document.getElementById('rst-dcli-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rst-dcli-confirm')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    const res = await deleteWorkspaceClient(client.id);
    if (res.error) {
      e.currentTarget.disabled = false;
      showToast(res.error, 'error');
      return;
    }
    closeReviewModal();
    showToast(`Deleted "${client.name}".`, 'success');
    onDeleted?.();
  });
}

function openAddCoupleModal({ profile, client, onSaved }) {
  mountReviewModal(`
    <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;color:#f0f0f0;">Add Couple</h2>
    <p style="margin:0 0 16px;font-size:13px;color:#9a9a9a;">Under <strong>${escapeHtml(client.name)}</strong></p>
    <form id="rev-st-add-couple-form">
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Couple Names</label>
        <input class="field-input" id="rst-cp-names" placeholder="e.g. Asha &amp; Dev" maxlength="160" required />
      </div>
      <div class="grid-2" style="gap:10px;">
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Wedding Month</label>
          <select class="field-select" id="rst-cp-month">
            ${MONTH_LABELS.map((m) => `<option value="${m}" ${m === 'Dec' ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Wedding Year</label>
          <select class="field-select" id="rst-cp-year">
            ${YEAR_OPTIONS.map((y) => `<option value="${y}" ${y === '2026' ? 'selected' : ''}>${y}</option>`).join('')}
          </select>
        </div>
      </div>
      <div id="rst-cp-err" style="display:none;color:#f87171;font-size:12.5px;margin-bottom:10px;"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="review-btn" id="rst-cp-cancel">Cancel</button>
        <button type="submit" class="review-btn review-btn--primary" id="rst-cp-submit">Add Couple</button>
      </div>
    </form>
  `);
  document.getElementById('rst-cp-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rst-cp-names')?.focus();
  document.getElementById('rev-st-add-couple-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('rst-cp-err');
    const btn = document.getElementById('rst-cp-submit');
    const names = String(document.getElementById('rst-cp-names')?.value || '').trim();
    const weddingMonth = String(document.getElementById('rst-cp-month')?.value || '');
    const weddingYear = String(document.getElementById('rst-cp-year')?.value || '');
    if (btn) btn.disabled = true;
    const res = await createWorkspaceCouple({
      workspaceId: profile.workspace_id,
      ownerId: profile.id,
      clientId: client.id,
      names,
      weddingMonth,
      weddingYear
    });
    if (btn) btn.disabled = false;
    if (res.error) {
      if (errEl) {
        errEl.textContent = res.error;
        errEl.style.display = 'block';
      }
      return;
    }
    studioCollapsedClientIds.delete(client.id);
    closeReviewModal();
    showToast(`Added couple "${res.couple.names}".`, 'success');
    onSaved?.(res.couple);
  });
}

function openEditCoupleModal({ client, couple, onSaved }) {
  const curMonth = couple.weddingMonth || 'Dec';
  const curYear = couple.weddingYear || '2026';
  mountReviewModal(`
    <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;color:#f0f0f0;">Edit Couple</h2>
    <p style="margin:0 0 16px;font-size:13px;color:#9a9a9a;">Under <strong>${escapeHtml(client.name)}</strong></p>
    <form id="rev-st-edit-couple-form">
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Couple Names</label>
        <input class="field-input" id="rst-ecp-names" value="${escapeHtml(couple.names)}" maxlength="160" required />
      </div>
      <div class="grid-2" style="gap:10px;">
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Wedding Month</label>
          <select class="field-select" id="rst-ecp-month">
            ${MONTH_LABELS.map((m) => `<option value="${m}" ${m === curMonth ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Wedding Year</label>
          <select class="field-select" id="rst-ecp-year">
            ${YEAR_OPTIONS.map((y) => `<option value="${y}" ${y === curYear ? 'selected' : ''}>${y}</option>`).join('')}
          </select>
        </div>
      </div>
      <div id="rst-ecp-err" style="display:none;color:#f87171;font-size:12.5px;margin-bottom:10px;"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="review-btn" id="rst-ecp-cancel">Cancel</button>
        <button type="submit" class="review-btn review-btn--primary" id="rst-ecp-submit">Save Changes</button>
      </div>
    </form>
  `);
  document.getElementById('rst-ecp-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rev-st-edit-couple-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('rst-ecp-err');
    const btn = document.getElementById('rst-ecp-submit');
    const names = String(document.getElementById('rst-ecp-names')?.value || '').trim();
    const weddingMonth = String(document.getElementById('rst-ecp-month')?.value || '');
    const weddingYear = String(document.getElementById('rst-ecp-year')?.value || '');
    if (btn) btn.disabled = true;
    const res = await updateWorkspaceCouple(couple.id, { names, weddingMonth, weddingYear });
    if (btn) btn.disabled = false;
    if (res.error) {
      if (errEl) {
        errEl.textContent = res.error;
        errEl.style.display = 'block';
      }
      return;
    }
    closeReviewModal();
    showToast(`Updated "${res.couple.names}".`, 'success');
    onSaved?.();
  });
}

function openDeleteCoupleModal({ couple, onDeleted }) {
  mountReviewModal(`
    <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:#f0f0f0;">Delete Couple?</h2>
    <p style="margin:0 0 16px;font-size:13px;color:#b5b5b5;line-height:1.5;">
      Deleting <strong>${escapeHtml(couple.names)}</strong> removes them from your shared Studio directory. Linked review deliverables will stay accessible under their client.
    </p>
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      <button type="button" class="review-btn" id="rst-dcp-cancel">Cancel</button>
      <button type="button" class="review-btn" id="rst-dcp-confirm" style="background:rgba(239,68,68,0.18);border-color:rgba(248,113,113,0.4);color:#fecaca;">Delete Couple</button>
    </div>
  `);
  document.getElementById('rst-dcp-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rst-dcp-confirm')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    const res = await deleteWorkspaceCouple(couple.id);
    if (res.error) {
      e.currentTarget.disabled = false;
      showToast(res.error, 'error');
      return;
    }
    closeReviewModal();
    showToast(`Deleted "${couple.names}".`, 'success');
    onDeleted?.();
  });
}

export function renderStudioView({ profile, bundle }) {
  const { clients = [], couples = [], projects = [] } = bundle;
  const canManage = canManageStudio(profile);

  const couplesByClient = new Map();
  for (const cp of couples) {
    if (!couplesByClient.has(cp.client_id)) couplesByClient.set(cp.client_id, []);
    couplesByClient.get(cp.client_id).push(cp);
  }

  const deliverablesByCouple = new Map();
  for (const proj of projects) {
    if (!proj.couple_id) continue;
    deliverablesByCouple.set(proj.couple_id, (deliverablesByCouple.get(proj.couple_id) || 0) + 1);
  }

  const yearsSet = new Set();
  for (const cp of couples) {
    if (cp.weddingYear) yearsSet.add(cp.weddingYear);
  }
  const yearsList = Array.from(yearsSet).sort();

  const q = studioSearchQuery.trim().toLowerCase();
  const hasFilter = Boolean(q || studioFilterClientId || studioFilterYear || studioFilterMonth);

  const visibleEntries = clients
    .filter((cli) => !studioFilterClientId || cli.id === studioFilterClientId)
    .map((cli) => {
      const cliCouples = couplesByClient.get(cli.id) || [];
      const cliMatchesQ =
        !q ||
        String(cli.name || '').toLowerCase().includes(q) ||
        String(cli.contact_email || '').toLowerCase().includes(q);

      const filteredCouples = cliCouples.filter((cp) => {
        const moIdx = MONTH_LABELS.findIndex((m) => m.toLowerCase() === String(cp.weddingMonth || '').toLowerCase());
        const moNum = moIdx >= 0 ? String(moIdx + 1) : '';
        if (studioFilterYear && cp.weddingYear !== studioFilterYear) return false;
        if (studioFilterMonth && moNum !== studioFilterMonth) return false;
        if (q && !cliMatchesQ) {
          return String(cp.names || '').toLowerCase().includes(q);
        }
        return true;
      });

      if (hasFilter && filteredCouples.length === 0 && !cliMatchesQ) return null;
      if ((studioFilterYear || studioFilterMonth) && filteredCouples.length === 0) return null;
      return {
        client: cli,
        totalCouples: cliCouples.length,
        couples: q && cliMatchesQ && !studioFilterYear && !studioFilterMonth ? cliCouples : filteredCouples
      };
    })
    .filter(Boolean);

  const clientCardsHtml =
    clients.length === 0
      ? `
        <div class="card-surface" style="text-align:center;padding:38px 20px;">
          <div style="font-weight:700;font-size:15px;margin-bottom:6px;color:#f0f0f0;">No clients added yet</div>
          <div style="font-size:13px;color:var(--ink-soft);margin-bottom:14px;">
            Create your shared Clients &amp; Couples directory here—every WedHub app uses this list automatically.
          </div>
          ${canManage ? `<button type="button" class="btn-pill-dark btn-sm" id="rst-empty-add-client">+ Add Client</button>` : ''}
        </div>`
      : visibleEntries.length === 0
        ? `<div class="card-surface" style="text-align:center;padding:34px;color:var(--ink-soft);">No clients or couples match your current search or filters.</div>`
        : visibleEntries
            .map(({ client, totalCouples, couples: list }) => {
              const isExpanded = hasFilter || !studioCollapsedClientIds.has(client.id);
              const showList = list.length > 0 && isExpanded;
              return `
                <div class="card-surface" style="padding:16px;margin-bottom:12px;" data-studio-client-card="${escapeHtml(client.id)}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:${showList ? '12px' : '0'};">
                    <button type="button" class="cp-client-toggle" data-rst-toggle-client="${escapeHtml(client.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}">
                      <h3 style="margin:0;font-size:16px;font-weight:700;color:#f0f0f0;">${escapeHtml(client.name)}</h3>
                      ${client.contact_email ? `<span style="font-size:12px;color:var(--ink-soft);">${escapeHtml(client.contact_email)}</span>` : ''}
                      <span class="mini-tag">${totalCouples} ${totalCouples === 1 ? 'Couple' : 'Couples'}</span>
                    </button>
                    ${
                      canManage
                        ? `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                            <button type="button" class="btn-pill-dark btn-sm rst-add-couple-btn" data-client-id="${escapeHtml(client.id)}">+ Add Couple</button>
                            <button type="button" class="btn-pill-outline btn-sm rst-edit-client-btn" data-client-id="${escapeHtml(client.id)}">Edit</button>
                            <button type="button" class="btn-pill-outline btn-sm rst-delete-client-btn" data-client-id="${escapeHtml(client.id)}" style="color:#f87171;">Delete</button>
                          </div>`
                        : ''
                    }
                  </div>
                  ${
                    showList
                      ? `<div style="display:flex;flex-direction:column;gap:8px;">
                          ${list
                            .map((cp) => {
                              const dateLabel = [cp.weddingMonth, cp.weddingYear].filter(Boolean).join(' ') || cp.wedding_date || '';
                              const delCount = deliverablesByCouple.get(cp.id) || 0;
                              return `
                                <div class="review-studio-couple-row" data-studio-couple-row="${escapeHtml(cp.id)}">
                                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
                                    <strong style="font-size:14px;color:#f0f0f0;">${escapeHtml(cp.names)}</strong>
                                    ${dateLabel ? `<span class="mini-tag">${escapeHtml(dateLabel)}</span>` : ''}
                                    ${
                                      delCount > 0
                                        ? `<button type="button" class="mini-tag review-portal-active-pill rst-open-couple-portal-btn" data-client-id="${escapeHtml(client.id)}" data-couple-names="${escapeHtml(cp.names)}" title="Open this couple in Couple Review Portal">Portal Active (${delCount}) →</button>`
                                        : ''
                                    }
                                  </div>
                                  ${
                                    canManage
                                      ? `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                                          <button type="button" class="btn-pill-outline btn-sm rst-edit-couple-btn" data-client-id="${escapeHtml(client.id)}" data-couple-id="${escapeHtml(cp.id)}">Edit</button>
                                          <button type="button" class="btn-pill-outline btn-sm rst-delete-couple-btn" data-client-id="${escapeHtml(client.id)}" data-couple-id="${escapeHtml(cp.id)}" style="color:#f87171;">Delete</button>
                                        </div>`
                                      : ''
                                  }
                                </div>
                              `;
                            })
                            .join('')}
                        </div>`
                      : ''
                  }
                </div>
              `;
            })
            .join('');

  return `
    <div>
      <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;gap:12px;">
        <div>
          <h2 class="section-title" style="font-size:18px;color:#f0f0f0;">Studio</h2>
          <div style="font-size:12.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">
            ${clients.length} Client${clients.length === 1 ? '' : 's'} · ${couples.length} Couple${couples.length === 1 ? '' : 's'}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn-pill-outline btn-sm" id="rst-goto-portals">Couple Review Portal →</button>
          ${canManage ? `<button type="button" class="btn-pill-dark btn-sm" id="rst-add-client-btn">+ Add Client</button>` : ''}
        </div>
      </div>

      ${
        clients.length > 0
          ? `
        <div class="card-surface review-filter-bar" style="margin-bottom:14px;">
          <div class="search-pill-wrap review-filter-search">
            ${reviewIcons.search}
            <input
              class="search-pill-input"
              id="rst-client-search"
              type="text"
              placeholder="Search client, email, or couple..."
              value="${escapeHtml(studioSearchQuery)}"
            />
            ${studioSearchQuery ? `<button type="button" class="search-clear-btn" id="rst-clear-search">✕</button>` : ''}
          </div>
          <div class="review-filter-controls">
            <select class="field-select review-toolbar-select" id="rst-flt-client" aria-label="Filter by client">
              <option value="">All Clients</option>
              ${clients.map((c) => `<option value="${escapeHtml(c.id)}" ${studioFilterClientId === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
            </select>
            <select class="field-select review-toolbar-select" id="rst-flt-year" aria-label="Filter by year">
              <option value="">All Years</option>
              ${yearsList.map((yr) => `<option value="${escapeHtml(yr)}" ${studioFilterYear === yr ? 'selected' : ''}>${escapeHtml(yr)}</option>`).join('')}
            </select>
            <select class="field-select review-toolbar-select" id="rst-flt-month" aria-label="Filter by month">
              <option value="">All Months</option>
              ${MONTH_LABELS.map((lbl, idx) => `<option value="${idx + 1}" ${studioFilterMonth === String(idx + 1) ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
          </div>
        </div>`
          : ''
      }

      ${clientCardsHtml}
    </div>
  `;
}

export function bindStudioEvents({ profile, bundle, onNavigatePortals, onOpenCoupleInPortal, onReload }) {
  const { clients = [], couples = [], projects = [] } = bundle;
  const clientById = new Map(clients.map((c) => [c.id, c]));
  const coupleById = new Map(couples.map((cp) => [cp.id, cp]));

  document.getElementById('rst-goto-portals')?.addEventListener('click', () => onNavigatePortals?.());
  document.querySelectorAll('.rst-open-couple-portal-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onOpenCoupleInPortal === 'function') {
        onOpenCoupleInPortal({
          clientId: btn.dataset.clientId || '',
          coupleNames: btn.dataset.coupleNames || ''
        });
      } else {
        onNavigatePortals?.();
      }
    });
  });

  const openAdd = () => openAddClientModal({ profile, onSaved: () => onReload() });
  document.getElementById('rst-add-client-btn')?.addEventListener('click', openAdd);
  document.getElementById('rst-empty-add-client')?.addEventListener('click', openAdd);

  document.querySelectorAll('[data-rst-toggle-client]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.dataset.rstToggleClient;
      if (!cid) return;
      if (studioCollapsedClientIds.has(cid)) studioCollapsedClientIds.delete(cid);
      else studioCollapsedClientIds.add(cid);
      onReload({ localOnly: true });
    });
  });

  document.querySelectorAll('.rst-add-couple-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = clientById.get(btn.dataset.clientId);
      if (client) openAddCoupleModal({ profile, client, onSaved: () => onReload() });
    });
  });

  document.querySelectorAll('.rst-edit-client-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = clientById.get(btn.dataset.clientId);
      if (client) openEditClientModal({ client, onSaved: () => onReload() });
    });
  });

  document.querySelectorAll('.rst-delete-client-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = clientById.get(btn.dataset.clientId);
      if (!client) return;
      const coupleCount = couples.filter((cp) => cp.client_id === client.id).length;
      const deliverableCount = projects.filter((p) => p.client_id === client.id).length;
      openDeleteClientModal({ client, coupleCount, deliverableCount, onDeleted: () => onReload() });
    });
  });

  document.querySelectorAll('.rst-edit-couple-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = clientById.get(btn.dataset.clientId);
      const couple = coupleById.get(btn.dataset.coupleId);
      if (client && couple) openEditCoupleModal({ client, couple, onSaved: () => onReload() });
    });
  });

  document.querySelectorAll('.rst-delete-couple-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const couple = coupleById.get(btn.dataset.coupleId);
      if (couple) openDeleteCoupleModal({ couple, onDeleted: () => onReload() });
    });
  });

  const searchInput = document.getElementById('rst-client-search');
  searchInput?.addEventListener('input', (e) => {
    studioSearchQuery = e.target.value;
    onReload({ localOnly: true, focusId: 'rst-client-search', caret: studioSearchQuery.length });
  });
  document.getElementById('rst-clear-search')?.addEventListener('click', () => {
    studioSearchQuery = '';
    onReload({ localOnly: true });
  });
  document.getElementById('rst-flt-client')?.addEventListener('change', (e) => {
    studioFilterClientId = e.target.value;
    onReload({ localOnly: true });
  });
  document.getElementById('rst-flt-year')?.addEventListener('change', (e) => {
    studioFilterYear = e.target.value;
    onReload({ localOnly: true });
  });
  document.getElementById('rst-flt-month')?.addEventListener('change', (e) => {
    studioFilterMonth = e.target.value;
    onReload({ localOnly: true });
  });
}
