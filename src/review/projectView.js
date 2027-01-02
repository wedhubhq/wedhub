import {
  addReviewVersionChecked,
  completeR2VoiceUpload,
  createReviewComment,
  deleteReviewComment,
  deleteReviewDeliverableChecked,
  deleteReviewVersionChecked,
  fetchDriveStreamUrl,
  fetchReviewActivityLog,
  getR2PlaybackUrl,
  inviteProjectCollaborator,
  promoteVersionToCoupleDraft,
  recallVersionFromCouple,
  removeProjectCollaborator,
  toggleResolveComment,
  transcribeR2VoiceNote,
  updateDeliverableSettingsChecked,
  updateReviewCommentBody,
  uploadStudioVoiceNote
} from './api.js';
import { emitStorageChanged, importVideoFromDriveDirect, uploadVideoDirectToR2, uploadVoiceDirectToR2 } from './r2Upload.js';
import { closeReviewModal, mountReviewModal, showToast } from './components.js';
import { openMarkerSyncModal } from './markerModal.js';
import { createPlayerController, renderVideoPlayerHtml } from './player.js';
import {
  computeNextDraftVersion,
  escapeHtml,
  extractGalleryPrefix,
  formatBytes,
  formatClientDraftLabel,
  formatDeliverableTitle,
  formatDraftVersionLabel,
  formatExpiryInfo,
  formatProviderLabel,
  formatTimecode,
  formatTimecodeRange,
  parseStreamVideoUrl,
  parseTimecodeInput,
  preserveScroll,
  safeHttpUrl,
  sortVersionsByDraftAsc,
  sortVersionsByDraftDesc
} from './utils.js';
import { createVoiceRecorder, formatCountdown } from './voiceRecorder.js';

let activePlayer = null;
let activeRecorder = null;
let selectedVersionId = '';
let notesVersionId = '';
let commentFilter = 'all'; // all | open | resolved
let audienceFilter = 'all'; // all | couple | team
let replyingToId = '';
let editingCommentId = '';
let confirmingDeleteId = '';
const translatedCommentIds = new Set();
let composerMode = 'timestamped'; // timestamped | general
let livePlayheadSec = 0;
let lockedTimecode = null;
let lastBoundVersionId = '';
let lastProjectId = '';
let driveNoticeDismissedForVersionId = '';
let attachedVoice = null; // { objectPath, durationSec, signedUrl, transcript, previewUrl }
const retainedPreviewUrls = new Set();
let isTranscribingVoice = false;
let currentMiniAudio = null;
let fallbackManualMode = false;

function safeAudioPlaySrc(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('blob:')) return s;
  return safeHttpUrl(s, { allowRelative: false });
}

function revokeRetainedPreviewUrls() {
  if (typeof URL !== 'undefined' && URL.revokeObjectURL) {
    for (const u of retainedPreviewUrls) {
      try {
        URL.revokeObjectURL(u);
      } catch {
        // ignore
      }
    }
  }
  retainedPreviewUrls.clear();
}

function stopMiniAudio() {
  if (currentMiniAudio) {
    try {
      currentMiniAudio.audio.pause();
    } catch {
      // ignore
    }
    currentMiniAudio.btn?.classList.remove('is-playing');
    if (currentMiniAudio.btn) currentMiniAudio.btn.innerHTML = MINI_PLAY_SVG;
    currentMiniAudio = null;
  }
}

function destroyVoiceRecorder() {
  if (activeRecorder) {
    activeRecorder.destroy();
    activeRecorder = null;
  }
}

function resetComposerAttachments() {
  if (attachedVoice?.previewUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
    try {
      URL.revokeObjectURL(attachedVoice.previewUrl);
    } catch {
      // ignore
    }
  }
  attachedVoice = null;
  isTranscribingVoice = false;
}

function resetComposerModeState() {
  lockedTimecode = null;
  composerMode = 'timestamped';
}

function getLatestVersion(versions = []) {
  return sortVersionsByDraftDesc(versions)[0] || null;
}

function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function formatMiniDuration(sec) {
  const n = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(n / 60);
  const s = n % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function countNotesByVersion(comments = [], versionId = '') {
  return comments.filter((c) => c.version_id === versionId && !c.parent_id).length;
}

function isCoupleComment(c) {
  if (!c || typeof c !== 'object') return false;
  return (
    c.author_user_id == null ||
    String(c.author_type || '').toLowerCase() === 'guest' ||
    ['couple', 'client', 'guest'].includes(String(c.author_role || '').toLowerCase())
  );
}

function getOpenResolvedCounts(verComments = []) {
  const top = verComments.filter((c) => !c.parent_id);
  const resolved = top.filter((c) => c.resolved).length;
  return { total: top.length, open: top.length - resolved, resolved };
}

function hasAnyApprovedDraft(versions = []) {
  return (Array.isArray(versions) ? versions : []).some((v) => Boolean(v?.approved_for_client_at));
}

const MINI_PLAY_SVG = `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6,4 20,12 6,20"/></svg>`;
const MINI_PAUSE_SVG = `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4.5" height="16" rx="1"/><rect x="13.5" y="4" width="4.5" height="16" rx="1"/></svg>`;
const MIC_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>`;
const GEAR_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.41 1.09H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;

function highlightCommentById(commentId) {
  if (!commentId) return;
  const el = document.querySelector(`[data-comment-id="${CSS.escape(commentId)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  el.classList.remove('is-highlighted');
  void el.offsetWidth;
  el.classList.add('is-highlighted');
  setTimeout(() => el.classList.remove('is-highlighted'), 1600);
}

function getDisplayedComposerSec() {
  return lockedTimecode !== null ? lockedTimecode : livePlayheadSec;
}

function copyTextWithToast(text, label = 'Link copied.') {
  if (!text) return;
  navigator.clipboard?.writeText(text).then(
    () => showToast(label, 'success'),
    () => showToast(text)
  );
}

function openShareModal({ detail, profile, onCollaboratorsChanged }) {
  const { project, versions = [] } = detail;
  let collaborators = Array.isArray(detail.collaborators) ? [...detail.collaborators] : [];
  const canManageTeam = profile?.role !== 'studio_editor' && !detail.isCollaborator;

  const origin = window.location.origin;
  const internalUrl = `${origin}/project/${encodeURIComponent(project.id)}`;
  const deliverableUrl = `${origin}/${String(project.slug || '').replace(/^\/+|\/+$/g, '')}`;
  const galleryPrefix = extractGalleryPrefix(project.slug);
  const masterGalleryUrl = galleryPrefix ? `${origin}/${galleryPrefix}` : '';
  const approvedExists = hasAnyApprovedDraft(versions);

  const hasVisiblePin = project.pin_mode === 'custom' && project.pin && project.pin !== '****';
  const expiry = formatExpiryInfo(project.expires_at);
  const pinHtml =
    project.pin_mode === 'couple_portal'
      ? `<strong>Shared from Couple Portal</strong>`
      : hasVisiblePin
        ? `<strong>PIN: ${escapeHtml(project.pin)}</strong> · Shared for this couple`
        : project.pin_mode === 'none'
          ? `No PIN required`
          : `<strong>PIN: Protected</strong> · Shared for this couple`;

  let busy = false;
  let errMsg = '';

  const renderModal = () => {
    const collabListHtml = collaborators.length
      ? collaborators
          .map(
            (c) => `
          <div class="review-collab-row" data-collab-id="${escapeHtml(c.id)}">
            <span class="review-collab-email">${escapeHtml(c.email)}</span>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
              <span class="review-collab-role">${c.role === 'senior_reviewer' ? 'Senior Reviewer' : 'Freelancer'}</span>
              ${
                canManageTeam
                  ? `<button type="button" class="review-text-action is-danger" data-remove-collab="${escapeHtml(c.id)}" ${busy ? 'disabled' : ''}>Remove</button>`
                  : ''
              }
            </div>
          </div>`
          )
          .join('')
      : `<div style="font-size:12px;color:#767676;padding:4px 0 8px;">No external collaborators invited yet.</div>`;

    mountReviewModal(
      `
      <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;color:var(--ink,#f0f0f0);">Share</h2>
      <p style="margin:0 0 14px;font-size:13px;color:#9a9a9a;">${escapeHtml(formatDeliverableTitle(project.title))}</p>
      ${errMsg ? `<div style="padding:9px 11px;border-radius:8px;background:rgba(239,68,68,0.14);border:1px solid rgba(248,113,113,0.35);color:#fecaca;font-size:12.5px;margin-bottom:12px;">${escapeHtml(errMsg)}</div>` : ''}

      <section class="review-share-section">
        <div class="review-share-section-title">Team / Freelancers</div>
        ${
          canManageTeam
            ? `
          <form class="review-collab-form" id="rev-collab-invite-form">
            <input type="email" class="field-input" id="rev-collab-email" placeholder="editor@studio.com" style="flex:1 1 180px;min-width:0;" required />
            <select class="field-select" id="rev-collab-role" style="width:auto;min-width:138px;">
              <option value="freelancer">Freelancer</option>
              <option value="senior_reviewer">Senior Reviewer</option>
            </select>
            <button type="submit" class="review-btn review-btn--sm review-btn--primary" ${busy ? 'disabled' : ''}>Invite</button>
          </form>`
            : ''
        }
        <div class="review-collab-list">${collabListHtml}</div>
        <div class="review-share-btn-row">
          <button type="button" class="review-btn review-btn--sm" id="rev-copy-internal-btn">Copy Internal Link</button>
        </div>
      </section>

      <section class="review-share-section">
        <div class="review-share-section-title">Couple</div>
        <div class="review-pin-readonly-note" style="margin-bottom:8px;">${pinHtml}</div>
        ${
          !approvedExists
            ? `<div class="review-share-warn-note">No draft approved for the couple yet. Click <strong>Approve as Draft 01</strong> above the player to publish this cut to the couple links.</div>`
            : ''
        }
        <div class="review-share-btn-row">
          ${
            masterGalleryUrl
              ? `<button type="button" class="review-btn review-btn--sm" id="rev-copy-master-btn">Copy Master Gallery Link</button>`
              : ''
          }
          <button type="button" class="review-btn review-btn--sm review-btn--primary" id="rev-copy-deliverable-btn">Copy Deliverable Link</button>
        </div>
        ${
          expiry.label
            ? `<div style="font-size:11.5px;color:${expiry.isExpired ? '#f87171' : '#7c7c84'};margin-top:10px;">${escapeHtml(expiry.label)}</div>`
            : ''
        }
      </section>

      <div style="display:flex;justify-content:flex-end;">
        <button type="button" class="review-btn" id="rev-share-close-btn">Done</button>
      </div>
    `,
      { wide: true }
    );

    document.getElementById('rev-share-close-btn')?.addEventListener('click', closeReviewModal);
    document.getElementById('rev-copy-internal-btn')?.addEventListener('click', () =>
      copyTextWithToast(internalUrl, 'Internal link copied.')
    );
    document.getElementById('rev-copy-master-btn')?.addEventListener('click', () =>
      copyTextWithToast(masterGalleryUrl, 'Master Gallery link copied.')
    );
    document.getElementById('rev-copy-deliverable-btn')?.addEventListener('click', () =>
      copyTextWithToast(deliverableUrl, 'Deliverable link copied.')
    );

    document.getElementById('rev-collab-invite-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const emailEl = document.getElementById('rev-collab-email');
      const email = String(emailEl?.value || '').trim().toLowerCase();
      const role = String(document.getElementById('rev-collab-role')?.value || 'freelancer');
      if (!email) return;
      const tempId = `temp-collab-${Date.now()}`;
      const optCollab = { id: tempId, project_id: project.id, email, role, created_at: new Date().toISOString() };
      errMsg = '';
      collaborators.push(optCollab);
      onCollaboratorsChanged?.(collaborators);
      renderModal();

      inviteProjectCollaborator({ projectId: project.id, email, role }).then((res) => {
        if (res.error) {
          collaborators = collaborators.filter((c) => c.id !== tempId);
          onCollaboratorsChanged?.(collaborators);
          errMsg = res.error.includes('duplicate') ? 'That email is already invited.' : res.error;
          showToast(errMsg, 'error');
          renderModal();
          return;
        }
        collaborators = collaborators.map((c) => (c.id === tempId ? res.collaborator : c));
        onCollaboratorsChanged?.(collaborators);
        showToast(`Invited ${email}.`, 'success');
        if (document.getElementById('rev-collab-invite-form')) renderModal();
      });
    });

    document.querySelectorAll('[data-remove-collab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cid = btn.dataset.removeCollab;
        if (!cid) return;
        const prev = [...collaborators];
        errMsg = '';
        collaborators = collaborators.filter((c) => c.id !== cid);
        onCollaboratorsChanged?.(collaborators);
        renderModal();

        if (!String(cid).startsWith('temp-collab-')) {
          removeProjectCollaborator(cid).then((res) => {
            if (res.error) {
              collaborators = prev;
              onCollaboratorsChanged?.(collaborators);
              errMsg = res.error;
              showToast(res.error, 'error');
              renderModal();
            }
          });
        }
      });
    });
  };

  renderModal();
}

function isR2VersionRow(v) {
  return v?.storage_provider === 'r2' || Boolean(v?.r2_object_key);
}

function formatVersionSizeLabel(v) {
  const bytes = Number(v?.file_size_bytes || 0);
  if (bytes > 0) return formatBytes(bytes);
  return isR2VersionRow(v) ? '-' : 'External link';
}

