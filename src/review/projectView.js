import {
  createReviewComment,
  createReviewVersion,
  deleteReviewComment,
  toggleResolveComment,
  updateReviewCommentBody,
  updateReviewVersionStatus,
  uploadStudioVoiceNote
} from './api.js';
import { closeReviewModal, mountReviewModal, showToast } from './components.js';
import { openMarkerSyncModal } from './markerModal.js';
import { createPlayerController, renderVideoPlayerHtml } from './player.js';
import {
  escapeHtml,
  formatExpiryInfo,
  formatProviderLabel,
  formatTimecode,
  parseStreamVideoUrl,
  parseTimecodeInput,
  safeHttpUrl
} from './utils.js';
import { createVoiceRecorder, formatCountdown } from './voiceRecorder.js';

let activePlayer = null;
let activeRecorder = null;
let selectedVersionId = '';
let commentFilter = 'all'; // all | open | resolved
let replyingToId = '';
let editingCommentId = '';
let confirmingDeleteId = '';
let composerGeneral = false;
let lockedTimecode = null;
let userClearedLock = false;
let lastBoundVersionId = '';
let lastProjectId = '';
let driveNoticeDismissedForVersionId = '';
let attachedVoice = null; // { objectPath, durationSec, signedUrl, transcript, previewUrl }
let isTranscribingVoice = false;
let currentMiniAudio = null; // { audio, btn, fill, timeEl, duration }
let fallbackManualMode = false;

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

function resetLockState() {
  lockedTimecode = null;
  userClearedLock = false;
}

function getLatestVersion(versions = []) {
  return versions.reduce(
    (best, v) => (!best || (Number(v.version_number) || 0) > (Number(best.version_number) || 0) ? v : best),
    null
  );
}

function sortVersionsChronological(versions = []) {
  return [...versions].sort((a, b) => (Number(a.version_number) || 0) - (Number(b.version_number) || 0));
}

