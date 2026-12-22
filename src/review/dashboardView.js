import {
  createReviewProject,
  createWorkspaceClient,
  createWorkspaceCouple
} from './api.js';
import { closeReviewModal, mountReviewModal, renderStatusBadge, reviewIcons, showToast } from './components.js';
import { escapeHtml, formatExpiryInfo, formatShareRoleLabel, matchesExactQuery, slugify } from './utils.js';

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YEAR_OPTIONS = ['2025', '2026', '2027', '2028', '2029', '2030'];
const DELIVERABLE_PRESETS = ['Highlight Film', 'Teaser', 'Full Film', 'Ceremony', 'Reception', 'Custom'];

let searchText = '';
let statusFilter = '';
let clientFilter = '';
let yearFilter = '';
let monthFilter = '';
const collapsedClientIds = new Set();

export function focusCoupleInPortal({ clientId = '', coupleNames = '' } = {}) {
  clientFilter = clientId || '';
  searchText = coupleNames || '';
  statusFilter = '';
  yearFilter = '';
  monthFilter = '';
  if (clientId) collapsedClientIds.delete(clientId);
}

function renderDeliverableRow(project, latestVer) {
  const shareUrl = `${window.location.origin}/r/${project.slug}`;
  const shareRole = project.share_role === 'team_view' ? 'team_view' : 'client_view';
  const shareRoleLabel = formatShareRoleLabel(shareRole);
  const expiry = formatExpiryInfo(project.expires_at);
  const versionText = latestVer
    ? `${latestVer.video_label ? `${latestVer.video_label} · ` : ''}${latestVer.version_label}`
    : 'No cut yet';
  const hasVisiblePin = project.pin_mode === 'custom' && project.pin && project.pin !== '****';
  const pinLabel =
    project.pin_mode === 'none'
      ? 'Link only'
      : project.pin_mode === 'couple_portal'
        ? 'Portal PIN'
        : hasVisiblePin
          ? `PIN: ${project.pin}`
          : 'PIN: Protected';

  return `
    <div class="review-deliverable-row" data-project-id="${escapeHtml(project.id)}">
      <div class="review-deliverable-main">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:14px;color:#f0f0f0;">${escapeHtml(project.title)}</strong>
          ${renderStatusBadge(project.status)}
          <span class="mini-tag">${escapeHtml(versionText)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px;">
          <span class="review-share-pill ${shareRole === 'team_view' ? 'is-team' : ''}">${escapeHtml(shareRoleLabel)}</span>
          ${
            expiry.label
              ? `<span class="review-expiry-pill ${expiry.isExpired ? 'review-expiry-pill--expired' : ''}">${escapeHtml(expiry.label)}</span>`
              : ''
          }
          <span style="font-size:11.5px;color:#767676;">${escapeHtml(project.slug)}</span>
        </div>
      </div>
      <div class="review-deliverable-actions">
        ${
          hasVisiblePin
            ? `<button type="button" class="btn-pill-outline btn-sm" data-copy-pin="${escapeHtml(project.pin)}" title="Copy PIN">${escapeHtml(pinLabel)}</button>`
            : `<button type="button" class="btn-pill-outline btn-sm" disabled>${escapeHtml(pinLabel)}</button>`
        }
        <button type="button" class="btn-pill-outline btn-sm" data-copy-share="${escapeHtml(shareUrl)}">${reviewIcons.copy} <span>Copy Link</span></button>
        <button type="button" class="btn-pill-dark btn-sm" data-open-project="${escapeHtml(project.id)}">Open Cut</button>
      </div>
    </div>
  `;
}

function renderCouplePortalCard(client, couple, deliverables, latestVersionByProject, canCreate) {
  const dateLabel = [couple.weddingMonth, couple.weddingYear].filter(Boolean).join(' ') || couple.wedding_date || '';
  return `
    <div class="review-couple-group-card" data-couple-portal-card="${escapeHtml(couple.id)}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
          <strong style="font-size:15px;color:#f0f0f0;">${escapeHtml(couple.names)}</strong>
          ${dateLabel ? `<span class="mini-tag">${escapeHtml(dateLabel)}</span>` : ''}
          <span class="mini-tag">${deliverables.length} Deliverable${deliverables.length === 1 ? '' : 's'}</span>
        </div>
        ${
          canCreate
            ? `<button type="button" class="btn-pill-outline btn-sm rcp-row-create-btn" data-client-id="${escapeHtml(client.id)}" data-couple-id="${escapeHtml(couple.id)}">+ New Deliverable</button>`
            : ''
        }
      </div>
      <div class="review-deliverable-list">
        ${deliverables.map((p) => renderDeliverableRow(p, latestVersionByProject.get(p.id))).join('')}
      </div>
    </div>
  `;
}

