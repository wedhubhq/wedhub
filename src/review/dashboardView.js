import { createReviewDeliverableChecked } from './api.js';
import { closeReviewModal, mountReviewModal, renderStatusBadge, reviewIcons, showToast } from './components.js';
import { emitStorageChanged, importVideoFromDriveDirect, uploadVideoDirectToR2 } from './r2Upload.js';
import {
  buildDeliverableSlug,
  escapeHtml,
  extractGalleryPrefix,
  formatBytes,
  formatDeliverableTitle,
  formatDraftVersionLabel,
  formatExpiryInfo,
  formatProviderLabel,
  formatShareRoleLabel,
  formatStatusLabel,
  generateFourDigitPin,
  getDeliverableTypesFromSettings,
  matchesExactQuery,
  parseStreamVideoUrl,
  slugify
} from './utils.js';

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

let searchText = '';
let statusFilter = '';
let clientFilter = '';
let yearFilter = '';
let monthFilter = '';
const collapsedClientIds = new Set();
const expandedCoupleIds = new Set();

export function focusCoupleInPortal({ clientId = '', coupleNames = '' } = {}) {
  clientFilter = clientId || '';
  searchText = coupleNames || '';
  statusFilter = '';
  yearFilter = '';
  monthFilter = '';
  if (clientId) collapsedClientIds.delete(clientId);
}

function renderInlineStatus(status = '') {
  const label = formatStatusLabel(status);
  const cls =
    status === 'approved'
      ? 'review-meta-status is-approved'
      : status === 'changes_requested'
        ? 'review-meta-status is-changes'
        : 'review-meta-status';
  return `<span class="${cls}">${escapeHtml(label)}</span>`;
}

function renderDeliverableRow(project, latestVer, { canDelete = false, isPro = false } = {}) {
  const shareUrl = `${window.location.origin}/${String(project.slug || '').replace(/^\/+|\/+$/g, '')}`;
  const shareRole = project.share_role === 'team_view' ? 'team_view' : 'client_view';
  const shareRoleLabel = formatShareRoleLabel(shareRole);
  const expiry = formatExpiryInfo(project.expires_at);
  const versionText = latestVer ? formatDraftVersionLabel(latestVer) : 'No cut yet';
  const hasVisiblePin = project.pin_mode === 'custom' && project.pin && project.pin !== '****';
  const pinHtml =
    project.pin_mode === 'none'
      ? `<span>Link only</span>`
      : project.pin_mode === 'couple_portal'
        ? `<span>Portal PIN</span>`
        : hasVisiblePin
          ? `<button type="button" class="review-inline-pin" data-copy-pin="${escapeHtml(project.pin)}" title="Copy PIN">PIN ${escapeHtml(project.pin)}</button>`
          : `<span>PIN Protected</span>`;

  const metaParts = [
    escapeHtml(versionText),
    renderInlineStatus(project.status),
    escapeHtml(shareRoleLabel),
    pinHtml
  ];
  if (!isPro && expiry.label) {
    metaParts.push(
      expiry.isExpired
        ? `<span class="review-meta-expired">${escapeHtml(expiry.label)}</span>`
        : escapeHtml(expiry.label)
    );
  }

  return `
    <div class="review-flat-row" data-project-id="${escapeHtml(project.id)}">
      <div class="review-flat-row-main">
        <div class="review-flat-row-title">${escapeHtml(formatDeliverableTitle(project.title))}</div>
        <div class="review-flat-row-meta">${metaParts.join('<span class="review-meta-dot" aria-hidden="true">·</span>')}</div>
      </div>
      <div class="review-flat-row-actions">
        <button type="button" class="review-btn-subtle" data-copy-share="${escapeHtml(shareUrl)}">${reviewIcons.copy} <span>Copy Link</span></button>
        <button type="button" class="review-btn-gold-outline" data-open-project="${escapeHtml(project.id)}">Open Cut</button>
        ${canDelete ? `<button type="button" class="review-studio-link is-danger" data-delete-project="${escapeHtml(project.id)}">Delete</button>` : ''}
      </div>
    </div>
  `;
}

export function openDeleteDeliverableModal({ project, onConfirm }) {
  const safeTitle = escapeHtml(formatDeliverableTitle(project?.title || 'this deliverable'));
  mountReviewModal(`
    <h2 style="margin:0 0 8px;font-size:19px;font-weight:700;color:var(--ink,#f0f0f0);">Delete &ldquo;${safeTitle}&rdquo;?</h2>
    <p style="margin:0 0 18px;font-size:13px;line-height:1.55;color:#a0a0a6;">
      This will permanently delete this deliverable, all uploaded versions/drafts, timecoded notes, and voice notes. Any shared review link for this film will stop working immediately. This action cannot be undone.
    </p>
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      <button type="button" class="review-btn" id="rcp-del-cancel">Cancel</button>
      <button type="button" class="review-btn review-btn--danger-solid" id="rcp-del-confirm">Delete Deliverable</button>
    </div>
  `);
  document.getElementById('rcp-del-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rcp-del-confirm')?.addEventListener('click', () => {
    closeReviewModal();
    onConfirm?.();
  });
}

