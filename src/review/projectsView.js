import { reviewIcons } from './components.js';
import { openCreateReviewPortalModal } from './dashboardView.js';
import {
  escapeHtml,
  formatDeliverableTitle,
  formatDraftVersionLabel,
  formatExpiryInfo,
  formatShareRoleLabel,
  formatStatusLabel,
  matchesExactQuery
} from './utils.js';

let projSearchText = '';
let projStatusTab = 'all'; // all | in_review | changes_requested | approved
let projClientFilter = '';

function matchesStatusTab(status, tab) {
  if (tab === 'all') return true;
  if (tab === 'in_review') return status === 'in_review' || status === 'draft';
  return status === tab;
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

export function renderProjectsView({ profile, bundle, capabilities = null, isPro = false }) {
  const {
    projects = [],
    isCollaboratorOnly = false,
    clients = [],
    couples = [],
    latestVersionByProject = new Map(),
    versionCountByProject = new Map()
  } = bundle;
  const perms = capabilities?.permissions || null;
  const canCreate = !isCollaboratorOnly && (perms ? Boolean(perms.can_manage_clients_deliverables) : profile?.role !== 'studio_editor');

  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const coupleMap = new Map(couples.map((cp) => [cp.id, cp]));

  const inReviewCount = projects.filter((p) => p.status === 'in_review' || p.status === 'draft').length;
  const changesCount = projects.filter((p) => p.status === 'changes_requested').length;
  const approvedCount = projects.filter((p) => p.status === 'approved').length;

  const hasFilter = Boolean(projSearchText.trim() || projClientFilter || projStatusTab !== 'all');

  const filtered = projects.filter((p) => {
    if (!matchesStatusTab(p.status, projStatusTab)) return false;
    if (projClientFilter && p.client_id !== projClientFilter) return false;
    if (projSearchText.trim()) {
      const cli = clientMap.get(p.client_id)?.name || '';
      const cp = p.couple_id ? coupleMap.get(p.couple_id)?.names || '' : '';
      const verObj = latestVersionByProject.get(p.id);
      return matchesExactQuery(
        [p.title, p.slug, cli, cp, verObj?.video_label, verObj?.version_label, p.status],
        projSearchText
      );
    }
    return true;
  });

  const rowsHtml = filtered.length
    ? filtered
        .map((p) => {
          const clientName = clientMap.get(p.client_id)?.name || '';
          const coupleName = p.couple_id ? coupleMap.get(p.couple_id)?.names || '' : '';
          const latestVer = latestVersionByProject.get(p.id);
          const versionCount = versionCountByProject.get(p.id) || 0;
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
            if (clientName) metaParts.push(escapeHtml(clientName));
            if (coupleName && !String(p.title || '').toLowerCase().includes(coupleName.toLowerCase())) {
              metaParts.push(escapeHtml(coupleName));
            }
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
            <div class="review-flat-row" data-open-project-row="${escapeHtml(p.id)}" role="button" tabindex="0">
              <div class="review-flat-row-main">
                <div class="review-flat-row-title">${escapeHtml(formatDeliverableTitle(p.title))}</div>
                <div class="review-flat-row-meta">${metaParts.join('<span class="review-meta-dot" aria-hidden="true">·</span>')}</div>
              </div>
              <div class="review-flat-row-actions">
                <button type="button" class="review-btn-gold-outline" data-open-project="${escapeHtml(p.id)}">Open Cut</button>
              </div>
            </div>
          `;
        })
        .join('')
    : `<div class="review-flat-empty">
        ${
          projects.length === 0
            ? `<div style="font-weight:700;font-size:15px;color:var(--ink,#f0f0f0);margin-bottom:6px;">No deliverables yet</div>
               <div style="font-size:13px;color:#9a9a9a;margin-bottom:14px;">Create your first film deliverable to start reviewing cuts with timecoded comments, voice notes, and NLE markers.</div>
               ${canCreate ? `<button type="button" class="review-cta-primary" id="prj-empty-create-btn">+ New Deliverable</button>` : ''}`
            : `No deliverables match your current search or filters.`
        }
      </div>`;

  return `
    <div>
      <div class="section-header" style="margin-bottom:18px;flex-wrap:wrap;gap:12px;">
        <div>
          <h2 class="section-title" style="font-size:20px;color:var(--ink,#f0f0f0);">Projects</h2>
          <div style="font-size:12.5px;color:#9a9a9a;margin-top:2px;font-variant-numeric:tabular-nums;">
            ${projects.length} deliverable${projects.length === 1 ? '' : 's'} · ${inReviewCount} in review · ${approvedCount} approved
          </div>
        </div>
        ${
          canCreate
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
        projects.length > 0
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
            ${
              !isCollaboratorOnly
                ? `<select class="field-select review-toolbar-select" id="prj-client-filter" aria-label="Filter by client">
                    <option value="">All Clients</option>
                    ${clients.map((c) => `<option value="${escapeHtml(c.id)}" ${projClientFilter === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
                  </select>`
                : ''
            }
            ${hasFilter ? `<button type="button" class="review-btn-subtle" id="prj-clear-filters">Clear</button>` : ''}
          </div>
        </div>`
          : ''
      }

      <div class="review-flat-list">
        ${rowsHtml}
      </div>
    </div>
  `;
}

export function bindProjectsEvents({ profile, bundle, settings = null, onOpenProject, onReload }) {
  const openCreate = () =>
    openCreateReviewPortalModal({
      profile,
      bundle,
      settings,
      onCreated: async (proj) => {
        await onReload();
        if (proj?.id) onOpenProject(proj.id);
      }
    });

  document.getElementById('prj-create-btn')?.addEventListener('click', openCreate);
  document.getElementById('prj-empty-create-btn')?.addEventListener('click', openCreate);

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
  document.getElementById('prj-clear-filters')?.addEventListener('click', () => {
    projSearchText = '';
    projClientFilter = '';
    projStatusTab = 'all';
    onReload({ localOnly: true });
  });

  document.querySelectorAll('[data-open-project]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onOpenProject(btn.dataset.openProject);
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