function renderVersionsManagerHtml({
  versions = [],
  currentVersionId = '',
  canDelete = false,
  confirmingVerId = '',
  deletingVerId = '',
  heading = ''
}) {
  const ordered = sortVersionsByDraftDesc(versions);
  if (!ordered.length) return '';
  const isLastOnly = ordered.length <= 1;
  const titleText = heading || `Versions (${ordered.length})`;
  return `
    <div class="review-details-versions">
      <div class="review-details-heading" style="margin-top:16px;">${escapeHtml(titleText)}</div>
      <div class="review-details-ver-list">
        ${ordered
          .map((v) => {
            const isConfirm = confirmingVerId === v.id;
            const isBusy = deletingVerId === v.id;
            const bytes = Number(v?.file_size_bytes || 0);
            const freesText = isR2VersionRow(v) && bytes > 0 ? ` (frees ${formatBytes(bytes)} of R2 storage)` : '';
            const label = formatDraftVersionLabel(v);
            return `
              <div class="review-details-ver-row-wrap ${v.id === currentVersionId ? 'is-current' : ''}">
                <div class="review-details-ver-row ${v.id === currentVersionId ? 'is-current' : ''}">
                  <div class="review-details-ver-main">
                    <span class="review-details-ver-label">
                      ${escapeHtml(label)}
                      ${v.approved_for_client_at ? `<span class="review-details-ver-approved">Approved</span>` : ''}
                    </span>
                    <span class="review-details-ver-meta">${escapeHtml(formatShortDate(v.created_at))} · ${escapeHtml(formatVersionSizeLabel(v))}</span>
                  </div>
                  ${
                    canDelete
                      ? isLastOnly
                        ? `<button type="button" class="review-text-action is-danger" disabled title="Last version - delete the deliverable instead">Delete</button>`
                        : isConfirm
                          ? ''
                          : `<button type="button" class="review-text-action is-danger" data-del-ver="${escapeHtml(v.id)}" ${deletingVerId ? 'disabled' : ''}>Delete</button>`
                      : ''
                  }
                </div>
                ${
                  canDelete && isLastOnly
                    ? `<div class="review-details-ver-hint">Last version - delete the deliverable instead</div>`
                    : ''
                }
                ${
                  canDelete && !isLastOnly && isConfirm
                    ? `<div class="review-details-ver-confirm">
                        <div class="review-details-ver-confirm-text">Delete <strong>${escapeHtml(label)}</strong>${escapeHtml(freesText)}?</div>
                        ${
                          v.approved_for_client_at
                            ? `<div class="review-details-ver-warn">Warning: This version is currently approved for the couple.</div>`
                            : ''
                        }
                        <div class="review-details-ver-actions">
                          <button type="button" class="review-btn review-btn--sm" data-cancel-del-ver ${isBusy ? 'disabled' : ''}>Cancel</button>
                          <button type="button" class="review-btn review-btn--sm review-btn--danger" data-confirm-del-ver="${escapeHtml(v.id)}" ${isBusy ? 'disabled' : ''}>${isBusy ? 'Deleting...' : 'Confirm delete'}</button>
                        </div>
                      </div>`
                    : ''
                }
              </div>`;
          })
          .join('')}
      </div>
    </div>`;
}

function bindVersionsManagerEvents({ project, state, renderModal, onVersionDeleted }) {
  document.querySelectorAll('[data-del-ver]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confirmingVerId = btn.dataset.delVer || '';
      state.errMsg = '';
      renderModal();
    });
  });
  document.querySelectorAll('[data-cancel-del-ver]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.confirmingVerId = '';
      renderModal();
    });
  });
  document.querySelectorAll('[data-confirm-del-ver]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const vid = btn.dataset.confirmDelVer || '';
      if (!vid || state.deletingVerId) return;
      state.deletingVerId = vid;
      state.errMsg = '';
      renderModal();
      const res = await deleteReviewVersionChecked(project.id, vid);
      state.deletingVerId = '';
      if (!res?.ok) {
        state.errMsg = res?.error || 'Could not delete version.';
        state.confirmingVerId = '';
        renderModal();
        return;
      }
      emitStorageChanged(res.quota || null);
      closeReviewModal();
      showToast('Version deleted and storage reclaimed.', 'success');
      onVersionDeleted?.(vid, res.quota || null);
    });
  });
}

function openFileDetailsModal({
  project,
  version,
  versions = [],
  videoInfo,
  capabilities = null,
  isCollaborator = false,
  onVersionDeleted
}) {
  const canDelete = !isCollaborator && Boolean(capabilities?.permissions?.can_delete_content);
  const state = { confirmingVerId: '', deletingVerId: '', errMsg: '' };
  const formatStorageType = (v) => (isR2VersionRow(v) ? 'Direct Upload (R2)' : 'External Link');

  const renderModal = () => {
    const curVer = versions.find((x) => x.id === version?.id) || version || versions[0] || null;
    const resolution =
      videoInfo?.width > 0 && videoInfo?.height > 0 ? `${videoInfo.width} × ${videoInfo.height}` : '-';
    const durationLabel = videoInfo?.duration > 0 ? formatTimecode(videoInfo.duration) : '-';
    const providerLabel = formatProviderLabel(curVer?.source_provider || videoInfo?.provider || '');
    const fileName =
      curVer?.original_filename ||
      (curVer?.r2_object_key ? String(curVer.r2_object_key).split('/').pop() : '') ||
      formatDeliverableTitle(project.title);

    mountReviewModal(`
      <h2 style="margin:0 0 14px;font-size:18px;font-weight:700;color:var(--ink,#f0f0f0);">File details</h2>
      ${state.errMsg ? `<div class="review-ss-error" style="margin-bottom:12px;">${escapeHtml(state.errMsg)}</div>` : ''}
      <div class="review-details-grid">
        <div class="review-details-col">
          <div class="review-details-heading">File</div>
          <div class="review-details-row">
            <span class="review-details-key">Filename</span>
            <span class="review-details-val">${escapeHtml(fileName)}</span>
          </div>
          <div class="review-details-row">
            <span class="review-details-key">File size</span>
            <span class="review-details-val">${escapeHtml(curVer ? formatVersionSizeLabel(curVer) : '-')}</span>
          </div>
          <div class="review-details-row">
            <span class="review-details-key">Storage</span>
            <span class="review-details-val">${escapeHtml(curVer ? formatStorageType(curVer) : '-')}</span>
          </div>
          <div class="review-details-row">
            <span class="review-details-key">Source</span>
            <span class="review-details-val">${escapeHtml(providerLabel)}</span>
          </div>
        </div>
        <div class="review-details-col">
          <div class="review-details-heading">Video</div>
          <div class="review-details-row">
            <span class="review-details-key">Version</span>
            <span class="review-details-val">${escapeHtml(curVer ? formatDraftVersionLabel(curVer) : '-')}</span>
          </div>
          <div class="review-details-row">
            <span class="review-details-key">Uploaded</span>
            <span class="review-details-val">${escapeHtml(formatShortDate(curVer?.created_at))}</span>
          </div>
          <div class="review-details-row">
            <span class="review-details-key">Duration</span>
            <span class="review-details-val">${escapeHtml(durationLabel)}</span>
          </div>
          <div class="review-details-row">
            <span class="review-details-key">Resolution</span>
            <span class="review-details-val">${escapeHtml(resolution)}</span>
          </div>
        </div>
      </div>
      ${renderVersionsManagerHtml({
        versions,
        currentVersionId: curVer?.id || '',
        canDelete,
        confirmingVerId: state.confirmingVerId,
        deletingVerId: state.deletingVerId,
        heading: `All Versions (${versions.length})`
      })}
      <div style="display:flex;justify-content:flex-end;margin-top:16px;">
        <button type="button" class="review-btn" id="rev-details-close-btn">Done</button>
      </div>
    `);

    document.getElementById('rev-details-close-btn')?.addEventListener('click', closeReviewModal);
    bindVersionsManagerEvents({ project, state, renderModal, onVersionDeleted });
  };

  renderModal();
}

function openSettingsModal({
  project,
  activeVersion,
  versions = [],
  profile,
  capabilities = null,
  isCollaborator = false,
  onSaved,
  onDeleted,
  onVersionDeleted
}) {
  const perms = capabilities?.permissions || null;
  const canManageLinks = Boolean(perms?.can_manage_links_pins);
  const canApprove = Boolean(perms?.can_approve_for_couple);
  const canDelete = !isCollaborator && Boolean(perms?.can_delete_content);
  const currentStatus = activeVersion?.status || project.status || 'pending';
  let confirmingDelete = false;
  let busy = false;
  const verState = { confirmingVerId: '', deletingVerId: '', errMsg: '' };

  const statusOptions = [
    { value: 'pending', label: 'Pending' },
    { value: 'changes_requested', label: 'Changes Requested' },
    ...(canApprove || currentStatus === 'approved' ? [{ value: 'approved', label: 'Approved' }] : [])
  ];

  const renderModal = () => {
    mountReviewModal(`
      <h2 class="review-modal-title" style="margin-bottom:14px;">Deliverable Settings</h2>
      ${verState.errMsg ? `<div style="padding:9px 11px;border-radius:8px;background:rgba(239,68,68,0.14);border:1px solid rgba(248,113,113,0.35);color:#fecaca;font-size:12.5px;margin-bottom:12px;">${escapeHtml(verState.errMsg)}</div>` : ''}
      <form id="rev-settings-form">
        <div class="review-modal-rows">
          <div class="review-modal-row">
            <label class="review-modal-label" for="rst-proj-title">Name</label>
            <div class="review-modal-control">
              <input class="field-input review-modal-input-inline" id="rst-proj-title" value="${escapeHtml(formatDeliverableTitle(project.title))}" maxlength="180" ${canManageLinks ? 'required' : 'disabled'} />
            </div>
          </div>
          <div class="review-modal-row">
            <label class="review-modal-label" for="rst-proj-status">Status</label>
            <div class="review-modal-control">
              <select class="field-select review-modal-select-fit" id="rst-proj-status" ${canManageLinks ? '' : 'disabled'}>
                ${statusOptions
                  .map(
                    (opt) =>
                      `<option value="${opt.value}" ${currentStatus === opt.value ? 'selected' : ''} ${opt.value === 'approved' && !canApprove ? 'disabled' : ''}>${opt.label}</option>`
                  )
                  .join('')}
              </select>
            </div>
          </div>
        </div>
        <div class="review-modal-footer">
          <button type="button" class="review-btn" id="rst-cancel" ${busy || verState.deletingVerId ? 'disabled' : ''}>Cancel</button>
          ${canManageLinks ? `<button type="submit" class="review-btn review-btn--primary" id="rst-save" ${busy || verState.deletingVerId ? 'disabled' : ''}>${busy ? 'Saving...' : 'Save'}</button>` : ''}
        </div>
      </form>
      ${renderVersionsManagerHtml({
        versions,
        currentVersionId: activeVersion?.id || '',
        canDelete,
        confirmingVerId: verState.confirmingVerId,
        deletingVerId: verState.deletingVerId,
        heading: `Versions (${versions.length})`
      })}
      ${
        canDelete
          ? `
        <div class="review-danger-zone">
          <div class="review-danger-label">Danger zone</div>
          ${
            confirmingDelete
              ? `
            <div class="review-danger-confirm">
              <span>Delete "${escapeHtml(formatDeliverableTitle(project.title))}" and all cuts &amp; notes permanently?</span>
              <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px;">
                <button type="button" class="review-btn review-btn--sm" id="rst-del-cancel" ${busy ? 'disabled' : ''}>Cancel</button>
                <button type="button" class="review-btn review-btn--sm review-btn--danger" id="rst-del-confirm" ${busy ? 'disabled' : ''}>${busy ? 'Deleting...' : 'Delete deliverable'}</button>
              </div>
            </div>`
              : `<button type="button" class="review-danger-link" id="rst-del-trigger">Delete deliverable...</button>`
          }
        </div>`
          : ''
      }
    `);

    document.getElementById('rst-cancel')?.addEventListener('click', closeReviewModal);
    document.getElementById('rst-del-trigger')?.addEventListener('click', () => {
      confirmingDelete = true;
      verState.errMsg = '';
      renderModal();
    });
    bindVersionsManagerEvents({ project, state: verState, renderModal, onVersionDeleted });
    document.getElementById('rst-del-cancel')?.addEventListener('click', () => {
      confirmingDelete = false;
      renderModal();
    });
    document.getElementById('rst-del-confirm')?.addEventListener('click', async () => {
      busy = true;
      errMsg = '';
      renderModal();
      const res = await deleteReviewDeliverableChecked(project.id);
      busy = false;
      if (!res?.ok) {
        errMsg = res?.error || 'Could not delete deliverable.';
        renderModal();
        return;
      }
      closeReviewModal();
      emitStorageChanged();
      showToast(`Deleted "${formatDeliverableTitle(project.title)}".`, 'success');
      onDeleted?.();
    });

    document.getElementById('rev-settings-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!canManageLinks) return;
      const nextTitle = String(document.getElementById('rst-proj-title')?.value || '').trim();
      const nextStatus = String(document.getElementById('rst-proj-status')?.value || currentStatus);
      if (!nextTitle) {
        verState.errMsg = 'Deliverable name cannot be empty.';
        renderModal();
        return;
      }
      if (nextStatus === 'approved' && !canApprove) {
        verState.errMsg = 'Approval permission required.';
        renderModal();
        return;
      }

      busy = true;
      verState.errMsg = '';
      renderModal();
      const res = await updateDeliverableSettingsChecked({
        projectId: project.id,
        versionId: activeVersion?.id || '',
        title: nextTitle,
        status: nextStatus
      });
      busy = false;
      if (!res?.ok) {
        verState.errMsg = res?.error || 'Could not save settings.';
        renderModal();
        return;
      }
      closeReviewModal();
      showToast('Settings saved.', 'success');
      onSaved?.({
        title: nextTitle,
        status: nextStatus
      });
    });
  };

  renderModal();
}

export function destroyProjectPlayer() {
  stopMiniAudio();
  destroyVoiceRecorder();
  revokeRetainedPreviewUrls();
  if (activePlayer) {
    activePlayer.destroy();
    activePlayer = null;
  }
}