function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatMiniDuration(sec) {
  const n = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(n / 60);
  const s = n % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const MINI_PLAY_SVG = `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6,4 20,12 6,20"/></svg>`;
const MINI_PAUSE_SVG = `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4.5" height="16" rx="1"/><rect x="13.5" y="4" width="4.5" height="16" rx="1"/></svg>`;
const MIC_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>`;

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

function renderLockRowHtml() {
  if (fallbackManualMode) return '';
  if (lockedTimecode !== null) {
    return `
      <span class="review-lock-pill">
        <span>@ ${escapeHtml(formatTimecode(lockedTimecode))}</span>
        <button type="button" class="review-lock-pill-clear" id="rev-clear-lock" title="Switch to General note" aria-label="Clear locked timestamp">×</button>
      </span>
    `;
  }
  if (userClearedLock) {
    return `<span class="review-lock-general-text">General note</span>`;
  }
  return '';
}

function openShareModal({ project }) {
  const shareUrl = `${window.location.origin}/r/${project.slug}`;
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

  mountReviewModal(`
    <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:#f0f0f0;">Share</h2>
    <p style="margin:0 0 14px;font-size:13px;color:#9a9a9a;">${escapeHtml(project.title)}</p>
    <div class="field-group">
      <label class="field-label" style="color:#b5b5b5;">Review Link</label>
      <div class="review-share-modal-row">
        <input class="field-input" id="rev-share-url-input" value="${escapeHtml(shareUrl)}" readonly />
        <button type="button" class="review-btn review-btn--primary" id="rev-share-copy-btn">Copy</button>
      </div>
    </div>
    <div class="field-group" style="margin-bottom:10px;">
      <label class="field-label" style="color:#b5b5b5;">Couple PIN</label>
      <div class="review-pin-readonly-note">${pinHtml}</div>
    </div>
    ${
      expiry.label
        ? `<div style="font-size:11.5px;color:${expiry.isExpired ? '#f87171' : '#7c7c84'};margin-bottom:14px;">${escapeHtml(expiry.label)}</div>`
        : ''
    }
    <div style="display:flex;justify-content:flex-end;">
      <button type="button" class="review-btn" id="rev-share-close-btn">Done</button>
    </div>
  `);

  document.getElementById('rev-share-close-btn')?.addEventListener('click', closeReviewModal);
  document.getElementById('rev-share-url-input')?.addEventListener('click', (e) => e.currentTarget.select());
  document.getElementById('rev-share-copy-btn')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('Share link copied.', 'success');
    } catch {
      document.getElementById('rev-share-url-input')?.select();
      showToast(shareUrl);
    }
  });
}

export function destroyProjectPlayer() {
  stopMiniAudio();
  destroyVoiceRecorder();
  if (activePlayer) {
    activePlayer.destroy();
    activePlayer = null;
  }
}

function openAddVersionModal({ project, versions, profile, onAdded }) {
  const latest = getLatestVersion(versions);
  const nextNum = (Number(latest?.version_number) || 0) + 1;
  const defaultLabel = `v${nextNum}`;
  const inheritedVideoLabel = latest?.video_label || project.title || 'Film Cut';

  mountReviewModal(`
    <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:#f0f0f0;">Add Version</h2>
    <p style="margin:0 0 12px;font-size:13px;color:#9a9a9a;">${escapeHtml(project.title)}</p>
    <div class="review-next-cut-pill">Next cut: ${escapeHtml(defaultLabel)}</div>
    <div class="review-mode-tabs" role="tablist">
      <button type="button" class="review-mode-tab is-active" role="tab" aria-selected="true">Stream Link</button>
      <button type="button" class="review-mode-tab" role="tab" aria-selected="false" disabled title="Direct uploads are coming soon">
        Direct Upload — Coming soon
      </button>
    </div>
    <form id="rev-add-version-form">
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Video URL</label>
        <input class="field-input" id="av-url" placeholder="https://www.dropbox.com/scl/fi/... or Drive / Vimeo / YouTube URL" required />
        <div id="av-preview" style="font-size:11.5px;color:#767676;margin-top:6px;">Paste a Dropbox, Google Drive, Vimeo, YouTube, or direct MP4 URL.</div>
      </div>
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Cut Notes (Optional)</label>
        <textarea class="review-textarea" id="av-notes" placeholder="What changed in this cut..."></textarea>
      </div>
      <div id="av-error" style="display:none;color:#f87171;font-size:12.5px;margin-bottom:10px;"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="review-btn" id="av-cancel">Cancel</button>
        <button type="submit" class="review-btn review-btn--primary" id="av-submit">Add ${escapeHtml(defaultLabel)}</button>
      </div>
    </form>
  `);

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
      preview.style.color = '#fbbf24';
      preview.textContent = p.error;
    }
  });

  document.getElementById('av-cancel')?.addEventListener('click', closeReviewModal);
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
    const res = await createReviewVersion({
      project_id: project.id,
      workspace_id: project.workspace_id,
      uploaded_by: profile.id,
      version_number: nextNum,
      version_label: defaultLabel,
      video_label: inheritedVideoLabel,
      source_type: 'stream_link',
      source_provider: parsed.provider,
      source_url: parsed.canonicalUrl,
      storage_key: '',
      status: 'pending',
      notes
    });
    if (submitBtn) submitBtn.disabled = false;

    if (res.error) {
      showErr(res.error);
      return;
    }
    closeReviewModal();
    selectedVersionId = res.version.id;
    showToast(`Added ${defaultLabel}.`, 'success');
    if (typeof onAdded === 'function') onAdded(res.version);
  });
}

function renderMiniAudioPlayerHtml(srcUrl, durationSec) {
  const safeSrc = safeHttpUrl(srcUrl || '', { allowRelative: false });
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

function renderCommentEntry(comment, replies, { isTimestamped = false, canInteract = true } = {}) {
  const voiceUrl = safeHttpUrl(comment.voice_note_signed_url || '', { allowRelative: false });
  const hasVoice = Boolean(voiceUrl || comment.voice_note_url);
  const hasTranscript = Boolean(comment.voice_note_transcript && String(comment.voice_note_transcript).trim());
  const dateLabel = formatShortDate(comment.created_at);
  const isEditing = editingCommentId === comment.id;
  const isConfirmDelete = confirmingDeleteId === comment.id;

  return `
    <article class="review-note-entry ${comment.resolved ? 'is-resolved' : ''} ${isTimestamped ? 'is-timestamped' : ''}" data-comment-id="${escapeHtml(comment.id)}">
      <div class="review-note-head">
        <div class="review-note-head-left">
          ${
            isTimestamped
              ? `<button type="button" class="review-note-tc" data-seek-tc="${escapeHtml(comment.timecode_seconds)}">${escapeHtml(formatTimecode(comment.timecode_seconds))}</button>`
              : ''
          }
          <span class="review-note-author">${escapeHtml(comment.author_name)}</span>
        </div>
        <span class="review-note-date">${escapeHtml(comment.resolved ? 'Resolved' : dateLabel)}</span>
      </div>

      ${hasVoice ? `<div class="review-note-voice-label">${hasTranscript ? 'Voice note · transcribed' : 'Voice note'}</div>` : ''}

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
          : comment.body
            ? `<div class="review-note-text">${escapeHtml(comment.body)}</div>`
            : ''
      }

      ${voiceUrl ? renderMiniAudioPlayerHtml(voiceUrl, comment.voice_note_duration_sec) : ''}

      ${
        canInteract && !isEditing
          ? `
        <div class="review-note-actions">
          ${
            isConfirmDelete
              ? `<span class="review-delete-confirm">Delete? <button type="button" class="review-text-action is-danger" data-confirm-delete="${escapeHtml(comment.id)}">Yes</button> <button type="button" class="review-text-action" data-cancel-delete>No</button></span>`
              : `
            <button type="button" class="review-text-action" data-edit-comment="${escapeHtml(comment.id)}">Edit</button>
            <button type="button" class="review-text-action" data-delete-comment="${escapeHtml(comment.id)}">Delete</button>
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
                  <span class="review-note-reply-author">${escapeHtml(r.author_name)}</span>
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
        <form class="review-reply-form" data-parent-id="${escapeHtml(comment.id)}" data-parent-vis="${escapeHtml(comment.visibility || 'team_only')}">
          <input class="review-reply-input" placeholder="Write a reply..." required />
          <button type="submit" class="review-btn review-btn--sm review-btn--primary">Send</button>
          <button type="button" class="review-text-action" data-cancel-reply>Cancel</button>
        </form>`
          : ''
      }
    </article>
  `;
}

