import { createReviewProject } from './api.js';
import { closeReviewModal, mountReviewModal, renderStatusBadge, showToast } from './components.js';
import { escapeHtml, formatExpiryInfo, formatShareRoleLabel, matchesExactQuery, slugify } from './utils.js';

let searchText = '';
let statusFilter = '';
let clientFilter = '';

function renderProjectCard(project, { clientMap, coupleMap, latestVersionByProject }) {
  const clientName = clientMap.get(project.client_id)?.name || 'Client';
  const coupleName = project.couple_id ? coupleMap.get(project.couple_id)?.names || '' : '';
  const latestVer = latestVersionByProject.get(project.id);
  const shareUrl = `${window.location.origin}/r/${project.slug}`;
  const shareRole = project.share_role === 'team_view' ? 'team_view' : 'client_view';
  const shareRoleLabel = formatShareRoleLabel(shareRole);
  const expiry = formatExpiryInfo(project.expires_at);
  const versionText = latestVer
    ? `${latestVer.video_label ? `${latestVer.video_label} · ` : ''}${latestVer.version_label}`
    : 'No cut yet';
  const pinLabel =
    project.pin_mode === 'none'
      ? 'Link only'
      : project.pin_mode === 'couple_portal'
        ? 'Portal PIN'
        : project.pin === '****'
          ? 'Custom PIN'
          : `PIN ${project.pin}`;

  return `
    <article class="review-card" data-project-id="${escapeHtml(project.id)}">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
        <h3 class="review-card-title">${escapeHtml(project.title)}</h3>
        ${renderStatusBadge(project.status)}
      </div>
      <div class="review-card-meta">
        <span>${escapeHtml(clientName)}</span>
        ${coupleName ? `<span>· ${escapeHtml(coupleName)}</span>` : ''}
        <span>· ${escapeHtml(versionText)}</span>
        <span>· ${escapeHtml(pinLabel)}</span>
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <span class="review-share-pill ${shareRole === 'team_view' ? 'is-team' : ''}">${escapeHtml(shareRoleLabel)}</span>
        ${
          expiry.label
            ? `<span class="review-expiry-pill ${expiry.isExpired ? 'review-expiry-pill--expired' : ''}">${escapeHtml(expiry.label)}</span>`
            : ''
        }
      </div>
      <div class="review-card-footer">
        <button type="button" class="review-btn review-btn--sm review-btn--primary" data-open-project="${escapeHtml(project.id)}">
          Open Cut
        </button>
        <button type="button" class="review-btn review-btn--sm" data-copy-share="${escapeHtml(shareUrl)}">
          Copy Link
        </button>
      </div>
    </article>
  `;
}