function openAddVersionModal({ project, versions, profile, onAdded, onCancelled }) {
  const latest = getLatestVersion(versions);
  const next = computeNextDraftVersion(versions);
  const inheritedVideoLabel = latest?.video_label || project.title || 'Film Cut';

  let mode = 'upload'; // upload | link
  let selectedFile = null;
  let driveImportUrl = '';
  let importingDrive = false;
  let notesDraft = '';
  let uploading = false;
  let uploadController = null;
  let errMsg = '';
  let pct = 0;
  let uploadedBytes = 0;
  let totalBytes = 0;
  let statusText = '';

  const updateProgressUi = () => {
    const fill = document.getElementById('av-prog-fill');
    const pctEl = document.getElementById('av-prog-pct');
    const mbEl = document.getElementById('av-prog-mb');
    const lblEl = document.getElementById('av-prog-label');
    if (fill) fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (pctEl) pctEl.textContent = `${Math.round(pct)}%`;
    if (mbEl) {
      mbEl.textContent = totalBytes > 0 ? `${formatBytes(uploadedBytes)} / ${formatBytes(totalBytes)}` : importingDrive ? 'Fetching file metadata...' : `${formatBytes(uploadedBytes)} / ${formatBytes(totalBytes)}`;
    }
    if (lblEl && statusText) lblEl.textContent = statusText;
  };

  const renderModal = () => {
    mountReviewModal(`
      <h2 class="review-modal-title">Add Version</h2>
      <p class="review-modal-sub">${escapeHtml(formatDeliverableTitle(project.title))}</p>
      <div class="review-modal-rows">
        <div class="review-modal-row">
          <span class="review-modal-label">Next cut</span>
          <div class="review-modal-control">
            <span class="review-modal-pin-code">${escapeHtml(next.label)}</span>
          </div>
        </div>
        <div class="review-modal-row">
          <span class="review-modal-label">Source</span>
          <div class="review-modal-control">
            <div class="review-mode-tabs review-mode-tabs--compact" role="tablist">
              <button type="button" class="review-mode-tab ${mode === 'upload' ? 'is-active' : ''}" id="av-tab-upload" role="tab" aria-selected="${mode === 'upload' ? 'true' : 'false'}" ${uploading ? 'disabled' : ''}>Upload Video</button>
              <button type="button" class="review-mode-tab ${mode === 'link' ? 'is-active' : ''}" id="av-tab-link" role="tab" aria-selected="${mode === 'link' ? 'true' : 'false'}" ${uploading ? 'disabled' : ''}>External Link</button>
            </div>
          </div>
        </div>
      </div>
      <div class="review-modal-divider"></div>
      ${
        mode === 'upload'
          ? `
        <form id="rev-upload-version-form">
          <div class="review-dropzone review-dropzone--compact" id="av-dropzone" role="button" tabindex="0">
            <input type="file" id="av-file-input" accept="video/mp4,video/quicktime,video/webm,video/x-m4v,.mp4,.mov,.webm,.m4v" hidden />
            ${
              selectedFile
                ? `<strong>${escapeHtml(selectedFile.name)}</strong><span>${escapeHtml(formatBytes(selectedFile.size))} · Click to choose a different file</span>`
                : `<strong>Drop video or click to browse</strong><span>MP4, MOV, WebM, or M4V</span>`
            }
          </div>
          <div class="review-modal-row review-drive-import-row">
            <label class="review-modal-label" for="av-drive-import-url">Or import</label>
            <div class="review-drive-import-controls">
              <input class="field-input review-modal-input-inline" id="av-drive-import-url" value="${escapeHtml(driveImportUrl)}" placeholder="Paste public Google Drive link..." ${uploading || importingDrive ? 'disabled' : ''} />
              <button type="button" class="review-btn review-btn--sm review-drive-import-btn" id="av-drive-import-btn" ${uploading || importingDrive || !driveImportUrl.trim() ? 'disabled' : ''}>${importingDrive ? 'Importing...' : 'Import'}</button>
            </div>
          </div>
          ${
            importingDrive
              ? `
            <div class="review-upload-progress">
              <div class="review-upload-progress-head">
                <span id="av-prog-label">${escapeHtml(statusText || 'Importing from Google Drive...')}</span>
                <span id="av-prog-pct">${Math.round(pct)}%</span>
              </div>
              <div class="review-upload-bar-track"><div class="review-upload-bar-fill" id="av-prog-fill" style="width:${Math.round(pct)}%;"></div></div>
              <div style="font-size:11.5px;color:#8e8e94;margin-top:6px;font-variant-numeric:tabular-nums;" id="av-prog-mb">${escapeHtml(totalBytes > 0 ? `${formatBytes(uploadedBytes)} / ${formatBytes(totalBytes)}` : 'Fetching file metadata...')}</div>
            </div>`
              : ''
          }
          ${
            uploading
              ? `
            <div class="review-upload-progress">
              <div class="review-upload-progress-head">
                <span id="av-prog-label">${escapeHtml(statusText || 'Uploading...')}</span>
                <span id="av-prog-pct">${Math.round(pct)}%</span>
              </div>
              <div class="review-upload-bar-track"><div class="review-upload-bar-fill" id="av-prog-fill" style="width:${Math.round(pct)}%;"></div></div>
              <div style="font-size:11.5px;color:#8e8e94;margin-top:6px;font-variant-numeric:tabular-nums;" id="av-prog-mb">${escapeHtml(formatBytes(uploadedBytes))} / ${escapeHtml(formatBytes(totalBytes))}</div>
            </div>`
              : ''
          }
          <div class="review-modal-section" style="margin-top:12px;">
            <div class="review-modal-section-head" style="margin-bottom:6px;">
              <label class="review-modal-section-label" for="av-notes">Cut notes</label>
            </div>
            <textarea class="review-textarea review-textarea--compact" id="av-notes" placeholder="What changed in this cut (optional)..." ${uploading || importingDrive ? 'disabled' : ''}>${escapeHtml(notesDraft)}</textarea>
          </div>
          ${errMsg ? `<div id="av-error" style="color:#f87171;font-size:12.5px;margin-top:8px;">${escapeHtml(errMsg)}</div>` : ''}
          <div class="review-modal-footer">
            ${
              uploading || importingDrive
                ? `<button type="button" class="review-btn" id="av-cancel-upload">${importingDrive ? 'Cancel Import' : 'Cancel Upload'}</button>`
                : `<button type="button" class="review-btn" id="av-cancel">Cancel</button>
                   <button type="submit" class="review-btn review-btn--primary" id="av-upload-submit" ${!selectedFile && !driveImportUrl.trim() ? 'disabled' : ''}>${driveImportUrl.trim() ? `Import ${escapeHtml(next.label)}` : `Upload ${escapeHtml(next.label)}`}</button>`
            }
          </div>
        </form>`
          : `
        <form id="rev-add-version-form">
          <div class="review-modal-rows">
            <div class="review-modal-row review-modal-row--top">
              <label class="review-modal-label" for="av-url" style="padding-top:7px;">Video URL</label>
              <div style="min-width:0;">
                <input class="field-input review-modal-input-inline" id="av-url" placeholder="https://www.dropbox.com/scl/fi/... or Drive / Vimeo / YouTube URL" required />
                <div id="av-preview" style="font-size:11.5px;color:#767676;margin-top:5px;">Paste a Dropbox, Google Drive, Vimeo, YouTube, or direct MP4 URL.</div>
              </div>
            </div>
          </div>
          <div class="review-modal-section" style="margin-top:12px;">
            <div class="review-modal-section-head" style="margin-bottom:6px;">
              <label class="review-modal-section-label" for="av-notes">Cut notes</label>
            </div>
            <textarea class="review-textarea review-textarea--compact" id="av-notes" placeholder="What changed in this cut (optional)...">${escapeHtml(notesDraft)}</textarea>
          </div>
          <div id="av-error" style="display:none;color:#f87171;font-size:12.5px;margin-top:8px;"></div>
          <div class="review-modal-footer">
            <button type="button" class="review-btn" id="av-cancel">Cancel</button>
            <button type="submit" class="review-btn review-btn--primary" id="av-submit">Add ${escapeHtml(next.label)}</button>
          </div>
        </form>`
      }
    `);

    document.getElementById('av-tab-upload')?.addEventListener('click', () => {
      if (uploading || mode === 'upload') return;
      notesDraft = String(document.getElementById('av-notes')?.value || '');
      mode = 'upload';
      errMsg = '';
      renderModal();
    });
    document.getElementById('av-tab-link')?.addEventListener('click', () => {
      if (uploading || mode === 'link') return;
      notesDraft = String(document.getElementById('av-notes')?.value || '');
      mode = 'link';
      errMsg = '';
      renderModal();
    });
    document.getElementById('av-notes')?.addEventListener('input', (e) => {
      notesDraft = e.target.value;
    });
    document.getElementById('av-cancel')?.addEventListener('click', () => {
      closeReviewModal();
      onCancelled?.();
    });
    document.getElementById('av-cancel-upload')?.addEventListener('click', async () => {
      const wasDrive = importingDrive;
      await uploadController?.cancel();
      uploadController = null;
      uploading = false;
      importingDrive = false;
      statusText = '';
      pct = 0;
      uploadedBytes = 0;
      totalBytes = 0;
      errMsg = wasDrive ? 'Google Drive import cancelled.' : 'Upload cancelled - storage quota released.';
      renderModal();
    });

    if (mode === 'upload') {
      const dropzone = document.getElementById('av-dropzone');
      const fileInput = document.getElementById('av-file-input');
      const driveInput = document.getElementById('av-drive-import-url');
      const driveBtn = document.getElementById('av-drive-import-btn');
      const submitBtn = document.getElementById('av-upload-submit');

      const syncAvDriveButtons = () => {
        const hasDrive = Boolean(driveImportUrl.trim());
        if (driveBtn) driveBtn.disabled = uploading || importingDrive || !hasDrive;
        if (submitBtn) {
          submitBtn.disabled = importingDrive || (!selectedFile && !hasDrive);
          submitBtn.textContent = importingDrive
            ? 'Importing...'
            : hasDrive
              ? `Import ${next.label}`
              : `Upload ${next.label}`;
        }
      };

      const runDriveImport = async () => {
        const url = driveImportUrl.trim();
        if (!url || uploading || importingDrive) return;
        const parsed = parseStreamVideoUrl(url);
        if (!parsed.ok || parsed.provider !== 'google_drive') {
          errMsg = 'Paste a valid public Google Drive file link.';
          renderModal();
          return;
        }
        errMsg = '';
        importingDrive = true;
        pct = 0;
        uploadedBytes = 0;
        totalBytes = 0;
        statusText = 'Preparing Drive import...';
        renderModal();
        const res = await importVideoFromDriveDirect({
          projectId: project.id,
          driveUrl: url,
          draftNumber: next.draftNumber,
          versionNumber: next.versionNumber,
          versionLabel: next.label,
          videoLabel: inheritedVideoLabel,
          notes: notesDraft.trim(),
          onController: (ctrl) => {
            uploadController = ctrl;
          },
          onProgress: (p) => {
            pct = p.pct;
            uploadedBytes = p.uploadedBytes;
            totalBytes = p.totalBytes;
            statusText = p.statusText;
            updateProgressUi();
          }
        });
        uploadController = null;
        importingDrive = false;
        if (res?.quota) emitStorageChanged(res.quota);
        if (res?.aborted) return;
        if (!res?.ok || !res.version) {
          errMsg = res?.error || 'Could not import video from Google Drive.';
          renderModal();
          return;
        }
        closeReviewModal();
        selectedVersionId = res.version.id;
        notesVersionId = res.version.id;
        showToast(`Imported ${next.label} from Google Drive.`, 'success');
        onAdded?.(res.version);
      };

      driveInput?.addEventListener('input', (e) => {
        driveImportUrl = e.target.value;
        if (driveImportUrl.trim() && selectedFile) {
          selectedFile = null;
          renderModal();
          document.getElementById('av-drive-import-url')?.focus();
          return;
        }
        syncAvDriveButtons();
      });
      driveBtn?.addEventListener('click', runDriveImport);

      dropzone?.addEventListener('click', () => {
        if (!uploading && !importingDrive) fileInput?.click();
      });
      dropzone?.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
      dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
      dropzone?.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        if (uploading || importingDrive) return;
        const f = e.dataTransfer?.files?.[0];
        if (f) {
          selectedFile = f;
          driveImportUrl = '';
          errMsg = '';
          renderModal();
        }
      });
      fileInput?.addEventListener('change', (e) => {
        const f = e.target?.files?.[0];
        if (f) {
          selectedFile = f;
          driveImportUrl = '';
          errMsg = '';
          renderModal();
        }
      });

      document.getElementById('rev-upload-version-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (uploading || importingDrive) return;
        if (!selectedFile && driveImportUrl.trim()) {
          await runDriveImport();
          return;
        }
        if (!selectedFile) return;
        errMsg = '';
        uploading = true;
        pct = 0;
        uploadedBytes = 0;
        totalBytes = selectedFile.size;
        statusText = 'Reserving storage...';
        renderModal();

        const res = await uploadVideoDirectToR2({
          projectId: project.id,
          file: selectedFile,
          draftNumber: next.draftNumber,
          versionNumber: next.versionNumber,
          versionLabel: next.label,
          videoLabel: inheritedVideoLabel,
          notes: notesDraft.trim(),
          onController: (ctrl) => {
            uploadController = ctrl;
          },
          onProgress: (p) => {
            pct = p.pct;
            uploadedBytes = p.uploadedBytes;
            totalBytes = p.totalBytes;
            statusText = p.statusText;
            updateProgressUi();
          }
        });
        uploadController = null;
        uploading = false;
        if (res?.aborted) return;
        if (!res?.ok || !res.version) {
          errMsg = res?.error || 'Upload failed.';
          renderModal();
          return;
        }
        closeReviewModal();
        selectedVersionId = res.version.id;
        notesVersionId = res.version.id;
        showToast(`Uploaded ${next.label}.`, 'success');
        onAdded?.(res.version);
      });
      return;
    }

    // External link flow (unchanged behavior)
    document.getElementById('av-url')?.addEventListener('input', (e) => {
      const preview = document.getElementById('av-preview');
      if (!preview) return;
      const val = String(e.target.value || '').trim();
      if (!val) {
        preview.style.color = '#767676';
        preview.textContent = 'Paste a Dropbox, Google Drive, Vimeo, YouTube, or direct MP4 URL.';
        return;
      }
      const p = parseStreamVideoUrl(val);
      if (p.ok) {
        preview.style.color = '#34d399';
        preview.textContent = `Detected: ${formatProviderLabel(p.provider)}`;
      } else {
        preview.style.color = '#FAC741';
        preview.textContent = p.error;
      }
    });

    document.getElementById('rev-add-version-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('av-error');
      const submitBtn = document.getElementById('av-submit');
      const showErr = (msg) => {
        if (errBox) {
          errBox.textContent = msg;
          errBox.style.display = 'block';
        }
      };

      const rawUrl = String(document.getElementById('av-url')?.value || '').trim();
      const notes = String(document.getElementById('av-notes')?.value || '').trim();
      const parsed = parseStreamVideoUrl(rawUrl);
      if (!parsed.ok) {
        showErr(parsed.error);
        return;
      }

      if (submitBtn) submitBtn.disabled = true;
      const res = await addReviewVersionChecked({
        projectId: project.id,
        draft_number: next.draftNumber,
        version_number: next.versionNumber,
        version_label: next.label,
        video_label: inheritedVideoLabel,
        source_provider: parsed.provider,
        source_url: parsed.canonicalUrl,
        notes
      });
      if (submitBtn) submitBtn.disabled = false;

      if (!res?.ok || res.error) {
        showErr(res?.error || 'Could not add version.');
        return;
      }
      closeReviewModal();
      selectedVersionId = res.version.id;
      notesVersionId = res.version.id;
      showToast(`Added ${next.label}.`, 'success');
      onAdded?.(res.version);
    });
  };

  renderModal();
}

