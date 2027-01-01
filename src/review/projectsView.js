import { reviewIcons, showToast } from './components.js';
import { openDeleteDeliverableModal, openNewDeliverableModal } from './dashboardView.js';
import {
  escapeHtml,
  extractGalleryPrefix,
  formatDeliverableTitle,
  formatDraftVersionLabel,
  formatExpiryInfo,
  formatShareRoleLabel,
  formatStatusLabel,
  matchesExactQuery,
  slugify
} from './utils.js';

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CHEVRON_SVG = `<svg class="review-projects-chevron" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>`;

let projSearchText = '';
let projStatusTab = 'all'; // all | in_review | changes_requested | approved
let projClientFilter = '';
let projYearFilter = '';
let projMonthFilter = '';
const collapsedClientIds = new Set();
const collapsedCoupleIds = new Set();

export function focusCoupleInProjects({ clientId = '', coupleNames = '' } = {}) {
  projClientFilter = clientId || '';
  projSearchText = coupleNames || '';
  projStatusTab = 'all';
  projYearFilter = '';
  projMonthFilter = '';
  if (clientId) collapsedClientIds.delete(clientId);
  collapsedCoupleIds.clear();
}

function matchesStatusTab(status, tab) {
  if (tab === 'all') return true;
  if (tab === 'in_review') return status === 'in_review' || status === 'draft' || status === 'pending';
  return status === tab;
}

function matchesDateFilter(couple) {
  if (!projYearFilter && !projMonthFilter) return true;
  if (!couple) return false;
  const moIdx = MONTH_LABELS.findIndex(
    (m) => m.toLowerCase() === String(couple.weddingMonth || '').toLowerCase()
  );
  const moNum = moIdx >= 0 ? String(moIdx + 1) : '';
  if (projYearFilter && couple.weddingYear !== projYearFilter) return false;
  if (projMonthFilter && moNum !== projMonthFilter) return false;
  return true;
}

function renderStatusText(status = '') {
  const label = formatStatusLabel(status);
  const cls =
    status === 'approved'
      ? 'review-meta-status is-approved'
      : status === 'changes_requested'
        ? 'review-meta-status is-changes'
        : 'review-meta-status';
  return `<span class="${cls}">${escapeHtml(label)}</span>`;
}

function renderDeliverableRow(p, { latestVer, versionCount = 0, canDelete = false, isPro = false, isCollaboratorOnly = false } = {}) {
  const versionLabel = latestVer ? formatDraftVersionLabel(latestVer) : 'No cut yet';
  const shareRole = p.share_role === 'team_view' ? 'team_view' : 'client_view';
  const expiry = formatExpiryInfo(p.expires_at);
  const collabRoleLabel = p.collaborator_role === 'senior_reviewer' ? 'Senior Reviewer' : 'Freelancer';

  const metaParts = [];
  if (isCollaboratorOnly) {
    metaParts.push(escapeHtml(collabRoleLabel));
    metaParts.push(escapeHtml(versionLabel));
    metaParts.push(renderStatusText(p.status));
  } else {
    metaParts.push(escapeHtml(versionLabel));
    if (versionCount > 1) metaParts.push(`${versionCount} versions`);
    metaParts.push(renderStatusText(p.status));
    metaParts.push(escapeHtml(formatShareRoleLabel(shareRole)));
    if (!isPro && expiry.label) {
      metaParts.push(
        expiry.isExpired
          ? `<span class="review-meta-expired">${escapeHtml(expiry.label)}</span>`
          : escapeHtml(expiry.label)
      );
    }
  }

  return `
    <div class="review-projects-del-row" data-open-project-row="${escapeHtml(p.id)}" role="button" tabindex="0">
      <div class="review-flat-row-main">
        <div class="review-flat-row-title">${escapeHtml(formatDeliverableTitle(p.title))}</div>
        <div class="review-flat-row-meta">${metaParts.join('<span class="review-meta-dot" aria-hidden="true">·</span>')}</div>
      </div>
      <div class="review-flat-row-actions">
        <button type="button" class="review-btn-gold-outline" data-open-project="${escapeHtml(p.id)}">Open Cut</button>
        ${canDelete ? `<button type="button" class="review-studio-link is-danger" data-delete-project="${escapeHtml(p.id)}">Delete</button>` : ''}
      </div>
    </div>
  `;
}

