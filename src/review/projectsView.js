import { renderStatusBadge, reviewIcons } from './components.js';
import { openCreateReviewPortalModal } from './dashboardView.js';
import { escapeHtml, formatDraftVersionLabel, formatExpiryInfo, formatShareRoleLabel, matchesExactQuery } from './utils.js';

let projSearchText = '';
let projStatusTab = 'all'; // all | in_review | changes_requested | approved
let projClientFilter = '';

function matchesStatusTab(status, tab) {
  if (tab === 'all') return true;
  if (tab === 'in_review') return status === 'in_review' || status === 'draft';
  return status === tab;
}

export function renderProjectsView({ profile, bundle }) {
  const {
    projects = [],
    isCollaboratorOnly = false,
    clients = [],
    couples = [],
    latestVersionByProject = new Map(),
    versionCountByProject = new Map()
  } = bundle;
  const canCreate = !isCollaboratorOnly && profile?.role !== 'studio_editor';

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
          const clientName = clientMap.get(p.client_id)?.name || 'Client';
          const coupleName = p.couple_id ? coupleMap.get(p.couple_id)?.names || '' : '';
          const latestVer = latestVersionByProject.get(p.id);
          const versionCount = versionCountByProject.get(p.id) || 0;
          const versionLabel = latestVer ? formatDraftVersionLabel(latestVer) : 'No cut yet';
          const shareRole = p.share_role === 'team_view' ? 'team_view' : 'client_view';
          const expiry = formatExpiryInfo(p.expires_at);
          const collabRoleLabel = p.collaborator_role === 'senior_reviewer' ? 'Senior Reviewer' : 'Freelancer';

          return `
            <div class="review-project-row" data-open-project-row="${escapeHtml(p.id)}" role="button" tabindex="0">
              <div class="review-deliverable-main">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <strong style="font-size:14.5px;color:#f0f0f0;">${escapeHtml(p.title)}</strong>
                  ${renderStatusBadge(p.status)}
                  <span class="mini-tag">${escapeHtml(versionLabel)}</span>
                  <span class="mini-tag">${versionCount} ${versionCount === 1 ? 'version' : 'versions'}</span>
                  ${isCollaboratorOnly ? `<span class="review-collab-pill">${escapeHtml(collabRoleLabel)}</span>` : ''}
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:5px;font-size:12px;color:#9a9a9a;">
                  ${isCollaboratorOnly ? `<span>Invited review access</span>` : `<span>${escapeHtml(clientName)}${coupleName ? ` · ${escapeHtml(coupleName)}` : ''}</span>`}
                  ${isCollaboratorOnly ? '' : `<span class="review-share-pill ${shareRole === 'team_view' ? 'is-team' : ''}">${escapeHtml(formatShareRoleLabel(shareRole))}</span>`}
                  ${
                    !isCollaboratorOnly && expiry.label
                      ? `<span class="review-expiry-pill ${expiry.isExpired ? 'review-expiry-pill--expired' : ''}">${escapeHtml(expiry.label)}</span>`
                      : ''
                  }
                </div>
              </div>
              <div class="review-deliverable-actions">
                <button type="button" class="btn-pill-dark btn-sm" data-open-project="${escapeHtml(p.id)}">Open Cut</button>
              </div>
            </div>
          `;
        })
        .join('')
    : `<div class="card-surface" style="text-align:center;padding:38px 20px;color:var(--ink-soft);">
        ${
          projects.length === 0
            ? `<div style="font-weight:700;font-size:15px;color:#f0f0f0;margin-bottom:6px;">No deliverables yet</div>
               <div style="font-size:13px;margin-bottom:14px;">Create your first film deliverable to start reviewing cuts with timecoded comments, voice notes, and NLE markers.</div>
               ${canCreate ? `<button type="button" class="btn-pill-dark btn-sm" id="prj-empty-create-btn">+ New Deliverable</button>` : ''}`
            : `No deliverables match your current search or filters.`
        }
      </div>`;

  return `
    <div>
      <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;gap:12px;">
        <div>
          <h2 class="section-title" style="font-size:18px;color:#f0f0f0;">Projects</h2>
          <div style="font-size:12.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">
            ${projects.length} Deliverable${projects.length === 1 ? '' : 's'} · ${inReviewCount} In Review · ${approvedCount} Approved
          </div>
        </div>
        ${
          canCreate
            ? `<button type="button" class="btn-pill-dark btn-sm" id="prj-create-btn">+ New Deliverable</button>`
            : ''
        }
      </div>

      <div class="segmented-tabs review-status-tabs" role="tablist" aria-label="Deliverable status filter" style="margin-bottom:14px;">
        <button type="button" class="segmented-tab ${projStatusTab === 'all' ? 'is-active' : ''}" data-prj-status="all">All (${projects.length})</button>
        <button type="button" class="segmented-tab ${projStatusTab === 'in_review' ? 'is-active' : ''}" data-prj-status="in_review">Internal Review (${inReviewCount})</button>
        <button type="button" class="segmented-tab ${projStatusTab === 'changes_requested' ? 'is-active' : ''}" data-prj-status="changes_requested">Changes Requested (${changesCount})</button>
        <button type="button" class="segmented-tab ${projStatusTab === 'approved' ? 'is-active' : ''}" data-prj-status="approved">Approved (${approvedCount})</button>
      </div>

      ${
        projects.length > 0
          ? `
        <div class="card-surface review-filter-bar">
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
            ${hasFilter ? `<button type="button" class="btn-pill-outline btn-sm" id="prj-clear-filters">Clear</button>` : ''}
          </div>
        </div>`
          : ''
      }

      <div class="review-project-list">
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