function renderMiniAudioPlayerHtml(srcUrl, durationSec) {
  const safeSrc = safeAudioPlaySrc(srcUrl || '');
  if (!safeSrc) return '';
  const durStr = formatMiniDuration(durationSec);
  return `
    <div class="review-mini-audio" data-mini-audio-src="${escapeHtml(safeSrc)}" data-mini-audio-dur="${escapeHtml(Number(durationSec) || 0)}">
      <button type="button" class="review-mini-audio-play" aria-label="Play voice note">${MINI_PLAY_SVG}</button>
      <div class="review-mini-audio-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
        <div class="review-mini-audio-fill"></div>
      </div>
      <span class="review-mini-audio-time">${escapeHtml(durStr)}</span>
    </div>
  `;
}

function renderCommentEntry(
  comment,
  replies,
  { isTimestamped = false, canInteract = true, currentUserId = '', canDeleteContent = false } = {}
) {
  const voiceUrl = safeAudioPlaySrc(comment.voice_note_signed_url || '');
  const hasVoice = Boolean(voiceUrl || comment.voice_r2_key || comment.voice_note_url);
  const hasTranscript = Boolean(comment.voice_note_transcript && String(comment.voice_note_transcript).trim());
  const transcriptEn = String(comment.transcript_en || '').trim();
  const hasTranslation = Boolean(transcriptEn && transcriptEn.toLowerCase() !== String(comment.body || '').trim().toLowerCase());
  const isTranslated = hasTranslation && translatedCommentIds.has(comment.id);
  const displayText = isTranslated ? transcriptEn : comment.body;
  const isDefaultVoicePlaceholder =
    hasVoice && !hasTranscript && String(displayText || '').trim().toLowerCase() === 'voice note';
  const showBodyText = Boolean(displayText) && !isDefaultVoicePlaceholder;
  const dateLabel = formatShortDate(comment.created_at);
  const isEditing = editingCommentId === comment.id;
  const isConfirmDelete = confirmingDeleteId === comment.id;
  const tcLabel = isTimestamped ? formatTimecodeRange(comment.timecode_seconds, comment.end_time_seconds) : '';
  const isCouple = isCoupleComment(comment);
  const isAuthor = Boolean(currentUserId && comment.author_user_id && comment.author_user_id === currentUserId);
  const canEdit = !isCouple && isAuthor && !comment.is_locked;
  const canDelete = !isCouple && (isAuthor || canDeleteContent);
  const replyVisibility = isCouple ? 'public' : comment.visibility || 'team_only';

  return `
    <article class="review-note-entry ${comment.resolved ? 'is-resolved' : ''} ${isTimestamped ? 'is-timestamped is-clickable-seek' : ''}" data-comment-id="${escapeHtml(comment.id)}" ${isTimestamped ? `data-seek-card="${escapeHtml(comment.timecode_seconds)}"` : ''}>
      <div class="review-note-head">
        <div class="review-note-head-left">
          ${
            isTimestamped
              ? `<button type="button" class="review-note-tc" data-seek-tc="${escapeHtml(comment.timecode_seconds)}">${escapeHtml(tcLabel)}</button>`
              : ''
          }
          <span class="review-note-author">${escapeHtml(comment.author_name)}</span>
          ${isCouple ? `<span class="review-couple-tag">Couple</span>` : ''}
        </div>
        <span class="review-note-date">${escapeHtml(comment.resolved ? 'Resolved' : dateLabel)}</span>
      </div>

      ${
        comment._transcribing
          ? `<div class="review-note-voice-label">Transcribing...</div>`
          : hasVoice
            ? `<div class="review-note-voice-label">${hasTranscript ? 'Voice note · transcribed' : 'Voice note'}</div>`
            : ''
      }

      ${
        isEditing
          ? `
        <form class="review-note-edit-form" data-edit-id="${escapeHtml(comment.id)}">
          <textarea class="review-textarea review-textarea--compact" required>${escapeHtml(comment.body || '')}</textarea>
          <div class="review-note-edit-actions">
            <button type="button" class="review-text-action" data-cancel-edit>Cancel</button>
            <button type="submit" class="review-btn review-btn--sm review-btn--primary">Save</button>
          </div>
        </form>`
          : showBodyText
            ? `<div class="review-note-text">${escapeHtml(displayText)}</div>${
                hasTranslation
                  ? `<button type="button" class="review-translate-btn" data-translate-comment="${escapeHtml(comment.id)}">${isTranslated ? 'Show original' : 'Translate'}</button>`
                  : ''
              }`
            : ''
      }

      ${voiceUrl ? renderMiniAudioPlayerHtml(voiceUrl, comment.voice_note_duration_sec) : ''}

      ${
        canInteract && !isEditing
          ? `
        <div class="review-note-actions">
          ${
            canDelete && isConfirmDelete
              ? `<span class="review-delete-confirm">Delete? <button type="button" class="review-text-action is-danger" data-confirm-delete="${escapeHtml(comment.id)}">Yes</button> <button type="button" class="review-text-action" data-cancel-delete>No</button></span>`
              : `
            ${canEdit ? `<button type="button" class="review-text-action" data-edit-comment="${escapeHtml(comment.id)}">Edit</button>` : ''}${canDelete ? `<button type="button" class="review-text-action" data-delete-comment="${escapeHtml(comment.id)}">Delete</button>` : ''}
            <button type="button" class="review-text-action" data-reply-to="${escapeHtml(comment.id)}">Reply</button>
            <button type="button" class="review-text-action" data-toggle-resolve="${escapeHtml(comment.id)}" data-next-resolved="${comment.resolved ? '0' : '1'}">${comment.resolved ? 'Reopen' : 'Resolve'}</button>`
          }
        </div>`
          : ''
      }

      ${
        replies.length
          ? `<div class="review-note-replies">
              ${replies
                .map(
                  (r) => `
                <div class="review-note-reply">
                  <span class="review-note-reply-author">${escapeHtml(r.author_name)}${isCoupleComment(r) ? ' <span class="review-couple-tag">Couple</span>' : ''}</span>
                  <span class="review-note-reply-body">${escapeHtml(r.body)}</span>
                </div>`
                )
                .join('')}
            </div>`
          : ''
      }

      ${
        canInteract && replyingToId === comment.id
          ? `
        <form class="review-reply-form" data-parent-id="${escapeHtml(comment.id)}" data-parent-vis="${escapeHtml(replyVisibility)}">
          <input class="review-reply-input" placeholder="Write a reply..." required />
          <button type="submit" class="review-btn review-btn--sm review-btn--primary">Send</button>
          <button type="button" class="review-text-action" data-cancel-reply>Cancel</button>
        </form>`
          : ''
      }
    </article>
  `;
}

function renderNotesSectionsHtml(verComments, { isReadOnly = false, currentUserId = '', canDeleteContent = false } = {}) {
  const topComments = verComments.filter((c) => !c.parent_id);
  const repliesByParent = new Map();
  for (const c of verComments) {
    if (!c.parent_id) continue;
    if (!repliesByParent.has(c.parent_id)) repliesByParent.set(c.parent_id, []);
    repliesByParent.get(c.parent_id).push(c);
  }
  const filteredTop = topComments.filter((c) => {
    if (commentFilter === 'open' && c.resolved) return false;
    if (commentFilter === 'resolved' && !c.resolved) return false;
    if (audienceFilter === 'couple' && !isCoupleComment(c)) return false;
    if (audienceFilter === 'team' && isCoupleComment(c)) return false;
    return true;
  });

  const general = filteredTop
    .filter((c) => c.timecode_seconds === null || c.timecode_seconds === undefined)
    .sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
  const timestamped = filteredTop
    .filter((c) => c.timecode_seconds !== null && c.timecode_seconds !== undefined)
    .sort((a, b) => Number(a.timecode_seconds) - Number(b.timecode_seconds));

  if (!general.length && !timestamped.length) {
    return `<div class="review-notes-empty">No notes yet.</div>`;
  }

  const parts = [];
  if (general.length) {
    parts.push(`
      <section class="review-notes-section">
        <div class="review-notes-section-label">General (${general.length})</div>
        <div class="review-notes-plain-list">
          ${general.map((c) => renderCommentEntry(c, repliesByParent.get(c.id) || [], { isTimestamped: false, canInteract: !isReadOnly, currentUserId, canDeleteContent })).join('')}
        </div>
      </section>
    `);
  }
  if (timestamped.length) {
    parts.push(`
      <section class="review-notes-section">
        <div class="review-notes-section-label">Timestamped (${timestamped.length})</div>
        <div class="review-notes-timeline">
          ${timestamped.map((c) => renderCommentEntry(c, repliesByParent.get(c.id) || [], { isTimestamped: true, canInteract: !isReadOnly, currentUserId, canDeleteContent })).join('')}
        </div>
      </section>
    `);
  }
  return parts.join('');
}

function formatActivityLine(ev) {
  const who = ev.actor_role ? `${ev.actor_name} (${ev.actor_role})` : ev.actor_name;
  const meta = ev.metadata || {};
  const map = {
    deliverable_created: `${who} created ${meta.title || 'this deliverable'}`,
    version_uploaded: `${who} uploaded ${meta.versionLabel || 'a new cut'}`,
    version_deleted: `${who} deleted ${meta.versionLabel || 'a cut'}`,
    submitted_for_qc: `${who} submitted ${meta.versionLabel || 'the cut'} for internal review`,
    promoted_to_couple_draft: `${who} approved ${meta.versionLabel || 'cut'} as ${meta.draftLabel || 'Draft'} for couple`,
    recalled_from_couple: `${who} recalled ${meta.draftLabel || meta.versionLabel || 'cut'} from couple${meta.reason ? ` - "${meta.reason}"` : ''}`,
    couple_viewed: `${who} viewed ${meta.draftLabel || 'the cut'}`,
    couple_requested_changes: `${who} requested changes`,
    couple_approved_cut: `${who} approved the cut`,
    feedback_closed: `${who} closed couple feedback`,
    feedback_reopened: `${who} reopened couple feedback`,
    pin_changed: `${who} updated the review PIN`,
    role_changed: `${who} updated a team role`
  };
  return map[ev.event_type] || `${who} · ${ev.event_type}`;
}

async function openProjectActivityModal(project) {
  mountReviewModal(
    `
    <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;color:var(--ink,#f5f5f5);">Activity</h2>
    <p style="margin:0 0 14px;font-size:12.5px;color:#9a9a9a;">Immutable timeline for ${escapeHtml(formatDeliverableTitle(project.title))}.</p>
    <div id="rev-act-body" class="review-ss-empty" style="padding:24px 8px;">Loading activity log...</div>
    <div style="display:flex;justify-content:flex-end;margin-top:16px;">
      <button type="button" class="review-acc-btn-dark" id="rev-act-close">Close</button>
    </div>
    `,
    { wide: true }
  );
  document.getElementById('rev-act-close')?.addEventListener('click', closeReviewModal);
  const res = await fetchReviewActivityLog(project.id);
  const body = document.getElementById('rev-act-body');
  if (!body) return;
  if (!res.ok) {
    body.className = 'review-ss-error';
    body.textContent = res.error || 'Could not load activity log.';
    return;
  }
  const events = Array.isArray(res.events) ? res.events : [];
  if (!events.length) {
    body.textContent = 'No activity recorded for this deliverable yet.';
    return;
  }
  body.className = 'review-activity-list';
  body.innerHTML = events
    .map((ev) => {
      const dt = new Date(ev.created_at);
      const stamp = Number.isNaN(dt.getTime())
        ? ''
        : dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
      return `
        <div class="review-activity-row">
          <span class="review-activity-time">${escapeHtml(stamp)}</span>
          <span class="review-activity-text">${escapeHtml(formatActivityLine(ev))}</span>
        </div>`;
    })
    .join('');
}

const fetchingR2VersionIds = new Set();

function renderVersionSelectOptions(versions = [], activeVersionId = '') {
  const ordered = sortVersionsByDraftDesc(versions);
  return ordered
    .map((v) => {
      const dt = formatShortDate(v.created_at);
      const lbl = formatDraftVersionLabel(v);
      const approvedTag = v.approved_for_client_at ? ' ✓' : '';
      const text = [`${lbl}${approvedTag}`, dt].filter(Boolean).join(' · ');
      return `<option value="${escapeHtml(v.id)}" ${v.id === activeVersionId ? 'selected' : ''}>${escapeHtml(text)}</option>`;
    })
    .join('');
}

function renderNotesApprovalFooter({ activeVersion, isCollaborator = false, canApprove = true, openCount = 0 }) {
  if (isCollaborator || !activeVersion) return '';
  if (activeVersion.approved_for_client_at) {
    return `
      <div class="review-notes-footer" id="rev-notes-footer">
        <div class="review-notes-footer-approved">
          <span class="review-approved-draft-badge">✓ Approved · ${escapeHtml(formatClientDraftLabel(activeVersion))}</span>
          ${
            canApprove
              ? `<button type="button" class="review-recall-draft-btn" id="rev-recall-draft-btn">Recall from Couple</button>`
              : ''
          }
        </div>
      </div>
    `;
  }
  const statusText = openCount > 0 ? `${openCount} open ${openCount === 1 ? 'note' : 'notes'}` : 'All notes resolved';
  const btnHtml = canApprove
    ? `<button type="button" class="review-approve-draft-btn review-approve-draft-btn--full" id="rev-approve-draft-btn">Approve as ${escapeHtml(formatClientDraftLabel(activeVersion))}</button>`
    : `<button type="button" class="review-approve-draft-btn review-approve-draft-btn--full is-disabled" id="rev-approve-draft-btn" disabled title="Approval permission required">Approve as ${escapeHtml(formatClientDraftLabel(activeVersion))}</button>`;
  return `
    <div class="review-notes-footer" id="rev-notes-footer">
      <div class="review-notes-footer-status" id="rev-notes-approval-status">${escapeHtml(statusText)}</div>
      ${btnHtml}
    </div>
  `;
}