function renderCoupleBlock({
  client,
  couple,
  portal,
  deliverables,
  latestVersionByProject,
  versionCountByProject,
  canCreate,
  canDelete,
  canManageLinks,
  isPro,
  forceExpand = false
}) {
  const dateLabel = [couple.weddingMonth, couple.weddingYear].filter(Boolean).join(' ') || couple.wedding_date || '';
  const detectedPrefix = deliverables.map((p) => extractGalleryPrefix(p.slug)).find(Boolean) || '';
  const portalSlug = portal?.slug || detectedPrefix || `${slugify(client.name) || 'client'}/${slugify(couple.names) || 'couple'}`;
  const portalUrl = `${window.location.origin}/${String(portalSlug).replace(/^\/+|\/+$/g, '')}`;
  const visiblePin = canManageLinks && portal?.pin && portal.pin !== '****' && /^\d{4}$/.test(portal.pin) ? portal.pin : '';
  const isExpanded = forceExpand || !collapsedCoupleIds.has(couple.id);

  return `
    <div class="review-projects-couple-block" data-projects-couple-block="${escapeHtml(couple.id)}">
      <div class="review-projects-couple-head">
        <button type="button" class="review-projects-couple-toggle" data-prj-toggle-couple="${escapeHtml(couple.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}">
          ${CHEVRON_SVG}
          <strong class="review-studio-couple-name">${escapeHtml(couple.names)}</strong>
          ${dateLabel ? `<span class="review-studio-meta">· ${escapeHtml(dateLabel)}</span>` : ''}
          <span class="review-studio-meta">· ${deliverables.length} deliverable${deliverables.length === 1 ? '' : 's'}</span>
        </button>
        <div class="review-projects-couple-actions">
          ${
            canManageLinks
              ? `
                ${
                  visiblePin
                    ? `<button type="button" class="review-projects-pin-btn" data-copy-pin="${escapeHtml(visiblePin)}" title="Copy Couple Portal PIN">PIN ${escapeHtml(visiblePin)}</button>`
                    : ''
                }
                <button type="button" class="review-btn-subtle" data-copy-share="${escapeHtml(portalUrl)}" title="Copy Couple Portal link">${reviewIcons.copy} <span>Copy Link</span></button>
                <a class="review-btn-subtle review-projects-portal-btn" href="${escapeHtml(portalUrl)}" target="_blank" rel="noopener noreferrer" data-portal-ext-link title="Open Couple Portal">Open Portal</a>
              `
              : ''
          }
          ${
            canCreate
              ? `<button type="button" class="review-studio-link prj-couple-add-btn" data-client-id="${escapeHtml(client.id)}" data-couple-id="${escapeHtml(couple.id)}">+ New Deliverable</button>`
              : ''
          }
        </div>
      </div>
      ${
        isExpanded
          ? deliverables.length
            ? `<div class="review-projects-del-list">
                ${deliverables
                  .map((p) =>
                    renderDeliverableRow(p, {
                      latestVer: latestVersionByProject.get(p.id),
                      versionCount: versionCountByProject.get(p.id) || 0,
                      canDelete,
                      isPro
                    })
                  )
                  .join('')}
              </div>`
            : `<div class="review-projects-couple-empty">No deliverables yet.</div>`
          : ''
      }
    </div>
  `;
}

