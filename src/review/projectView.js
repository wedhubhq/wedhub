import {
  createReviewComment,
  createReviewVersion,
  toggleResolveComment,
  updateReviewVersionStatus,
  uploadStudioVoiceNote
} from './api.js';
import { closeReviewModal, mountReviewModal, renderStatusBadge, showToast } from './components.js';
import { openMarkerSyncModal } from './markerModal.js';
import { createPlayerController, renderVideoPlayerHtml } from './player.js';
import {
  escapeHtml,
  formatExpiryInfo,
  formatProviderLabel,
  formatShareRoleLabel,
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
let composerGeneral = false;
let composerShareWithCouple = false; // default false => internal team_only
let lockedTimecode = null;
let userClearedLock = false;
let lastBoundVersionId = '';
let lastProjectId = '';

function destroyVoiceRecorder() {
  if (activeRecorder) {
    activeRecorder.destroy();
    activeRecorder = null;
  }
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

function highlightCommentById(commentId) {
  if (!commentId) return;
  const el = document.querySelector(`[data-comment-id="${CSS.escape(commentId)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  el.classList.remove('is-highlighted');
  void el.offsetWidth;
  el.classList.add('is-highlighted');
  setTimeout(() => el.classList.remove('is-highlighted'), 1800);
}

function renderLockRowHtml(isDrive) {
  if (isDrive) return '';
  if (lockedTimecode !== null) {
    return `
      <span class="review-lock-pill">
        <span>@ ${escapeHtml(formatTimecode(lockedTimecode))}</span>
        <button type="button" class="review-lock-pill-clear" id="rev-clear-lock" title="Switch to General note" aria-label="Clear locked timestamp">×</button>
      </span>
    `;
  }
  if (userClearedLock) {
    return `<span class="review-lock-pill review-lock-pill--general">General note (no timestamp)</span>`;
  }
  return '';
}

function openShareModal({ project }) {
  const shareUrl = `${window.location.origin}/r/${project.slug}`;
  const hasVisiblePin = project.pin_mode === 'custom' && project.pin && project.pin !== '****';
  const pinHtml =
    project.pin_mode === 'couple_portal'
      ? `<strong>Shared from Couple Portal</strong>`
      : hasVisiblePin
        ? `<strong>PIN: ${escapeHtml(project.pin)}</strong> · Shared for this couple`
        : project.pin_mode === 'none'
          ? `No PIN required`
          : `<strong>PIN: Protected</strong> · Shared for this couple`;

  mountReviewModal(`
    <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:#f0f0f0;">Share Review Link</h2>
    <p style="margin:0 0 14px;font-size:13px;color:#9a9a9a;">${escapeHtml(project.title)}</p>
    <div class="field-group">
      <label class="field-label" style="color:#b5b5b5;">Review Link</label>
      <div class="review-share-modal-row">
        <input class="field-input" id="rev-share-url-input" value="${escapeHtml(shareUrl)}" readonly />
        <button type="button" class="review-btn review-btn--primary" id="rev-share-copy-btn">Copy</button>
      </div>
    </div>
    <div class="field-group" style="margin-bottom:14px;">
      <label class="field-label" style="color:#b5b5b5;">Couple PIN</label>
      <div class="review-pin-readonly-note">${pinHtml}</div>
    </div>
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
      const input = document.getElementById('rev-share-url-input');
      input?.select();
      showToast(shareUrl);
    }
  });
}