export function renderProjectView({ detail, profile = null, backLabel = 'Projects', capabilities = null }) {
  const { project, versions = [], comments = [], isCollaborator = false, loadingVersions = false } = detail;
  const isInitialCutLoading = Boolean(loadingVersions && versions.length === 0);
  const perms = capabilities?.permissions || null;
  const currentUserId = profile?.id || '';
  const canDeleteContent = !isCollaborator && Boolean(perms?.can_delete_content);
  const canUpload = !isCollaborator && Boolean(perms?.can_upload_cuts);
  const canApprove = !isCollaborator && Boolean(perms?.can_approve_for_couple);
  const canManageLinks = !isCollaborator && Boolean(perms?.can_manage_links_pins);
  if (project.id !== lastProjectId) {
    lastProjectId = project.id;
    selectedVersionId = '';
    notesVersionId = '';
    replyingToId = '';
    editingCommentId = '';
    confirmingDeleteId = '';
    commentFilter = 'all';
    audienceFilter = 'all';
    fallbackManualMode = false;
    livePlayheadSec = 0;
    resetComposerModeState();
    resetComposerAttachments();
  }

  const latestVersion = getLatestVersion(versions);
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || latestVersion || versions[0] || null;
  if (activeVersion) {
    if (lastBoundVersionId && lastBoundVersionId !== activeVersion.id) {
      resetComposerModeState();
      resetComposerAttachments();
      editingCommentId = '';
      confirmingDeleteId = '';
      fallbackManualMode = false;
      livePlayheadSec = 0;
    }
    selectedVersionId = activeVersion.id;
    lastBoundVersionId = activeVersion.id;
  }

  const activeNotesVersion = activeVersion;
  if (activeVersion) notesVersionId = activeVersion.id;

  const isReadOnlyVersion = Boolean(activeVersion && latestVersion && activeVersion.id !== latestVersion.id);
  const isDrive = activeVersion?.source_provider === 'google_drive';
  const showDriveNotice = Boolean(isDrive && driveNoticeDismissedForVersionId !== activeVersion?.id);
  const verComments = activeVersion ? comments.filter((c) => c.version_id === activeVersion.id) : [];
  const counts = getOpenResolvedCounts(verComments);
  const displayTc = formatTimecode(getDisplayedComposerSec());
  const isTimestampMode = composerMode === 'timestamped';
  const activeLabel = activeVersion ? formatDraftVersionLabel(activeVersion) : '';
  const latestLabel = latestVersion ? formatDraftVersionLabel(latestVersion) : '';

  return `
    <main class="review-shell review-shell--theater">
      <div class="review-theater-header">
        <div class="review-theater-header-left">
          <button type="button" class="review-back-btn" id="rev-back-dashboard">← ${escapeHtml(backLabel)}</button>
          <h1 class="review-theater-title" id="rev-theater-title">${escapeHtml(formatDeliverableTitle(project.title))}</h1>
          ${
            isCollaborator
              ? `<span class="review-collab-pill">${project.collaborator_role === 'senior_reviewer' ? 'Senior Reviewer' : 'Freelancer'}</span>`
              : ''
          }
        </div>
        <div class="review-theater-header-right">
          <div class="review-topbar-group">
            <span class="review-topbar-kicker">Version</span>
            <select class="review-select review-version-dropdown" id="rev-version-select" aria-label="Select version" ${isInitialCutLoading || !versions.length ? 'disabled' : ''}>
              ${
                versions.length
                  ? renderVersionSelectOptions(versions, activeVersion?.id)
                  : isInitialCutLoading
                    ? `<option value="">Loading cuts...</option>`
                    : `<option value="">No cuts yet</option>`
              }
            </select>
            ${!isCollaborator && canUpload ? `<button type="button" class="review-icon-add-btn" id="rev-add-ver-topbar-btn" title="Add new version" aria-label="Add new version"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></button>` : ''}
          </div>
          ${!isCollaborator ? `<button type="button" class="review-btn review-btn--sm" id="rev-activity-btn">Activity</button>` : ''}
          ${activeVersion && !isCollaborator ? `<button type="button" class="review-btn review-btn--sm" id="rev-markers-btn">Export Notes</button>` : ''}
          ${!isCollaborator ? `<button type="button" class="review-btn review-btn--sm review-btn--primary" id="rev-share-btn">Share</button>` : ''}
          ${canManageLinks ? `<button type="button" class="review-gear-btn" id="rev-settings-btn" title="Deliverable settings" aria-label="Deliverable settings">${GEAR_SVG}</button>` : ''}
        </div>
      </div>

      <div class="review-theater review-theater--editorial" id="rev-theater-grid">
        <div class="review-player-col">
          ${
            isInitialCutLoading
              ? `<div class="review-skeleton review-skeleton-player" aria-label="Loading video"></div>`
              : renderVideoPlayerHtml(activeVersion)
          }

          ${
            isInitialCutLoading
              ? `<div class="review-skeleton" style="height:108px;border-radius:10px;margin-top:12px;" aria-hidden="true"></div>`
              : activeVersion
              ? isReadOnlyVersion
                ? `
              <div class="review-readonly-bar" id="rev-readonly-bar">
                <span>${escapeHtml(activeLabel)} is read-only.</span>
                <button type="button" class="review-readonly-link" id="rev-jump-latest-version">Add notes on ${escapeHtml(latestLabel)} →</button>
              </div>`
                : `
              <form class="review-composer-deck" id="rev-comment-form">
                <div class="review-composer-modes">
                  <button type="button" class="review-mode-chip ${isTimestampMode ? 'is-active' : ''}" id="rev-mode-at-tc" ${fallbackManualMode ? 'hidden' : ''}>
                    At <span id="rev-mode-tc-label">${escapeHtml(displayTc)}</span>
                  </button>
                  <input class="review-drive-input" id="rev-tc-input" placeholder="mm:ss" ${fallbackManualMode && isTimestampMode ? '' : 'hidden'} />
                  <button type="button" class="review-mode-chip ${!isTimestampMode ? 'is-active' : ''}" id="rev-mode-general">General feedback</button>
                </div>

                <textarea
                  class="review-textarea review-textarea--wide"
                  id="rev-comment-body"
                  placeholder="${isTimestampMode ? `Note at ${escapeHtml(displayTc)}...` : 'Leave general feedback...'}"
                ></textarea>

                <div class="review-voice-panel" id="rev-voice-panel" hidden></div>

                <div class="review-composer-footer">
                  <div class="review-composer-footer-left">
                    <button type="button" class="review-voice-btn" id="rev-mic-btn" title="Record voice note (auto-transcribes)">
                      ${MIC_SVG}
                      <span>Voice</span>
                    </button>
                    <div class="review-composer-audio-chip" id="rev-attached-audio" hidden></div>
                  </div>
                  <button type="submit" class="review-add-note-btn" id="rev-comment-submit">+ Add note</button>
                </div>
                <div class="review-voice-tx-note" id="rev-voice-tx-note" hidden></div>
              </form>`
              : `
              <div class="review-readonly-bar">
                <span>No video versions added yet.</span>
                ${canUpload ? `<button type="button" class="review-readonly-link" id="rev-empty-add-version">+ Add Draft-01v1 →</button>` : ''}
              </div>`
          }
        </div>

        <aside class="review-notes-flat review-notes-flat--full" id="rev-notes-panel">
          <div class="review-notes-head">
            <div class="review-notes-head-controls">
              <span class="review-notes-title" id="rev-notes-count">Notes</span>
            </div>
            <div class="review-filter-links">
              <button type="button" class="review-filter-link ${commentFilter === 'all' ? 'is-active' : ''}" data-cmt-filter="all">All (${counts.total})</button>
              <button type="button" class="review-filter-link ${commentFilter === 'open' ? 'is-active' : ''}" data-cmt-filter="open">Open (${counts.open})</button>
              <button type="button" class="review-filter-link ${commentFilter === 'resolved' ? 'is-active' : ''}" data-cmt-filter="resolved">Resolved (${counts.resolved})</button>
            </div>
          </div>

          <div class="review-audience-tabs" role="tablist" aria-label="Filter notes by audience">
            <button type="button" class="review-audience-tab ${audienceFilter === 'all' ? 'is-active' : ''}" data-audience-filter="all">All</button>
            <button type="button" class="review-audience-tab ${audienceFilter === 'couple' ? 'is-active' : ''}" data-audience-filter="couple">Couple</button>
            <button type="button" class="review-audience-tab ${audienceFilter === 'team' ? 'is-active' : ''}" data-audience-filter="team">Team</button>
          </div>

          <div class="review-notes-scroll" id="rev-notes-list">
            ${
              isInitialCutLoading
                ? `<div class="review-skeleton-sidebar" aria-label="Loading notes"><div class="review-skeleton review-skeleton-card"></div><div class="review-skeleton review-skeleton-card"></div></div>`
                : renderNotesSectionsHtml(verComments, { isReadOnly: isReadOnlyVersion, currentUserId, canDeleteContent })
            }
          </div>
          ${renderNotesApprovalFooter({ activeVersion, isCollaborator, canApprove, openCount: counts.open })}
        </aside>
      </div>

      ${
        showDriveNotice
          ? `
        <div class="review-drive-toast" id="rev-drive-toast" role="status">
          <span>Google Drive can be unreliable with large files.</span>
          <button type="button" class="review-drive-retry-btn" id="rev-drive-toast-retry" ${fallbackManualMode ? '' : 'hidden'}>Retry WedHub player</button>
          <button type="button" class="review-drive-toast-close" id="rev-drive-toast-close" aria-label="Dismiss notice">×</button>
        </div>`
          : ''
      }
    </main>
  `;
}

function bindMiniAudioPlayers(scopeEl) {
  if (!scopeEl) return;
  scopeEl.querySelectorAll('[data-mini-audio-src]').forEach((wrap) => {
    const src = wrap.dataset.miniAudioSrc || '';
    const declaredDur = Number(wrap.dataset.miniAudioDur) || 0;
    const playBtn = wrap.querySelector('.review-mini-audio-play');
    const bar = wrap.querySelector('.review-mini-audio-bar');
    const fill = wrap.querySelector('.review-mini-audio-fill');
    const timeEl = wrap.querySelector('.review-mini-audio-time');
    if (!src || !playBtn || !bar || !fill || !timeEl) return;

    let audio = null;
    const ensureAudio = () => {
      if (audio) return audio;
      audio = new Audio(src);
      audio.preload = 'metadata';
      audio.addEventListener('timeupdate', () => {
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : declaredDur;
        const pct = dur > 0 ? Math.max(0, Math.min(100, (audio.currentTime / dur) * 100)) : 0;
        fill.style.width = `${pct.toFixed(1)}%`;
        bar.setAttribute('aria-valuenow', String(Math.round(pct)));
        timeEl.textContent = formatMiniDuration(audio.currentTime);
      });
      audio.addEventListener('ended', () => {
        fill.style.width = '0%';
        playBtn.classList.remove('is-playing');
        playBtn.innerHTML = MINI_PLAY_SVG;
        timeEl.textContent = formatMiniDuration(
          Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : declaredDur
        );
        if (currentMiniAudio?.audio === audio) currentMiniAudio = null;
      });
      audio.addEventListener('pause', () => {
        playBtn.classList.remove('is-playing');
        playBtn.innerHTML = MINI_PLAY_SVG;
      });
      audio.addEventListener('play', () => {
        playBtn.classList.add('is-playing');
        playBtn.innerHTML = MINI_PAUSE_SVG;
      });
      return audio;
    };

    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const a = ensureAudio();
      if (!a.paused) {
        a.pause();
        if (currentMiniAudio?.audio === a) currentMiniAudio = null;
        return;
      }
      stopMiniAudio();
      currentMiniAudio = { audio: a, btn: playBtn, fill, timeEl, duration: declaredDur };
      a.play().catch(() => showToast('Could not play voice note audio.', 'error'));
    });

    bar.addEventListener('click', (e) => {
      e.stopPropagation();
      const a = ensureAudio();
      const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : declaredDur;
      if (dur <= 0) return;
      const rect = bar.getBoundingClientRect();
      if (!rect.width) return;
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      a.currentTime = ratio * dur;
      fill.style.width = `${(ratio * 100).toFixed(1)}%`;
    });
  });
}