export function renderProjectsView({ profile, bundle, capabilities = null, isPro = false }) {
  const {
    projects = [],
    isCollaboratorOnly = false,
    clients = [],
    couples = [],
    reviewCouplePortals = [],
    latestVersionByProject = new Map(),
    versionCountByProject = new Map()
  } = bundle;
  const perms = capabilities?.permissions || null;
  const canCreate = !isCollaboratorOnly && (perms ? Boolean(perms.can_manage_clients_deliverables) : profile?.role !== 'studio_editor');
  const canDelete = !isCollaboratorOnly && (perms ? Boolean(perms.can_delete_content) : profile?.role !== 'studio_editor');
  const canManageLinks = !isCollaboratorOnly && (perms ? Boolean(perms.can_manage_links_pins) : profile?.role !== 'studio_editor');

  const inReviewCount = projects.filter((p) => p.status === 'in_review' || p.status === 'draft' || p.status === 'pending').length;
  const changesCount = projects.filter((p) => p.status === 'changes_requested').length;
  const approvedCount = projects.filter((p) => p.status === 'approved').length;

  const hasFilter = Boolean(
    projSearchText.trim() || projClientFilter || projYearFilter || projMonthFilter || projStatusTab !== 'all'
  );

  // Collaborator-only view stays a clean flat list of invited deliverables
  if (isCollaboratorOnly) {
    const filtered = projects.filter((p) => {
      if (!matchesStatusTab(p.status, projStatusTab)) return false;
      if (projSearchText.trim()) {
        const verObj = latestVersionByProject.get(p.id);
        return matchesExactQuery([p.title, p.slug, verObj?.video_label, verObj?.version_label, p.status], projSearchText);
      }
      return true;
    });

    const rowsHtml = filtered.length
      ? filtered
          .map((p) =>
            renderDeliverableRow(p, {
              latestVer: latestVersionByProject.get(p.id),
              versionCount: versionCountByProject.get(p.id) || 0,
              canDelete: false,
              isPro,
              isCollaboratorOnly: true
            })
          )
          .join('')
      : `<div class="review-flat-empty">No invited deliverables match your current filters.</div>`;

    return `
      <div>
        <div class="section-header" style="margin-bottom:18px;flex-wrap:wrap;gap:12px;">
          <div>
            <h2 class="section-title" style="font-size:20px;color:var(--ink,#f0f0f0);">Projects</h2>
            <div style="font-size:12.5px;color:#9a9a9a;margin-top:2px;font-variant-numeric:tabular-nums;">
              ${projects.length} invited deliverable${projects.length === 1 ? '' : 's'}
            </div>
          </div>
        </div>
        <div class="review-underline-tabs" role="tablist" aria-label="Deliverable status filter">
          <button type="button" class="review-underline-tab ${projStatusTab === 'all' ? 'is-active' : ''}" data-prj-status="all">All (${projects.length})</button>
          <button type="button" class="review-underline-tab ${projStatusTab === 'in_review' ? 'is-active' : ''}" data-prj-status="in_review">Internal Review (${inReviewCount})</button>
          <button type="button" class="review-underline-tab ${projStatusTab === 'changes_requested' ? 'is-active' : ''}" data-prj-status="changes_requested">Changes Requested (${changesCount})</button>
          <button type="button" class="review-underline-tab ${projStatusTab === 'approved' ? 'is-active' : ''}" data-prj-status="approved">Approved (${approvedCount})</button>
        </div>
        <div class="review-studio-client-card">
          <div class="review-projects-del-list">${rowsHtml}</div>
        </div>
      </div>
    `;
  }

  const coupleMap = new Map(couples.map((cp) => [cp.id, cp]));
  const portalByCoupleId = new Map(reviewCouplePortals.map((rp) => [rp.couple_id, rp]));
  const projectsByCoupleId = new Map();
  const legacyByClientId = new Map();

  for (const p of projects) {
    if (p.couple_id && coupleMap.has(p.couple_id)) {
      if (!projectsByCoupleId.has(p.couple_id)) projectsByCoupleId.set(p.couple_id, []);
      projectsByCoupleId.get(p.couple_id).push(p);
    } else {
      const cid = p.client_id || 'unknown';
      if (!legacyByClientId.has(cid)) legacyByClientId.set(cid, []);
      legacyByClientId.get(cid).push(p);
    }
  }

  const yearsSet = new Set();
  for (const cp of couples) {
    if (cp.weddingYear) yearsSet.add(cp.weddingYear);
  }
  const yearsList = Array.from(yearsSet).sort();

  const q = projSearchText.trim();
  const visibleClients = [];

  for (const cli of clients) {
    if (projClientFilter && cli.id !== projClientFilter) continue;
    const cliCouples = couples.filter((cp) => cp.client_id === cli.id);
    const cliMatchesQ = q ? matchesExactQuery([cli.name, cli.contact_email], q) : false;

    const coupleEntries = [];
    for (const cp of cliCouples) {
      if (!matchesDateFilter(cp)) continue;
      const portal = portalByCoupleId.get(cp.id) || null;
      const allDels = projectsByCoupleId.get(cp.id) || [];
      const cpMatchesQ = q ? matchesExactQuery([cli.name, cp.names, cp.weddingMonth, cp.weddingYear, portal?.slug, portal?.pin], q) : false;

      const filteredDels = allDels.filter((p) => {
        if (!matchesStatusTab(p.status, projStatusTab)) return false;
        if (q && !cpMatchesQ && !cliMatchesQ) {
          const verObj = latestVersionByProject.get(p.id);
          return matchesExactQuery([p.title, p.slug, p.pin, p.status, cli.name, cp.names, verObj?.version_label, verObj?.video_label], q);
        }
        return true;
      });

      const showEmptyCouple =
        projStatusTab === 'all' &&
        allDels.length === 0 &&
        (!q || cpMatchesQ || cliMatchesQ);

      if (filteredDels.length > 0 || showEmptyCouple) {
        coupleEntries.push({ couple: cp, portal, deliverables: filteredDels });
      }
    }

    const legacyDels = (legacyByClientId.get(cli.id) || []).filter((p) => {
      if (projYearFilter || projMonthFilter) return false;
      if (!matchesStatusTab(p.status, projStatusTab)) return false;
      if (q && !cliMatchesQ) {
        const verObj = latestVersionByProject.get(p.id);
        return matchesExactQuery([p.title, p.slug, p.pin, p.status, cli.name, verObj?.version_label, verObj?.video_label], q);
      }
      return true;
    });

    if (coupleEntries.length > 0 || legacyDels.length > 0 || (!hasFilter && cliCouples.length === 0)) {
      visibleClients.push({
        client: cli,
        totalCouples: cliCouples.length,
        totalDeliverables:
          coupleEntries.reduce((sum, e) => sum + e.deliverables.length, 0) + legacyDels.length,
        coupleEntries,
        legacyDels
      });
    }
  }

  const cardsHtml =
    clients.length === 0
      ? `<div class="review-flat-empty">
          <div style="font-weight:700;font-size:15px;color:var(--ink,#f0f0f0);margin-bottom:6px;">No clients added yet</div>
          <div style="font-size:13px;color:#9a9a9a;margin-bottom:14px;">Add your first Client and Couple in Studio to start reviewing cuts with automatic portal links and PINs.</div>
          <button type="button" class="review-cta-primary" id="prj-goto-studio-btn">Open Studio</button>
        </div>`
      : visibleClients.length === 0
        ? `<div class="review-flat-empty">No clients, couples, or deliverables match your current search or filters.</div>`
        : visibleClients
            .map(({ client, totalCouples, totalDeliverables, coupleEntries, legacyDels }) => {
              const isExpanded = hasFilter || !collapsedClientIds.has(client.id);
              const showBody = isExpanded && (coupleEntries.length > 0 || legacyDels.length > 0);
              return `
                <section class="review-studio-client-card" data-projects-client-card="${escapeHtml(client.id)}">
                  <div class="review-studio-client-head">
                    <button type="button" class="cp-client-toggle review-studio-client-toggle" data-prj-toggle-client="${escapeHtml(client.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}">
                      <h3 class="review-studio-client-name">${escapeHtml(client.name)}</h3>
                      <span class="review-studio-meta">· ${totalCouples} ${totalCouples === 1 ? 'Couple' : 'Couples'} · ${totalDeliverables} Deliverable${totalDeliverables === 1 ? '' : 's'}</span>
                    </button>
                  </div>
                  ${
                    showBody
                      ? `<div class="review-projects-card-body">
                          ${coupleEntries
                            .map((entry) =>
                              renderCoupleBlock({
                                client,
                                couple: entry.couple,
                                portal: entry.portal,
                                deliverables: entry.deliverables,
                                latestVersionByProject,
                                versionCountByProject,
                                canCreate,
                                canDelete,
                                canManageLinks,
                                isPro,
                                forceExpand: hasFilter
                              })
                            )
                            .join('')}
                          ${
                            legacyDels.length
                              ? (() => {
                                  const uKey = `unassigned:${client.id}`;
                                  const uExpanded = hasFilter || !collapsedCoupleIds.has(uKey);
                                  return `<div class="review-projects-couple-block" data-projects-couple-block="${escapeHtml(uKey)}">
                                    <div class="review-projects-couple-head">
                                      <button type="button" class="review-projects-couple-toggle" data-prj-toggle-couple="${escapeHtml(uKey)}" aria-expanded="${uExpanded ? 'true' : 'false'}">
                                        ${CHEVRON_SVG}
                                        <strong class="review-studio-couple-name">Unassigned Deliverables</strong>
                                        <span class="review-studio-meta">· ${legacyDels.length} deliverable${legacyDels.length === 1 ? '' : 's'}</span>
                                      </button>
                                    </div>
                                    ${
                                      uExpanded
                                        ? `<div class="review-projects-del-list">
                                            ${legacyDels
                                              .map((p) =>
                                                renderDeliverableRow(p, {
                                                  latestVer: latestVersionByProject.get(p.id),
                                                  versionCount: versionCountByProject.get(p.id) || 0,
                                                  canDelete,
                                                  isPro
                                                })
                                              )
                                              .join('')}
                                          </div>`
                                        : ''
                                    }
                                  </div>`;
                                })()
                              : ''
                          }
                        </div>`
                      : isExpanded
                        ? `<div class="review-projects-couple-empty" style="padding:12px 0 2px;border-top:1px solid var(--line,#2A2A2A);margin-top:12px;">No couples added yet. Add a couple in Studio.</div>`
                        : ''
                  }
                </section>
              `;
            })
            .join('');

  return `
    <div>
      <div class="section-header" style="margin-bottom:18px;flex-wrap:wrap;gap:12px;">
        <div>
          <h2 class="section-title" style="font-size:20px;color:var(--ink,#f0f0f0);">Projects</h2>
          <div style="font-size:12.5px;color:#9a9a9a;margin-top:2px;font-variant-numeric:tabular-nums;">
            ${clients.length} Client${clients.length === 1 ? '' : 's'} · ${couples.length} Couple${couples.length === 1 ? '' : 's'} · ${projects.length} Deliverable${projects.length === 1 ? '' : 's'}
          </div>
        </div>
        ${
          canCreate && clients.length > 0
            ? `<button type="button" class="review-cta-primary" id="prj-create-btn">+ New Deliverable</button>`
            : ''
        }
      </div>

      <div class="review-underline-tabs" role="tablist" aria-label="Deliverable status filter">
        <button type="button" class="review-underline-tab ${projStatusTab === 'all' ? 'is-active' : ''}" data-prj-status="all">All (${projects.length})</button>
        <button type="button" class="review-underline-tab ${projStatusTab === 'in_review' ? 'is-active' : ''}" data-prj-status="in_review">Internal Review (${inReviewCount})</button>
        <button type="button" class="review-underline-tab ${projStatusTab === 'changes_requested' ? 'is-active' : ''}" data-prj-status="changes_requested">Changes Requested (${changesCount})</button>
        <button type="button" class="review-underline-tab ${projStatusTab === 'approved' ? 'is-active' : ''}" data-prj-status="approved">Approved (${approvedCount})</button>
      </div>

      ${
        clients.length > 0
          ? `
        <div class="review-flat-filter-bar">
          <div class="search-pill-wrap review-filter-search">
            ${reviewIcons.search}
            <input
              class="search-pill-input"
              id="prj-search-input"
              type="text"
              placeholder="Search deliverable, couple, or client..."
              value="${escapeHtml(projSearchText)}"
            />
            ${projSearchText ? `<button type="button" class="search-clear-btn" id="prj-clear-search">✕</button>` : ''}
          </div>
          <div class="review-filter-controls">
            <select class="field-select review-toolbar-select" id="prj-client-filter" aria-label="Filter by client">
              <option value="">All Clients</option>
              ${clients.map((c) => `<option value="${escapeHtml(c.id)}" ${projClientFilter === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
            </select>
            <select class="field-select review-toolbar-select" id="prj-year-filter" aria-label="Filter by year">
              <option value="">All Years</option>
              ${yearsList.map((yr) => `<option value="${escapeHtml(yr)}" ${projYearFilter === yr ? 'selected' : ''}>${escapeHtml(yr)}</option>`).join('')}
            </select>
            <select class="field-select review-toolbar-select" id="prj-month-filter" aria-label="Filter by month">
              <option value="">All Months</option>
              ${MONTH_LABELS.map((lbl, idx) => `<option value="${idx + 1}" ${projMonthFilter === String(idx + 1) ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
            ${hasFilter ? `<button type="button" class="review-btn-subtle" id="prj-clear-filters">Clear</button>` : ''}
          </div>
        </div>`
          : ''
      }

      <div>${cardsHtml}</div>
    </div>
  `;
}

export function bindProjectsEvents({
  profile,
  bundle,
  settings = null,
  onOpenProject,
  onDeleteProject,
  onNavigateStudio,
  onReload
}) {
  const projectById = new Map((bundle.projects || []).map((p) => [p.id, p]));

  const openCreate = (clientId = '', coupleId = '') =>
    openNewDeliverableModal({
      profile,
      bundle,
      settings,
      defaultClientId: clientId,
      defaultCoupleId: coupleId,
      onCreated: async (proj) => {
        await onReload();
        if (proj?.id) onOpenProject(proj.id);
      }
    });

  document.getElementById('prj-create-btn')?.addEventListener('click', () => openCreate());
  document.getElementById('prj-goto-studio-btn')?.addEventListener('click', () => onNavigateStudio?.());

  document.querySelectorAll('.prj-couple-add-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openCreate(btn.dataset.clientId || '', btn.dataset.coupleId || '');
    });
  });

  document.querySelectorAll('[data-prj-toggle-client]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.dataset.prjToggleClient;
      if (!cid) return;
      if (collapsedClientIds.has(cid)) collapsedClientIds.delete(cid);
      else collapsedClientIds.add(cid);
      onReload({ localOnly: true });
    });
  });

  document.querySelectorAll('[data-prj-toggle-couple]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.dataset.prjToggleCouple;
      if (!cid) return;
      if (collapsedCoupleIds.has(cid)) collapsedCoupleIds.delete(cid);
      else collapsedCoupleIds.add(cid);
      onReload({ localOnly: true });
    });
  });

  document.querySelectorAll('[data-portal-ext-link]').forEach((a) => {
    a.addEventListener('click', (e) => e.stopPropagation());
  });

  document.querySelectorAll('[data-prj-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      projStatusTab = btn.dataset.prjStatus || 'all';
      onReload({ localOnly: true });
    });
  });

  document.getElementById('prj-search-input')?.addEventListener('input', (e) => {
    projSearchText = e.target.value;
    onReload({ localOnly: true, focusId: 'prj-search-input', caret: projSearchText.length });
  });
  document.getElementById('prj-clear-search')?.addEventListener('click', () => {
    projSearchText = '';
    onReload({ localOnly: true });
  });
  document.getElementById('prj-client-filter')?.addEventListener('change', (e) => {
    projClientFilter = e.target.value;
    onReload({ localOnly: true });
  });
  document.getElementById('prj-year-filter')?.addEventListener('change', (e) => {
    projYearFilter = e.target.value;
    onReload({ localOnly: true });
  });
  document.getElementById('prj-month-filter')?.addEventListener('change', (e) => {
    projMonthFilter = e.target.value;
    onReload({ localOnly: true });
  });
  document.getElementById('prj-clear-filters')?.addEventListener('click', () => {
    projSearchText = '';
    projClientFilter = '';
    projYearFilter = '';
    projMonthFilter = '';
    projStatusTab = 'all';
    onReload({ localOnly: true });
  });

  document.querySelectorAll('[data-copy-pin]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const val = btn.dataset.copyPin || '';
      try {
        await navigator.clipboard.writeText(val);
        showToast(`Copied PIN ${val}.`, 'success');
      } catch {
        showToast('Could not copy PIN.', 'error');
      }
    });
  });

  document.querySelectorAll('[data-copy-share]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const val = btn.dataset.copyShare || '';
      try {
        await navigator.clipboard.writeText(val);
        showToast('Portal link copied.', 'success');
      } catch {
        showToast('Could not copy link.', 'error');
      }
    });
  });

  document.querySelectorAll('[data-open-project]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onOpenProject(btn.dataset.openProject);
    });
  });

  document.querySelectorAll('[data-delete-project]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const project = projectById.get(btn.dataset.deleteProject);
      if (!project) return;
      openDeleteDeliverableModal({
        project,
        onConfirm: () => onDeleteProject?.(project)
      });
    });
  });

  document.querySelectorAll('[data-open-project-row]').forEach((row) => {
    row.addEventListener('click', () => onOpenProject(row.dataset.openProjectRow));
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onOpenProject(row.dataset.openProjectRow);
      }
    });
  });
}