function openNewProjectModal({ profile, clients, couples, couplePortals, onCreated }) {
  if (!clients.length) {
    showToast('No clients found in your workspace yet. Add a client first before starting a review project.', 'error');
    return;
  }

  let selectedClientId = clients[0].id;
  let pinMode = 'custom';
  let shareRole = 'client_view';
  let slugEdited = false;

  const renderModal = () => {
    const clientCouples = couples.filter((c) => c.client_id === selectedClientId);
    const clientPortals = couplePortals.filter((p) => p.client_id === selectedClientId);

    mountReviewModal(`
      <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:#f0f0f0;">New Review Project</h2>
      <p style="margin:0 0 16px;font-size:13px;color:#9a9a9a;">Link a film deliverable to an existing client and optional couple.</p>
      <form id="rev-new-project-form">
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Project Title</label>
          <input class="field-input" id="np-title" placeholder="e.g. Asha & Dev — Highlight Film" maxlength="180" required />
        </div>
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Share Link Slug</label>
          <input class="field-input" id="np-slug" placeholder="asha-dev-highlight" maxlength="160" required />
        </div>
        <div class="grid-2" style="gap:10px;">
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">Client</label>
            <select class="field-select" id="np-client" required>
              ${clients.map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === selectedClientId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">Couple (Optional)</label>
            <select class="field-select" id="np-couple">
              <option value="">None</option>
              ${clientCouples.map((cp) => `<option value="${escapeHtml(cp.id)}">${escapeHtml(cp.names)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="grid-2" style="gap:10px;">
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">Access / PIN Mode</label>
            <select class="field-select" id="np-pin-mode">
              <option value="custom" ${pinMode === 'custom' ? 'selected' : ''}>Custom 4–6 digit PIN</option>
              <option value="couple_portal" ${pinMode === 'couple_portal' ? 'selected' : ''} ${clientPortals.length ? '' : 'disabled'}>Reuse Couple Portal PIN${clientPortals.length ? '' : ' (none)'}</option>
              <option value="none" ${pinMode === 'none' ? 'selected' : ''}>Link Only (No PIN)</option>
            </select>
          </div>
          <div class="field-group" id="np-pin-extra">
            ${
              pinMode === 'custom'
                ? `
              <label class="field-label" style="color:#b5b5b5;">4–6 digit PIN (blank = auto)</label>
              <input class="field-input" id="np-pin" maxlength="6" inputmode="numeric" pattern="\\d{4,6}" placeholder="Auto" />`
                : pinMode === 'couple_portal'
                  ? `
              <label class="field-label" style="color:#b5b5b5;">Couple Portal</label>
              <select class="field-select" id="np-portal" required>
                ${clientPortals.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.slug)}</option>`).join('')}
              </select>`
                  : `<label class="field-label" style="color:#b5b5b5;">Access</label><div style="font-size:12px;color:#9a9a9a;padding-top:9px;">Anyone with the link can watch.</div>`
            }
          </div>
        </div>
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Share Link Role</label>
          <select class="field-select" id="np-share-role">
            <option value="client_view" ${shareRole === 'client_view' ? 'selected' : ''}>Client Link (Public notes only — hides Team Only notes)</option>
            <option value="team_view" ${shareRole === 'team_view' ? 'selected' : ''}>Team Link (Sees &amp; posts Public and Team Only notes)</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Notes (Optional)</label>
          <textarea class="review-textarea" id="np-desc" placeholder="Cut context or music notes..."></textarea>
        </div>
        <div id="np-error" style="display:none;color:#f87171;font-size:12.5px;margin-bottom:10px;"></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="review-btn" id="np-cancel">Cancel</button>
          <button type="submit" class="review-btn review-btn--primary" id="np-submit">Create Project</button>
        </div>
      </form>
    `);

    const titleEl = document.getElementById('np-title');
    const slugEl = document.getElementById('np-slug');
    titleEl?.addEventListener('input', () => {
      if (!slugEdited && slugEl) slugEl.value = slugify(titleEl.value);
    });
    slugEl?.addEventListener('input', () => {
      slugEdited = Boolean(slugEl.value.trim());
    });

    document.getElementById('np-client')?.addEventListener('change', (e) => {
      selectedClientId = e.target.value;
      const hasPortal = couplePortals.some((p) => p.client_id === selectedClientId);
      if (pinMode === 'couple_portal' && !hasPortal) pinMode = 'custom';
      const draftTitle = titleEl?.value || '';
      const draftSlug = slugEl?.value || '';
      const draftRole = document.getElementById('np-share-role')?.value || shareRole;
      shareRole = draftRole;
      renderModal();
      const nextTitle = document.getElementById('np-title');
      const nextSlug = document.getElementById('np-slug');
      if (nextTitle) nextTitle.value = draftTitle;
      if (nextSlug) nextSlug.value = draftSlug;
    });

    document.getElementById('np-pin-mode')?.addEventListener('change', (e) => {
      pinMode = e.target.value;
      const draftTitle = titleEl?.value || '';
      const draftSlug = slugEl?.value || '';
      const draftRole = document.getElementById('np-share-role')?.value || shareRole;
      shareRole = draftRole;
      renderModal();
      const nextTitle = document.getElementById('np-title');
      const nextSlug = document.getElementById('np-slug');
      if (nextTitle) nextTitle.value = draftTitle;
      if (nextSlug) nextSlug.value = draftSlug;
    });

    document.getElementById('np-share-role')?.addEventListener('change', (e) => {
      shareRole = e.target.value === 'team_view' ? 'team_view' : 'client_view';
    });

    document.getElementById('np-cancel')?.addEventListener('click', closeReviewModal);

    document.getElementById('rev-new-project-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('np-error');
      const submitBtn = document.getElementById('np-submit');
      const showErr = (msg) => {
        if (errBox) {
          errBox.textContent = msg;
          errBox.style.display = 'block';
        }
      };

      const title = String(document.getElementById('np-title')?.value || '').trim();
      const slug = slugify(document.getElementById('np-slug')?.value || title);
      const clientId = String(document.getElementById('np-client')?.value || '');
      const coupleId = String(document.getElementById('np-couple')?.value || '') || null;
      const description = String(document.getElementById('np-desc')?.value || '').trim();
      const selectedPinMode = String(document.getElementById('np-pin-mode')?.value || 'custom');
      const selectedShareRole =
        document.getElementById('np-share-role')?.value === 'team_view' ? 'team_view' : 'client_view';
      const pinVal = selectedPinMode === 'custom' ? String(document.getElementById('np-pin')?.value || '').trim() : '';
      const portalId =
        selectedPinMode === 'couple_portal' ? String(document.getElementById('np-portal')?.value || '') || null : null;

      if (!title || !slug || !clientId) {
        showErr('Project title, slug, and client are required.');
        return;
      }
      if (selectedPinMode === 'custom' && pinVal && !/^\d{4,6}$/.test(pinVal)) {
        showErr('Custom PIN must be 4 to 6 digits (or leave blank to auto-generate).');
        return;
      }
      if (selectedPinMode === 'couple_portal' && !portalId) {
        showErr('Select a Couple Portal to reuse its PIN.');
        return;
      }

      if (submitBtn) submitBtn.disabled = true;
      const res = await createReviewProject({
        workspace_id: profile.workspace_id,
        client_id: clientId,
        couple_id: coupleId,
        owner_id: profile.id,
        title,
        slug,
        description,
        status: 'in_review',
        pin_mode: selectedPinMode,
        share_role: selectedShareRole,
        couple_portal_id: portalId,
        pin: pinVal
      });
      if (submitBtn) submitBtn.disabled = false;

      if (res.error) {
        showErr(res.error);
        return;
      }
      closeReviewModal();
      showToast(`Created "${title}".`, 'success');
      if (typeof onCreated === 'function') onCreated(res.project);
    });
  };

  renderModal();
}