export function bindProjectEvents({
  detail,
  profile,
  capabilities = null,
  onBack,
  onDetailMutated,
  onSilentRefresh,
  onSwitchView,
  onVersionDeleted
}) {
  const { project, versions = [], comments = [], isCollaborator = false, loadingVersions = false } = detail;
  const isInitialCutLoading = Boolean(loadingVersions && versions.length === 0);
  const latestVersion = getLatestVersion(versions);
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || latestVersion || versions[0] || null;
  const activeNotesVersion = versions.find((v) => v.id === notesVersionId) || activeVersion;
  const isReadOnlyVersion = Boolean(activeVersion && latestVersion && activeVersion.id !== latestVersion.id);
  const initialPinComments = activeVersion
    ? comments.filter((c) => c.version_id === activeVersion.id && !c.parent_id)
    : [];

  const handleVersionDeleted = (deletedId, nextQuota = null) => {
    destroyProjectPlayer();
    const nextVersions = (detail.versions || []).filter((v) => v.id !== deletedId);
    const nextComments = (detail.comments || []).filter((c) => c.version_id !== deletedId);
    detail.versions = nextVersions;
    detail.comments = nextComments;
    const nextDetail = { ...detail, versions: nextVersions, comments: nextComments };
    const wasActive =
      selectedVersionId === deletedId ||
      !nextVersions.some((v) => v.id === selectedVersionId);
    if (wasActive) {
      const fallbackVer = getLatestVersion(nextVersions) || nextVersions[0] || null;
      selectedVersionId = fallbackVer?.id || '';
      notesVersionId = selectedVersionId;
      lastBoundVersionId = '';
      replyingToId = '';
      editingCommentId = '';
      confirmingDeleteId = '';
      fallbackManualMode = false;
      livePlayheadSec = 0;
      resetComposerModeState();
      resetComposerAttachments();
    }
    if (typeof onVersionDeleted === 'function') {
      onVersionDeleted({ deletedId, nextDetail, nextQuota });
      return;
    }
    if (nextQuota) emitStorageChanged(nextQuota);
    onDetailMutated?.(nextDetail, { syncBundle: true });
    onSwitchView?.();
    onSilentRefresh?.();
  };

  const syncComposerModeUi = () => {
    const atBtn = document.getElementById('rev-mode-at-tc');
    const tcLabel = document.getElementById('rev-mode-tc-label');
    const tcInput = document.getElementById('rev-tc-input');
    const genBtn = document.getElementById('rev-mode-general');
    const bodyEl = document.getElementById('rev-comment-body');
    const isTs = composerMode === 'timestamped';
    const tcStr = formatTimecode(getDisplayedComposerSec());

    if (atBtn) {
      atBtn.hidden = fallbackManualMode;
      atBtn.classList.toggle('is-active', isTs);
    }
    if (tcLabel) tcLabel.textContent = tcStr;
    if (tcInput) tcInput.hidden = !(fallbackManualMode && isTs);
    if (genBtn) genBtn.classList.toggle('is-active', !isTs);
    const toastRetryBtn = document.getElementById('rev-drive-toast-retry');
    if (toastRetryBtn) toastRetryBtn.hidden = !fallbackManualMode;
    if (bodyEl) {
      if (!isTs) bodyEl.placeholder = 'Leave general feedback...';
      else if (fallbackManualMode) bodyEl.placeholder = 'Enter timestamp above & leave a note...';
      else bodyEl.placeholder = `Note at ${tcStr}...`;
    }
  };

  destroyProjectPlayer();
  if (activeVersion) {
    const needsR2Sign = Boolean(
      (activeVersion.r2_object_key || (activeVersion.storage_provider === 'r2' && activeVersion.storage_key)) &&
        !activeVersion.playback_url
    );
    if (needsR2Sign && !fetchingR2VersionIds.has(activeVersion.id)) {
      const targetId = activeVersion.id;
      fetchingR2VersionIds.add(targetId);
      getR2PlaybackUrl(targetId)
        .then((res) => {
          fetchingR2VersionIds.delete(targetId);
          if (res?.ok && res.url && detail.project.id === lastProjectId) {
            detail.versions = detail.versions.map((v) =>
              v.id === targetId ? { ...v, playback_url: res.url } : v
            );
            onDetailMutated?.(detail);
            if (selectedVersionId === targetId) preserveScroll(() => onSwitchView?.());
          }
        })
        .catch(() => {
          fetchingR2VersionIds.delete(targetId);
        });
    }

    activePlayer = createPlayerController({
      version: activeVersion,
      comments: initialPinComments,
      resolveDriveStreamUrl: () => fetchDriveStreamUrl({ versionId: activeVersion.id }),
      onTimeUpdate: (sec) => {
        livePlayheadSec = sec;
        if (composerMode === 'timestamped' && lockedTimecode === null && !fallbackManualMode) {
          syncComposerModeUi();
        }
      },
      onSelectComment: (commentId) => highlightCommentById(commentId),
      onCapabilitiesChange: (caps) => {
        fallbackManualMode = !caps?.timeSync;
        syncComposerModeUi();
      },
      onOpenFileDetails: (videoInfo) => {
        openFileDetailsModal({
          project,
          version: activeVersion,
          versions: detail.versions || [],
          videoInfo,
          capabilities,
          isCollaborator,
          onVersionDeleted: handleVersionDeleted
        });
      }
    });
    fallbackManualMode = !activePlayer.capabilities?.timeSync;
    syncComposerModeUi();
  }

  const refreshTopbarCountsAndVersions = () => {
    const notesVer = detail.versions.find((v) => v.id === notesVersionId) || activeVersion;
    const verComments = notesVer ? detail.comments.filter((c) => c.version_id === notesVer.id) : [];
    const counts = getOpenResolvedCounts(verComments);
    const allTab = document.querySelector('[data-cmt-filter="all"]');
    const openTab = document.querySelector('[data-cmt-filter="open"]');
    const resTab = document.querySelector('[data-cmt-filter="resolved"]');
    if (allTab) allTab.textContent = `All (${counts.total})`;
    if (openTab) openTab.textContent = `Open (${counts.open})`;
    if (resTab) resTab.textContent = `Resolved (${counts.resolved})`;
    const verSel = document.getElementById('rev-version-select');
    if (verSel && detail.versions.length) {
      verSel.innerHTML = renderVersionSelectOptions(detail.versions, activeVersion?.id);
    }
    const approvalStatusEl = document.getElementById('rev-notes-approval-status');
    if (approvalStatusEl) {
      approvalStatusEl.textContent =
        counts.open > 0 ? `${counts.open} open ${counts.open === 1 ? 'note' : 'notes'}` : 'All notes resolved';
    }
  };

  const renderAttachedAudioChip = () => {
    const chip = document.getElementById('rev-attached-audio');
    const txNote = document.getElementById('rev-voice-tx-note');
    if (!chip) return;
    if (!attachedVoice) {
      chip.hidden = true;
      chip.innerHTML = '';
      if (txNote) {
        txNote.hidden = true;
        txNote.innerHTML = '';
      }
      return;
    }
    const src = attachedVoice.previewUrl || attachedVoice.signedUrl || '';
    const durStr = formatMiniDuration(attachedVoice.durationSec);
    const statusSuffix = attachedVoice.uploading
      ? ' · Uploading...'
      : attachedVoice.error
        ? ' · Upload failed'
        : attachedVoice.transcribing
          ? ' · Ready · Transcribing...'
          : ' · Ready';
    chip.hidden = false;
    chip.innerHTML = `
      <button type="button" class="review-chip-play" id="rev-chip-play" aria-label="Preview voice note">${MINI_PLAY_SVG}</button>
      <span class="review-chip-dur">${escapeHtml(durStr)}${statusSuffix}</span>
      ${!attachedVoice.uploading && attachedVoice.error ? `<button type="button" class="review-voice-tx-retry" id="rev-voice-upload-retry">Retry</button>` : ''}
      <button type="button" class="review-chip-remove" id="rev-chip-remove" aria-label="Remove voice note" title="Remove audio">×</button>
    `;
    chip.querySelector('#rev-voice-upload-retry')?.addEventListener('click', () => {
      if (attachedVoice && typeof attachedVoice.retryUpload === 'function') {
        attachedVoice.retryUpload();
      }
    });

    if (txNote) {
      if (attachedVoice.transcriptFailed && !attachedVoice.transcribing) {
        txNote.hidden = false;
        txNote.innerHTML = `<span>Transcript unavailable - you can still post this voice note</span> <button type="button" class="review-voice-tx-retry" id="rev-tx-retry-btn">Retry</button>`;
        txNote.querySelector('#rev-tx-retry-btn')?.addEventListener('click', () => {
          if (attachedVoice && typeof attachedVoice.retryTranscribe === 'function') {
            attachedVoice.retryTranscribe();
          }
        });
      } else {
        txNote.hidden = true;
        txNote.innerHTML = '';
      }
    }

    let chipAudio = null;
    chip.querySelector('#rev-chip-play')?.addEventListener('click', () => {
      if (!src) return;
      if (!chipAudio) {
        chipAudio = new Audio(src);
        chipAudio.addEventListener('ended', () => {
          const btn = chip.querySelector('#rev-chip-play');
          if (btn) btn.innerHTML = MINI_PLAY_SVG;
        });
        chipAudio.addEventListener('pause', () => {
          const btn = chip.querySelector('#rev-chip-play');
          if (btn) btn.innerHTML = MINI_PLAY_SVG;
        });
        chipAudio.addEventListener('play', () => {
          const btn = chip.querySelector('#rev-chip-play');
          if (btn) btn.innerHTML = MINI_PAUSE_SVG;
        });
      }
      if (chipAudio.paused) chipAudio.play().catch(() => {});
      else chipAudio.pause();
    });

    chip.querySelector('#rev-chip-remove')?.addEventListener('click', () => {
      if (chipAudio) {
        chipAudio.pause();
        chipAudio = null;
      }
      resetComposerAttachments();
      renderAttachedAudioChip();
    });
  };
  renderAttachedAudioChip();

  const autoPauseAndLock = () => {
    if (!activePlayer?.capabilities?.timeSync) return;
    if (composerMode !== 'timestamped') return;
    if (lockedTimecode !== null) return;
    if (activePlayer.isPlaying?.()) activePlayer.pause();
    const cur = activePlayer.getCurrentTime();
    livePlayheadSec = cur;
    lockedTimecode = Number(cur.toFixed(3));
    syncComposerModeUi();
  };

  document.getElementById('rev-mode-at-tc')?.addEventListener('click', () => {
    composerMode = 'timestamped';
    lockedTimecode = null;
    if (activePlayer?.capabilities?.timeSync) livePlayheadSec = activePlayer.getCurrentTime();
    syncComposerModeUi();
  });

  document.getElementById('rev-mode-general')?.addEventListener('click', () => {
    composerMode = 'general';
    lockedTimecode = null;
    syncComposerModeUi();
  });

  document.getElementById('rev-comment-body')?.addEventListener('focus', autoPauseAndLock);

  const bindNotesListActions = () => {
    const listEl = document.getElementById('rev-notes-list');
    if (!listEl) return;

    bindMiniAudioPlayers(listEl);

    const seekToComment = (commentId, sec) => {
      if (!Number.isFinite(sec)) return;
      if (activePlayer?.supportsTimeSync) activePlayer.seekTo(sec);
      listEl.querySelectorAll('.review-note-entry.is-active-seek').forEach((el) => el.classList.remove('is-active-seek'));
      const card = commentId ? listEl.querySelector(`[data-comment-id="${CSS.escape(commentId)}"]`) : null;
      if (card) {
        card.classList.add('is-active-seek');
        setTimeout(() => card.classList.remove('is-active-seek'), 1600);
      }
      if (commentId) activePlayer?.highlightPin?.(commentId);
    };

    listEl.querySelectorAll('[data-seek-tc]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const card = btn.closest('[data-comment-id]');
        seekToComment(card?.dataset.commentId || '', Number(btn.dataset.seekTc));
      });
    });

    listEl.querySelectorAll('[data-seek-card]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target?.closest?.('button, a, input, textarea, form, .review-mini-audio')) return;
        seekToComment(card.dataset.commentId || '', Number(card.dataset.seekCard));
      });
    });

    listEl.querySelectorAll('[data-translate-comment]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cid = btn.dataset.translateComment || '';
        if (!cid) return;
        if (translatedCommentIds.has(cid)) translatedCommentIds.delete(cid);
        else translatedCommentIds.add(cid);
        refreshNotesPanelOnly();
      });
    });

    listEl.querySelectorAll('[data-edit-comment]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cid = btn.dataset.editComment || '';
        const target = detail.comments.find((c) => c.id === cid);
        if (
          !target ||
          isCoupleComment(target) ||
          target.is_locked ||
          !profile?.id ||
          target.author_user_id !== profile.id
        ) {
          return;
        }
        editingCommentId = cid;
        replyingToId = '';
        confirmingDeleteId = '';
        refreshNotesPanelOnly();
        const ta = listEl.querySelector('.review-note-edit-form textarea');
        if (ta) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
      });
    });

    listEl.querySelectorAll('[data-cancel-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingCommentId = '';
        refreshNotesPanelOnly();
      });
    });

    listEl.querySelectorAll('.review-note-edit-form').forEach((form) => {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const commentId = form.dataset.editId;
        const nextBody = String(form.querySelector('textarea')?.value || '').trim();
        if (!commentId || !nextBody) return;
        const target = detail.comments.find((c) => c.id === commentId);
        if (!target) return;
        const prevBody = target.body;
        // Optimistic update (< 50ms)
        target.body = nextBody;
        editingCommentId = '';
        onDetailMutated?.(detail);
        refreshNotesPanelOnly();

        if (!String(commentId).startsWith('temp-')) {
          updateReviewCommentBody(commentId, nextBody).then((res) => {
            if (res.error) {
              target.body = prevBody;
              onDetailMutated?.(detail);
              refreshNotesPanelOnly();
              showToast(res.error, 'error');
            }
          });
        }
      });
    });

    listEl.querySelectorAll('[data-delete-comment]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        confirmingDeleteId = btn.dataset.deleteComment || '';
        editingCommentId = '';
        replyingToId = '';
        refreshNotesPanelOnly();
      });
    });

    listEl.querySelectorAll('[data-cancel-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        confirmingDeleteId = '';
        refreshNotesPanelOnly();
      });
    });

    listEl.querySelectorAll('[data-confirm-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const commentId = btn.dataset.confirmDelete;
        if (!commentId) return;
        const prevComments = [...detail.comments];
        stopMiniAudio();
        // Optimistic delete (< 50ms)
        detail.comments = detail.comments.filter((c) => c.id !== commentId && c.parent_id !== commentId);
        confirmingDeleteId = '';
        onDetailMutated?.(detail);
        refreshNotesPanelOnly();

        if (!String(commentId).startsWith('temp-')) {
          deleteReviewComment(commentId).then((res) => {
            if (res.error) {
              detail.comments = prevComments;
              onDetailMutated?.(detail);
              refreshNotesPanelOnly();
              showToast(res.error, 'error');
            }
          });
        }
      });
    });

    listEl.querySelectorAll('[data-reply-to]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        replyingToId = btn.dataset.replyTo || '';
        editingCommentId = '';
        confirmingDeleteId = '';
        refreshNotesPanelOnly();
        listEl.querySelector('.review-reply-form input')?.focus();
      });
    });

    listEl.querySelectorAll('[data-cancel-reply]').forEach((btn) => {
      btn.addEventListener('click', () => {
        replyingToId = '';
        refreshNotesPanelOnly();
      });
    });

    listEl.querySelectorAll('.review-reply-form').forEach((form) => {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!activeVersion) return;
        const parentId = form.dataset.parentId;
        const parentVis = form.dataset.parentVis === 'public' ? 'public' : 'team_only';
        const input = form.querySelector('input');
        const body = String(input?.value || '').trim();
        if (!body) return;
        const wsId = project.workspace_id || activeVersion.workspace_id;
        const authorRole = isCollaborator
          ? project.collaborator_role === 'senior_reviewer'
            ? 'studio_admin'
            : 'studio_editor'
          : profile.role === 'studio_editor'
            ? 'studio_editor'
            : 'studio_admin';
        const tempId = `temp-${crypto.randomUUID ? crypto.randomUUID() : Date.now()}`;
        const optimisticReply = {
          id: tempId,
          _optimistic: true,
          version_id: activeVersion.id,
          project_id: project.id,
          workspace_id: wsId,
          parent_id: parentId,
          author_user_id: profile.id,
          author_name: profile.name || profile.email || 'Studio',
          author_role: authorRole,
          author_type: 'team',
          visibility: parentVis,
          body,
          created_at: new Date().toISOString()
        };
        // Optimistic reply (< 50ms)
        detail.comments.push(optimisticReply);
        replyingToId = '';
        onDetailMutated?.(detail);
        refreshNotesPanelOnly();

        createReviewComment({
          version_id: activeVersion.id,
          project_id: project.id,
          workspace_id: wsId,
          parent_id: parentId,
          author_user_id: profile.id,
          author_name: profile.name || profile.email || 'Studio',
          author_role: authorRole,
          author_type: 'team',
          visibility: parentVis,
          body
        }).then((res) => {
          const idx = detail.comments.findIndex((c) => c.id === tempId);
          if (res.error) {
            if (idx >= 0) detail.comments.splice(idx, 1);
            onDetailMutated?.(detail);
            refreshNotesPanelOnly();
            showToast(res.error, 'error');
            return;
          }
          if (idx >= 0) detail.comments[idx] = res.comment;
          onDetailMutated?.(detail);
          refreshNotesPanelOnly();
        });
      });
    });

    listEl.querySelectorAll('[data-toggle-resolve]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const commentId = btn.dataset.toggleResolve;
        const next = btn.dataset.nextResolved === '1';
        const target = detail.comments.find((c) => c.id === commentId);
        if (!target) return;
        const prev = { resolved: target.resolved, resolved_at: target.resolved_at, resolved_by: target.resolved_by };
        // Optimistic resolve toggle (< 50ms)
        target.resolved = next;
        target.resolved_at = next ? new Date().toISOString() : null;
        target.resolved_by = next ? profile.id : null;
        onDetailMutated?.(detail);
        refreshNotesPanelOnly();

        if (!String(commentId).startsWith('temp-')) {
          toggleResolveComment(commentId, next, profile.id).then((res) => {
            if (res.error) {
              Object.assign(target, prev);
              onDetailMutated?.(detail);
              refreshNotesPanelOnly();
              showToast(res.error, 'error');
            }
          });
        }
      });
    });
  };

  function refreshNotesPanelOnly() {
    const listEl = document.getElementById('rev-notes-list');
    const verComments = activeVersion ? detail.comments.filter((c) => c.version_id === activeVersion.id) : [];
    const activePlayerComments = verComments.filter((c) => !c.parent_id);

    if (listEl) {
      preserveScroll(() => {
        stopMiniAudio();
        listEl.innerHTML = renderNotesSectionsHtml(verComments, {
          isReadOnly: isReadOnlyVersion,
          currentUserId: profile?.id || '',
          canDeleteContent: !isCollaborator && Boolean(capabilities?.permissions?.can_delete_content)
        });
        bindNotesListActions();
      });
    }
    refreshTopbarCountsAndVersions();
    activePlayer?.updateComments(activePlayerComments);
  }

  bindNotesListActions();

  if (activeVersion && !isReadOnlyVersion) {
    const maxVoiceSec = Math.max(10, Math.min(300, Number(project.max_voice_note_seconds) || 60));
    const voicePanel = document.getElementById('rev-voice-panel');
    const micBtn = document.getElementById('rev-mic-btn');
    const postBtn = document.getElementById('rev-comment-submit');

    const renderVoicePanel = (recState, extra = {}) => {
      if (!voicePanel) return;
      if (recState === 'idle') {
        voicePanel.hidden = true;
        voicePanel.innerHTML = '';
        if (micBtn) micBtn.disabled = false;
        if (postBtn) postBtn.disabled = false;
        return;
      }
      voicePanel.hidden = false;
      if (micBtn) micBtn.disabled = true;
      if (postBtn) postBtn.disabled = true;

      if (recState === 'recording') {
        voicePanel.innerHTML = `
          <div class="review-voice-header">
            <span class="review-voice-status"><span class="review-voice-rec-dot"></span> Recording</span>
            <span class="review-voice-duration" id="rev-voice-timer">${escapeHtml(formatCountdown(extra.elapsed || 0, maxVoiceSec))}</span>
          </div>
          <div class="review-voice-meter"><div class="review-voice-meter-fill" id="rev-voice-level"></div></div>
          <div style="display:flex;justify-content:flex-end;gap:8px;align-items:center;">
            <button type="button" class="review-text-action" id="rev-voice-cancel">Cancel</button>
            <button type="button" class="review-btn review-btn--sm review-btn--warn" id="rev-voice-stop">Stop</button>
          </div>
        `;
        voicePanel.querySelector('#rev-voice-cancel')?.addEventListener('click', () => activeRecorder?.discard());
        voicePanel.querySelector('#rev-voice-stop')?.addEventListener('click', () => activeRecorder?.stop());
        return;
      }

      if (recState === 'transcribing') {
        voicePanel.innerHTML = `
          <div class="review-voice-header">
            <span class="review-voice-status">Transcribing...</span>
            <span class="review-voice-duration">${escapeHtml(formatCountdown(extra.durationSec || 0, maxVoiceSec))}</span>
          </div>
        `;
      }
    };

    activeRecorder = createVoiceRecorder({
      maxSeconds: maxVoiceSec,
      onStateChange: (next) => {
        if (next === 'idle' && !isTranscribingVoice) renderVoicePanel('idle');
        if (next === 'recording') renderVoicePanel('recording', { elapsed: 0 });
      },
      onTick: (elapsed, limit) => {
        const el = document.getElementById('rev-voice-timer');
        if (el) el.textContent = formatCountdown(elapsed, limit);
      },
      onLevel: (level) => {
        const fill = document.getElementById('rev-voice-level');
        if (fill) fill.style.width = `${Math.round(level * 100)}%`;
      },
      onRecorded: (recording) => {
        // Strictly decoupled: upload audio directly to R2 immediately (ready to post),
        // and run Gemini transcription in parallel as best-effort (never blocks posting).
        let localPreviewUrl = '';
        if (recording?.blob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          try {
            localPreviewUrl = URL.createObjectURL(recording.blob);
          } catch {
            localPreviewUrl = '';
          }
        }

        activeRecorder?.discard();
        resetComposerAttachments();

        const voiceObj = {
          blob: recording.blob,
          mimeType: recording.mimeType,
          uploading: true,
          transcribing: true,
          transcriptFailed: false,
          uploadPromise: null,
          objectPath: '',
          voiceR2Key: '',
          voiceSizeBytes: null,
          durationSec: recording.durationSec,
          signedUrl: '',
          transcript: '',
          transcriptEn: '',
          previewUrl: localPreviewUrl,
          error: '',
          retryTranscribe: null
        };

        const cleanMime = String(recording.mimeType || 'audio/webm').split(';')[0].trim().toLowerCase() || 'audio/webm';
        const cleanBlob =
          recording?.blob && String(recording.blob.type || '').includes(';')
            ? new Blob([recording.blob], { type: cleanMime })
            : recording.blob;

        const runBestEffortTranscribe = () => {
          voiceObj.transcribing = true;
          voiceObj.transcriptFailed = false;
          if (attachedVoice === voiceObj) renderAttachedAudioChip();

          // Preferred path: tiny 180-byte JSON referencing voiceR2Key (zero double audio upload!)
          const txPromise = voiceObj.voiceR2Key
            ? transcribeR2VoiceNote({
                voiceR2Key: voiceObj.voiceR2Key,
                mimeType: cleanMime,
                projectId: project.id,
                versionId: activeVersion.id,
                durationSec: recording.durationSec,
                timecodeSeconds: composerMode === 'timestamped' && lockedTimecode !== null ? lockedTimecode : null,
                isStudio: true
              })
            : (() => {
                const txFd = new FormData();
                txFd.append('mode', 'transcribe_only');
                txFd.append('audio', cleanBlob, 'voice-note.audio');
                txFd.append('mimeType', cleanMime);
                txFd.append('projectId', project.id);
                txFd.append('versionId', activeVersion.id);
                txFd.append('durationSec', String(recording.durationSec));
                if (composerMode === 'timestamped' && lockedTimecode !== null) {
                  txFd.append('timecodeSeconds', String(lockedTimecode));
                }
                return uploadStudioVoiceNote(txFd);
              })();

          txPromise
            .then((txRes) => {
              voiceObj.transcribing = false;
              const okTx = Boolean(txRes?.ok && txRes.transcriptionStatus === 'ok' && txRes.transcript);
              if (okTx) {
                voiceObj.transcript = txRes.transcript;
                voiceObj.transcriptEn = txRes.transcriptEn || '';
                voiceObj.transcriptFailed = false;
                if (attachedVoice === voiceObj) {
                  const bodyEl = document.getElementById('rev-comment-body');
                  if (bodyEl) {
                    const existing = bodyEl.value.trim();
                    bodyEl.value = existing ? `${existing}\n${txRes.transcript}` : txRes.transcript;
                  }
                }
              } else {
                console.error(`[review/voice] transcribe failed status=${txRes?.status} code=${txRes?.transcriptionCode}: ${txRes?.transcriptionError || txRes?.error || 'unknown'}`);
                voiceObj.transcriptFailed = true;
              }
              if (attachedVoice === voiceObj) renderAttachedAudioChip();
            })
            .catch((err) => {
              console.error(`[review/voice] transcribe exception: ${err?.message || err}`);
              voiceObj.transcribing = false;
              voiceObj.transcriptFailed = true;
              if (attachedVoice === voiceObj) renderAttachedAudioChip();
            });
        };
        voiceObj.retryTranscribe = runBestEffortTranscribe;

        const runVoiceUpload = () => {
          voiceObj.uploading = true;
          voiceObj.transcribing = false;
          voiceObj.transcriptFailed = false;
          voiceObj.error = '';
          if (attachedVoice === voiceObj) renderAttachedAudioChip();

          const uploadPromise = (async () => {
            try {
              const directRes = await uploadVoiceDirectToR2({
                blob: cleanBlob,
                mimeType: cleanMime,
                projectId: project.id
              });
              if (directRes?.ok) return directRes;
              const isHardBlock =
                directRes?.status === 413 || Boolean(directRes?.feedbackClosed) || Boolean(directRes?.recalled);
              if (!isHardBlock) {
                console.warn('[review/voice] direct R2 PUT failed, falling back to server upload_only:', directRes?.error || directRes?.status);
                const fd = new FormData();
                fd.append('mode', 'upload_only');
                fd.append('audio', cleanBlob, 'voice-note.audio');
                fd.append('mimeType', cleanMime);
                fd.append('projectId', project.id);
                fd.append('versionId', activeVersion.id);
                fd.append('durationSec', String(recording.durationSec));
                return await uploadStudioVoiceNote(fd);
              }
              return directRes || { ok: false, error: 'Could not upload voice note.' };
            } catch (err) {
              console.error(`[review/voice] upload exception: ${err?.message || err}`);
              return { ok: false, error: err?.message || 'Could not upload voice note.' };
            }
          })();

          voiceObj.uploadPromise = uploadPromise;
          uploadPromise
            .then((res) => {
              if (!res?.ok || (!res.objectPath && !res.voiceR2Key)) {
                voiceObj.error = res?.error || 'Could not upload voice note.';
                console.error(`[review/voice] upload failed: ${voiceObj.error}`);
                if (attachedVoice === voiceObj) showToast(voiceObj.error, 'error');
                return;
              }
              voiceObj.error = '';
              voiceObj.objectPath = res.objectPath || '';
              voiceObj.voiceR2Key = res.voiceR2Key || '';
              voiceObj.voiceSizeBytes = Number.isFinite(Number(res.voiceSizeBytes)) ? Number(res.voiceSizeBytes) : null;
              voiceObj.durationSec = res.durationSec || recording.durationSec;
              voiceObj.signedUrl = res.signedUrl || '';
              voiceObj.uploading = false;
              // Upload finished ONCE -> now trigger tiny 180-byte JSON transcription (zero network contention!)
              runBestEffortTranscribe();
            })
            .catch((err) => {
              voiceObj.error = err?.message || 'Could not upload voice note.';
              console.error(`[review/voice] upload error: ${voiceObj.error}`);
              if (attachedVoice === voiceObj) showToast(voiceObj.error, 'error');
            })
            .finally(() => {
              voiceObj.uploading = false;
              if (attachedVoice === voiceObj) renderAttachedAudioChip();
            });
        };
        voiceObj.retryUpload = runVoiceUpload;

        attachedVoice = voiceObj;
        isTranscribingVoice = false;
        renderVoicePanel('idle');
        renderAttachedAudioChip();
        runVoiceUpload();
      },
      onError: (msg) => {
        isTranscribingVoice = false;
        renderVoicePanel('idle');
        showToast(msg, 'error');
      }
    });

    micBtn?.addEventListener('click', () => {
      autoPauseAndLock();
      activeRecorder?.start();
    });
  }

  document.getElementById('rev-drive-toast-retry')?.addEventListener('click', () => {
    activePlayer?.retryCustomPlayer?.();
  });

  document.getElementById('rev-drive-toast-close')?.addEventListener('click', () => {
    if (activeVersion) driveNoticeDismissedForVersionId = activeVersion.id;
    document.getElementById('rev-drive-toast')?.remove();
  });

  document.getElementById('rev-back-dashboard')?.addEventListener('click', (e) => {
    e.preventDefault();
    destroyProjectPlayer();
    resetComposerModeState();
    resetComposerAttachments();
    onBack();
  });

  document.getElementById('rev-share-btn')?.addEventListener('click', () => {
    openShareModal({
      detail,
      profile,
      onCollaboratorsChanged: (nextCollabs) => {
        detail.collaborators = nextCollabs;
        onDetailMutated?.(detail);
      }
    });
  });

  document.getElementById('rev-settings-btn')?.addEventListener('click', () => {
    openSettingsModal({
      project,
      activeVersion,
      versions: detail.versions || [],
      profile,
      capabilities,
      isCollaborator,
      onSaved: (patch) => {
        detail.project = { ...detail.project, ...patch };
        if (activeVersion && patch.status) activeVersion.status = patch.status;
        const titleEl = document.getElementById('rev-theater-title');
        if (titleEl && patch.title) titleEl.textContent = formatDeliverableTitle(patch.title);
        onDetailMutated?.(detail, { syncBundle: true });
      },
      onDeleted: () => {
        destroyProjectPlayer();
        resetComposerModeState();
        resetComposerAttachments();
        onBack();
      },
      onVersionDeleted: handleVersionDeleted
    });
  });

  document.getElementById('rev-activity-btn')?.addEventListener('click', () => {
    openProjectActivityModal(project);
  });

  document.getElementById('rev-approve-draft-btn')?.addEventListener('click', (e) => {
    if (!activeVersion || isCollaborator) return;
    if (!capabilities?.permissions?.can_approve_for_couple) {
      showToast('Approval permission required.', 'error');
      return;
    }

    const triggerBtn = e.currentTarget;
    const origTriggerHtml = triggerBtn ? triggerBtn.innerHTML : '';
    const openTeamNotesCount = detail.comments.filter(
      (c) => c.version_id === activeVersion.id && !c.parent_id && c.visibility === 'team_only' && !c.resolved
    ).length;

    const executePromote = async (modalBtn = null) => {
      if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.innerHTML = `<span class="review-btn-spinner" aria-hidden="true"></span><span>Approving...</span>`;
      }
      if (modalBtn) {
        modalBtn.disabled = true;
        modalBtn.innerHTML = `<span class="review-btn-spinner" aria-hidden="true"></span><span>Approving...</span>`;
      }
      const res = await promoteVersionToCoupleDraft({
        projectId: project.id,
        versionId: activeVersion.id,
        openTeamNotesCount
      });
      if (!res?.ok) {
        if (triggerBtn) {
          triggerBtn.disabled = false;
          triggerBtn.innerHTML = origTriggerHtml;
        }
        if (modalBtn) {
          modalBtn.disabled = false;
          modalBtn.textContent = 'Push to Couple';
        }
        showToast(res?.error || 'Could not approve cut for couple.', 'error');
        return;
      }
      closeReviewModal();
      if (res.version) {
        detail.versions = detail.versions.map((v) =>
          v.id === activeVersion.id
            ? { ...v, ...res.version, playback_url: res.version.playback_url || v.playback_url || '' }
            : v
        );
      }
      detail.project.status = 'approved';
      detail.project.share_role = 'client_view';
      onDetailMutated?.(detail, { syncBundle: true });
      showToast(`Approved as ${formatClientDraftLabel(res.version || activeVersion)}. Visible to couple.`, 'success');
      preserveScroll(() => onSwitchView?.());
    };

    if (openTeamNotesCount > 0) {
      mountReviewModal(`
        <h2 style="margin:0 0 8px;font-size:19px;font-weight:700;color:var(--ink,#f5f5f5);">Approve as ${escapeHtml(formatClientDraftLabel(activeVersion))}?</h2>
        <p style="margin:0 0 18px;font-size:13px;line-height:1.55;color:#a0a0a6;">
          There ${openTeamNotesCount === 1 ? 'is' : 'are'} <strong>${openTeamNotesCount} open Team note${openTeamNotesCount === 1 ? '' : 's'}</strong> on this cut. Team notes stay hidden from the couple - push to couple anyway?
        </p>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="review-acc-btn-dark" id="rev-aprv-cancel">Cancel</button>
          <button type="button" class="review-acc-btn-gold" id="rev-aprv-confirm">Push to Couple</button>
        </div>
      `);
      document.getElementById('rev-aprv-cancel')?.addEventListener('click', closeReviewModal);
      document.getElementById('rev-aprv-confirm')?.addEventListener('click', (ev) => {
        executePromote(ev.currentTarget);
      });
      return;
    }

    executePromote();
  });

  document.getElementById('rev-recall-draft-btn')?.addEventListener('click', () => {
    if (!activeVersion || isCollaborator || !activeVersion.approved_for_client_at) return;
    if (!capabilities?.permissions?.can_approve_for_couple) {
      showToast('Approval permission required.', 'error');
      return;
    }
    const draftLabel = formatClientDraftLabel(activeVersion);
    mountReviewModal(`
      <h2 style="margin:0 0 8px;font-size:19px;font-weight:700;color:var(--ink,#f5f5f5);">Recall "${escapeHtml(draftLabel)}" from Couple Portal?</h2>
      <p style="margin:0 0 14px;font-size:13px;line-height:1.55;color:#a0a0a6;">
        This immediately removes this cut from the couple's review link and moves the deliverable back to Internal Review. Any existing notes are preserved.
      </p>
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Reason (optional, e.g. Wrong export / audio sync fix)</label>
        <input class="field-input" id="rev-recall-reason" maxlength="300" placeholder="Optional note for the Activity log" />
      </div>
      <div id="rev-recall-err" style="display:none;color:#f87171;font-size:12.5px;margin-bottom:10px;"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
        <button type="button" class="review-acc-btn-dark" id="rev-recall-cancel">Cancel</button>
        <button type="button" class="review-btn review-btn--sm review-btn--danger-solid" id="rev-recall-confirm">Recall to Internal Review</button>
      </div>
    `);
    document.getElementById('rev-recall-cancel')?.addEventListener('click', closeReviewModal);
    document.getElementById('rev-recall-confirm')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const errEl = document.getElementById('rev-recall-err');
      const reason = String(document.getElementById('rev-recall-reason')?.value || '').trim();
      btn.disabled = true;
      btn.innerHTML = `<span class="review-btn-spinner" aria-hidden="true"></span><span>Recalling...</span>`;
      const res = await recallVersionFromCouple({
        projectId: project.id,
        versionId: activeVersion.id,
        reason
      });
      if (!res?.ok) {
        btn.disabled = false;
        btn.textContent = 'Recall to Internal Review';
        if (errEl) {
          errEl.textContent = res?.error || 'Could not recall cut from couple.';
          errEl.style.display = 'block';
        }
        return;
      }
      closeReviewModal();
      if (res.version) {
        detail.versions = detail.versions.map((v) =>
          v.id === activeVersion.id
            ? { ...v, ...res.version, playback_url: res.version.playback_url || v.playback_url || '' }
            : v
        );
      }
      detail.project.status = res.projectStatus || 'in_review';
      detail.project.share_role = res.shareRole || 'client_view';
      onDetailMutated?.(detail, { syncBundle: true });
      showToast(`Recalled ${draftLabel} back to Internal Review.`, 'success');
      preserveScroll(() => onSwitchView?.());
    });
  });

  document.getElementById('rev-markers-btn')?.addEventListener('click', () => {
    if (!activeVersion) return;
    openMarkerSyncModal({
      project,
      version: activeVersion,
      comments: detail.comments.filter((c) => c.version_id === activeVersion.id),
      onApplied: async () => {
        const nextDetail = await onSilentRefresh?.();
        if (nextDetail) {
          detail.comments = nextDetail.comments || detail.comments;
          refreshNotesPanelOnly();
        }
      }
    });
  });

  const openAddVer = () =>
    openAddVersionModal({
      project,
      versions: detail.versions,
      profile,
      onAdded: (newVer) => {
        detail.versions = sortVersionsByDraftDesc([newVer, ...detail.versions]);
        selectedVersionId = newVer.id;
        notesVersionId = newVer.id;
        resetComposerModeState();
        resetComposerAttachments();
        onDetailMutated?.(detail, { syncBundle: true });
        onSwitchView?.();
      },
      onCancelled: () => {
        const verSel = document.getElementById('rev-version-select');
        if (verSel && activeVersion) verSel.value = activeVersion.id;
      }
    });

  document.getElementById('rev-empty-add-version')?.addEventListener('click', openAddVer);
  document.getElementById('rev-add-ver-topbar-btn')?.addEventListener('click', openAddVer);

  const switchToVersion = (nextId) => {
    if (!nextId || nextId === selectedVersionId) return;
    selectedVersionId = nextId;
    notesVersionId = nextId;
    replyingToId = '';
    editingCommentId = '';
    confirmingDeleteId = '';
    resetComposerModeState();
    resetComposerAttachments();
    onSwitchView?.();
  };

  document.getElementById('rev-version-select')?.addEventListener('change', (e) => {
    switchToVersion(e.target.value);
  });

  document.getElementById('rev-jump-latest-version')?.addEventListener('click', () => {
    if (latestVersion) switchToVersion(latestVersion.id);
  });

  document.querySelectorAll('[data-cmt-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      commentFilter = btn.dataset.cmtFilter || 'all';
      document.querySelectorAll('[data-cmt-filter]').forEach((el) => {
        el.classList.toggle('is-active', el.dataset.cmtFilter === commentFilter);
      });
      refreshNotesPanelOnly();
    });
  });

  document.querySelectorAll('[data-audience-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      audienceFilter = btn.dataset.audienceFilter || 'all';
      document.querySelectorAll('[data-audience-filter]').forEach((el) => {
        el.classList.toggle('is-active', el.dataset.audienceFilter === audienceFilter);
      });
      refreshNotesPanelOnly();
    });
  });

  document.getElementById('rev-comment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeVersion) return;

    const submitBtn = document.getElementById('rev-comment-submit');
    const origSubmitHtml = submitBtn ? submitBtn.innerHTML : '+ Add note';
    const setSubmitSaving = (saving) => {
      if (!submitBtn) return;
      submitBtn.disabled = saving;
      submitBtn.innerHTML = saving
        ? `<span class="review-btn-spinner" aria-hidden="true"></span><span>Saving...</span>`
        : origSubmitHtml;
    };

    let tcSec = null;
    if (composerMode === 'timestamped') {
      if (activePlayer?.capabilities?.timeSync) {
        const cur = lockedTimecode !== null ? lockedTimecode : activePlayer.getCurrentTime();
        tcSec = Number(Math.max(0, cur).toFixed(3));
      } else {
        const tcRaw = document.getElementById('rev-tc-input')?.value || '';
        const parsedTc = parseTimecodeInput(tcRaw);
        if (Number.isNaN(parsedTc)) {
          showToast('Use mm:ss or hh:mm:ss for timecode.', 'error');
          return;
        }
        tcSec = parsedTc;
      }
    }

    const bodyEl = document.getElementById('rev-comment-body');
    const rawBody = String(bodyEl?.value || '').trim();
    if (!rawBody && !attachedVoice) {
      bodyEl?.focus();
      return;
    }

    const voiceObj = attachedVoice;
    let resolvedVoice = voiceObj;
    const isVoicePending = Boolean(voiceObj?.uploading && voiceObj?.uploadPromise);
    if (voiceObj && !isVoicePending && !voiceObj.objectPath && !voiceObj.voiceR2Key) {
      showToast(voiceObj.error || 'Voice note upload failed. Remove it and record again.', 'error');
      return;
    }

    const wsId = project.workspace_id || activeVersion.workspace_id;
    const authorRole = isCollaborator
      ? project.collaborator_role === 'senior_reviewer'
        ? 'studio_admin'
        : 'studio_editor'
      : profile.role === 'studio_editor'
        ? 'studio_editor'
        : 'studio_admin';

    // For voice comments, await R2 upload + Postgres INSERT before clearing composer
    // so a refresh never drops a comment and failures keep the user's draft intact.
    if (voiceObj) {
      setSubmitSaving(true);
      try {
        if (isVoicePending) {
          const upRes = await voiceObj.uploadPromise;
          if (!upRes?.ok || (!upRes.objectPath && !upRes.voiceR2Key)) {
            showToast(upRes?.error || 'Could not upload voice note.', 'error');
            setSubmitSaving(false);
            return;
          }
          resolvedVoice = {
            ...voiceObj,
            objectPath: upRes.objectPath || '',
            voiceR2Key: upRes.voiceR2Key || '',
            voiceSizeBytes: Number.isFinite(Number(upRes.voiceSizeBytes)) ? Number(upRes.voiceSizeBytes) : null,
            durationSec: upRes.durationSec || voiceObj.durationSec,
            signedUrl: upRes.signedUrl || '',
            transcript: voiceObj.transcript || upRes.transcript || '',
            transcriptEn: voiceObj.transcriptEn || upRes.transcriptEn || ''
          };
        }

        const finalBody = rawBody || (resolvedVoice.transcript || 'Voice note');
        const payload = {
          version_id: activeVersion.id,
          project_id: project.id,
          workspace_id: wsId,
          timecode_seconds: tcSec,
          author_user_id: profile.id,
          author_name: profile.name || profile.email || 'Studio',
          author_role: authorRole,
          author_type: 'team',
          visibility: 'team_only',
          body: finalBody,
          voice_note_duration_sec: resolvedVoice.durationSec,
          voice_note_transcript: resolvedVoice.transcript || ''
        };
        if (resolvedVoice.objectPath) payload.voice_note_url = resolvedVoice.objectPath;
        if (resolvedVoice.voiceR2Key) {
          payload.voice_r2_key = resolvedVoice.voiceR2Key;
          if (resolvedVoice.voiceSizeBytes) payload.voice_size_bytes = resolvedVoice.voiceSizeBytes;
        }
        if (resolvedVoice.transcriptEn) payload.transcript_en = resolvedVoice.transcriptEn;

        const res = await createReviewComment(payload);
        if (res.error || !res.comment) {
          showToast(res.error || 'Could not save voice note comment.', 'error');
          setSubmitSaving(false);
          return;
        }

        if (resolvedVoice.voiceR2Key) {
          completeR2VoiceUpload({
            objectKey: resolvedVoice.voiceR2Key,
            commentId: res.comment.id
          }).catch(() => null);
        }

        const localUrl = voiceObj.previewUrl || '';
        if (localUrl) {
          retainedPreviewUrls.add(localUrl);
          voiceObj.previewUrl = '';
        }
        const stableAudioUrl = localUrl || resolvedVoice.signedUrl || '';
        const finalComment = stableAudioUrl
          ? { ...res.comment, voice_note_signed_url: stableAudioUrl }
          : res.comment;

        detail.comments.push(finalComment);
        if (bodyEl) bodyEl.value = '';
        const tcInput = document.getElementById('rev-tc-input');
        if (tcInput) tcInput.value = '';
        lockedTimecode = null;
        resetComposerAttachments();
        renderAttachedAudioChip();
        notesVersionId = activeVersion.id;
        syncComposerModeUi();
        onDetailMutated?.(detail);
        refreshNotesPanelOnly();
      } catch (err) {
        showToast(err?.message || 'Could not save voice note comment.', 'error');
      } finally {
        setSubmitSaving(false);
      }
      return;
    }

    const tempId = `temp-${crypto.randomUUID ? crypto.randomUUID() : Date.now()}`;
    const optimisticComment = {
      id: tempId,
      _optimistic: true,
      _transcribing: false,
      version_id: activeVersion.id,
      project_id: project.id,
      workspace_id: wsId,
      parent_id: null,
      timecode_seconds: tcSec,
      author_user_id: profile.id,
      author_name: profile.name || profile.email || 'Studio',
      author_role: authorRole,
      author_type: 'team',
      visibility: 'team_only',
      body: rawBody,
      resolved: false,
      created_at: new Date().toISOString()
    };

    detail.comments.push(optimisticComment);
    if (bodyEl) bodyEl.value = '';
    const tcInput = document.getElementById('rev-tc-input');
    if (tcInput) tcInput.value = '';
    lockedTimecode = null;
    notesVersionId = activeVersion.id;
    syncComposerModeUi();
    onDetailMutated?.(detail);
    refreshNotesPanelOnly();

    const res = await createReviewComment({
      version_id: activeVersion.id,
      project_id: project.id,
      workspace_id: wsId,
      timecode_seconds: tcSec,
      author_user_id: profile.id,
      author_name: profile.name || profile.email || 'Studio',
      author_role: authorRole,
      author_type: 'team',
      visibility: 'team_only',
      body: rawBody
    });
    const idx = detail.comments.findIndex((c) => c.id === tempId);
    if (res.error || !res.comment) {
      if (idx >= 0) detail.comments.splice(idx, 1);
      if (bodyEl && rawBody && !bodyEl.value) bodyEl.value = rawBody;
      onDetailMutated?.(detail);
      refreshNotesPanelOnly();
      showToast(res.error || 'Could not save comment.', 'error');
      return;
    }
    if (idx >= 0) detail.comments[idx] = res.comment;
    onDetailMutated?.(detail);
    refreshNotesPanelOnly();
  });
}