function renderCouplePortalCard(client, couple, deliverables, latestVersionByProject, canCreate, canDelete = canCreate, { forceExpand = false, isPro = false } = {}) {
  const dateLabel = [couple.weddingMonth, couple.weddingYear].filter(Boolean).join(' ') || couple.wedding_date || '';
  const detectedPrefix = deliverables.map((p) => extractGalleryPrefix(p.slug)).find(Boolean) || '';
  const masterSlug = detectedPrefix || `${slugify(client.name) || 'client'}/${slugify(couple.names) || 'couple'}`;
  const masterUrl = `${window.location.origin}/${masterSlug}`;
  const isExpanded = forceExpand || expandedCoupleIds.has(couple.id);

  const subMeta = [];
  if (dateLabel) subMeta.push(escapeHtml(dateLabel));
  subMeta.push(`${deliverables.length} deliverable${deliverables.length === 1 ? '' : 's'}`);

  return `
    <div class="review-flat-couple-group ${isExpanded ? 'is-expanded' : ''}" data-couple-portal-card="${escapeHtml(couple.id)}">
      <div class="review-flat-couple-head">
        <button type="button" class="review-couple-accordion-btn" data-toggle-couple-id="${escapeHtml(couple.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}">
          <span class="review-couple-chevron" aria-hidden="true">${isExpanded ? '▾' : '▸'}</span>
          <span class="review-flat-couple-name">${escapeHtml(couple.names)}</span>
          <span class="review-flat-couple-meta">· ${subMeta.join(' · ')}</span>
        </button>
        ${
          isExpanded
            ? `<div class="review-couple-header-actions">
                <button type="button" class="review-btn-subtle" data-copy-share="${escapeHtml(masterUrl)}" title="Copy Master Couple Gallery link">${reviewIcons.copy} <span>Copy Master Link</span></button>
                ${
                  canCreate
                    ? `<button type="button" class="review-btn-subtle rcp-row-create-btn" data-client-id="${escapeHtml(client.id)}" data-couple-id="${escapeHtml(couple.id)}">+ New Deliverable</button>`
                    : ''
                }
              </div>`
            : ''
        }
      </div>
      ${
        isExpanded
          ? `<div class="review-flat-list review-couple-accordion-body">
              ${deliverables.map((p) => renderDeliverableRow(p, latestVersionByProject.get(p.id), { canDelete, isPro })).join('')}
            </div>`
          : ''
      }
    </div>
  `;
}

/**
 * Context-aware Couple Review Portal creation modal:
 *   - Row Mode (defaultClientId & defaultCoupleId supplied): locked, read-only Client · Couple header.
 *   - Global Mode (opened from top-right button): Client -> Couple dropdowns sourced from Studio.
 *   - Always auto-generates slug (<client>/<couple>/<year>/<deliverable>), defaults share_role to team_view,
 *     and reuses/auto-assigns a single shared 4-digit Couple PIN.
 */
export function openNewDeliverableModal(args) {
  return openCreateReviewPortalModal(args);
}