function renderNotesSectionsHtml(verComments, { isReadOnly = false } = {}) {
  const topComments = verComments.filter((c) => !c.parent_id);
  const repliesByParent = new Map();
  for (const c of verComments) {
    if (!c.parent_id) continue;
    if (!repliesByParent.has(c.parent_id)) repliesByParent.set(c.parent_id, []);
    repliesByParent.get(c.parent_id).push(c);
  }
  const filteredTop = topComments.filter((c) => {
    if (commentFilter === 'open') return !c.resolved;
    if (commentFilter === 'resolved') return c.resolved;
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
          ${general.map((c) => renderCommentEntry(c, repliesByParent.get(c.id) || [], { isTimestamped: false, canInteract: !isReadOnly })).join('')}
        </div>
      </section>
    `);
  }
  if (timestamped.length) {
    parts.push(`
      <section class="review-notes-section">
        <div class="review-notes-section-label">Timestamped (${timestamped.length})</div>
        <div class="review-notes-timeline">
          ${timestamped.map((c) => renderCommentEntry(c, repliesByParent.get(c.id) || [], { isTimestamped: true, canInteract: !isReadOnly })).join('')}
        </div>
      </section>
    `);
  }
  return parts.join('');
}

export function renderProjectView({ detail, backLabel = 'Projects' }) {
  const { project, versions = [], comments = [] } = detail;
  if (project.id !== lastProjectId) {
    lastProjectId = project.id;
    selectedVersionId = '';
    replyingToId = '';
    editingCommentId = '';
    confirmingDeleteId = '';
    composerGeneral = false;
    commentFilter = 'all';
    fallbackManualMode = false;
    resetLockState();
    resetComposerAttachments();
  }

  const latestVersion = getLatestVersion(versions);
  const chronoVersions = sortVersionsChronological(versions);
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || latestVersion || versions[0] || null;
  if (activeVersion) {
    if (lastBoundVersionId && lastBoundVersionId !== activeVersion.id) {
      resetLockState();
      resetComposerAttachments();
      editingCommentId = '';
      confirmingDeleteId = '';
      fallbackManualMode = false;
    }
    selectedVersionId = activeVersion.id;
    lastBoundVersionId = activeVersion.id;
  }

  const isReadOnlyVersion = Boolean(activeVersion && latestVersion && activeVersion.id !== latestVersion.id);
  const isDrive = activeVersion?.source_provider === 'google_drive';
  const showDriveNotice = Boolean(isDrive && driveNoticeDismissedForVersionId !== activeVersion?.id);
  const verComments = activeVersion ? comments.filter((c) => c.version_id === activeVersion.id) : [];
  const topCount = verComments.filter((c) => !c.parent_id).length;

  return `
    <main class="review-shell review-shell--theater">
      <div class="review-theater-header">
        <div class="review-theater-header-left">
          <button type="button" class="review-back-btn" id="rev-back-dashboard">← ${escapeHtml(backLabel)}</button>
          <h1 class="review-theater-title">${escapeHtml(project.title)}</h1>
        </div>
        <div class="review-theater-header-right">
          ${
            activeVersion
              ? `<select class="review-select review-status-select" id="rev-version-status" aria-label="Version status">
                  <option value="pending" ${activeVersion.status === 'pending' ? 'selected' : ''}>Pending</option>
                  <option value="changes_requested" ${activeVersion.status === 'changes_requested' ? 'selected' : ''}>Changes Requested</option>
                  <option value="approved" ${activeVersion.status === 'approved' ? 'selected' : ''}>Approved</option>
                </select>`
              : ''
          }
          ${activeVersion ? `<button type="button" class="review-btn review-btn--sm" id="rev-markers-btn">Export Notes</button>` : ''}
          <button type="button" class="review-btn review-btn--sm review-btn--primary" id="rev-share-btn">Share</button>
        </div>
      </div>

      <div class="review-ver-track" role="navigation" aria-label="Version timeline">
        ${chronoVersions
          .map((v, idx) => {
            const isActive = v.id === activeVersion?.id;
            const isApproved = v.status === 'approved';
            return `
              ${idx > 0 ? `<span class="review-ver-line" aria-hidden="true"></span>` : ''}
              <button
                type="button"
                class="review-ver-node ${isActive ? 'is-active' : ''} ${isApproved ? 'is-approved' : ''}"
                data-select-version="${escapeHtml(v.id)}"
              >
                <span class="review-ver-dot" aria-hidden="true"></span>
                <span>${escapeHtml(v.version_label)}</span>
              </button>`;
          })
          .join('')}
        <span class="review-ver-line review-ver-line--flex" aria-hidden="true"></span>
        <button type="button" class="review-ver-add" id="rev-add-version-btn">+ version</button>
      </div>

      <div class="review-theater">
        <div class="review-player-col">
          ${renderVideoPlayerHtml(activeVersion)}
        </div>

        <aside class="review-notes-flat">
          <div class="review-notes-head">
            <span class="review-notes-title" id="rev-notes-count">Notes (${topCount})</span>
            <div class="review-filter-links">
              <button type="button" class="review-filter-link ${commentFilter === 'all' ? 'is-active' : ''}" data-cmt-filter="all">All</button>
              <button type="button" class="review-filter-link ${commentFilter === 'open' ? 'is-active' : ''}" data-cmt-filter="open">Open</button>
              <button type="button" class="review-filter-link ${commentFilter === 'resolved' ? 'is-active' : ''}" data-cmt-filter="resolved">Resolved</button>
            </div>
          </div>

          <div class="review-notes-scroll" id="rev-notes-list">
            ${renderNotesSectionsHtml(verComments, { isReadOnly: isReadOnlyVersion })}
          </div>

          ${
            activeVersion
              ? isReadOnlyVersion
                ? `
              <div class="review-readonly-bar" id="rev-readonly-bar">
                <span>${escapeHtml(activeVersion.version_label)} is read-only.</span>
                <button type="button" class="review-readonly-link" id="rev-jump-latest-version">Add notes on ${escapeHtml(latestVersion.version_label)} →</button>
              </div>`
                : `
              <form class="review-composer-clean" id="rev-comment-form">
                <div id="rev-manual-fallback-row" hidden>
                  <div class="review-manual-row">
                    <input class="review-drive-input" id="rev-tc-input" placeholder="mm:ss" ${composerGeneral ? 'disabled' : ''} />
                    <label class="review-composer-toggle">
                      <input type="checkbox" id="rev-general-toggle" ${composerGeneral ? 'checked' : ''} />
                      <span>General</span>
                    </label>
                  </div>
                </div>
                <div class="review-lock-row" id="rev-lock-row" ${renderLockRowHtml() ? '' : 'hidden'}>${renderLockRowHtml()}</div>
                <textarea class="review-textarea review-textarea--clean" id="rev-comment-body" placeholder="Write a note..."></textarea>
                <div class="review-voice-panel" id="rev-voice-panel" hidden></div>
                <div class="review-composer-audio-chip" id="rev-attached-audio" hidden></div>
                <div class="review-composer-actions">
                  <button type="button" class="review-mic-icon-btn" id="rev-mic-btn" title="Record voice note (auto-transcribes)" aria-label="Record voice note">
                    ${MIC_SVG}
                  </button>
                  <button type="submit" class="review-btn review-btn--primary review-post-btn" id="rev-comment-submit">Post</button>
                </div>
              </form>`
              : ''
          }
        </aside>
      </div>

      ${
        showDriveNotice
          ? `
        <div class="review-drive-toast" id="rev-drive-toast" role="status">
          <span>Google Drive can be unreliable with large files.</span>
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
        timeEl.textContent = formatMiniDuration(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : declaredDur);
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
      a.play().catch(() => {
        showToast('Could not play voice note audio.', 'error');
      });
    });

    bar.addEventListener('click', (e) => {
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
  onBack,
  onDetailMutated,
  onSilentRefresh,
  onSwitchView
}) {
  const { project, versions = [], comments = [] } = detail;
  const latestVersion = getLatestVersion(versions);
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || latestVersion || versions[0] || null;
  const isReadOnlyVersion = Boolean(activeVersion && latestVersion && activeVersion.id !== latestVersion.id);
  const initialVerComments = activeVersion
    ? comments.filter((c) => c.version_id === activeVersion.id && !c.parent_id)
    : [];

  const syncManualFallbackRow = (supportsTimeSync) => {
    fallbackManualMode = !supportsTimeSync;
    const row = document.getElementById('rev-manual-fallback-row');
    if (row) row.hidden = Boolean(supportsTimeSync);
    refreshLockRow();
  };

  destroyProjectPlayer();
  if (activeVersion) {
    activePlayer = createPlayerController({
      version: activeVersion,
      comments: initialVerComments,
      onSelectComment: (commentId) => highlightCommentById(commentId),
      onCapabilitiesChange: (caps) => {
        syncManualFallbackRow(Boolean(caps?.timeSync));
      }
    });
    syncManualFallbackRow(Boolean(activePlayer.capabilities?.timeSync));
  }

  function refreshLockRow() {
    const row = document.getElementById('rev-lock-row');
    if (!row) return;
    const html = renderLockRowHtml();
    row.innerHTML = html;
    row.hidden = !html.trim();
    row.querySelector('#rev-clear-lock')?.addEventListener('click', () => {
      lockedTimecode = null;
      userClearedLock = true;
      refreshLockRow();
    });
  }
  refreshLockRow();

  const renderAttachedAudioChip = () => {
    const chip = document.getElementById('rev-attached-audio');
    if (!chip) return;
    if (!attachedVoice) {
      chip.hidden = true;
      chip.innerHTML = '';
      return;
    }
    const src = attachedVoice.signedUrl || attachedVoice.previewUrl || '';
    const durStr = formatMiniDuration(attachedVoice.durationSec);
    chip.hidden = false;
    chip.innerHTML = `
      <button type="button" class="review-chip-play" id="rev-chip-play" aria-label="Preview voice note">${MINI_PLAY_SVG}</button>
      <span class="review-chip-dur">${escapeHtml(durStr)}</span>
      <button type="button" class="review-chip-remove" id="rev-chip-remove" aria-label="Remove voice note" title="Remove audio">×</button>
    `;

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
    if (lockedTimecode !== null || userClearedLock) return;
    if (activePlayer.isPlaying?.()) {
      activePlayer.pause();
    }
    lockedTimecode = Number(activePlayer.getCurrentTime().toFixed(3));
    refreshLockRow();
  };

  document.getElementById('rev-comment-body')?.addEventListener('focus', autoPauseAndLock);

  const bindNotesListActions = () => {
    const listEl = document.getElementById('rev-notes-list');
    if (!listEl) return;

    bindMiniAudioPlayers(listEl);

    listEl.querySelectorAll('[data-seek-tc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sec = Number(btn.dataset.seekTc);
        if (activePlayer?.supportsTimeSync) activePlayer.seekTo(sec);
      });
    });

    listEl.querySelectorAll('[data-edit-comment]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingCommentId = btn.dataset.editComment || '';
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
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const commentId = form.dataset.editId;
        const nextBody = String(form.querySelector('textarea')?.value || '').trim();
        if (!commentId || !nextBody) return;
        const saveBtn = form.querySelector('button[type="submit"]');
        if (saveBtn) saveBtn.disabled = true;
        const res = await updateReviewCommentBody(commentId, nextBody);
        if (saveBtn) saveBtn.disabled = false;
        if (res.error) {
          showToast(res.error, 'error');
          return;
        }
        const target = detail.comments.find((c) => c.id === commentId);
        if (target) target.body = nextBody;
        editingCommentId = '';
        onDetailMutated?.(detail);
        refreshNotesPanelOnly();
        showToast('Note updated.', 'success');
      });
    });

    listEl.querySelectorAll('[data-delete-comment]').forEach((btn) => {
      btn.addEventListener('click', () => {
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
      btn.addEventListener('click', async () => {
        const commentId = btn.dataset.confirmDelete;
        if (!commentId) return;
        btn.disabled = true;
        const res = await deleteReviewComment(commentId);
        if (res.error) {
          btn.disabled = false;
          showToast(res.error, 'error');
          return;
        }
        stopMiniAudio();
        detail.comments = detail.comments.filter((c) => c.id !== commentId && c.parent_id !== commentId);
        confirmingDeleteId = '';
        onDetailMutated?.(detail);
        refreshNotesPanelOnly();
        showToast('Note deleted.', 'success');
      });
    });

    listEl.querySelectorAll('[data-reply-to]').forEach((btn) => {
      btn.addEventListener('click', () => {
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
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!activeVersion) return;
        const parentId = form.dataset.parentId;
        const parentVis = form.dataset.parentVis === 'public' ? 'public' : 'team_only';
        const input = form.querySelector('input');
        const body = String(input?.value || '').trim();
        if (!body) return;
        const sendBtn = form.querySelector('button[type="submit"]');
        if (sendBtn) sendBtn.disabled = true;
        const res = await createReviewComment({
          version_id: activeVersion.id,
          project_id: project.id,
          workspace_id: project.workspace_id,
          parent_id: parentId,
          author_user_id: profile.id,
          author_name: profile.name || profile.email || 'Studio',
          author_role: profile.role === 'studio_editor' ? 'studio_editor' : 'studio_admin',
          author_type: 'team',
          visibility: parentVis,
          body
        });
        if (sendBtn) sendBtn.disabled = false;
        if (res.error) {
          showToast(res.error, 'error');
          return;
        }
        detail.comments.push(res.comment);
        replyingToId = '';
        onDetailMutated?.(detail);
        refreshNotesPanelOnly();
      });
    });

    listEl.querySelectorAll('[data-toggle-resolve]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const commentId = btn.dataset.toggleResolve;
        const next = btn.dataset.nextResolved === '1';
        btn.disabled = true;
        const res = await toggleResolveComment(commentId, next, profile.id);
        btn.disabled = false;
        if (res.error) {
          showToast(res.error, 'error');
          return;
        }
        const target = detail.comments.find((c) => c.id === commentId);
        if (target) {
          target.resolved = next;
          target.resolved_at = next ? new Date().toISOString() : null;
          target.resolved_by = next ? profile.id : null;
        }
        onDetailMutated?.(detail);
        refreshNotesPanelOnly();
      });
    });
  };

  function refreshNotesPanelOnly() {
    const listEl = document.getElementById('rev-notes-list');
    const countEl = document.getElementById('rev-notes-count');
    const verComments = activeVersion ? detail.comments.filter((c) => c.version_id === activeVersion.id) : [];
    const topComments = verComments.filter((c) => !c.parent_id);
    if (countEl) countEl.textContent = `Notes (${topComments.length})`;
    if (listEl) {
      stopMiniAudio();
      listEl.innerHTML = renderNotesSectionsHtml(verComments, { isReadOnly: isReadOnlyVersion });
      bindNotesListActions();
    }
    activePlayer?.updateComments(topComments);
  }

  bindNotesListActions();

  // Unified Voice Note recorder: Stop auto-uploads & transcribes into composer textarea + audio chip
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
      onRecorded: async (recording) => {
        isTranscribingVoice = true;
        renderVoicePanel('transcribing', { durationSec: recording.durationSec });

        const fd = new FormData();
        fd.append('mode', 'transcribe');
        fd.append('audio', recording.blob, 'voice-note.audio');
        fd.append('mimeType', recording.mimeType);
        fd.append('projectId', project.id);
        fd.append('versionId', activeVersion.id);
        fd.append('durationSec', String(recording.durationSec));
        if (lockedTimecode !== null && lockedTimecode !== undefined) {
          fd.append('timecodeSeconds', String(lockedTimecode));
        }

        const res = await uploadStudioVoiceNote(fd);
        isTranscribingVoice = false;
        activeRecorder?.discard();

        if (!res.ok) {
          renderVoicePanel('idle');
          showToast(res.error || 'Could not upload or transcribe voice note.', 'error');
          return;
        }

        resetComposerAttachments();
        attachedVoice = {
          objectPath: res.objectPath || '',
          durationSec: res.durationSec || recording.durationSec,
          signedUrl: res.signedUrl || '',
          transcript: res.transcript || '',
          previewUrl: ''
        };

        const bodyEl = document.getElementById('rev-comment-body');
        if (bodyEl && res.transcript) {
          const existing = bodyEl.value.trim();
          bodyEl.value = existing ? `${existing}\n${res.transcript}` : res.transcript;
        }

        renderVoicePanel('idle');
        renderAttachedAudioChip();

        if (res.transcriptionStatus === 'ok' && res.transcript) {
          showToast('Transcribed. Review and click Post.', 'success');
        } else {
          const reason = res.transcriptionError ? ` (${res.transcriptionError})` : '';
          showToast(`Audio attached — transcription unavailable${reason}.`, 'error');
        }
        bodyEl?.focus();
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

  document.getElementById('rev-drive-toast-close')?.addEventListener('click', () => {
    if (activeVersion) driveNoticeDismissedForVersionId = activeVersion.id;
    document.getElementById('rev-drive-toast')?.remove();
  });

  document.getElementById('rev-back-dashboard')?.addEventListener('click', (e) => {
    e.preventDefault();
    destroyProjectPlayer();
    resetLockState();
    resetComposerAttachments();
    onBack();
  });

  document.getElementById('rev-share-btn')?.addEventListener('click', () => {
    openShareModal({ project });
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

  document.getElementById('rev-add-version-btn')?.addEventListener('click', () => {
    openAddVersionModal({
      project,
      versions: detail.versions,
      profile,
      onAdded: (newVer) => {
        detail.versions = [newVer, ...detail.versions].sort(
          (a, b) => (Number(b.version_number) || 0) - (Number(a.version_number) || 0)
        );
        selectedVersionId = newVer.id;
        resetLockState();
        resetComposerAttachments();
        onDetailMutated?.(detail, { syncBundle: true });
        onSwitchView?.();
      }
    });
  });

  document.querySelectorAll('[data-select-version]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextId = btn.dataset.selectVersion || '';
      if (!nextId || nextId === selectedVersionId) return;
      selectedVersionId = nextId;
      replyingToId = '';
      editingCommentId = '';
      confirmingDeleteId = '';
      resetLockState();
      resetComposerAttachments();
      onSwitchView?.();
    });
  });

  document.getElementById('rev-jump-latest-version')?.addEventListener('click', () => {
    if (!latestVersion) return;
    selectedVersionId = latestVersion.id;
    replyingToId = '';
    editingCommentId = '';
    confirmingDeleteId = '';
    resetLockState();
    resetComposerAttachments();
    onSwitchView?.();
  });

  document.getElementById('rev-version-status')?.addEventListener('change', async (e) => {
    if (!activeVersion) return;
    const status = e.target.value;
    const res = await updateReviewVersionStatus(activeVersion.id, project.id, status, profile.name || profile.email);
    if (res.error) {
      showToast(res.error, 'error');
      e.target.value = activeVersion.status;
      return;
    }
    activeVersion.status = status;
    detail.project.status = status;
    const activeNode = document.querySelector(`[data-select-version="${CSS.escape(activeVersion.id)}"]`);
    if (activeNode) activeNode.classList.toggle('is-approved', status === 'approved');
    onDetailMutated?.(detail, { syncBundle: true });
    showToast(`Marked ${status.replace('_', ' ')}.`, 'success');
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

  document.getElementById('rev-general-toggle')?.addEventListener('change', (e) => {
    composerGeneral = Boolean(e.target.checked);
    const input = document.getElementById('rev-tc-input');
    if (input) {
      input.disabled = composerGeneral;
      if (composerGeneral) input.value = '';
    }
  });

  document.getElementById('rev-comment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeVersion || isReadOnlyVersion || isTranscribingVoice) return;

    let tcSec = null;
    if (activePlayer?.capabilities?.timeSync) {
      tcSec = lockedTimecode;
    } else {
      const isGeneral = Boolean(document.getElementById('rev-general-toggle')?.checked);
      const tcRaw = isGeneral ? '' : document.getElementById('rev-tc-input')?.value || '';
      tcSec = isGeneral ? null : parseTimecodeInput(tcRaw);
      if (!isGeneral && Number.isNaN(tcSec)) {
        showToast('Use mm:ss or hh:mm:ss for timecode.', 'error');
        return;
      }
    }

    const bodyEl = document.getElementById('rev-comment-body');
    const body = String(bodyEl?.value || '').trim();
    if (!body && !attachedVoice) {
      bodyEl?.focus();
      return;
    }

    const btn = document.getElementById('rev-comment-submit');
    if (btn) btn.disabled = true;

    const payload = {
      version_id: activeVersion.id,
      project_id: project.id,
      workspace_id: project.workspace_id,
      timecode_seconds: tcSec,
      author_user_id: profile.id,
      author_name: profile.name || profile.email || 'Studio',
      author_role: profile.role === 'studio_editor' ? 'studio_editor' : 'studio_admin',
      author_type: 'team',
      visibility: 'team_only',
      body
    };
    if (attachedVoice?.objectPath) {
      payload.voice_note_url = attachedVoice.objectPath;
      payload.voice_note_duration_sec = attachedVoice.durationSec;
      payload.voice_note_transcript = attachedVoice.transcript || '';
    }

    const res = await createReviewComment(payload);
    if (btn) btn.disabled = false;
    if (res.error) {
      showToast(res.error, 'error');
      return;
    }

    const saved = attachedVoice?.signedUrl
      ? { ...res.comment, voice_note_signed_url: attachedVoice.signedUrl }
      : res.comment;
    detail.comments.push(saved);

    if (bodyEl) bodyEl.value = '';
    const tcInput = document.getElementById('rev-tc-input');
    if (tcInput) tcInput.value = '';
    resetLockState();
    resetComposerAttachments();
    refreshLockRow();
    renderAttachedAudioChip();
    onDetailMutated?.(detail);
    refreshNotesPanelOnly();
  });
}
