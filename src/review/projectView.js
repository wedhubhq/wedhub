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
let composerVisibility = 'public';
let lockedTimecode = null;
let userClearedLock = false;
let lastBoundVersionId = '';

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
        <span>Locked @ ${escapeHtml(formatTimecode(lockedTimecode))}</span>
        <button type="button" class="review-lock-pill-clear" id="rev-clear-lock" title="Clear timestamp to post as General Comment" aria-label="Clear locked timestamp">×</button>
      </span>
    `;
  }
  if (userClearedLock) {
    return `
      <span class="review-lock-pill review-lock-pill--general">General Comment (no timecode)</span>
      <button type="button" class="review-btn review-btn--sm" id="rev-relock-tc">+ Lock @ current</button>
    `;
  }
  return `
    <span style="font-size:11.5px;color:#767676;">Auto-pauses &amp; locks timestamp on focus</span>
    <button type="button" class="review-btn review-btn--sm" id="rev-relock-tc">+ Lock @ current</button>
  `;
}

export function destroyProjectPlayer() {
  destroyVoiceRecorder();
  if (activePlayer) {
    activePlayer.destroy();
    activePlayer = null;
  }
}

function openAddVersionModal({ project, versions, profile, onAdded }) {
  const nextNum = versions.reduce((max, v) => Math.max(max, Number(v.version_number) || 0), 0) + 1;
  const defaultLabel = `v${nextNum}`;

  mountReviewModal(`
    <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:#f0f0f0;">Add Version</h2>
    <p style="margin:0 0 14px;font-size:13px;color:#9a9a9a;">${escapeHtml(project.title)}</p>
    <div class="review-mode-tabs" role="tablist">
      <button type="button" class="review-mode-tab is-active" role="tab" aria-selected="true">Stream Link</button>
      <button type="button" class="review-mode-tab" role="tab" aria-selected="false" disabled title="Cloudflare R2 direct upload arrives in Step 4">
        Direct Upload — Coming in Step 4
      </button>
    </div>
    <form id="rev-add-version-form">
      <div class="grid-2" style="gap:10px;">
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Version Label</label>
          <input class="field-input" id="av-label" value="${escapeHtml(defaultLabel)}" maxlength="40" required />
        </div>
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Version #</label>
          <input class="field-input" type="number" id="av-num" value="${nextNum}" min="1" required />
        </div>
      </div>
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Video Label (Deliverable)</label>
        <input class="field-input" id="av-video-label" list="av-video-label-list" value="Highlight" maxlength="80" placeholder="Highlight, Teaser, Full Film..." required />
        <datalist id="av-video-label-list">
          <option value="Highlight"></option>
          <option value="Teaser"></option>
          <option value="Full Film"></option>
          <option value="Ceremony"></option>
          <option value="Reception"></option>
          <option value="Trailer"></option>
        </datalist>
      </div>
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Dropbox, Unlisted YouTube, Vimeo, Google Drive, or Direct MP4 URL</label>
        <input class="field-input" id="av-url" placeholder="https://www.dropbox.com/scl/fi/... or https://vimeo.com/123456789/..." required />
        <div id="av-preview" style="font-size:11.5px;color:#9a9a9a;margin-top:6px;">Paste a video link to validate it (Dropbox links are normalized to ?raw=1).</div>
      </div>
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Cut Notes (Optional)</label>
        <textarea class="review-textarea" id="av-notes" placeholder="What changed in this cut..."></textarea>
      </div>
      <div id="av-error" style="display:none;color:#f87171;font-size:12.5px;margin-bottom:10px;"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="review-btn" id="av-cancel">Cancel</button>
        <button type="submit" class="review-btn review-btn--primary" id="av-submit">Add Version</button>
      </div>
    </form>
  `);

  document.getElementById('av-url')?.addEventListener('input', (e) => {
    const preview = document.getElementById('av-preview');
    if (!preview) return;
    const p = parseStreamVideoUrl(e.target.value);
    if (p.ok) {
      preview.style.color = '#34d399';
      preview.textContent = `Detected: ${formatProviderLabel(p.provider)} (${p.supportsTimeSync ? 'auto timecode sync' : 'manual mm:ss timecode'})`;
    } else {
      preview.style.color = '#9a9a9a';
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

    const label = String(document.getElementById('av-label')?.value || '').trim();
    const videoLabel = String(document.getElementById('av-video-label')?.value || 'Highlight').trim() || 'Highlight';
    const num = Number(document.getElementById('av-num')?.value || nextNum);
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
      version_number: num,
      version_label: label,
      video_label: videoLabel,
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
    showToast(`Added ${label}.`, 'success');
    if (typeof onAdded === 'function') onAdded(res.version);
  });
}

function renderCommentThread(comment, replies, { canResolve = true } = {}) {
  const isGeneral = comment.timecode_seconds === null || comment.timecode_seconds === undefined;
  const isTeamOnly = comment.visibility === 'team_only';
  const voiceUrl = safeHttpUrl(comment.voice_note_signed_url || '', { allowRelative: false });
  const hasVoice = Boolean(voiceUrl || comment.voice_note_url);
  const showSeparateTranscript =
    Boolean(comment.voice_note_transcript) &&
    String(comment.voice_note_transcript).trim() !== String(comment.body || '').trim();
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
              ? `<button type="button" class="review-tc-chip" data-seek-tc="${escapeHtml(comment.timecode_seconds)}">${escapeHtml(formatTimecode(comment.timecode_seconds))}</button>`
              : `<span class="review-general-pill">General</span>`
          }
          ${isTeamOnly ? `<span class="review-vis-pill--team">Team Only</span>` : ''}
          ${comment.author_type === 'editor_import' || comment.is_locked ? `<span class="review-locked-pill">Editor Import</span>` : ''}
          <span class="review-comment-author">${escapeHtml(comment.author_name)}</span>
          <span class="review-comment-role">${escapeHtml(String(comment.author_role || '').replace(/_/g, ' '))}</span>
        </div>
        ${comment.resolved ? `<span class="review-status-pill review-status-pill--approved">Resolved</span>` : ''}
      </div>
      ${
        comment.body
          ? `<div class="review-comment-body">${escapeHtml(comment.body)}</div>`
          : hasVoice
            ? `<div class="review-voice-meta">Voice note (audio only${durLabel ? ` · ${escapeHtml(durLabel)}` : ''})</div>`
            : ''
      }
      ${voiceUrl ? `<audio class="review-voice-audio" controls preload="metadata" src="${escapeHtml(voiceUrl)}"></audio>` : ''}
      ${showSeparateTranscript ? `<div class="review-voice-transcript">${escapeHtml(comment.voice_note_transcript)}</div>` : ''}
      <div class="review-comment-actions">
        <button type="button" class="review-link-btn" data-reply-to="${escapeHtml(comment.id)}">Reply</button>
        ${
          canResolve
            ? `<button type="button" class="review-link-btn" data-toggle-resolve="${escapeHtml(comment.id)}" data-next-resolved="${comment.resolved ? '0' : '1'}">${comment.resolved ? 'Reopen' : 'Resolve'}</button>`
            : ''
        }
      </div>
      ${
        replies.length
          ? `<div class="review-reply-list">
              ${replies
                .map(
                  (r) => `
                <div class="review-reply-item">
                  ${r.short_code ? `<span class="review-code-pill" style="margin-right:4px;">#${escapeHtml(r.short_code)}</span>` : ''}
                  <strong style="color:#e3e3e3;">${escapeHtml(r.author_name)}</strong>
                  <span style="color:#767676;font-size:10.5px;"> · ${escapeHtml(String(r.author_role || '').replace(/_/g, ' '))}</span>
                  ${r.visibility === 'team_only' ? ` <span class="review-vis-pill--team">Team Only</span>` : ''}:
                  <span>${escapeHtml(r.body)}</span>
                </div>`
                )
                .join('')}
            </div>`
          : ''
      }
      ${
        replyingToId === comment.id
          ? `
        <form class="review-reply-form" data-parent-id="${escapeHtml(comment.id)}" data-parent-vis="${escapeHtml(comment.visibility || 'public')}" style="margin-top:8px;display:flex;gap:6px;">
          <input class="review-search-input" style="min-width:0;padding:6px 9px;font-size:12px;" placeholder="Write a reply..." required />
          <button type="submit" class="review-btn review-btn--sm review-btn--primary">Send</button>
          <button type="button" class="review-btn review-btn--sm" data-cancel-reply>Cancel</button>
        </form>`
          : ''
      }
    </div>
  `;
}

export function renderProjectView({ detail, backLabel = 'Projects' }) {
  const { project, versions = [], comments = [] } = detail;
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || versions[0] || null;
  if (activeVersion) {
    if (lastBoundVersionId && lastBoundVersionId !== activeVersion.id) resetLockState();
    selectedVersionId = activeVersion.id;
    lastBoundVersionId = activeVersion.id;
  }

  const verComments = activeVersion ? comments.filter((c) => c.version_id === activeVersion.id) : [];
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

  const shareUrl = `${window.location.origin}/r/${project.slug}`;
  const isDrive = activeVersion?.source_provider === 'google_drive';
  const shareRole = project.share_role === 'team_view' ? 'team_view' : 'client_view';
  const expiry = formatExpiryInfo(project.expires_at);

  return `
    <main class="review-shell review-shell--theater">
      <div class="review-theater-bar">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <button type="button" class="review-btn review-btn--sm" id="rev-back-dashboard">← ${escapeHtml(backLabel)}</button>
          <h1 style="margin:0;font-size:20px;font-weight:700;color:#f0f0f0;">${escapeHtml(project.title)}</h1>
          ${renderStatusBadge(activeVersion?.status || project.status)}
          <span class="review-share-pill ${shareRole === 'team_view' ? 'is-team' : ''}">${escapeHtml(formatShareRoleLabel(shareRole))}</span>
          ${
            expiry.label
              ? `<span class="review-expiry-pill ${expiry.isExpired ? 'review-expiry-pill--expired' : ''}">${escapeHtml(expiry.label)}</span>`
              : ''
          }
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${activeVersion ? `<button type="button" class="review-btn review-btn--sm" id="rev-markers-btn">Markers</button>` : ''}
          <button type="button" class="review-btn review-btn--sm" id="rev-copy-project-link" data-url="${escapeHtml(shareUrl)}">Copy Share Link</button>
          <button type="button" class="review-btn review-btn--sm review-btn--primary" id="rev-add-version-btn">+ Add Version</button>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
        <div class="review-version-tabs">
          ${
            versions.length
              ? versions
                  .map(
                    (v) => `
              <button type="button" class="review-version-tab ${v.id === activeVersion?.id ? 'is-active' : ''}" data-select-version="${escapeHtml(v.id)}">
                <span>${escapeHtml(v.video_label ? `${v.video_label} · ${v.version_label}` : v.version_label)}</span>
                ${renderStatusBadge(v.status)}
              </button>`
                  )
                  .join('')
              : `<span style="font-size:12.5px;color:#9a9a9a;">No versions yet</span>`
          }
        </div>
        ${
          activeVersion
            ? `
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="font-size:11.5px;color:#9a9a9a;">Version Status:</label>
            <select class="review-select" id="rev-version-status" style="padding:5px 10px;font-size:12px;">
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
                <strong style="color:#e3e3e3;">${escapeHtml(activeVersion.video_label ? `${activeVersion.video_label} · ${activeVersion.version_label}` : activeVersion.version_label)}</strong>
                · ${escapeHtml(formatProviderLabel(activeVersion.source_provider))}
                ${activeVersion.notes ? ` · ${escapeHtml(activeVersion.notes)}` : ''}
              </div>
              <div style="font-size:12px;color:#767676;" id="rev-live-tc">
                ${isDrive ? 'Manual MM:SS timestamps for Google Drive' : 'Space / K play · J / L ±5s · ← / → seek'}
              </div>
            </div>`
              : ''
          }
        </div>

        <aside class="review-comments-panel">
          <div class="review-comments-head">
            <strong style="font-size:13.5px;color:#f0f0f0;">Comments (${topComments.length})</strong>
            <div class="review-filter-tabs">
              <button type="button" class="review-filter-tab ${commentFilter === 'all' ? 'is-active' : ''}" data-cmt-filter="all">All</button>
              <button type="button" class="review-filter-tab ${commentFilter === 'open' ? 'is-active' : ''}" data-cmt-filter="open">Open</button>
              <button type="button" class="review-filter-tab ${commentFilter === 'resolved' ? 'is-active' : ''}" data-cmt-filter="resolved">Resolved</button>
            </div>
          </div>

          <div class="review-comment-list">
            ${
              filteredTop.length
                ? filteredTop.map((c) => renderCommentThread(c, repliesByParent.get(c.id) || [])).join('')
                : `<div style="font-size:12.5px;color:#767676;padding:18px 0;text-align:center;">No comments in this view.</div>`
            }
          </div>

          ${
            activeVersion
              ? `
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
                  : `<div class="review-lock-row" id="rev-lock-row">${renderLockRowHtml(false)}</div>`
              }
              <div class="review-composer-options">
                <span style="font-size:11px;color:#767676;">Visibility:</span>
                <select class="review-select" id="rev-comment-vis" style="padding:4px 8px;font-size:11.5px;">
                  <option value="public" ${composerVisibility === 'public' ? 'selected' : ''}>Public</option>
                  <option value="team_only" ${composerVisibility === 'team_only' ? 'selected' : ''}>Team Only</option>
                </select>
              </div>
              <textarea class="review-textarea" id="rev-comment-body" placeholder="${lockedTimecode === null && userClearedLock ? 'Leave a general note (no timecode)...' : 'Leave a timecoded note...'}" required></textarea>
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

export function bindProjectEvents({ detail, profile, onBack, onReload }) {
  const { project, versions = [], comments = [] } = detail;
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || versions[0] || null;
  const verComments = activeVersion ? comments.filter((c) => c.version_id === activeVersion.id && !c.parent_id) : [];

  destroyProjectPlayer();
  if (activeVersion) {
    activePlayer = createPlayerController({
      version: activeVersion,
      comments: verComments,
      onSelectComment: (commentId) => highlightCommentById(commentId),
      onManualTimestampLock: (sec) => {
        composerGeneral = false;
        const toggle = document.getElementById('rev-general-toggle');
        const input = document.getElementById('rev-tc-input');
        if (toggle) toggle.checked = false;
        if (input) {
          input.disabled = false;
          input.value = formatTimecode(sec);
        }
        document.getElementById('rev-comment-body')?.focus();
      }
    });
  }

  const refreshLockRow = () => {
    const row = document.getElementById('rev-lock-row');
    const bodyEl = document.getElementById('rev-comment-body');
    if (!row) return;
    row.innerHTML = renderLockRowHtml(false);
    if (bodyEl) {
      bodyEl.placeholder =
        lockedTimecode === null && userClearedLock ? 'Leave a general note (no timecode)...' : 'Leave a timecoded note...';
    }
    row.querySelector('#rev-clear-lock')?.addEventListener('click', () => {
      lockedTimecode = null;
      userClearedLock = true;
      refreshLockRow();
    });
    row.querySelector('#rev-relock-tc')?.addEventListener('click', () => {
      if (activePlayer?.capabilities?.timeSync) {
        activePlayer.pause();
        lockedTimecode = Number(activePlayer.getCurrentTime().toFixed(3));
        userClearedLock = false;
        refreshLockRow();
      }
    });
  };
  refreshLockRow();

  const autoPauseAndLock = () => {
    if (!activePlayer?.capabilities?.timeSync) return;
    if (lockedTimecode !== null || userClearedLock) return;
    activePlayer.pause();
    lockedTimecode = Number(activePlayer.getCurrentTime().toFixed(3));
    refreshLockRow();
  };

  const bodyTextarea = document.getElementById('rev-comment-body');
  bodyTextarea?.addEventListener('focus', autoPauseAndLock);
  bodyTextarea?.addEventListener('input', autoPauseAndLock);

  // Voice Note recorder wiring (respects project.max_voice_note_seconds)
  if (activeVersion) {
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

          const visibility = document.getElementById('rev-comment-vis')?.value === 'team_only' ? 'team_only' : 'public';
          const caption = String(document.getElementById('rev-comment-body')?.value || '').trim();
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
          destroyVoiceRecorder();
          resetLockState();
          showToast(
            res.transcriptionStatus === 'ok'
              ? 'Voice note posted with transcript.'
              : 'Voice note saved (audio only).',
            'success'
          );
          onReload();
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
      autoPauseAndLock();
      activeRecorder?.start();
    });
  }

  document.getElementById('rev-back-dashboard')?.addEventListener('click', () => {
    destroyProjectPlayer();
    resetLockState();
    onBack();
  });

  document.getElementById('rev-copy-project-link')?.addEventListener('click', async (e) => {
    const url = e.currentTarget.dataset.url || '';
    try {
      await navigator.clipboard.writeText(url);
      showToast('Share link copied.', 'success');
    } catch {
      showToast(url);
    }
  });

  document.getElementById('rev-markers-btn')?.addEventListener('click', () => {
    if (!activeVersion) return;
    openMarkerSyncModal({
      project,
      version: activeVersion,
      comments: comments.filter((c) => c.version_id === activeVersion.id),
      onApplied: () => onReload()
    });
  });

  document.getElementById('rev-add-version-btn')?.addEventListener('click', () => {
    openAddVersionModal({
      project,
      versions,
      profile,
      onAdded: () => onReload()
    });
  });

  document.querySelectorAll('[data-select-version]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedVersionId = btn.dataset.selectVersion;
      replyingToId = '';
      resetLockState();
      onReload({ localOnly: true });
    });
  });

  document.getElementById('rev-version-status')?.addEventListener('change', async (e) => {
    if (!activeVersion) return;
    const status = e.target.value;
    const res = await updateReviewVersionStatus(activeVersion.id, project.id, status, profile.name || profile.email);
    if (res.error) {
      showToast(res.error, 'error');
      return;
    }
    showToast(`Version marked ${status.replace('_', ' ')}.`, 'success');
    onReload();
  });

  document.querySelectorAll('[data-cmt-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      commentFilter = btn.dataset.cmtFilter;
      onReload({ localOnly: true });
    });
  });

  document.querySelectorAll('[data-seek-tc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sec = Number(btn.dataset.seekTc);
      if (activePlayer?.supportsTimeSync) {
        activePlayer.seekTo(sec);
      } else {
        showToast(`Jump to ${formatTimecode(sec)} in the player.`);
      }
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
      bodyEl.placeholder = composerGeneral ? 'Leave a general note (no timecode)...' : 'Leave a timecoded note...';
    }
  });

  document.getElementById('rev-comment-vis')?.addEventListener('change', (e) => {
    composerVisibility = e.target.value === 'team_only' ? 'team_only' : 'public';
  });

  document.getElementById('rev-comment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeVersion) return;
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
    const visibility = document.getElementById('rev-comment-vis')?.value === 'team_only' ? 'team_only' : 'public';
    const body = String(document.getElementById('rev-comment-body')?.value || '').trim();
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
    resetLockState();
    showToast('Comment posted.', 'success');
    onReload();
  });

  document.querySelectorAll('[data-reply-to]').forEach((btn) => {
    btn.addEventListener('click', () => {
      replyingToId = btn.dataset.replyTo;
      onReload({ localOnly: true });
    });
  });

  document.querySelectorAll('[data-cancel-reply]').forEach((btn) => {
    btn.addEventListener('click', () => {
      replyingToId = '';
      onReload({ localOnly: true });
    });
  });

  document.querySelectorAll('.review-reply-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeVersion) return;
      const parentId = form.dataset.parentId;
      const parentVis = form.dataset.parentVis === 'team_only' ? 'team_only' : 'public';
      const input = form.querySelector('input');
      const body = String(input?.value || '').trim();
      if (!body) return;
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
      if (res.error) {
        showToast(res.error, 'error');
        return;
      }
      replyingToId = '';
      showToast('Reply added.', 'success');
      onReload();
    });
  });

  document.querySelectorAll('[data-toggle-resolve]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.nextResolved === '1';
      const res = await toggleResolveComment(btn.dataset.toggleResolve, next, profile.id);
      if (res.error) {
        showToast(res.error, 'error');
        return;
      }
      showToast(next ? 'Comment resolved.' : 'Comment reopened.', 'success');
      onReload();
    });
  });
}