export function openCreateReviewPortalModal({
  profile,
  bundle,
  settings = null,
  defaultClientId = '',
  defaultCoupleId = '',
  onCreated
}) {
  const clients = [...(bundle.clients || [])];
  const couples = [...(bundle.couples || [])];
  const couplePortals = bundle.couplePortals || [];
  const reviewCouplePortals = bundle.reviewCouplePortals || [];
  const existingProjects = bundle.projects || [];
  const existingSlugs = existingProjects.map((p) => p.slug).filter(Boolean);
  const deliverableTypes = getDeliverableTypesFromSettings(settings);
  const defaultPreset = deliverableTypes.find((t) => t.toLowerCase() !== 'custom') || 'Custom';

  const matchedClient = defaultClientId ? clients.find((c) => c.id === defaultClientId) || null : null;
  const matchedCouple = defaultCoupleId ? couples.find((cp) => cp.id === defaultCoupleId) || null : null;
  const isRowMode = Boolean(matchedClient && matchedCouple);

  let selectedClientId = matchedClient?.id || clients[0]?.id || '';
  let selectedCoupleId =
    matchedCouple?.id ||
    couples.find((cp) => cp.client_id === selectedClientId)?.id ||
    '';

  let deliverablePreset = defaultPreset;
  const isCustomType = (preset) => String(preset || '').toLowerCase() === 'custom';
  const buildPresetTitle = (cp, preset) => {
    const label = isCustomType(preset) ? '' : preset;
    if (!label) return '';
    return cp?.names ? `${cp.names} - ${label}` : label;
  };
  let customTitleDraft = '';
  let firstCutMode = 'upload'; // upload | link
  let firstCutFile = null;
  let firstCutDriveImportUrl = '';
  let importingDrive = false;
  let firstCutUrlDraft = '';
  let descDraft = '';
  let errorMsg = '';
  let submitting = false;
  let uploadingFile = false;
  let uploadController = null;
  let uploadPct = 0;
  let uploadDoneBytes = 0;
  let uploadTotalBytes = 0;
  let uploadStatusText = '';

  const updateCreateUploadUi = () => {
    const fill = document.getElementById('rcp-prog-fill');
    const pctEl = document.getElementById('rcp-prog-pct');
    const mbEl = document.getElementById('rcp-prog-mb');
    const lblEl = document.getElementById('rcp-prog-label');
    if (fill) fill.style.width = `${Math.max(0, Math.min(100, uploadPct))}%`;
    if (pctEl) pctEl.textContent = `${Math.round(uploadPct)}%`;
    if (mbEl) {
      mbEl.textContent = uploadTotalBytes > 0 ? `${formatBytes(uploadDoneBytes)} / ${formatBytes(uploadTotalBytes)}` : importingDrive ? 'Fetching file metadata...' : `${formatBytes(uploadDoneBytes)} / ${formatBytes(uploadTotalBytes)}`;
    }
    if (lblEl && uploadStatusText) lblEl.textContent = uploadStatusText;
  };

  // Cache auto-generated PINs per couple inside this modal session so changing Deliverable Type keeps it stable
  const generatedPinByCouple = new Map();
  const resolveCouplePin = (coupleId) => {
    if (!coupleId) return null;
    const revPortal = reviewCouplePortals.find((p) => p.couple_id === coupleId);
    if (revPortal) {
      const visible = revPortal.pin && revPortal.pin !== '****' && /^\d{4}$/.test(revPortal.pin) ? revPortal.pin : '';
      return {
        pin_mode: 'custom',
        couple_portal_id: null,
        pin: visible,
        pinCode: visible,
        pinHint: visible ? 'Shared for this couple' : 'Shared Couple Portal PIN'
      };
    }
    const portal = couplePortals.find((p) => p.couple_id === coupleId);
    if (portal) {
      const visible = portal.pin && portal.pin !== '****' ? portal.pin : '';
      return {
        pin_mode: 'couple_portal',
        couple_portal_id: portal.id,
        pin: '',
        pinCode: visible,
        pinHint: visible ? 'Shared for this couple' : 'Shared from Couple Portal'
      };
    }
    const prevProject = existingProjects.find(
      (p) =>
        p.couple_id === coupleId &&
        ((p.pin_mode === 'couple_portal' && p.couple_portal_id) || (p.pin_mode === 'custom' && p.pin))
    );
    if (prevProject) {
      if (prevProject.pin_mode === 'couple_portal' && prevProject.couple_portal_id) {
        return {
          pin_mode: 'couple_portal',
          couple_portal_id: prevProject.couple_portal_id,
          pin: '',
          pinCode: '',
          pinHint: 'Shared from Couple Portal'
        };
      }
      const visible = prevProject.pin && prevProject.pin !== '****' && /^\d{4,6}$/.test(prevProject.pin) ? prevProject.pin : '';
      if (visible) {
        return {
          pin_mode: 'custom',
          couple_portal_id: null,
          pin: visible,
          pinCode: visible,
          pinHint: 'Shared for this couple'
        };
      }
    }
    if (!generatedPinByCouple.has(coupleId)) {
      generatedPinByCouple.set(coupleId, generateFourDigitPin());
    }
    const genPin = generatedPinByCouple.get(coupleId);
    return {
      pin_mode: 'custom',
      couple_portal_id: null,
      pin: genPin,
      pinCode: genPin,
      pinHint: 'Shared for this couple'
    };
  };

  const renderModal = () => {
    const activeClient = clients.find((c) => c.id === selectedClientId) || null;
    const clientCouples = couples.filter((cp) => cp.client_id === selectedClientId);
    const activeCouple = clientCouples.find((cp) => cp.id === selectedCoupleId) || null;
    const customMode = isCustomType(deliverablePreset);
    const computedTitle = customMode ? customTitleDraft : buildPresetTitle(activeCouple, deliverablePreset);
    const pinInfo = resolveCouplePin(selectedCoupleId);

    const savedDateLabel = activeCouple
      ? [activeCouple.weddingMonth, activeCouple.weddingYear].filter(Boolean).join(' ') || activeCouple.wedding_date || ''
      : '';

    const identityHtml =
      isRowMode && activeClient && activeCouple
        ? `
        <div id="rcp-locked-summary" class="review-modal-summary-bar">
          <div class="review-modal-summary-title">
            ${escapeHtml(activeClient.name)} <span class="review-studio-meta">·</span> ${escapeHtml(activeCouple.names)}
          </div>
          ${savedDateLabel ? `<span class="mini-tag">${escapeHtml(savedDateLabel)}</span>` : ''}
        </div>`
        : !clients.length
          ? `
        <div class="review-modal-empty-note">
          No clients found in Studio yet. Add a Client &amp; Couple in <strong>Studio</strong> first.
        </div>`
          : `
        <div class="review-modal-row">
          <label class="review-modal-label" for="rcp-client-select">Client</label>
          <div class="review-modal-control">
            <select class="field-select review-modal-select-fit" id="rcp-client-select" required>
              <option value="">Select client...</option>
              ${clients.map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === selectedClientId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="review-modal-row">
          <label class="review-modal-label" for="rcp-couple-select">Couple</label>
          <div class="review-modal-control">
            <select class="field-select review-modal-select-fit" id="rcp-couple-select" ${selectedClientId ? '' : 'disabled'} required>
              <option value="">${selectedClientId ? (clientCouples.length ? 'Select couple...' : 'No couples yet - add one in Studio') : 'Select a client first'}</option>
              ${clientCouples.map((cp) => `<option value="${escapeHtml(cp.id)}" ${cp.id === selectedCoupleId ? 'selected' : ''}>${escapeHtml(cp.names)}</option>`).join('')}
            </select>
          </div>
        </div>`;

    mountReviewModal(
      `
      <h2 class="review-modal-title">New Deliverable</h2>
      <p class="review-modal-sub">${
        isRowMode
          ? 'Add a deliverable for this couple.'
          : 'Pick a Client &amp; Couple from Studio to add a deliverable.'
      }</p>
      ${errorMsg ? `<div style="padding:9px 11px;border-radius:8px;background:rgba(239,68,68,0.16);border:1px solid rgba(248,113,113,0.35);color:#fecaca;font-size:12.5px;margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}
      <form id="rcp-form">
        <div class="review-modal-rows">
          ${identityHtml}
          <div class="review-modal-row">
            <label class="review-modal-label" for="rcp-preset">Type</label>
            <div class="review-modal-control">
              <select class="field-select review-modal-select-fit" id="rcp-preset">
                ${deliverableTypes.map((p) => `<option value="${escapeHtml(p)}" ${deliverablePreset === p ? 'selected' : ''}>${escapeHtml(p)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="review-modal-row">
            <label class="review-modal-label" for="rcp-title">Title</label>
            <div class="review-modal-control">
              <input
                class="field-input review-modal-input-inline ${customMode ? '' : 'review-input-locked'}"
                id="rcp-title"
                value="${escapeHtml(computedTitle)}"
                placeholder="${customMode ? 'Enter custom deliverable title' : 'Auto-filled from Couple & Type'}"
                maxlength="180"
                ${customMode ? 'required' : 'readonly tabindex="-1"'}
              />
            </div>
          </div>
          ${
            pinInfo
              ? `<div class="review-modal-row">
                  <span class="review-modal-label">PIN</span>
                  <div class="review-modal-control">
                    <div class="review-modal-pin-inline" id="rcp-pin-note">
                      ${pinInfo.pinCode ? `<span class="review-modal-pin-code">${escapeHtml(pinInfo.pinCode)}</span>` : ''}
                      <span class="review-modal-pin-hint">${escapeHtml(pinInfo.pinHint)}</span>
                    </div>
                  </div>
                </div>`
              : ''
          }
        </div>

        <div class="review-modal-divider"></div>

        <div class="review-modal-section">
          <div class="review-modal-section-head">
            <span class="review-modal-section-label">First cut</span>
            <div class="review-mode-tabs review-mode-tabs--compact" role="tablist">
              <button type="button" class="review-mode-tab ${firstCutMode === 'upload' ? 'is-active' : ''}" id="rcp-tab-upload" role="tab" aria-selected="${firstCutMode === 'upload' ? 'true' : 'false'}" ${submitting ? 'disabled' : ''}>Upload Video</button>
              <button type="button" class="review-mode-tab ${firstCutMode === 'link' ? 'is-active' : ''}" id="rcp-tab-link" role="tab" aria-selected="${firstCutMode === 'link' ? 'true' : 'false'}" ${submitting ? 'disabled' : ''}>External Link</button>
            </div>
          </div>
          ${
            firstCutMode === 'upload'
              ? `
            <div class="review-dropzone review-dropzone--compact" id="rcp-dropzone" role="button" tabindex="0">
              <input type="file" id="rcp-file-input" accept="video/mp4,video/quicktime,video/webm,video/x-m4v,.mp4,.mov,.webm,.m4v" hidden />
              ${
                firstCutFile
                  ? `<strong>${escapeHtml(firstCutFile.name)}</strong><span>${escapeHtml(formatBytes(firstCutFile.size))} · Click to change (uploads as Draft-01v1)</span>`
                  : `<strong>Drop video or click to browse</strong><span>Optional · MP4, MOV, WebM, or M4V</span>`
              }
            </div>
            <div class="review-modal-row review-drive-import-row">
              <label class="review-modal-label" for="rcp-drive-import-url">Or import</label>
              <div class="review-drive-import-controls">
                <input class="field-input review-modal-input-inline" id="rcp-drive-import-url" value="${escapeHtml(firstCutDriveImportUrl)}" placeholder="Paste public Google Drive link..." ${submitting || importingDrive ? 'disabled' : ''} />
                <button type="button" class="review-btn review-btn--sm review-drive-import-btn" id="rcp-drive-import-btn" ${submitting || importingDrive || !firstCutDriveImportUrl.trim() ? 'disabled' : ''}>${importingDrive ? 'Importing...' : 'Import'}</button>
              </div>
            </div>
            ${
              uploadingFile || importingDrive
                ? `
              <div class="review-upload-progress">
                <div class="review-upload-progress-head">
                  <span id="rcp-prog-label">${escapeHtml(uploadStatusText || (importingDrive ? 'Importing from Google Drive...' : 'Uploading...'))}</span>
                  <span id="rcp-prog-pct">${Math.round(uploadPct)}%</span>
                </div>
                <div class="review-upload-bar-track"><div class="review-upload-bar-fill" id="rcp-prog-fill" style="width:${Math.round(uploadPct)}%;"></div></div>
                <div style="font-size:11.5px;color:#8e8e94;margin-top:6px;font-variant-numeric:tabular-nums;" id="rcp-prog-mb">${escapeHtml(uploadTotalBytes > 0 ? `${formatBytes(uploadDoneBytes)} / ${formatBytes(uploadTotalBytes)}` : importingDrive ? 'Fetching file metadata...' : `${formatBytes(uploadDoneBytes)} / ${formatBytes(uploadTotalBytes)}`)}</div>
              </div>`
                : ''
            }`
              : `
            <input
              class="field-input review-modal-input-inline"
              id="rcp-first-url"
              value="${escapeHtml(firstCutUrlDraft)}"
              placeholder="https://www.dropbox.com/scl/fi/... or Vimeo / YouTube URL"
              ${submitting ? 'disabled' : ''}
            />
            <div id="rcp-first-url-preview" style="font-size:11.5px;color:#767676;margin-top:5px;">
              Optional: add v1 right now so the deliverable opens ready to review.
            </div>`
          }
        </div>

        <div class="review-modal-section" style="margin-top:12px;">
          <div class="review-modal-section-head" style="margin-bottom:6px;">
            <label class="review-modal-section-label" for="rcp-desc">Notes</label>
          </div>
          <textarea class="review-textarea review-textarea--compact" id="rcp-desc" placeholder="Cut context or music notes (optional)..." ${submitting ? 'disabled' : ''}>${escapeHtml(descDraft)}</textarea>
        </div>

        <div class="review-modal-footer">
          ${
            uploadingFile || importingDrive
              ? `<button type="button" class="review-btn" id="rcp-cancel-upload">${importingDrive ? 'Cancel Import' : 'Cancel Upload'}</button>`
              : `<button type="button" class="review-btn" id="rcp-cancel" ${submitting ? 'disabled' : ''}>Cancel</button>
                 <button type="submit" class="review-btn review-btn--primary" id="rcp-submit" ${submitting || !activeClient || !activeCouple ? 'disabled' : ''}>
                   ${submitting ? 'Creating...' : 'Create Deliverable'}
                 </button>`
          }
        </div>
      </form>
      `,
      { wide: false }
    );

    const syncDrafts = () => {
      const t = document.getElementById('rcp-title');
      const u = document.getElementById('rcp-first-url');
      const d = document.getElementById('rcp-desc');
      if (t && isCustomType(deliverablePreset)) customTitleDraft = t.value;
      if (u) firstCutUrlDraft = u.value;
      if (d) descDraft = d.value;
    };

    const updateFirstUrlPreview = (val) => {
      const preview = document.getElementById('rcp-first-url-preview');
      if (!preview) return;
      const trimmed = String(val || '').trim();
      if (!trimmed) {
        preview.style.color = '#767676';
        preview.textContent = 'Optional: add v1 right now so the deliverable opens ready to review.';
        return;
      }
      const p = parseStreamVideoUrl(trimmed);
      if (p.ok) {
        preview.style.color = '#34d399';
        preview.textContent = `Detected: ${formatProviderLabel(p.provider)} (${p.supportsTimeSync ? 'auto timestamps' : 'manual timestamps'})`;
      } else {
        preview.style.color = '#fbbf24';
        preview.textContent = p.error;
      }
    };
    if (firstCutUrlDraft) updateFirstUrlPreview(firstCutUrlDraft);

    document.getElementById('rcp-cancel')?.addEventListener('click', closeReviewModal);
    document.getElementById('rcp-cancel-upload')?.addEventListener('click', async () => {
      const wasDrive = importingDrive;
      await uploadController?.cancel();
      uploadController = null;
      uploadingFile = false;
      importingDrive = false;
      submitting = false;
      errorMsg = wasDrive
        ? 'Google Drive import cancelled. The empty portal was created.'
        : 'Upload cancelled - storage quota released. The empty portal was created.';
      renderModal();
    });
    document.getElementById('rcp-tab-upload')?.addEventListener('click', () => {
      if (submitting || firstCutMode === 'upload') return;
      syncDrafts();
      firstCutMode = 'upload';
      errorMsg = '';
      renderModal();
    });
    document.getElementById('rcp-tab-link')?.addEventListener('click', () => {
      if (submitting || firstCutMode === 'link') return;
      syncDrafts();
      firstCutMode = 'link';
      errorMsg = '';
      renderModal();
    });
    const rcpDrop = document.getElementById('rcp-dropzone');
    const rcpFile = document.getElementById('rcp-file-input');
    const rcpDriveInput = document.getElementById('rcp-drive-import-url');
    const rcpDriveBtn = document.getElementById('rcp-drive-import-btn');
    rcpDriveInput?.addEventListener('input', (e) => {
      firstCutDriveImportUrl = e.target.value;
      if (firstCutDriveImportUrl.trim() && firstCutFile) {
        firstCutFile = null;
        renderModal();
        document.getElementById('rcp-drive-import-url')?.focus();
        return;
      }
      if (rcpDriveBtn) rcpDriveBtn.disabled = submitting || importingDrive || !firstCutDriveImportUrl.trim();
    });
    rcpDriveBtn?.addEventListener('click', () => {
      if (submitting || importingDrive || !firstCutDriveImportUrl.trim()) return;
      document.getElementById('rcp-form')?.requestSubmit?.();
    });
    rcpDrop?.addEventListener('click', () => {
      if (!submitting && !importingDrive) rcpFile?.click();
    });
    rcpDrop?.addEventListener('dragover', (e) => {
      e.preventDefault();
      rcpDrop.classList.add('is-dragover');
    });
    rcpDrop?.addEventListener('dragleave', () => rcpDrop.classList.remove('is-dragover'));
    rcpDrop?.addEventListener('drop', (e) => {
      e.preventDefault();
      rcpDrop.classList.remove('is-dragover');
      if (submitting || importingDrive) return;
      const f = e.dataTransfer?.files?.[0];
      if (f) {
        firstCutFile = f;
        firstCutDriveImportUrl = '';
        errorMsg = '';
        renderModal();
      }
    });
    rcpFile?.addEventListener('change', (e) => {
      const f = e.target?.files?.[0];
      if (f) {
        firstCutFile = f;
        firstCutDriveImportUrl = '';
        errorMsg = '';
        renderModal();
      }
    });

    document.getElementById('rcp-title')?.addEventListener('input', (e) => {
      if (isCustomType(deliverablePreset)) customTitleDraft = e.target.value;
    });
    document.getElementById('rcp-first-url')?.addEventListener('input', (e) => {
      firstCutUrlDraft = e.target.value;
      updateFirstUrlPreview(firstCutUrlDraft);
    });
    document.getElementById('rcp-desc')?.addEventListener('input', (e) => {
      descDraft = e.target.value;
    });
    document.getElementById('rcp-preset')?.addEventListener('change', (e) => {
      syncDrafts();
      deliverablePreset = e.target.value;
      renderModal();
      if (isCustomType(deliverablePreset)) document.getElementById('rcp-title')?.focus();
    });

    document.getElementById('rcp-client-select')?.addEventListener('change', (e) => {
      syncDrafts();
      selectedClientId = e.target.value;
      const nextCouple = couples.find((cp) => cp.client_id === selectedClientId) || null;
      selectedCoupleId = nextCouple?.id || '';
      errorMsg = '';
      renderModal();
    });

    document.getElementById('rcp-couple-select')?.addEventListener('change', (e) => {
      syncDrafts();
      selectedCoupleId = e.target.value;
      errorMsg = '';
      renderModal();
    });

    document.getElementById('rcp-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncDrafts();
      const cli = clients.find((c) => c.id === selectedClientId) || null;
      const cp = couples.find((item) => item.id === selectedCoupleId) || null;
      if (!cli || !cp) {
        errorMsg = 'Select a Client and Couple from Studio first.';
        renderModal();
        return;
      }

      const customModeSubmit = isCustomType(deliverablePreset);
      const title = customModeSubmit ? customTitleDraft.trim() : buildPresetTitle(cp, deliverablePreset).trim();
      if (!title) {
        errorMsg = 'Deliverable title is required.';
        renderModal();
        return;
      }

      const trimmedFirstUrl = firstCutMode === 'link' ? firstCutUrlDraft.trim() : '';
      let parsedFirstCut = null;
      if (trimmedFirstUrl) {
        parsedFirstCut = parseStreamVideoUrl(trimmedFirstUrl);
        if (!parsedFirstCut.ok) {
          errorMsg = parsedFirstCut.error;
          renderModal();
          return;
        }
      }

      const fileToUpload = firstCutMode === 'upload' ? firstCutFile : null;
      const driveImportToRun = firstCutMode === 'upload' && !fileToUpload ? firstCutDriveImportUrl.trim() : '';
      if (driveImportToRun) {
        const parsedDrive = parseStreamVideoUrl(driveImportToRun);
        if (!parsedDrive.ok || parsedDrive.provider !== 'google_drive') {
          errorMsg = 'Paste a valid public Google Drive file link.';
          renderModal();
          return;
        }
      }

      const resolvedPin = resolveCouplePin(cp.id);
      if (!resolvedPin) {
        errorMsg = 'Could not assign a Couple PIN. Please try again.';
        renderModal();
        return;
      }

      const slug = buildDeliverableSlug({
        clientName: cli.name,
        coupleNames: cp.names,
        year: cp.weddingYear || cp.wedding_date || '',
        deliverableType: customModeSubmit ? 'Custom' : deliverablePreset,
        customTitle: title,
        existingSlugs
      });

      submitting = true;
      errorMsg = '';
      renderModal();
      const res = await createReviewDeliverableChecked({
        client_id: cli.id,
        couple_id: cp.id,
        title,
        slug,
        description: descDraft.trim(),
        pin_mode: resolvedPin.pin_mode,
        couple_portal_id: resolvedPin.couple_portal_id,
        pin: resolvedPin.pin,
        ...(parsedFirstCut?.ok
          ? {
              firstCut: {
                source_provider: parsedFirstCut.provider,
                source_url: parsedFirstCut.canonicalUrl,
                video_label: customModeSubmit ? title : deliverablePreset
              }
            }
          : {})
      });
      if (!res?.ok || res.error) {
        submitting = false;
        errorMsg = res?.error || 'Could not create deliverable.';
        renderModal();
        return;
      }

      if (driveImportToRun && res.project?.id) {
        importingDrive = true;
        uploadPct = 0;
        uploadDoneBytes = 0;
        uploadTotalBytes = 0;
        uploadStatusText = 'Preparing Drive import...';
        renderModal();
        const impRes = await importVideoFromDriveDirect({
          projectId: res.project.id,
          driveUrl: driveImportToRun,
          draftNumber: 1,
          versionNumber: 1,
          versionLabel: 'Draft-01v1',
          videoLabel: customModeSubmit ? title : deliverablePreset,
          notes: '',
          onController: (ctrl) => {
            uploadController = ctrl;
          },
          onProgress: (p) => {
            uploadPct = p.pct;
            uploadDoneBytes = p.uploadedBytes;
            uploadTotalBytes = p.totalBytes;
            uploadStatusText = p.statusText;
            updateCreateUploadUi();
          }
        });
        uploadController = null;
        importingDrive = false;
        submitting = false;
        if (impRes?.quota) emitStorageChanged(impRes.quota);
        if (impRes?.aborted) {
          onCreated?.(res.project);
          return;
        }
        if (!impRes?.ok || !impRes.version) {
          closeReviewModal();
          showToast(`Created "${title}", but Google Drive import failed: ${impRes?.error || 'Unknown error'}`, 'error');
          onCreated?.(res.project);
          return;
        }
        closeReviewModal();
        showToast(`Created "${title}" and imported Draft-01v1 from Google Drive.`, 'success');
        onCreated?.(res.project);
        return;
      }

      if (fileToUpload && res.project?.id) {
        uploadingFile = true;
        uploadPct = 0;
        uploadDoneBytes = 0;
        uploadTotalBytes = fileToUpload.size;
        uploadStatusText = 'Reserving storage...';
        renderModal();

        const upRes = await uploadVideoDirectToR2({
          projectId: res.project.id,
          file: fileToUpload,
          draftNumber: 1,
          versionNumber: 1,
          versionLabel: 'Draft-01v1',
          videoLabel: customModeSubmit ? title : deliverablePreset,
          notes: '',
          onController: (ctrl) => {
            uploadController = ctrl;
          },
          onProgress: (p) => {
            uploadPct = p.pct;
            uploadDoneBytes = p.uploadedBytes;
            uploadTotalBytes = p.totalBytes;
            uploadStatusText = p.statusText;
            updateCreateUploadUi();
          }
        });
        uploadController = null;
        uploadingFile = false;
        submitting = false;

        if (upRes?.aborted) {
          onCreated?.(res.project);
          return;
        }
        if (!upRes?.ok) {
          closeReviewModal();
          showToast(`Created "${title}", but upload failed: ${upRes?.error || 'Unknown error'}`, 'error');
          onCreated?.(res.project);
          return;
        }
        closeReviewModal();
        showToast(`Created "${title}" with Draft-01v1 uploaded.`, 'success');
        onCreated?.(res.project);
        return;
      }

      const firstVersionError = res.firstVersionError || '';

      submitting = false;
      closeReviewModal();
      if (firstVersionError) {
        showToast(`Created "${title}", but v1 link failed: ${firstVersionError}`, 'error');
      } else {
        showToast(
          parsedFirstCut?.ok ? `Created "${title}" with v1 ready to review.` : `Created "${title}".`,
          'success'
        );
      }
      onCreated?.(res.project);
    });
  };

  renderModal();
}

export function renderDashboardView({ profile, bundle, capabilities = null, isPro = false }) {
  const { projects = [], clients = [], couples = [], latestVersionByProject = new Map() } = bundle;
  const perms = capabilities?.permissions || null;
  const canCreate = perms ? Boolean(perms.can_manage_clients_deliverables) : profile?.role !== 'studio_editor';
  const canDelete = perms ? Boolean(perms.can_delete_content) : profile?.role !== 'studio_editor';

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
        <section class="review-flat-client-section" data-client-card="${escapeHtml(client.id)}">
          <div class="review-flat-client-head">
            <button type="button" class="review-flat-client-toggle" data-toggle-client-id="${escapeHtml(client.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}">
              <span class="review-flat-client-name">${escapeHtml(client.name)}</span>
              <span class="review-flat-client-count">${totalDels} deliverable${totalDels === 1 ? '' : 's'}</span>
            </button>
          </div>
          ${
            isExpanded
              ? `<div class="review-flat-client-body">
                  ${cpEntries
                    .map(({ couple, deliverables }) =>
                      renderCouplePortalCard(client, couple, deliverables, latestVersionByProject, canCreate, canDelete, {
                        forceExpand: hasFilter,
                        isPro
                      })
                    )
                    .join('')}
                  ${
                    legacyDeliverables.length
                      ? `<div class="review-flat-couple-group">
                          <div class="review-flat-couple-head">
                            <span class="review-flat-couple-name" style="color:#b5b5b5;font-size:13px;">Client Deliverables</span>
                          </div>
                          <div class="review-flat-list">
                            ${legacyDeliverables.map((p) => renderDeliverableRow(p, latestVersionByProject.get(p.id), { canDelete, isPro })).join('')}
                          </div>
                        </div>`
                      : ''
                  }
                </div>`
              : ''
          }
        </section>
      `;
    })
    .join('');

  const readyHtml = visibleReadyCouples
    .map(({ client, couple }) => {
      const dateLabel = [couple.weddingMonth, couple.weddingYear].filter(Boolean).join(' ') || couple.wedding_date || '';
      const meta = [client.name, dateLabel, 'Not created yet'].filter(Boolean).map(escapeHtml).join('<span class="review-meta-dot" aria-hidden="true">·</span>');
      return `
        <div class="review-flat-row" data-ready-couple-id="${escapeHtml(couple.id)}">
          <div class="review-flat-row-main">
            <div class="review-flat-row-title">${escapeHtml(couple.names)}</div>
            <div class="review-flat-row-meta">${meta}</div>
          </div>
          ${
            canCreate
              ? `<button type="button" class="review-btn-subtle rcp-row-create-btn" data-client-id="${escapeHtml(client.id)}" data-couple-id="${escapeHtml(couple.id)}">Create Portal</button>`
              : `<span style="font-size:12px;color:#767676;">Admin creates portal</span>`
          }
        </div>
      `;
    })
    .join('');

  const bodyHtml =
    projects.length === 0 && allReadyCouples.length === 0
      ? `
        <div class="review-flat-empty">
          <div style="font-weight:700;font-size:15px;margin-bottom:6px;color:var(--ink,#f0f0f0);">No review portals yet</div>
          <div style="font-size:13px;color:#9a9a9a;margin-bottom:16px;">
            Create a PIN-protected review portal from your shared Clients &amp; Couples list in <strong>Studio</strong>.
          </div>
          <div style="display:flex;justify-content:center;gap:8px;flex-wrap:wrap;">
            ${canCreate ? `<button type="button" class="review-cta-primary" id="rcp-empty-create-btn">Create Review Portal</button>` : ''}
            <button type="button" class="review-btn-subtle" id="rcp-empty-goto-studio">Manage Clients in Studio →</button>
          </div>
        </div>`
      : activeClientGroups.length === 0 && visibleReadyCouples.length === 0
        ? `<div class="review-flat-empty">No review portals or couples match your current search or filters.</div>`
        : `
          ${
            activeClientGroups.length > 0
              ? `
              <div style="margin-bottom:${visibleReadyCouples.length > 0 ? '28px' : '0'};">
                <div class="review-section-kicker">Active Portals (${activePortalCoupleCount})</div>
                ${activeHtml}
              </div>`
              : ''
          }
          ${
            visibleReadyCouples.length > 0
              ? `
              <div>
                <div class="review-section-kicker">Ready to Create (${visibleReadyCouples.length})</div>
                <div class="review-flat-list">
                  ${readyHtml}
                </div>
              </div>`
              : ''
          }
        `;

  return `
    <div>
      <div class="section-header" style="margin-bottom:18px;flex-wrap:wrap;gap:12px;">
        <div>
          <h2 class="section-title" style="font-size:20px;color:var(--ink,#f0f0f0);">Review Portal</h2>
          <div style="font-size:12.5px;color:#9a9a9a;margin-top:2px;font-variant-numeric:tabular-nums;">
            ${activePortalCoupleCount} active portal${activePortalCoupleCount === 1 ? '' : 's'} · ${projects.length} deliverable${projects.length === 1 ? '' : 's'}${allReadyCouples.length > 0 ? ` · ${allReadyCouples.length} ready to create` : ''}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="review-btn-subtle" id="rcp-goto-studio-btn">Manage Clients in Studio →</button>
          ${canCreate ? `<button type="button" class="review-cta-primary" id="rcp-global-create-btn">Create Review Portal</button>` : ''}
        </div>
      </div>

      ${
        projects.length > 0 || allReadyCouples.length > 0
          ? `
        <div class="review-flat-filter-bar">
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
            ${hasFilter ? `<button type="button" class="review-btn-subtle" id="rev-clear-filters">Clear</button>` : ''}
          </div>
        </div>`
          : ''
      }

      ${bodyHtml}
    </div>
  `;
}

export function bindDashboardEvents({ profile, bundle, settings = null, onOpenProject, onDeleteProject, onNavigateStudio, onReload }) {
  ['rcp-goto-studio-btn', 'rcp-empty-goto-studio'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', () => onNavigateStudio?.());
  });

  const openGlobal = () =>
    openCreateReviewPortalModal({
      profile,
      bundle,
      settings,
      onCreated: async (proj) => {
        await onReload();
        if (proj?.id) onOpenProject(proj.id);
      }
    });

  document.getElementById('rcp-global-create-btn')?.addEventListener('click', openGlobal);
  document.getElementById('rcp-empty-create-btn')?.addEventListener('click', openGlobal);

  document.querySelectorAll('.rcp-row-create-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      openCreateReviewPortalModal({
        profile,
        bundle,
        settings,
        defaultClientId: btn.dataset.clientId || '',
        defaultCoupleId: btn.dataset.coupleId || '',
        onCreated: async (proj) => {
          await onReload();
          if (proj?.id) onOpenProject(proj.id);
        }
      });
    });
  });

  document.querySelectorAll('[data-toggle-couple-id]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const cpId = btn.dataset.toggleCoupleId;
      if (!cpId) return;
      if (expandedCoupleIds.has(cpId)) expandedCoupleIds.delete(cpId);
      else expandedCoupleIds.add(cpId);
      onReload({ localOnly: true });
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

  document.querySelectorAll('[data-delete-project]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const pid = btn.dataset.deleteProject;
      if (!pid) return;
      const project = (bundle.projects || []).find((p) => p.id === pid);
      if (!project) return;
      openDeleteDeliverableModal({
        project,
        onConfirm: () => onDeleteProject?.(project)
      });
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