export function destroyProjectPlayer() {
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
        <input class="field-input" id="av-url" placeholder="https://www.dropbox.com/scl/fi/... or Vimeo / YouTube URL" required />
        <div id="av-preview" style="font-size:11.5px;color:#767676;margin-top:6px;">Paste a Dropbox, unlisted YouTube, Vimeo, Google Drive, or direct MP4 URL.</div>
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
      preview.textContent = 'Paste a Dropbox, unlisted YouTube, Vimeo, Google Drive, or direct MP4 URL.';
      return;
    }
    const p = parseStreamVideoUrl(val);
    if (p.ok) {
      preview.style.color = '#34d399';
      preview.textContent = `Detected: ${formatProviderLabel(p.provider)} (${p.supportsTimeSync ? 'auto timestamps' : 'manual timestamps'})`;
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

function renderCommentThread(comment, replies, { canInteract = true } = {}) {
  const isGeneral = comment.timecode_seconds === null || comment.timecode_seconds === undefined;
  const isTeamOnly = comment.visibility === 'team_only';
  const voiceUrl = safeHttpUrl(comment.voice_note_signed_url || '', { allowRelative: false });
  const hasVoice = Boolean(voiceUrl || comment.voice_note_url);
  const hasTranscript = Boolean(comment.voice_note_transcript && String(comment.voice_note_transcript).trim());
  const showSeparateTranscript =
    hasTranscript && String(comment.voice_note_transcript).trim() !== String(comment.body || '').trim();
  const durLabel =
    comment.voice_note_duration_sec !== null && comment.voice_note_duration_sec !== undefined
      ? `${Math.round(Number(comment.voice_note_duration_sec))}s`
      : '';
  return `
    <div class="review-comment-item ${comment.resolved ? 'is-resolved' : ''}" data-comment-id="${escapeHtml(comment.id)}">
      <div class="review-comment-top">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">
          ${comment.short_code ? `<span class="review-code-pill">#${escapeHtml(comment.short_code)}</span>` : ''}
          ${
            !isGeneral
              ? `<button type="button" class="review-tc-chip review-tc-chip--amber" data-seek-tc="${escapeHtml(comment.timecode_seconds)}">${escapeHtml(formatTimecode(comment.timecode_seconds))}</button>`
              : `<span class="review-general-pill">General</span>`
          }
          ${hasVoice ? `<span class="review-voice-badge">${hasTranscript ? 'Voice note · transcribed' : `Voice note${durLabel ? ` · ${escapeHtml(durLabel)}` : ''}`}</span>` : ''}
          ${isTeamOnly ? `<span class="review-vis-pill--team">Internal</span>` : ''}
          ${comment.author_type === 'editor_import' || comment.is_locked ? `<span class="review-locked-pill">Editor Import</span>` : ''}
          <span class="review-comment-author">${escapeHtml(comment.author_name)}</span>
        </div>
        ${comment.resolved ? `<span class="review-status-pill review-status-pill--approved">Resolved</span>` : ''}
      </div>
      ${
        comment.body
          ? `<div class="review-comment-body">${escapeHtml(comment.body)}</div>`
          : hasVoice
            ? `<div class="review-voice-meta">Audio note${durLabel ? ` · ${escapeHtml(durLabel)}` : ''}</div>`
            : ''
      }
      ${voiceUrl ? `<audio class="review-voice-audio" controls preload="metadata" src="${escapeHtml(voiceUrl)}"></audio>` : ''}
      ${showSeparateTranscript ? `<div class="review-voice-transcript">${escapeHtml(comment.voice_note_transcript)}</div>` : ''}
      ${
        canInteract
          ? `
        <div class="review-comment-actions">
          <button type="button" class="review-link-btn" data-reply-to="${escapeHtml(comment.id)}">Reply</button>
          <button type="button" class="review-link-btn" data-toggle-resolve="${escapeHtml(comment.id)}" data-next-resolved="${comment.resolved ? '0' : '1'}">${comment.resolved ? 'Reopen' : 'Resolve'}</button>
        </div>`
          : ''
      }
      ${
        replies.length
          ? `<div class="review-reply-list">
              ${replies
                .map(
                  (r) => `
                <div class="review-reply-item">
                  ${r.short_code ? `<span class="review-code-pill" style="margin-right:4px;">#${escapeHtml(r.short_code)}</span>` : ''}
                  <strong style="color:#e3e3e3;">${escapeHtml(r.author_name)}</strong>
                  ${r.visibility === 'team_only' ? ` <span class="review-vis-pill--team">Internal</span>` : ''}:
                  <span>${escapeHtml(r.body)}</span>
                </div>`
                )
                .join('')}
            </div>`
          : ''
      }
      ${
        canInteract && replyingToId === comment.id
          ? `
        <form class="review-reply-form" data-parent-id="${escapeHtml(comment.id)}" data-parent-vis="${escapeHtml(comment.visibility || 'team_only')}" style="margin-top:8px;display:flex;gap:6px;">
          <input class="review-search-input" style="min-width:0;padding:6px 9px;font-size:12px;" placeholder="Write a reply..." required />
          <button type="submit" class="review-btn review-btn--sm review-btn--primary">Send</button>
          <button type="button" class="review-btn review-btn--sm" data-cancel-reply>Cancel</button>
        </form>`
          : ''
      }
    </div>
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
    return `<div style="font-size:12.5px;color:#767676;padding:20px 0;text-align:center;">No notes in this view.</div>`;
  }

  const parts = [];
  if (general.length) {
    parts.push(`
      <div class="review-notes-section">
        <div class="review-notes-section-label">General (${general.length})</div>
        <div class="review-notes-group">
          ${general.map((c) => renderCommentThread(c, repliesByParent.get(c.id) || [], { canInteract: !isReadOnly })).join('')}
        </div>
      </div>
    `);
  }
  if (timestamped.length) {
    parts.push(`
      <div class="review-notes-section">
        <div class="review-notes-section-label">Timestamped (${timestamped.length})</div>
        <div class="review-timeline-list">
          ${timestamped.map((c) => renderCommentThread(c, repliesByParent.get(c.id) || [], { canInteract: !isReadOnly })).join('')}
        </div>
      </div>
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
    composerGeneral = false;
    composerShareWithCouple = false;
    commentFilter = 'all';
    resetLockState();
  }

  const latestVersion = getLatestVersion(versions);
  const chronoVersions = sortVersionsChronological(versions);
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || latestVersion || versions[0] || null;
  if (activeVersion) {
    if (lastBoundVersionId && lastBoundVersionId !== activeVersion.id) resetLockState();
    selectedVersionId = activeVersion.id;
    lastBoundVersionId = activeVersion.id;
  }

  const isReadOnlyVersion = Boolean(activeVersion && latestVersion && activeVersion.id !== latestVersion.id);
  const verComments = activeVersion ? comments.filter((c) => c.version_id === activeVersion.id) : [];
  const topCount = verComments.filter((c) => !c.parent_id).length;

  const isDrive = activeVersion?.source_provider === 'google_drive';
  const expiry = formatExpiryInfo(project.expires_at);

  return `
    <main class="review-shell review-shell--theater">
      <div class="review-theater-bar">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <button type="button" class="review-btn review-btn--sm" id="rev-back-dashboard">← ${escapeHtml(backLabel)}</button>
          <h1 style="margin:0;font-size:20px;font-weight:700;color:#f0f0f0;">${escapeHtml(project.title)}</h1>
          <span id="rev-project-status-badge">${renderStatusBadge(activeVersion?.status || project.status)}</span>
          ${
            expiry.label
              ? `<span class="review-expiry-pill ${expiry.isExpired ? 'review-expiry-pill--expired' : ''}">${escapeHtml(expiry.label)}</span>`
              : ''
          }
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${activeVersion ? `<button type="button" class="review-btn review-btn--sm" id="rev-markers-btn">Markers</button>` : ''}
          <button type="button" class="review-btn review-btn--sm review-btn--primary" id="rev-share-btn">Share</button>
        </div>
      </div>

      <div class="review-version-strip">
        <div class="review-version-timeline" aria-label="Version timeline">
          ${chronoVersions
            .map((v, idx) => {
              const isActive = v.id === activeVersion?.id;
              const isApproved = v.status === 'approved';
              return `
                ${idx > 0 ? `<span class="review-version-bullet" aria-hidden="true">•</span>` : ''}
                <button
                  type="button"
                  class="review-version-node ${isActive ? 'is-active' : ''} ${isApproved ? 'is-approved' : ''}"
                  data-select-version="${escapeHtml(v.id)}"
                >
                  <span class="review-version-node-dot" aria-hidden="true"></span>
                  <span>${escapeHtml(v.version_label)}</span>
                </button>`;
            })
            .join('')}
          ${chronoVersions.length > 0 ? `<span class="review-version-bullet" aria-hidden="true">•</span>` : ''}
          <button type="button" class="review-version-node review-version-node--add" id="rev-add-version-btn">+ Version</button>
        </div>
        ${
          activeVersion
            ? `
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="font-size:11.5px;color:#8c8c92;">Status</label>
            <select class="review-select" id="rev-version-status" style="padding:5px 34px 5px 10px;font-size:12px;">
              <option value="pending" ${activeVersion.status === 'pending' ? 'selected' : ''}>Pending</option>
              <option value="changes_requested" ${activeVersion.status === 'changes_requested' ? 'selected' : ''}>Changes Requested</option>
              <option value="approved" ${activeVersion.status === 'approved' ? 'selected' : ''}>Approved</option>
            </select>
          </div>`
            : ''
        }
      </div>

      <div class="review-theater">
        <div class="review-player-col">
          ${renderVideoPlayerHtml(activeVersion)}
          ${
            activeVersion
              ? `
            <div class="review-player-meta">
              <div style="font-size:12.5px;color:#9a9a9a;">
                <strong style="color:#e3e3e3;">${escapeHtml(activeVersion.version_label)}</strong>
                · ${escapeHtml(formatProviderLabel(activeVersion.source_provider))}
                ${activeVersion.notes ? ` · ${escapeHtml(activeVersion.notes)}` : ''}
              </div>
              <div style="font-size:11.5px;color:#767676;" id="rev-live-tc">
                ${isDrive ? 'Manual timestamps' : 'Space / K play · J / L ±5s · ← / → seek'}
              </div>
            </div>`
              : ''
          }
        </div>

        <aside class="review-comments-panel">
          <div class="review-comments-head">
            <strong style="font-size:13.5px;color:#f0f0f0;" id="rev-notes-count">Notes (${topCount})</strong>
            <div class="review-filter-tabs">
              <button type="button" class="review-filter-tab ${commentFilter === 'all' ? 'is-active' : ''}" data-cmt-filter="all">All</button>
              <button type="button" class="review-filter-tab ${commentFilter === 'open' ? 'is-active' : ''}" data-cmt-filter="open">Open</button>
              <button type="button" class="review-filter-tab ${commentFilter === 'resolved' ? 'is-active' : ''}" data-cmt-filter="resolved">Resolved</button>
            </div>
          </div>

          <div class="review-comment-list" id="rev-notes-list">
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
              <form class="review-composer" id="rev-comment-form">
                ${
                  isDrive
                    ? `
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <input class="review-search-input" id="rev-tc-input" placeholder="mm:ss" style="max-width:92px;min-width:0;padding:6px 8px;font-size:12px;font-variant-numeric:tabular-nums;" ${composerGeneral ? 'disabled' : ''} />
                    <label class="review-composer-toggle">
                      <input type="checkbox" id="rev-general-toggle" ${composerGeneral ? 'checked' : ''} />
                      <span>General</span>
                    </label>
                  </div>`
                    : (() => {
                        const lockHtml = renderLockRowHtml(false);
                        return `<div class="review-lock-row" id="rev-lock-row" ${lockHtml ? '' : 'hidden'}>${lockHtml}</div>`;
                      })()
                }
                <textarea class="review-textarea" id="rev-comment-body" placeholder="${lockedTimecode === null && userClearedLock ? 'Leave a general note...' : 'Click to pause & leave a note...'}" required></textarea>
                <label class="review-share-toggle">
                  <input type="checkbox" id="rev-share-couple-toggle" ${composerShareWithCouple ? 'checked' : ''} />
                  <span>Share with couple</span>
                </label>
                <div class="review-voice-panel" id="rev-voice-panel" hidden></div>
                <div class="review-composer-actions">
                  <button type="button" class="review-btn review-btn--sm review-mic-btn" id="rev-mic-btn" title="Record voice note (max ${escapeHtml(project.max_voice_note_seconds || 60)}s)">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>
                    <span>Voice Note</span>
                  </button>
                  <button type="submit" class="review-btn review-btn--primary" id="rev-comment-submit" style="flex:1;">Post Comment</button>
                </div>
              </form>`
              : ''
          }
        </aside>
      </div>
    </main>
  `;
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

  destroyProjectPlayer();
  if (activeVersion) {
    activePlayer = createPlayerController({
      version: activeVersion,
      comments: initialVerComments,
      onSelectComment: (commentId) => highlightCommentById(commentId)
    });
  }

  const refreshLockRow = () => {
    const row = document.getElementById('rev-lock-row');
    const bodyEl = document.getElementById('rev-comment-body');
    if (row) {
      row.innerHTML = renderLockRowHtml(false);
      row.hidden = !row.innerHTML.trim();
      row.querySelector('#rev-clear-lock')?.addEventListener('click', () => {
        lockedTimecode = null;
        userClearedLock = true;
        refreshLockRow();
      });
    }
    if (bodyEl) {
      bodyEl.placeholder =
        lockedTimecode === null && userClearedLock ? 'Leave a general note...' : 'Click to pause & leave a note...';
    }
  };
  refreshLockRow();

  // Strictly ONLY focusing/clicking inside the comment textarea auto-pauses playback & locks timestamp.
  const autoPauseAndLockOnTextareaFocus = () => {
    if (!activePlayer?.capabilities?.timeSync) return;
    if (lockedTimecode !== null || userClearedLock) return;
    if (activePlayer.isPlaying?.()) {
      activePlayer.pause();
    }
    lockedTimecode = Number(activePlayer.getCurrentTime().toFixed(3));
    refreshLockRow();
  };

  document.getElementById('rev-comment-body')?.addEventListener('focus', autoPauseAndLockOnTextareaFocus);

  const bindNotesListActions = () => {
    const listEl = document.getElementById('rev-notes-list');
    if (!listEl) return;

    listEl.querySelectorAll('[data-seek-tc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sec = Number(btn.dataset.seekTc);
        if (activePlayer?.supportsTimeSync) {
          activePlayer.seekTo(sec);
        } else {
          showToast(`Jump to ${formatTimecode(sec)} in the player.`);
        }
      });
    });

    listEl.querySelectorAll('[data-reply-to]').forEach((btn) => {
      btn.addEventListener('click', () => {
        replyingToId = btn.dataset.replyTo || '';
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
        showToast('Reply added.', 'success');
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
        showToast(next ? 'Note resolved.' : 'Note reopened.', 'success');
      });
    });
  };

  const refreshNotesPanelOnly = () => {
    const listEl = document.getElementById('rev-notes-list');
    const countEl = document.getElementById('rev-notes-count');
    const verComments = activeVersion ? detail.comments.filter((c) => c.version_id === activeVersion.id) : [];
    const topComments = verComments.filter((c) => !c.parent_id);
    if (countEl) countEl.textContent = `Notes (${topComments.length})`;
    if (listEl) {
      listEl.innerHTML = renderNotesSectionsHtml(verComments, { isReadOnly: isReadOnlyVersion });
      bindNotesListActions();
    }
    activePlayer?.updateComments(topComments);
  };

  bindNotesListActions();

  // Voice Note recorder wiring (never wipes player on submit)
  if (activeVersion && !isReadOnlyVersion) {
    const maxVoiceSec = Math.max(10, Math.min(300, Number(project.max_voice_note_seconds) || 60));
    const voicePanel = document.getElementById('rev-voice-panel');
    const micBtn = document.getElementById('rev-mic-btn');
    let submittingVoice = false;

    const renderVoicePanel = (recState, extra = {}) => {
      if (!voicePanel) return;
      if (recState === 'idle') {
        voicePanel.hidden = true;
        voicePanel.innerHTML = '';
        if (micBtn) micBtn.disabled = false;
        return;
      }
      voicePanel.hidden = false;
      if (micBtn) micBtn.disabled = recState === 'recording';

      if (recState === 'recording') {
        voicePanel.innerHTML = `
          <div class="review-voice-header">
            <span class="review-voice-status"><span class="review-voice-rec-dot"></span> Recording</span>
            <span class="review-voice-duration" id="rev-voice-timer">${escapeHtml(formatCountdown(extra.elapsed || 0, maxVoiceSec))}</span>
          </div>
          <div class="review-voice-meter"><div class="review-voice-meter-fill" id="rev-voice-level"></div></div>
          <div style="display:flex;justify-content:flex-end;gap:6px;">
            <button type="button" class="review-btn review-btn--sm" id="rev-voice-cancel">Cancel</button>
            <button type="button" class="review-btn review-btn--sm review-btn--warn" id="rev-voice-stop">Stop</button>
          </div>
        `;
        voicePanel.querySelector('#rev-voice-cancel')?.addEventListener('click', () => activeRecorder?.discard());
        voicePanel.querySelector('#rev-voice-stop')?.addEventListener('click', () => activeRecorder?.stop());
        return;
      }

      if (recState === 'recorded' && extra.recording) {
        const rec = extra.recording;
        voicePanel.innerHTML = `
          <div class="review-voice-header">
            <span class="review-voice-status">Voice preview</span>
            <span class="review-voice-duration">${escapeHtml(formatCountdown(rec.durationSec, maxVoiceSec))}</span>
          </div>
          <audio class="review-voice-audio" controls preload="metadata" src="${escapeHtml(rec.previewUrl)}"></audio>
          <div style="display:flex;justify-content:flex-end;gap:6px;">
            <button type="button" class="review-btn review-btn--sm" id="rev-voice-discard" ${submittingVoice ? 'disabled' : ''}>Discard / Re-record</button>
            <button type="button" class="review-btn review-btn--sm review-btn--primary" id="rev-voice-send" ${submittingVoice ? 'disabled' : ''}>
              ${submittingVoice ? 'Uploading & transcribing...' : 'Send Voice Note'}
            </button>
          </div>
        `;
        voicePanel.querySelector('#rev-voice-discard')?.addEventListener('click', () => activeRecorder?.discard());
        voicePanel.querySelector('#rev-voice-send')?.addEventListener('click', async () => {
          if (submittingVoice) return;
          submittingVoice = true;
          renderVoicePanel('recorded', { recording: rec });

          let tcSec = null;
          if (activePlayer?.capabilities?.timeSync) {
            tcSec = lockedTimecode;
          } else {
            const isGeneral = Boolean(document.getElementById('rev-general-toggle')?.checked);
            const rawTc = isGeneral ? '' : document.getElementById('rev-tc-input')?.value || '';
            const parsedTc = isGeneral ? null : parseTimecodeInput(rawTc);
            if (!isGeneral && Number.isNaN(parsedTc)) {
              submittingVoice = false;
              renderVoicePanel('recorded', { recording: rec });
              showToast('Use mm:ss or hh:mm:ss for timecode.', 'error');
              return;
            }
            tcSec = parsedTc;
          }

          const visibility = document.getElementById('rev-share-couple-toggle')?.checked ? 'public' : 'team_only';
          const bodyEl = document.getElementById('rev-comment-body');
          const caption = String(bodyEl?.value || '').trim();
          const fd = new FormData();
          fd.append('audio', rec.blob, 'voice-note.audio');
          fd.append('mimeType', rec.mimeType);
          fd.append('projectId', project.id);
          fd.append('versionId', activeVersion.id);
          fd.append('durationSec', String(rec.durationSec));
          fd.append('visibility', visibility);
          if (tcSec !== null && tcSec !== undefined) fd.append('timecodeSeconds', String(tcSec));
          if (caption) fd.append('caption', caption);

          const res = await uploadStudioVoiceNote(fd);
          submittingVoice = false;
          if (!res.ok) {
            renderVoicePanel('recorded', { recording: rec });
            showToast(res.error || 'Could not upload voice note.', 'error');
            return;
          }
          activeRecorder?.discard();
          if (res.comment) {
            detail.comments.push(res.comment);
            onDetailMutated?.(detail);
          }
          if (bodyEl) bodyEl.value = '';
          resetLockState();
          refreshLockRow();
          refreshNotesPanelOnly();
          showToast(
            res.transcriptionStatus === 'ok'
              ? 'Voice note posted with transcript.'
              : 'Voice note saved (audio only).',
            'success'
          );
        });
      }
    };

    activeRecorder = createVoiceRecorder({
      maxSeconds: maxVoiceSec,
      onStateChange: (next) => {
        if (next === 'idle') renderVoicePanel('idle');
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
      onRecorded: (recording) => renderVoicePanel('recorded', { recording }),
      onError: (msg) => showToast(msg, 'error')
    });

    micBtn?.addEventListener('click', () => {
      activeRecorder?.start();
    });
  }

  document.getElementById('rev-back-dashboard')?.addEventListener('click', (e) => {
    e.preventDefault();
    destroyProjectPlayer();
    resetLockState();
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
      resetLockState();
      onSwitchView?.();
    });
  });

  document.getElementById('rev-jump-latest-version')?.addEventListener('click', () => {
    if (!latestVersion) return;
    selectedVersionId = latestVersion.id;
    replyingToId = '';
    resetLockState();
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
    const badgeHost = document.getElementById('rev-project-status-badge');
    if (badgeHost) badgeHost.innerHTML = renderStatusBadge(status);
    const activeNode = document.querySelector(`[data-select-version="${CSS.escape(activeVersion.id)}"]`);
    if (activeNode) activeNode.classList.toggle('is-approved', status === 'approved');
    onDetailMutated?.(detail, { syncBundle: true });
    showToast(`Version marked ${status.replace('_', ' ')}.`, 'success');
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
    const bodyEl = document.getElementById('rev-comment-body');
    if (input) {
      input.disabled = composerGeneral;
      if (composerGeneral) input.value = '';
    }
    if (bodyEl) {
      bodyEl.placeholder = composerGeneral ? 'Leave a general note...' : 'Leave a timecoded note...';
    }
  });

  document.getElementById('rev-share-couple-toggle')?.addEventListener('change', (e) => {
    composerShareWithCouple = Boolean(e.target.checked);
  });

  document.getElementById('rev-comment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeVersion || isReadOnlyVersion) return;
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
    const visibility = document.getElementById('rev-share-couple-toggle')?.checked ? 'public' : 'team_only';
    const bodyEl = document.getElementById('rev-comment-body');
    const body = String(bodyEl?.value || '').trim();
    if (!body) return;

    const btn = document.getElementById('rev-comment-submit');
    if (btn) btn.disabled = true;
    const res = await createReviewComment({
      version_id: activeVersion.id,
      project_id: project.id,
      workspace_id: project.workspace_id,
      timecode_seconds: tcSec,
      author_user_id: profile.id,
      author_name: profile.name || profile.email || 'Studio',
      author_role: profile.role === 'studio_editor' ? 'studio_editor' : 'studio_admin',
      author_type: 'team',
      visibility,
      body
    });
    if (btn) btn.disabled = false;
    if (res.error) {
      showToast(res.error, 'error');
      return;
    }
    detail.comments.push(res.comment);
    if (bodyEl) bodyEl.value = '';
    const tcInput = document.getElementById('rev-tc-input');
    if (tcInput) tcInput.value = '';
    resetLockState();
    refreshLockRow();
    onDetailMutated?.(detail);
    refreshNotesPanelOnly();
    showToast('Note posted.', 'success');
  });
}