export function renderDashboardView({ profile, bundle, settings }) {
  const { projects = [], clients = [], couples = [], latestVersionByProject = new Map() } = bundle;
  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const coupleMap = new Map(couples.map((c) => [c.id, c]));
  const vis = settings?.visibility_toggles || {};
  const canCreate = profile?.role !== 'studio_editor';

  const hasFilter = Boolean(searchText.trim() || statusFilter || clientFilter);
  const filtered = projects.filter((p) => {
    if (statusFilter && p.status !== statusFilter) return false;
    if (clientFilter && p.client_id !== clientFilter) return false;
    if (searchText.trim()) {
      const cli = clientMap.get(p.client_id)?.name || '';
      const cpl = p.couple_id ? coupleMap.get(p.couple_id)?.names || '' : '';
      const verObj = latestVersionByProject.get(p.id);
      const ver = verObj?.version_label || '';
      const verLabel = verObj?.video_label || '';
      const roleLabel = formatShareRoleLabel(p.share_role);
      return matchesExactQuery([p.title, p.slug, cli, cpl, p.status, ver, verLabel, roleLabel], searchText);
    }
    return true;
  });

  const awaiting = projects.filter((p) => p.status === 'in_review' || p.status === 'changes_requested');
  const recent = projects.slice(0, 6);
  const approved = projects.filter((p) => p.status === 'approved');
  const ctx = { clientMap, coupleMap, latestVersionByProject };

  const renderShelf = (title, items, emptyText) => `
    <section class="review-shelf">
      <div class="review-shelf-head">
        <h2 class="review-shelf-title">${escapeHtml(title)} (${items.length})</h2>
      </div>
      ${
        items.length
          ? `<div class="review-grid">${items.map((p) => renderProjectCard(p, ctx)).join('')}</div>`
          : `<div class="review-empty">${escapeHtml(emptyText)}</div>`
      }
    </section>
  `;

  return `
    <main class="review-shell">
      <div class="review-page-head">
        <div>
          <h1 class="review-page-title">Review Projects</h1>
          <p class="review-page-subtitle">${escapeHtml(settings?.tagline === 'Calm, timecoded wedding film review.' ? 'Timecoded wedding film review for filmmakers.' : settings?.tagline || 'Timecoded wedding film review for filmmakers.')}</p>
        </div>
        ${
          canCreate
            ? `<button type="button" class="review-btn review-btn--primary" id="rev-new-project-btn">+ New Project</button>`
            : `<span style="font-size:12px;color:#767676;">Editor view (projects created by studio owner/admin)</span>`
        }
      </div>

      ${
        vis.showStatusFilters === false
          ? ''
          : `
      <div class="review-toolbar">
        <input
          type="text"
          class="review-search-input"
          id="rev-search-input"
          placeholder="Exact keyword search (e.g. highlight film, asha dev, v2)..."
          value="${escapeHtml(searchText)}"
        />
        <select class="review-select" id="rev-status-filter" aria-label="Filter by status">
          <option value="">All Statuses</option>
          <option value="draft" ${statusFilter === 'draft' ? 'selected' : ''}>Draft</option>
          <option value="in_review" ${statusFilter === 'in_review' ? 'selected' : ''}>In Review</option>
          <option value="changes_requested" ${statusFilter === 'changes_requested' ? 'selected' : ''}>Changes Requested</option>
          <option value="approved" ${statusFilter === 'approved' ? 'selected' : ''}>Approved</option>
          <option value="archived" ${statusFilter === 'archived' ? 'selected' : ''}>Archived</option>
        </select>
        <select class="review-select" id="rev-client-filter" aria-label="Filter by client">
          <option value="">All Clients</option>
          ${clients.map((c) => `<option value="${escapeHtml(c.id)}" ${clientFilter === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
        </select>
        ${hasFilter ? `<button type="button" class="review-btn review-btn--sm" id="rev-clear-filters">Clear</button>` : ''}
      </div>`
      }

      ${
        hasFilter
          ? renderShelf('Search Results', filtered, 'No projects matched your exact search and filters.')
          : ''
      }

      ${
        !hasFilter && projects.length === 0
          ? `<div class="review-empty">No review projects yet. ${canCreate ? 'Create your first film review link to start collecting timecoded feedback.' : 'Ask your studio owner or admin to create a project.'}</div>`
          : ''
      }

      ${
        !hasFilter && projects.length > 0 && vis.showFeaturedShelf !== false
          ? renderShelf('Awaiting Review', awaiting, 'No cuts are currently awaiting review.')
          : ''
      }

      ${
        !hasFilter && projects.length > 0 && vis.showRecentShelf !== false
          ? renderShelf('Recent Cuts', recent, 'No recent cuts yet.')
          : ''
      }

      ${
        !hasFilter && approved.length > 0
          ? renderShelf('Approved Finals', approved, 'No approved finals yet.')
          : ''
      }
    </main>
  `;
}

export function bindDashboardEvents({ profile, bundle, onOpenProject, onReload }) {
  document.getElementById('rev-new-project-btn')?.addEventListener('click', () => {
    openNewProjectModal({
      profile,
      clients: bundle.clients || [],
      couples: bundle.couples || [],
      couplePortals: bundle.couplePortals || [],
      onCreated: async (proj) => {
        await onReload();
        if (proj?.id) onOpenProject(proj.id);
      }
    });
  });

  const searchEl = document.getElementById('rev-search-input');
  searchEl?.addEventListener('input', (e) => {
    searchText = e.target.value;
    onReload({ localOnly: true, focusId: 'rev-search-input', caret: searchText.length });
  });

  document.getElementById('rev-status-filter')?.addEventListener('change', (e) => {
    statusFilter = e.target.value;
    onReload({ localOnly: true });
  });

  document.getElementById('rev-client-filter')?.addEventListener('change', (e) => {
    clientFilter = e.target.value;
    onReload({ localOnly: true });
  });

  document.getElementById('rev-clear-filters')?.addEventListener('click', () => {
    searchText = '';
    statusFilter = '';
    clientFilter = '';
    onReload({ localOnly: true });
  });

  document.querySelectorAll('[data-open-project]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onOpenProject(btn.dataset.openProject);
    });
  });

  document.querySelectorAll('[data-copy-share]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const url = btn.dataset.copyShare || '';
      try {
        await navigator.clipboard.writeText(url);
        showToast('Share link copied.', 'success');
      } catch {
        showToast(url);
      }
    });
  });
}