/**
 * Context-aware Couple Review Portal creation modal:
 *   - Row Mode (defaultClientId & defaultCoupleId supplied): compact modal with locked, read-only Client · Couple header
 *     and zero redundant dropdowns or "+ New" links.
 *   - Global Mode (opened from top-right button): wide modal with Client -> Couple dropdowns and inline "+ New Client"
 *     / "+ New Couple" creation directly inside the modal.
 */
export function openCreateReviewPortalModal({
  profile,
  bundle,
  defaultClientId = '',
  defaultCoupleId = '',
  onCreated,
  onDirectoryChanged
}) {
  let clients = [...(bundle.clients || [])];
  let couples = [...(bundle.couples || [])];
  const couplePortals = bundle.couplePortals || [];

  const matchedClient = defaultClientId ? clients.find((c) => c.id === defaultClientId) || null : null;
  const matchedCouple = defaultCoupleId ? couples.find((cp) => cp.id === defaultCoupleId) || null : null;
  const isRowMode = Boolean(matchedClient && matchedCouple);

  let selectedClientId = matchedClient?.id || clients[0]?.id || '';
  let selectedCoupleId =
    matchedCouple?.id ||
    couples.find((cp) => cp.client_id === selectedClientId)?.id ||
    '';

  let addingClient = false;
  let newClientName = '';
  let newClientEmail = '';
  let addingCouple = false;
  let newCoupleNames = '';
  let newCoupleMonth = 'Dec';
  let newCoupleYear = '2026';

  let deliverablePreset = 'Highlight Film';
  const buildDefaultTitle = (cp, preset) => {
    const label = preset === 'Custom' ? 'Film Cut' : preset;
    return cp?.names ? `${cp.names} — ${label}` : label;
  };
  let titleDraft = buildDefaultTitle(matchedCouple || couples.find((cp) => cp.id === selectedCoupleId), deliverablePreset);
  let slugDraft = slugify(titleDraft);
  let slugEdited = false;
  let pinMode = 'custom';
  let pinDraft = '';
  let shareRole = 'client_view';
  let portalIdDraft = '';
  let descDraft = '';
  let errorMsg = '';
  let submitting = false;

  const renderModal = () => {
    const activeClient = clients.find((c) => c.id === selectedClientId) || null;
    const clientCouples = couples.filter((cp) => cp.client_id === selectedClientId);
    const activeCouple = clientCouples.find((cp) => cp.id === selectedCoupleId) || null;
    const clientPortals = couplePortals.filter((p) => p.client_id === selectedClientId);
    if (pinMode === 'couple_portal' && !clientPortals.length) pinMode = 'custom';
    if (pinMode === 'couple_portal' && !portalIdDraft && clientPortals[0]) portalIdDraft = clientPortals[0].id;

    const savedDateLabel = activeCouple
      ? [activeCouple.weddingMonth, activeCouple.weddingYear].filter(Boolean).join(' ') || activeCouple.wedding_date || ''
      : '';

    const identityHtml =
      isRowMode && activeClient && activeCouple
        ? `
        <div id="rcp-locked-summary" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:11px 14px;margin-bottom:14px;border-radius:10px;background:#222224;border:1px solid #303034;">
          <div style="font-size:14px;font-weight:700;color:#f0f0f0;">
            ${escapeHtml(activeClient.name)} <span style="color:#767676;font-weight:500;">·</span> ${escapeHtml(activeCouple.names)}
          </div>
          ${savedDateLabel ? `<span class="mini-tag">${escapeHtml(savedDateLabel)}</span>` : ''}
        </div>`
        : `
        <div class="grid-2" style="gap:12px;align-items:start;">
          <div class="field-group">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:5px;">
              <label class="field-label" style="margin:0;color:#b5b5b5;">Client</label>
              <button type="button" class="review-link-btn" id="rcp-toggle-new-client">${addingClient ? 'Cancel' : '+ New Client'}</button>
            </div>
            ${
              addingClient
                ? `
              <div class="review-inline-create-box">
                <input class="field-input" id="rcp-new-client-name" placeholder="Client / Studio name" value="${escapeHtml(newClientName)}" />
                <input class="field-input" type="email" id="rcp-new-client-email" placeholder="Contact email (optional)" value="${escapeHtml(newClientEmail)}" />
                <button type="button" class="btn-pill-dark btn-sm" id="rcp-save-new-client">Save Client</button>
              </div>`
                : `
              <select class="field-select" id="rcp-client-select" required>
                <option value="">Select client...</option>
                ${clients.map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === selectedClientId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
              </select>`
            }
          </div>

          <div class="field-group">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:5px;">
              <label class="field-label" style="margin:0;color:#b5b5b5;">Couple</label>
              ${
                selectedClientId && !addingClient
                  ? `<button type="button" class="review-link-btn" id="rcp-toggle-new-couple">${addingCouple ? 'Cancel' : '+ New Couple'}</button>`
                  : ''
              }
            </div>
            ${
              addingCouple
                ? `
              <div class="review-inline-create-box">
                <input class="field-input" id="rcp-new-couple-names" placeholder="e.g. Asha &amp; Dev" value="${escapeHtml(newCoupleNames)}" />
                <div class="grid-2" style="gap:6px;">
                  <select class="field-select" id="rcp-new-couple-month">
                    ${MONTH_LABELS.map((m) => `<option value="${m}" ${m === newCoupleMonth ? 'selected' : ''}>${m}</option>`).join('')}
                  </select>
                  <select class="field-select" id="rcp-new-couple-year">
                    ${YEAR_OPTIONS.map((y) => `<option value="${y}" ${y === newCoupleYear ? 'selected' : ''}>${y}</option>`).join('')}
                  </select>
                </div>
                <button type="button" class="btn-pill-dark btn-sm" id="rcp-save-new-couple">Save Couple</button>
              </div>`
                : `
              <select class="field-select" id="rcp-couple-select" ${selectedClientId ? '' : 'disabled'}>
                <option value="">${selectedClientId ? (clientCouples.length ? 'Select couple...' : 'No couples yet — click + New Couple') : 'Select a client first'}</option>
                ${clientCouples.map((cp) => `<option value="${escapeHtml(cp.id)}" ${cp.id === selectedCoupleId ? 'selected' : ''}>${escapeHtml(cp.names)}</option>`).join('')}
              </select>`
            }
          </div>
        </div>`;

    mountReviewModal(
      `
      <h2 style="margin:0 0 4px;font-size:20px;font-weight:700;color:#f0f0f0;">Couple Review Portal</h2>
      <p style="margin:0 0 14px;font-size:13px;color:#9a9a9a;">${
        isRowMode
          ? 'Create a reviewable film deliverable for this couple.'
          : 'Pick a Client &amp; Couple from Studio—or create them inline—to generate a PIN-protected review link.'
      }</p>
      ${errorMsg ? `<div style="padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.16);border:1px solid rgba(248,113,113,0.35);color:#fecaca;font-size:12.5px;margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="rcp-form">
        ${identityHtml}
        <div class="grid-2" style="gap:10px;">
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">Deliverable Type</label>
            <select class="field-select" id="rcp-preset">
              ${DELIVERABLE_PRESETS.map((p) => `<option value="${escapeHtml(p)}" ${deliverablePreset === p ? 'selected' : ''}>${escapeHtml(p)}</option>`).join('')}
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">Share Link Role</label>
            <select class="field-select" id="rcp-share-role">
              <option value="client_view" ${shareRole === 'client_view' ? 'selected' : ''}>Client Link (Public notes only)</option>
              <option value="team_view" ${shareRole === 'team_view' ? 'selected' : ''}>Team Link (Public + Team Only)</option>
            </select>
          </div>
        </div>
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Deliverable Title</label>
          <input class="field-input" id="rcp-title" value="${escapeHtml(titleDraft)}" placeholder="e.g. Asha &amp; Dev — Highlight Film" maxlength="180" required />
        </div>
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Share Link Slug</label>
          <input class="field-input" id="rcp-slug" value="${escapeHtml(slugDraft)}" placeholder="asha-dev-highlight-film" maxlength="160" required />
        </div>
        <div class="grid-2" style="gap:10px;">
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">Access / PIN Mode</label>
            <select class="field-select" id="rcp-pin-mode">
              <option value="custom" ${pinMode === 'custom' ? 'selected' : ''}>Custom 4–6 digit PIN</option>
              <option value="couple_portal" ${pinMode === 'couple_portal' ? 'selected' : ''} ${clientPortals.length ? '' : 'disabled'}>Reuse Couple Portal PIN${clientPortals.length ? '' : ' (none)'}</option>
              <option value="none" ${pinMode === 'none' ? 'selected' : ''}>Link Only (No PIN)</option>
            </select>
          </div>
          <div class="field-group">
            ${
              pinMode === 'custom'
                ? `<label class="field-label" style="color:#b5b5b5;">4–6 digit PIN (blank = auto)</label>
                   <input class="field-input" id="rcp-pin" maxlength="6" inputmode="numeric" value="${escapeHtml(pinDraft)}" placeholder="Auto" />`
                : pinMode === 'couple_portal'
                  ? `<label class="field-label" style="color:#b5b5b5;">Couple Portal</label>
                     <select class="field-select" id="rcp-portal-select" required>
                       ${clientPortals.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === portalIdDraft ? 'selected' : ''}>${escapeHtml(p.slug)}</option>`).join('')}
                     </select>`
                  : `<label class="field-label" style="color:#b5b5b5;">Access</label>
                     <div style="font-size:12px;color:#9a9a9a;padding-top:9px;">Anyone with the link can watch.</div>`
            }
          </div>
        </div>
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Notes (Optional)</label>
          <textarea class="review-textarea" id="rcp-desc" placeholder="Cut context or music notes...">${escapeHtml(descDraft)}</textarea>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
          <button type="button" class="review-btn" id="rcp-cancel" ${submitting ? 'disabled' : ''}>Cancel</button>
          <button type="submit" class="review-btn review-btn--primary" id="rcp-submit" ${submitting ? 'disabled' : ''}>
            ${submitting ? 'Creating...' : 'Create Couple Review Portal'}
          </button>
        </div>
      </form>
      `,
      { wide: !isRowMode }
    );

    const syncDrafts = () => {
      const t = document.getElementById('rcp-title');
      const s = document.getElementById('rcp-slug');
      const d = document.getElementById('rcp-desc');
      const p = document.getElementById('rcp-pin');
      const sr = document.getElementById('rcp-share-role');
      const ps = document.getElementById('rcp-portal-select');
      if (t) titleDraft = t.value;
      if (s) slugDraft = s.value;
      if (d) descDraft = d.value;
      if (p) pinDraft = p.value;
      if (sr) shareRole = sr.value === 'team_view' ? 'team_view' : 'client_view';
      if (ps) portalIdDraft = ps.value;
    };

    document.getElementById('rcp-cancel')?.addEventListener('click', closeReviewModal);

    document.getElementById('rcp-title')?.addEventListener('input', (e) => {
      titleDraft = e.target.value;
      if (!slugEdited) {
        slugDraft = slugify(titleDraft);
        const slugEl = document.getElementById('rcp-slug');
        if (slugEl) slugEl.value = slugDraft;
      }
    });
    document.getElementById('rcp-slug')?.addEventListener('input', (e) => {
      slugDraft = e.target.value;
      slugEdited = Boolean(slugDraft.trim());
    });
    document.getElementById('rcp-pin')?.addEventListener('input', (e) => {
      pinDraft = e.target.value;
    });
    document.getElementById('rcp-desc')?.addEventListener('input', (e) => {
      descDraft = e.target.value;
    });
    document.getElementById('rcp-share-role')?.addEventListener('change', (e) => {
      shareRole = e.target.value === 'team_view' ? 'team_view' : 'client_view';
    });
    document.getElementById('rcp-preset')?.addEventListener('change', (e) => {
      syncDrafts();
      deliverablePreset = e.target.value;
      const cp = couples.find((item) => item.id === selectedCoupleId) || null;
      titleDraft = buildDefaultTitle(cp, deliverablePreset);
      if (!slugEdited) slugDraft = slugify(titleDraft);
      renderModal();
    });
    document.getElementById('rcp-pin-mode')?.addEventListener('change', (e) => {
      syncDrafts();
      pinMode = e.target.value;
      renderModal();
    });

    // Global mode controls
    document.getElementById('rcp-client-select')?.addEventListener('change', (e) => {
      syncDrafts();
      selectedClientId = e.target.value;
      const nextCouple = couples.find((cp) => cp.client_id === selectedClientId) || null;
      selectedCoupleId = nextCouple?.id || '';
      if (nextCouple) {
        titleDraft = buildDefaultTitle(nextCouple, deliverablePreset);
        if (!slugEdited) slugDraft = slugify(titleDraft);
      }
      addingCouple = false;
      errorMsg = '';
      renderModal();
    });

    document.getElementById('rcp-couple-select')?.addEventListener('change', (e) => {
      syncDrafts();
      selectedCoupleId = e.target.value;
      const cp = couples.find((item) => item.id === selectedCoupleId) || null;
      if (cp) {
        titleDraft = buildDefaultTitle(cp, deliverablePreset);
        if (!slugEdited) slugDraft = slugify(titleDraft);
      }
      errorMsg = '';
      renderModal();
    });

    document.getElementById('rcp-toggle-new-client')?.addEventListener('click', () => {
      syncDrafts();
      addingClient = !addingClient;
      addingCouple = false;
      errorMsg = '';
      renderModal();
      if (addingClient) document.getElementById('rcp-new-client-name')?.focus();
    });

    document.getElementById('rcp-new-client-name')?.addEventListener('input', (e) => {
      newClientName = e.target.value;
    });
    document.getElementById('rcp-new-client-email')?.addEventListener('input', (e) => {
      newClientEmail = e.target.value;
    });
    document.getElementById('rcp-save-new-client')?.addEventListener('click', async () => {
      syncDrafts();
      const name = String(document.getElementById('rcp-new-client-name')?.value || '').trim();
      const contactEmail = String(document.getElementById('rcp-new-client-email')?.value || '').trim();
      if (!name) {
        errorMsg = 'Client name is required.';
        renderModal();
        return;
      }
      const res = await createWorkspaceClient({
        workspaceId: profile.workspace_id,
        ownerId: profile.id,
        name,
        contactEmail
      });
      if (res.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      clients = [res.client, ...clients];
      selectedClientId = res.client.id;
      selectedCoupleId = '';
      addingClient = false;
      newClientName = '';
      newClientEmail = '';
      errorMsg = '';
      showToast(`Added client "${res.client.name}".`, 'success');
      onDirectoryChanged?.();
      renderModal();
    });

    document.getElementById('rcp-toggle-new-couple')?.addEventListener('click', () => {
      syncDrafts();
      addingCouple = !addingCouple;
      errorMsg = '';
      renderModal();
      if (addingCouple) document.getElementById('rcp-new-couple-names')?.focus();
    });

    document.getElementById('rcp-new-couple-names')?.addEventListener('input', (e) => {
      newCoupleNames = e.target.value;
    });
    document.getElementById('rcp-new-couple-month')?.addEventListener('change', (e) => {
      newCoupleMonth = e.target.value;
    });
    document.getElementById('rcp-new-couple-year')?.addEventListener('change', (e) => {
      newCoupleYear = e.target.value;
    });
    document.getElementById('rcp-save-new-couple')?.addEventListener('click', async () => {
      syncDrafts();
      const names = String(document.getElementById('rcp-new-couple-names')?.value || '').trim();
      if (!names || !selectedClientId) {
        errorMsg = 'Couple names are required.';
        renderModal();
        return;
      }
      const res = await createWorkspaceCouple({
        workspaceId: profile.workspace_id,
        ownerId: profile.id,
        clientId: selectedClientId,
        names,
        weddingMonth: newCoupleMonth,
        weddingYear: newCoupleYear
      });
      if (res.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      couples = [...couples, res.couple];
      selectedCoupleId = res.couple.id;
      titleDraft = buildDefaultTitle(res.couple, deliverablePreset);
      if (!slugEdited) slugDraft = slugify(titleDraft);
      addingCouple = false;
      newCoupleNames = '';
      errorMsg = '';
      showToast(`Added couple "${res.couple.names}".`, 'success');
      onDirectoryChanged?.();
      renderModal();
    });

    document.getElementById('rcp-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncDrafts();
      const title = titleDraft.trim();
      const slug = slugify(slugDraft || title);
      const pinVal = pinMode === 'custom' ? pinDraft.trim() : '';
      const portalId = pinMode === 'couple_portal' ? portalIdDraft || null : null;

      if (!selectedClientId) {
        errorMsg = 'Select or create a Client first.';
        renderModal();
        return;
      }
      if (!title || !slug) {
        errorMsg = 'Deliverable title and slug are required.';
        renderModal();
        return;
      }
      if (pinMode === 'custom' && pinVal && !/^\d{4,6}$/.test(pinVal)) {
        errorMsg = 'Custom PIN must be 4 to 6 digits (or leave blank to auto-generate).';
        renderModal();
        return;
      }
      if (pinMode === 'couple_portal' && !portalId) {
        errorMsg = 'Select a Couple Portal to reuse its PIN.';
        renderModal();
        return;
      }

      submitting = true;
      errorMsg = '';
      renderModal();
      const res = await createReviewProject({
        workspace_id: profile.workspace_id,
        client_id: selectedClientId,
        couple_id: selectedCoupleId || null,
        owner_id: profile.id,
        title,
        slug,
        description: descDraft.trim(),
        status: 'in_review',
        pin_mode: pinMode,
        share_role: shareRole,
        couple_portal_id: portalId,
        pin: pinVal
      });
      submitting = false;
      if (res.error) {
        errorMsg = res.error;
        renderModal();
        return;
      }
      closeReviewModal();
      showToast(`Created "${title}".`, 'success');
      onCreated?.(res.project);
    });
  };

  renderModal();
}

export function renderDashboardView({ profile, bundle }) {
  const { projects = [], clients = [], couples = [], latestVersionByProject = new Map() } = bundle;
  const canCreate = profile?.role !== 'studio_editor';

  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const coupleMap = new Map(couples.map((cp) => [cp.id, cp]));

  // Map deliverables by couple_id and track client-only legacy deliverables
  const projectsByCoupleId = new Map();
  const projectsByClientNoCouple = new Map();
  for (const p of projects) {
    if (p.couple_id && coupleMap.has(p.couple_id)) {
      if (!projectsByCoupleId.has(p.couple_id)) projectsByCoupleId.set(p.couple_id, []);
      projectsByCoupleId.get(p.couple_id).push(p);
    } else {
      const cid = p.client_id || 'unknown';
      if (!projectsByClientNoCouple.has(cid)) projectsByClientNoCouple.set(cid, []);
      projectsByClientNoCouple.get(cid).push(p);
    }
  }

  const allReadyCouples = [];
  for (const cp of couples) {
    if (!projectsByCoupleId.has(cp.id)) {
      const cli = clientMap.get(cp.client_id);
      if (cli) allReadyCouples.push({ client: cli, couple: cp });
    }
  }

  const yearsSet = new Set();
  for (const cp of couples) {
    if (cp.weddingYear) yearsSet.add(cp.weddingYear);
  }
  const yearsList = Array.from(yearsSet).sort();

  const hasFilter = Boolean(searchText.trim() || statusFilter || clientFilter || yearFilter || monthFilter);

  const matchesDateFilter = (cp) => {
    if (!yearFilter && !monthFilter) return true;
    if (!cp) return false;
    const moIdx = MONTH_LABELS.findIndex((m) => m.toLowerCase() === String(cp.weddingMonth || '').toLowerCase());
    const moNum = moIdx >= 0 ? String(moIdx + 1) : '';
    if (yearFilter && cp.weddingYear !== yearFilter) return false;
    if (monthFilter && moNum !== monthFilter) return false;
    return true;
  };

  // Build active Client groups
  const activeClientGroups = [];
  for (const cli of clients) {
    if (clientFilter && cli.id !== clientFilter) continue;
    const cliCouples = couples.filter((cp) => cp.client_id === cli.id && projectsByCoupleId.has(cp.id));
    const visibleCouples = [];
    for (const cp of cliCouples) {
      if (!matchesDateFilter(cp)) continue;
      const dels = (projectsByCoupleId.get(cp.id) || []).filter((p) => {
        if (statusFilter && p.status !== statusFilter) return false;
        if (searchText.trim()) {
          const verObj = latestVersionByProject.get(p.id);
          return matchesExactQuery(
            [p.title, p.slug, p.pin, p.status, cli.name, cp.names, verObj?.version_label, verObj?.video_label, formatShareRoleLabel(p.share_role)],
            searchText
          );
        }
        return true;
      });
      if (dels.length) visibleCouples.push({ couple: cp, deliverables: dels });
    }

    const legacyDels = (projectsByClientNoCouple.get(cli.id) || []).filter((p) => {
      if (yearFilter || monthFilter) return false;
      if (statusFilter && p.status !== statusFilter) return false;
      if (searchText.trim()) {
        const verObj = latestVersionByProject.get(p.id);
        return matchesExactQuery(
          [p.title, p.slug, p.pin, p.status, cli.name, verObj?.version_label, verObj?.video_label],
          searchText
        );
      }
      return true;
    });

    if (visibleCouples.length || legacyDels.length) {
      activeClientGroups.push({ client: cli, couples: visibleCouples, legacyDeliverables: legacyDels });
    }
  }

  const activePortalCoupleCount = projectsByCoupleId.size;
  const visibleReadyCouples = statusFilter
    ? []
    : allReadyCouples.filter(({ client, couple }) => {
        if (clientFilter && client.id !== clientFilter) return false;
        if (!matchesDateFilter(couple)) return false;
        if (searchText.trim()) {
          return matchesExactQuery([couple.names, client.name, couple.weddingMonth, couple.weddingYear], searchText);
        }
        return true;
      });

  const activeHtml = activeClientGroups
    .map(({ client, couples: cpEntries, legacyDeliverables }) => {
      const isExpanded = hasFilter || !collapsedClientIds.has(client.id);
      const totalDels =
        cpEntries.reduce((sum, e) => sum + e.deliverables.length, 0) + legacyDeliverables.length;
      return `
        <div class="card-surface" style="padding:16px;margin-bottom:14px;" data-client-card="${escapeHtml(client.id)}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:${isExpanded ? '12px' : '0'};">
            <button type="button" class="cp-client-toggle" data-toggle-client-id="${escapeHtml(client.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}">
              <h3 style="margin:0;font-size:16.5px;font-weight:700;color:#f0f0f0;">${escapeHtml(client.name)}</h3>
              <span class="mini-tag">${totalDels} Deliverable${totalDels === 1 ? '' : 's'}</span>
            </button>
          </div>
          ${
            isExpanded
              ? `<div style="display:flex;flex-direction:column;gap:10px;">
                  ${cpEntries
                    .map(({ couple, deliverables }) =>
                      renderCouplePortalCard(client, couple, deliverables, latestVersionByProject, canCreate)
                    )
                    .join('')}
                  ${
                    legacyDeliverables.length
                      ? `<div class="review-couple-group-card">
                          <div style="font-size:12.5px;font-weight:700;color:#b5b5b5;margin-bottom:8px;">Client Deliverables</div>
                          <div class="review-deliverable-list">
                            ${legacyDeliverables.map((p) => renderDeliverableRow(p, latestVersionByProject.get(p.id))).join('')}
                          </div>
                        </div>`
                      : ''
                  }
                </div>`
              : ''
          }
        </div>
      `;
    })
    .join('');

  const readyHtml = visibleReadyCouples
    .map(({ client, couple }) => {
      const dateLabel = [couple.weddingMonth, couple.weddingYear].filter(Boolean).join(' ') || couple.wedding_date || '';
      return `
        <div class="card-surface review-ready-row" data-ready-couple-id="${escapeHtml(couple.id)}">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
            <strong style="font-size:14.5px;color:#f0f0f0;">${escapeHtml(couple.names)}</strong>
            <span style="font-size:12.5px;color:var(--ink-soft);">· ${escapeHtml(client.name)}</span>
            ${dateLabel ? `<span class="mini-tag">${escapeHtml(dateLabel)}</span>` : ''}
            <span class="mini-tag">Not Created Yet</span>
          </div>
          ${
            canCreate
              ? `<button type="button" class="btn-pill-dark btn-sm rcp-row-create-btn" data-client-id="${escapeHtml(client.id)}" data-couple-id="${escapeHtml(couple.id)}">Create Couple Review Portal</button>`
              : `<span style="font-size:12px;color:#767676;">Admin creates portal</span>`
          }
        </div>
      `;
    })
    .join('');

  const bodyHtml =
    projects.length === 0 && allReadyCouples.length === 0
      ? `
        <div class="card-surface" style="text-align:center;padding:40px 20px;">
          <div style="font-weight:700;font-size:15px;margin-bottom:6px;color:#f0f0f0;">No couple review portals yet</div>
          <div style="font-size:13px;color:var(--ink-soft);margin-bottom:16px;">
            Create a PIN-protected review portal from your shared Clients &amp; Couples list in <strong>Studio</strong>, or add them inline right inside the modal.
          </div>
          <div style="display:flex;justify-content:center;gap:8px;flex-wrap:wrap;">
            ${canCreate ? `<button type="button" class="btn-pill-dark btn-sm" id="rcp-empty-create-btn">Create Couple Review Portal</button>` : ''}
            <button type="button" class="btn-pill-outline btn-sm" id="rcp-empty-goto-studio">Manage Clients in Studio →</button>
          </div>
        </div>`
      : activeClientGroups.length === 0 && visibleReadyCouples.length === 0
        ? `<div class="card-surface" style="text-align:center;padding:34px;color:var(--ink-soft);">No review portals or couples match your current search or filters.</div>`
        : `
          ${
            activeClientGroups.length > 0
              ? `
              <div style="margin-bottom:${visibleReadyCouples.length > 0 ? '22px' : '0'};">
                <div class="review-shelf-title" style="margin-bottom:10px;">Active Portals (${activePortalCoupleCount})</div>
                ${activeHtml}
              </div>`
              : ''
          }
          ${
            visibleReadyCouples.length > 0
              ? `
              <div>
                <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
                  <div class="review-shelf-title">Ready to Create (${visibleReadyCouples.length})</div>
                  <div style="font-size:12px;color:var(--ink-muted);">Couples from Studio without a review portal yet</div>
                </div>
                <div style="display:flex;flex-direction:column;gap:8px;">
                  ${readyHtml}
                </div>
              </div>`
              : ''
          }
        `;

  return `
    <div>
      <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;gap:12px;">
        <div>
          <h2 class="section-title" style="font-size:18px;color:#f0f0f0;">Couple Review Portal</h2>
          <div style="font-size:12.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">
            ${activePortalCoupleCount} Active Portal${activePortalCoupleCount === 1 ? '' : 's'} · ${projects.length} Deliverable${projects.length === 1 ? '' : 's'}${allReadyCouples.length > 0 ? ` · ${allReadyCouples.length} Ready to Create` : ''}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn-pill-outline btn-sm" id="rcp-goto-studio-btn">Manage Clients in Studio →</button>
          ${canCreate ? `<button type="button" class="btn-pill-dark btn-sm" id="rcp-global-create-btn">Create Couple Review Portal</button>` : ''}
        </div>
      </div>

      ${
        projects.length > 0 || allReadyCouples.length > 0
          ? `
        <div class="card-surface review-filter-bar">
          <div class="search-pill-wrap review-filter-search">
            ${reviewIcons.search}
            <input
              class="search-pill-input"
              id="rev-search-input"
              type="text"
              placeholder="Search client, couple, or deliverable..."
              value="${escapeHtml(searchText)}"
            />
            ${searchText ? `<button type="button" class="search-clear-btn" id="rev-clear-search">✕</button>` : ''}
          </div>
          <div class="review-filter-controls">
            <select class="field-select review-toolbar-select" id="rev-client-filter" aria-label="Filter by client">
              <option value="">All Clients</option>
              ${clients.map((c) => `<option value="${escapeHtml(c.id)}" ${clientFilter === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
            </select>
            <select class="field-select review-toolbar-select" id="rev-status-filter" aria-label="Filter by status">
              <option value="">All Statuses</option>
              <option value="draft" ${statusFilter === 'draft' ? 'selected' : ''}>Draft</option>
              <option value="in_review" ${statusFilter === 'in_review' ? 'selected' : ''}>In Review</option>
              <option value="changes_requested" ${statusFilter === 'changes_requested' ? 'selected' : ''}>Changes Requested</option>
              <option value="approved" ${statusFilter === 'approved' ? 'selected' : ''}>Approved</option>
              <option value="archived" ${statusFilter === 'archived' ? 'selected' : ''}>Archived</option>
            </select>
            <select class="field-select review-toolbar-select" id="rev-year-filter" aria-label="Filter by year">
              <option value="">All Years</option>
              ${yearsList.map((yr) => `<option value="${escapeHtml(yr)}" ${yearFilter === yr ? 'selected' : ''}>${escapeHtml(yr)}</option>`).join('')}
            </select>
            <select class="field-select review-toolbar-select" id="rev-month-filter" aria-label="Filter by month">
              <option value="">All Months</option>
              ${MONTH_LABELS.map((lbl, idx) => `<option value="${idx + 1}" ${monthFilter === String(idx + 1) ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
            ${hasFilter ? `<button type="button" class="btn-pill-outline btn-sm" id="rev-clear-filters">Clear</button>` : ''}
          </div>
        </div>`
          : ''
      }

      ${bodyHtml}
    </div>
  `;
}

export function bindDashboardEvents({ profile, bundle, onOpenProject, onNavigateStudio, onReload }) {
  ['rcp-goto-studio-btn', 'rcp-empty-goto-studio'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', () => onNavigateStudio?.());
  });

  const openGlobal = () =>
    openCreateReviewPortalModal({
      profile,
      bundle,
      onCreated: async (proj) => {
        await onReload();
        if (proj?.id) onOpenProject(proj.id);
      },
      onDirectoryChanged: () => onReload()
    });

  document.getElementById('rcp-global-create-btn')?.addEventListener('click', openGlobal);
  document.getElementById('rcp-empty-create-btn')?.addEventListener('click', openGlobal);

  document.querySelectorAll('.rcp-row-create-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      openCreateReviewPortalModal({
        profile,
        bundle,
        defaultClientId: btn.dataset.clientId || '',
        defaultCoupleId: btn.dataset.coupleId || '',
        onCreated: async (proj) => {
          await onReload();
          if (proj?.id) onOpenProject(proj.id);
        },
        onDirectoryChanged: () => onReload()
      });
    });
  });

  document.querySelectorAll('[data-toggle-client-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.dataset.toggleClientId;
      if (!cid) return;
      if (collapsedClientIds.has(cid)) collapsedClientIds.delete(cid);
      else collapsedClientIds.add(cid);
      onReload({ localOnly: true });
    });
  });

  document.getElementById('rev-search-input')?.addEventListener('input', (e) => {
    searchText = e.target.value;
    onReload({ localOnly: true, focusId: 'rev-search-input', caret: searchText.length });
  });
  document.getElementById('rev-clear-search')?.addEventListener('click', () => {
    searchText = '';
    onReload({ localOnly: true });
  });
  document.getElementById('rev-client-filter')?.addEventListener('change', (e) => {
    clientFilter = e.target.value;
    onReload({ localOnly: true });
  });
  document.getElementById('rev-status-filter')?.addEventListener('change', (e) => {
    statusFilter = e.target.value;
    onReload({ localOnly: true });
  });
  document.getElementById('rev-year-filter')?.addEventListener('change', (e) => {
    yearFilter = e.target.value;
    onReload({ localOnly: true });
  });
  document.getElementById('rev-month-filter')?.addEventListener('change', (e) => {
    monthFilter = e.target.value;
    onReload({ localOnly: true });
  });
  document.getElementById('rev-clear-filters')?.addEventListener('click', () => {
    searchText = '';
    statusFilter = '';
    clientFilter = '';
    yearFilter = '';
    monthFilter = '';
    onReload({ localOnly: true });
  });

  document.querySelectorAll('[data-open-project]').forEach((btn) => {
    btn.addEventListener('click', () => onOpenProject(btn.dataset.openProject));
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

  document.querySelectorAll('[data-copy-pin]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const pin = btn.dataset.copyPin || '';
      try {
        await navigator.clipboard.writeText(pin);
        showToast(`PIN ${pin} copied.`, 'success');
      } catch {
        showToast(`PIN: ${pin}`);
      }
    });
  });
}
