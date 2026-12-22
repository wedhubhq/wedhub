import { postPublicComment, submitPublicApproval, unlockPublicProject, uploadPublicVoiceNote } from './api.js';
import { renderPinGateCard, renderStatusBadge, showToast } from './components.js';
import { createPlayerController, renderVideoPlayerHtml } from './player.js';
import {
  escapeHtml,
  formatProviderLabel,
  formatShareRoleLabel,
  formatTimecode,
  parseTimecodeInput,
  safeHttpUrl
} from './utils.js';
import { createVoiceRecorder, formatCountdown } from './voiceRecorder.js';

let publicPlayer = null;
let pubRecorder = null;
let selectedVersionId = '';
let guestName = '';
let guestEmail = '';
let replyingToId = '';
let pubGeneral = false;
let pubVisibility = 'public';
let pubLockedTimecode = null;
let pubUserClearedLock = false;
let pubLastVersionId = '';

function destroyPubRecorder() {
  if (pubRecorder) {
    pubRecorder.destroy();
    pubRecorder = null;
  }
}

function resetPubLockState() {
  pubLockedTimecode = null;
  pubUserClearedLock = false;
}

function highlightPubComment(commentId) {
  if (!commentId) return;
  const el = document.querySelector(`[data-comment-id="${CSS.escape(commentId)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  el.classList.remove('is-highlighted');
  void el.offsetWidth;
  el.classList.add('is-highlighted');
  setTimeout(() => el.classList.remove('is-highlighted'), 1800);
}

function renderPubLockRowHtml() {
  if (pubLockedTimecode !== null) {
    return `
      <span class="review-lock-pill">
        <span>Locked @ ${escapeHtml(formatTimecode(pubLockedTimecode))}</span>
        <button type="button" class="review-lock-pill-clear" id="pub-clear-lock" title="Clear timestamp to post as General Comment" aria-label="Clear locked timestamp">×</button>
      </span>
    `;
  }
  if (pubUserClearedLock) {
    return `
      <span class="review-lock-pill review-lock-pill--general">General Comment (no timecode)</span>
      <button type="button" class="review-btn review-btn--sm" id="pub-relock-tc">+ Lock @ current</button>
    `;
  }
  return `
    <span style="font-size:11.5px;color:#767676;">Auto-pauses &amp; locks timestamp on focus</span>
    <button type="button" class="review-btn review-btn--sm" id="pub-relock-tc">+ Lock @ current</button>
  `;
}

export function destroyPublicPlayer() {
  destroyPubRecorder();
  if (publicPlayer) {
    publicPlayer.destroy();
    publicPlayer = null;
  }
}

export function renderPublicView({ state }) {
  const { loading, error, locked, expired, header, unlocked, data, settings } = state;

  if (loading) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="pin-gate-card">
          <h1 style="margin:0 0 8px;font-size:20px;color:#f0f0f0;">Loading Review...</h1>
          <p style="margin:0;color:#9a9a9a;font-size:13px;">Preparing your screening link.</p>
        </div>
      </main>
    `;
  }

  if (expired) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="pin-gate-card">
          <h1 style="margin:0 0 8px;font-size:22px;color:#f0f0f0;">Review Link Expired</h1>
          <p style="margin:0;color:#9a9a9a;font-size:13px;">${escapeHtml(error || 'This review link has expired. Ask your filmmaker for an updated link.')}</p>
        </div>
      </main>
    `;
  }

  if (!header && error) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="pin-gate-card">
          <h1 style="margin:0 0 8px;font-size:22px;color:#f0f0f0;">Review Link Not Found</h1>
          <p style="margin:0;color:#9a9a9a;font-size:13px;">${escapeHtml(error)}</p>
        </div>
      </main>
    `;
  }

  if (!unlocked) {
    const subParts = [];
    if (header?.coupleNames) subParts.push(header.coupleNames);
    if (header?.clientName) subParts.push(header.clientName);
    const sub = subParts.length
      ? `${subParts.join(' · ')} — Enter your PIN to watch and leave notes.`
      : 'Enter your PIN to watch and leave notes.';
    return `
      <main class="review-shell review-shell--narrow">
        ${renderPinGateCard({
          title: header?.title || 'Wedding Film Review',
          subtitle: sub,
          error,
          locked
        })}
      </main>
    `;
  }

  const { project, versions = [], comments = [] } = data;
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || versions[0] || null;
  if (activeVersion) {
    if (pubLastVersionId && pubLastVersionId !== activeVersion.id) resetPubLockState();
    selectedVersionId = activeVersion.id;
    pubLastVersionId = activeVersion.id;
  }

  const verComments = activeVersion ? comments.filter((c) => c.version_id === activeVersion.id) : [];
  const topComments = verComments.filter((c) => !c.parent_id);
  const repliesByParent = new Map();
  for (const c of verComments) {
    if (!c.parent_id) continue;
    if (!repliesByParent.has(c.parent_id)) repliesByParent.set(c.parent_id, []);
    repliesByParent.get(c.parent_id).push(c);
  }
  const showApproval = settings?.visibility_toggles?.showGuestApprovalButton !== false;
  const isDrive = activeVersion?.source_provider === 'google_drive';
  const isTeamView = project.shareRole === 'team_view';

  return `
    <main class="review-shell review-shell--theater">
      <div class="review-theater-bar">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <h1 style="margin:0;font-size:20px;font-weight:700;color:#f0f0f0;">${escapeHtml(project.title)}</h1>
          ${renderStatusBadge(activeVersion?.status || project.status)}
          ${isTeamView ? `<span class="review-share-pill is-team">${escapeHtml(formatShareRoleLabel('team_view'))}</span>` : ''}
          ${project.coupleNames ? `<span style="font-size:12.5px;color:#9a9a9a;">${escapeHtml(project.coupleNames)}</span>` : ''}
        </div>
        ${
          activeVersion && showApproval
            ? `
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button type="button" class="review-btn review-btn--sm review-btn--warn" id="pub-req-changes">Request Changes</button>
            <button type="button" class="review-btn review-btn--sm review-btn--approve" id="pub-approve-cut">Approve Cut</button>
          </div>`
            : ''
        }
      </div>

      ${
        versions.length > 1
          ? `
        <div class="review-version-tabs" style="margin-bottom:14px;">
          ${versions
            .map(
              (v) => `
            <button type="button" class="review-version-tab ${v.id === activeVersion?.id ? 'is-active' : ''}" data-pub-version="${escapeHtml(v.id)}">
              <span>${escapeHtml(v.video_label ? `${v.video_label} · ${v.version_label}` : v.version_label)}</span>
              ${renderStatusBadge(v.status)}
            </button>`
            )
            .join('')}
        </div>`
          : ''
      }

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
              <div style="font-size:12px;color:#767676;" id="pub-live-tc">
                ${isDrive ? 'Manual MM:SS timestamps for Google Drive' : 'Space / K play · J / L ±5s · ← / → seek'}
              </div>
            </div>`
              : ''
          }
        </div>

        <aside class="review-comments-panel">
          <div class="review-comments-head">
            <strong style="font-size:13.5px;color:#f0f0f0;">Notes (${topComments.length})</strong>
          </div>
          <div class="review-comment-list">
            ${
              topComments.length
                ? topComments
                    .map((c) => {
                      const replies = repliesByParent.get(c.id) || [];
                      const isGeneral = c.timecode_seconds === null || c.timecode_seconds === undefined;
                      const voiceUrl = safeHttpUrl(c.voice_note_signed_url || '', { allowRelative: false });
                      const hasVoice = Boolean(voiceUrl || c.voice_note_url);
                      const showSeparateTranscript =
                        Boolean(c.voice_note_transcript) &&
                        String(c.voice_note_transcript).trim() !== String(c.body || '').trim();
                      const durLabel =
                        c.voice_note_duration_sec !== null && c.voice_note_duration_sec !== undefined
                          ? `${Math.round(Number(c.voice_note_duration_sec))}s`
                          : '';
                      return `
                        <div class="review-comment-item ${c.resolved ? 'is-resolved' : ''}" data-comment-id="${escapeHtml(c.id)}">
                          <div class="review-comment-top">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              ${c.short_code ? `<span class="review-code-pill">#${escapeHtml(c.short_code)}</span>` : ''}
                              ${
                                !isGeneral
                                  ? `<button type="button" class="review-tc-chip" data-pub-seek="${escapeHtml(c.timecode_seconds)}">${escapeHtml(formatTimecode(c.timecode_seconds))}</button>`
                                  : `<span class="review-general-pill">General</span>`
                              }
                              ${isTeamView && c.visibility === 'team_only' ? `<span class="review-vis-pill--team">Team Only</span>` : ''}
                              <span class="review-comment-author">${escapeHtml(c.author_name)}</span>
                            </div>
                            ${c.resolved ? `<span class="review-status-pill review-status-pill--approved">Resolved</span>` : ''}
                          </div>
                          ${
                            c.body
                              ? `<div class="review-comment-body">${escapeHtml(c.body)}</div>`
                              : hasVoice
                                ? `<div class="review-voice-meta">Voice note (audio only${durLabel ? ` · ${escapeHtml(durLabel)}` : ''})</div>`
                                : ''
                          }
                          ${voiceUrl ? `<audio class="review-voice-audio" controls preload="metadata" src="${escapeHtml(voiceUrl)}"></audio>` : ''}
                          ${showSeparateTranscript ? `<div class="review-voice-transcript">${escapeHtml(c.voice_note_transcript)}</div>` : ''}
                          <div class="review-comment-actions">
                            <button type="button" class="review-link-btn" data-pub-reply="${escapeHtml(c.id)}">Reply</button>
                          </div>
                          ${
                            replies.length
                              ? `<div class="review-reply-list">
                                  ${replies
                                    .map(
                                      (r) => `<div class="review-reply-item">${r.short_code ? `<span class="review-code-pill" style="margin-right:4px;">#${escapeHtml(r.short_code)}</span>` : ''}<strong style="color:#e3e3e3;">${escapeHtml(r.author_name)}</strong>${isTeamView && r.visibility === 'team_only' ? ` <span class="review-vis-pill--team">Team Only</span>` : ''}: ${escapeHtml(r.body)}</div>`
                                    )
                                    .join('')}
                                </div>`
                              : ''
                          }
                          ${
                            replyingToId === c.id
                              ? `
                            <form class="pub-reply-form" data-parent-id="${escapeHtml(c.id)}" data-parent-vis="${escapeHtml(c.visibility || 'public')}" style="margin-top:8px;display:flex;gap:6px;">
                              <input class="review-search-input" style="min-width:0;padding:6px 9px;font-size:12px;" placeholder="Write a reply..." required />
                              <button type="submit" class="review-btn review-btn--sm review-btn--primary">Send</button>
                            </form>`
                              : ''
                          }
                        </div>`;
                    })
                    .join('')
                : `<div style="font-size:12.5px;color:#767676;padding:18px 0;text-align:center;">No notes yet. Leave the first timestamp note below.</div>`
            }
          </div>

          ${
            activeVersion
              ? `
            <form class="review-composer" id="pub-comment-form">
              <div style="display:flex;gap:8px;">
                <input class="review-search-input" id="pub-author-name" placeholder="Your name" value="${escapeHtml(guestName)}" style="min-width:0;padding:6px 8px;font-size:12px;" required />
                <input class="review-search-input" type="email" id="pub-guest-email" placeholder="Email (optional)" value="${escapeHtml(guestEmail)}" style="min-width:0;padding:6px 8px;font-size:12px;" />
              </div>
              ${
                isDrive
                  ? `
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <input class="review-search-input" id="pub-tc-input" placeholder="mm:ss" style="max-width:86px;min-width:0;padding:6px 8px;font-size:12px;font-variant-numeric:tabular-nums;" ${pubGeneral ? 'disabled' : ''} />
                  <label class="review-composer-toggle">
                    <input type="checkbox" id="pub-general-toggle" ${pubGeneral ? 'checked' : ''} />
                    <span>General</span>
                  </label>
                </div>`
                  : `<div class="review-lock-row" id="pub-lock-row">${renderPubLockRowHtml()}</div>`
              }
              ${
                isTeamView
                  ? `
                <div class="review-composer-options">
                  <span style="font-size:11px;color:#767676;">Visibility:</span>
                  <select class="review-select" id="pub-comment-vis" style="padding:4px 8px;font-size:11.5px;">
                    <option value="public" ${pubVisibility === 'public' ? 'selected' : ''}>Public</option>
                    <option value="team_only" ${pubVisibility === 'team_only' ? 'selected' : ''}>Team Only</option>
                  </select>
                </div>`
                  : ''
              }
              <textarea class="review-textarea" id="pub-comment-body" placeholder="${pubLockedTimecode === null && pubUserClearedLock ? 'Add a general note (no timecode)...' : 'Add your note...'}" required></textarea>
              <div class="review-voice-panel" id="pub-voice-panel" hidden></div>
              <div class="review-composer-actions">
                <button type="button" class="review-btn review-btn--sm review-mic-btn" id="pub-mic-btn" title="Record voice note (max ${escapeHtml(project.maxVoiceNoteSeconds || 60)}s)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>
                  <span>Voice Note</span>
                </button>
                <button type="submit" class="review-btn review-btn--primary" id="pub-comment-submit" style="flex:1;">Post Note</button>
              </div>
            </form>`
              : ''
          }
        </aside>
      </div>
    </main>
  `;
}

export function bindPublicEvents({ slug, state, onStateChange }) {
  destroyPublicPlayer();

  if (!state.unlocked) {
    document.getElementById('review-pin-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = String(document.getElementById('review-pin-input')?.value || '').trim();
      const res = await unlockPublicProject(slug, pin);
      if (!res.ok) {
        onStateChange({
          ...state,
          error: res.error || 'Incorrect PIN.',
          locked: Boolean(res.locked),
          expired: Boolean(res.expired || res.status === 410)
        });
        return;
      }
      onStateChange({
        ...state,
        pin,
        unlocked: true,
        error: '',
        locked: false,
        data: { project: res.project, versions: res.versions || [], comments: res.comments || [] },
        settings: res.settings || state.settings
      });
    });
    return;
  }

  const versions = state.data?.versions || [];
  const comments = state.data?.comments || [];
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || versions[0] || null;
  const verComments = activeVersion ? comments.filter((c) => c.version_id === activeVersion.id && !c.parent_id) : [];

  if (activeVersion) {
    publicPlayer = createPlayerController({
      version: activeVersion,
      comments: verComments,
      onSelectComment: (commentId) => highlightPubComment(commentId),
      onManualTimestampLock: (sec) => {
        pubGeneral = false;
        const toggle = document.getElementById('pub-general-toggle');
        const input = document.getElementById('pub-tc-input');
        if (toggle) toggle.checked = false;
        if (input) {
          input.disabled = false;
          input.value = formatTimecode(sec);
        }
        document.getElementById('pub-comment-body')?.focus();
      }
    });
  }

  const refreshPubLockRow = () => {
    const row = document.getElementById('pub-lock-row');
    const bodyEl = document.getElementById('pub-comment-body');
    if (!row) return;
    row.innerHTML = renderPubLockRowHtml();
    if (bodyEl) {
      bodyEl.placeholder =
        pubLockedTimecode === null && pubUserClearedLock ? 'Add a general note (no timecode)...' : 'Add your note...';
    }
    row.querySelector('#pub-clear-lock')?.addEventListener('click', () => {
      pubLockedTimecode = null;
      pubUserClearedLock = true;
      refreshPubLockRow();
    });
    row.querySelector('#pub-relock-tc')?.addEventListener('click', () => {
      if (publicPlayer?.capabilities?.timeSync) {
        publicPlayer.pause();
        pubLockedTimecode = Number(publicPlayer.getCurrentTime().toFixed(3));
        pubUserClearedLock = false;
        refreshPubLockRow();
      }
    });
  };
  refreshPubLockRow();

  const autoPauseAndLockPub = () => {
    if (!publicPlayer?.capabilities?.timeSync) return;
    if (pubLockedTimecode !== null || pubUserClearedLock) return;
    publicPlayer.pause();
    pubLockedTimecode = Number(publicPlayer.getCurrentTime().toFixed(3));
    refreshPubLockRow();
  };

  const pubBodyTextarea = document.getElementById('pub-comment-body');
  pubBodyTextarea?.addEventListener('focus', autoPauseAndLockPub);
  pubBodyTextarea?.addEventListener('input', autoPauseAndLockPub);

  if (activeVersion) {
    const maxVoiceSec = Math.max(10, Math.min(300, Number(state.data?.project?.maxVoiceNoteSeconds) || 60));
    const voicePanel = document.getElementById('pub-voice-panel');
    const micBtn = document.getElementById('pub-mic-btn');
    let submittingVoice = false;

    const renderPubVoicePanel = (recState, extra = {}) => {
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
            <span class="review-voice-duration" id="pub-voice-timer">${escapeHtml(formatCountdown(extra.elapsed || 0, maxVoiceSec))}</span>
          </div>
          <div class="review-voice-meter"><div class="review-voice-meter-fill" id="pub-voice-level"></div></div>
          <div style="display:flex;justify-content:flex-end;gap:6px;">
            <button type="button" class="review-btn review-btn--sm" id="pub-voice-cancel">Cancel</button>
            <button type="button" class="review-btn review-btn--sm review-btn--warn" id="pub-voice-stop">Stop</button>
          </div>
        `;
        voicePanel.querySelector('#pub-voice-cancel')?.addEventListener('click', () => pubRecorder?.discard());
        voicePanel.querySelector('#pub-voice-stop')?.addEventListener('click', () => pubRecorder?.stop());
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
            <button type="button" class="review-btn review-btn--sm" id="pub-voice-discard" ${submittingVoice ? 'disabled' : ''}>Discard / Re-record</button>
            <button type="button" class="review-btn review-btn--sm review-btn--primary" id="pub-voice-send" ${submittingVoice ? 'disabled' : ''}>
              ${submittingVoice ? 'Uploading & transcribing...' : 'Send Voice Note'}
            </button>
          </div>
        `;
        voicePanel.querySelector('#pub-voice-discard')?.addEventListener('click', () => pubRecorder?.discard());
        voicePanel.querySelector('#pub-voice-send')?.addEventListener('click', async () => {
          if (submittingVoice) return;
          guestName = String(document.getElementById('pub-author-name')?.value || '').trim();
          guestEmail = String(document.getElementById('pub-guest-email')?.value || '').trim();
          if (!guestName) {
            showToast('Please enter your name before sending a voice note.', 'error');
            document.getElementById('pub-author-name')?.focus();
            return;
          }

          let tcSec = null;
          if (publicPlayer?.capabilities?.timeSync) {
            tcSec = pubLockedTimecode;
          } else {
            const isGeneral = Boolean(document.getElementById('pub-general-toggle')?.checked);
            const parsedTc = isGeneral ? null : parseTimecodeInput(document.getElementById('pub-tc-input')?.value || '');
            if (!isGeneral && Number.isNaN(parsedTc)) {
              showToast('Use mm:ss or hh:mm:ss for timecode.', 'error');
              return;
            }
            tcSec = parsedTc;
          }

          submittingVoice = true;
          renderPubVoicePanel('recorded', { recording: rec });

          const visSelect = document.getElementById('pub-comment-vis');
          const visibility = visSelect && visSelect.value === 'team_only' ? 'team_only' : 'public';
          const caption = String(document.getElementById('pub-comment-body')?.value || '').trim();

          const fd = new FormData();
          fd.append('audio', rec.blob, 'voice-note.audio');
          fd.append('mimeType', rec.mimeType);
          fd.append('slug', slug);
          fd.append('pin', state.pin || '');
          fd.append('versionId', activeVersion.id);
          fd.append('durationSec', String(rec.durationSec));
          fd.append('authorName', guestName);
          fd.append('authorRole', state.data?.project?.shareRole === 'team_view' ? 'guest' : 'couple');
          fd.append('visibility', visibility);
          if (guestEmail) fd.append('guestEmail', guestEmail);
          if (tcSec !== null && tcSec !== undefined) fd.append('timecodeSeconds', String(tcSec));
          if (caption) fd.append('caption', caption);

          const res = await uploadPublicVoiceNote(fd);
          submittingVoice = false;
          if (!res.ok) {
            renderPubVoicePanel('recorded', { recording: rec });
            showToast(res.error || 'Could not upload voice note.', 'error');
            return;
          }
          destroyPubRecorder();
          resetPubLockState();
          showToast(
            res.transcriptionStatus === 'ok'
              ? 'Voice note posted with transcript.'
              : 'Voice note saved (audio only).',
            'success'
          );
          onStateChange({
            ...state,
            data: { ...state.data, comments: [...(state.data.comments || []), res.comment] }
          });
        });
      }
    };

    pubRecorder = createVoiceRecorder({
      maxSeconds: maxVoiceSec,
      onStateChange: (next) => {
        if (next === 'idle') renderPubVoicePanel('idle');
        if (next === 'recording') renderPubVoicePanel('recording', { elapsed: 0 });
      },
      onTick: (elapsed, limit) => {
        const el = document.getElementById('pub-voice-timer');
        if (el) el.textContent = formatCountdown(elapsed, limit);
      },
      onLevel: (level) => {
        const fill = document.getElementById('pub-voice-level');
        if (fill) fill.style.width = `${Math.round(level * 100)}%`;
      },
      onRecorded: (recording) => renderPubVoicePanel('recorded', { recording }),
      onError: (msg) => showToast(msg, 'error')
    });

    micBtn?.addEventListener('click', () => {
      autoPauseAndLockPub();
      pubRecorder?.start();
    });
  }

  document.querySelectorAll('[data-pub-version]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedVersionId = btn.dataset.pubVersion;
      replyingToId = '';
      resetPubLockState();
      onStateChange({ ...state });
    });
  });

  document.querySelectorAll('[data-pub-seek]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sec = Number(btn.dataset.pubSeek);
      if (publicPlayer?.supportsTimeSync) publicPlayer.seekTo(sec);
      else showToast(`Jump to ${formatTimecode(sec)} in the player.`);
    });
  });

  document.getElementById('pub-general-toggle')?.addEventListener('change', (e) => {
    pubGeneral = Boolean(e.target.checked);
    const input = document.getElementById('pub-tc-input');
    const bodyEl = document.getElementById('pub-comment-body');
    if (input) {
      input.disabled = pubGeneral;
      if (pubGeneral) input.value = '';
    }
    if (bodyEl) {
      bodyEl.placeholder = pubGeneral ? 'Add a general note (no timecode)...' : 'Add your note...';
    }
  });

  document.getElementById('pub-comment-vis')?.addEventListener('change', (e) => {
    pubVisibility = e.target.value === 'team_only' ? 'team_only' : 'public';
  });

  document.getElementById('pub-comment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeVersion) return;
    guestName = String(document.getElementById('pub-author-name')?.value || '').trim();
    guestEmail = String(document.getElementById('pub-guest-email')?.value || '').trim();
    let tcSec = null;
    if (publicPlayer?.capabilities?.timeSync) {
      tcSec = pubLockedTimecode;
    } else {
      const isGeneral = Boolean(document.getElementById('pub-general-toggle')?.checked);
      tcSec = isGeneral ? null : parseTimecodeInput(document.getElementById('pub-tc-input')?.value || '');
      if (!isGeneral && Number.isNaN(tcSec)) {
        showToast('Use mm:ss or hh:mm:ss for timecode.', 'error');
        return;
      }
    }
    const visSelect = document.getElementById('pub-comment-vis');
    const visibility = visSelect && visSelect.value === 'team_only' ? 'team_only' : 'public';
    const body = String(document.getElementById('pub-comment-body')?.value || '').trim();
    if (!guestName || !body) return;

    const btn = document.getElementById('pub-comment-submit');
    if (btn) btn.disabled = true;
    const res = await postPublicComment({
      slug,
      pin: state.pin || '',
      versionId: activeVersion.id,
      authorName: guestName,
      guestEmail,
      authorRole: state.data?.project?.shareRole === 'team_view' ? 'guest' : 'couple',
      visibility,
      timecodeSeconds: tcSec,
      body
    });
    if (btn) btn.disabled = false;
    if (!res.ok) {
      showToast(res.error || 'Could not post note.', 'error');
      return;
    }
    resetPubLockState();
    showToast('Note posted.', 'success');
    onStateChange({
      ...state,
      data: { ...state.data, comments: [...(state.data.comments || []), res.comment] }
    });
  });

  document.querySelectorAll('[data-pub-reply]').forEach((btn) => {
    btn.addEventListener('click', () => {
      replyingToId = btn.dataset.pubReply;
      onStateChange({ ...state });
    });
  });

  document.querySelectorAll('.pub-reply-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeVersion) return;
      const name = guestName || String(document.getElementById('pub-author-name')?.value || '').trim() || 'Guest';
      const body = String(form.querySelector('input')?.value || '').trim();
      if (!body) return;
      const parentVis = form.dataset.parentVis === 'team_only' ? 'team_only' : 'public';
      const res = await postPublicComment({
        slug,
        pin: state.pin || '',
        versionId: activeVersion.id,
        parentId: form.dataset.parentId,
        authorName: name,
        guestEmail,
        authorRole: state.data?.project?.shareRole === 'team_view' ? 'guest' : 'couple',
        visibility: parentVis,
        body
      });
      if (!res.ok) {
        showToast(res.error || 'Could not post reply.', 'error');
        return;
      }
      replyingToId = '';
      showToast('Reply added.', 'success');
      onStateChange({
        ...state,
        data: { ...state.data, comments: [...(state.data.comments || []), res.comment] }
      });
    });
  });

  const handleApproval = async (status) => {
    if (!activeVersion) return;
    const approverName = String(
      guestName || document.getElementById('pub-author-name')?.value || ''
    ).trim() || window.prompt('Enter your name to confirm:')?.trim() || '';
    if (!approverName) return;
    guestName = approverName;

    const res = await submitPublicApproval({
      slug,
      pin: state.pin || '',
      versionId: activeVersion.id,
      status,
      approverName
    });
    if (!res.ok) {
      showToast(res.error || 'Could not update status.', 'error');
      return;
    }
    showToast(status === 'approved' ? 'Cut approved.' : 'Changes requested.', 'success');
    const nextVersions = (state.data.versions || []).map((v) => (v.id === activeVersion.id ? res.version : v));
    onStateChange({
      ...state,
      data: {
        ...state.data,
        project: { ...state.data.project, status: res.projectStatus || status },
        versions: nextVersions
      }
    });
  };

  document.getElementById('pub-approve-cut')?.addEventListener('click', () => handleApproval('approved'));
  document.getElementById('pub-req-changes')?.addEventListener('click', () => handleApproval('changes_requested'));
}
