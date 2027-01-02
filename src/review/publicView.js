import {
  deletePublicComment,
  editPublicComment,
  fetchPublicDriveStreamUrl,
  postPublicComment,
  submitPublicApproval,
  transcribeR2VoiceNote,
  unlockPublicGallery,
  unlockPublicProject,
  uploadPublicVoiceNote
} from './api.js';
import { bindFourDigitPinInput, closeReviewModal, mountReviewModal, renderPinGateCard, showToast } from './components.js';
import { createPlayerController, renderVideoPlayerHtml } from './player.js';
import { uploadVoiceDirectToR2 } from './r2Upload.js';
import {
  escapeHtml,
  formatBytes,
  formatClientDraftLabel,
  formatDeliverableTitle,
  formatProviderLabel,
  formatTimecode,
  formatTimecodeRange,
  parseTimecodeInput,
  preserveScroll,
  safeHttpUrl
} from './utils.js';
import { createVoiceRecorder, formatCountdown } from './voiceRecorder.js';

const GUEST_NAME_STORAGE_KEY = 'wedhub_review_guest_name';
const GUEST_TOKEN_STORAGE_KEY = 'wedhub_review_guest_token';

function loadStoredGuestName() {
  try {
    return String(localStorage.getItem(GUEST_NAME_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

function saveStoredGuestName(name = '') {
  const clean = String(name || '').trim().slice(0, 120);
  if (!clean) return;
  try {
    localStorage.setItem(GUEST_NAME_STORAGE_KEY, clean);
  } catch {
    // ignore storage quota / private mode
  }
}

export function getOrCreateGuestToken() {
  try {
    const existing = String(localStorage.getItem(GUEST_TOKEN_STORAGE_KEY) || '').trim();
    if (existing && existing.length >= 8 && existing.length <= 128) return existing;
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `gt-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;
    localStorage.setItem(GUEST_TOKEN_STORAGE_KEY, generated);
    return generated;
  } catch {
    return '';
  }
}

let publicPlayer = null;
let pubRecorder = null;
let selectedVersionId = '';
let guestName = loadStoredGuestName();
let pubEditingName = !guestName;
let replyingToId = '';
let pubEditingCommentId = '';
let pubConfirmDeleteId = '';
let pubConfirmation = null; // null | { status: 'approved' | 'changes_requested', draftLabel: string }
const pubTranslatedCommentIds = new Set();
let composerMode = 'timestamped'; // timestamped | general
let pubLivePlayheadSec = 0;
let pubLockedTimecode = null;
let pubLastVersionId = '';
let pubFallbackManualMode = false;
let pubAttachedVoice = null; // { objectPath, durationSec, signedUrl, transcript, previewUrl }
const pubRetainedPreviewUrls = new Set();
let pubIsTranscribing = false;
let pubCurrentMiniAudio = null;

function safePubAudioSrc(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('blob:')) return s;
  return safeHttpUrl(s, { allowRelative: false });
}

const MINI_PLAY_SVG = `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6,4 20,12 6,20"/></svg>`;
const MINI_PAUSE_SVG = `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4.5" height="16" rx="1"/><rect x="13.5" y="4" width="4.5" height="16" rx="1"/></svg>`;
const MIC_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>`;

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

function stopPubMiniAudio() {
  if (pubCurrentMiniAudio) {
    try {
      pubCurrentMiniAudio.audio.pause();
    } catch {
      // ignore
    }
    pubCurrentMiniAudio.btn?.classList.remove('is-playing');
    if (pubCurrentMiniAudio.btn) pubCurrentMiniAudio.btn.innerHTML = MINI_PLAY_SVG;
    pubCurrentMiniAudio = null;
  }
}

function destroyPubRecorder() {
  if (pubRecorder) {
    pubRecorder.destroy();
    pubRecorder = null;
  }
}

function resetPubLockState() {
  pubLockedTimecode = null;
  composerMode = 'timestamped';
  pubFallbackManualMode = false;
  pubAttachedVoice = null;
  pubIsTranscribing = false;
}

function openPubFileDetailsModal({ project, version, videoInfo }) {
  const resolution =
    videoInfo?.width > 0 && videoInfo?.height > 0 ? `${videoInfo.width} × ${videoInfo.height}` : '-';
  const durationLabel = videoInfo?.duration > 0 ? formatTimecode(videoInfo.duration) : '-';
  const providerLabel = formatProviderLabel(version?.source_provider || videoInfo?.provider || '');
  const isR2 = version?.storage_provider === 'r2' || Boolean(version?.r2_object_key);
  const sizeLabel =
    Number(version?.file_size_bytes) > 0 ? formatBytes(Number(version.file_size_bytes)) : isR2 ? '-' : 'External link';
  const storageLabel = isR2 ? 'Direct Upload (R2)' : 'External Link';

  mountReviewModal(`
    <h2 style="margin:0 0 14px;font-size:18px;font-weight:700;color:var(--ink,#f0f0f0);">File details</h2>
    <div class="review-details-grid">
      <div class="review-details-col">
        <div class="review-details-heading">File</div>
        <div class="review-details-row">
          <span class="review-details-key">Name</span>
          <span class="review-details-val">${escapeHtml(project?.title || 'Film')}</span>
        </div>
        <div class="review-details-row">
          <span class="review-details-key">File size</span>
          <span class="review-details-val">${escapeHtml(sizeLabel)}</span>
        </div>
        <div class="review-details-row">
          <span class="review-details-key">Storage</span>
          <span class="review-details-val">${escapeHtml(storageLabel)}</span>
        </div>
        <div class="review-details-row">
          <span class="review-details-key">Source</span>
          <span class="review-details-val">${escapeHtml(providerLabel)}</span>
        </div>
      </div>
      <div class="review-details-col">
        <div class="review-details-heading">Video</div>
        <div class="review-details-row">
          <span class="review-details-key">Resolution</span>
          <span class="review-details-val">${escapeHtml(resolution)}</span>
        </div>
        <div class="review-details-row">
          <span class="review-details-key">Duration</span>
          <span class="review-details-val">${escapeHtml(durationLabel)}</span>
        </div>
        <div class="review-details-row">
          <span class="review-details-key">Draft</span>
          <span class="review-details-val">${escapeHtml(version ? formatClientDraftLabel(version) : '-')}</span>
        </div>
      </div>
    </div>
    <div style="display:flex;justify-content:flex-end;margin-top:16px;">
      <button type="button" class="review-btn" id="pub-details-close-btn">Done</button>
    </div>
  `);

  document.getElementById('pub-details-close-btn')?.addEventListener('click', closeReviewModal);
}

function highlightPubComment(commentId) {
  if (!commentId) return;
  const el = document.querySelector(`[data-comment-id="${CSS.escape(commentId)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  el.classList.remove('is-highlighted');
  void el.offsetWidth;
  el.classList.add('is-highlighted');
  setTimeout(() => el.classList.remove('is-highlighted'), 1600);
}

function getPubDisplaySec() {
  return pubLockedTimecode !== null ? pubLockedTimecode : pubLivePlayheadSec;
}

export function destroyPublicPlayer() {
  stopPubMiniAudio();
  destroyPubRecorder();
  pubFallbackManualMode = false;
  if (publicPlayer) {
    publicPlayer.destroy();
    publicPlayer = null;
  }
}

// =========================================================================
// Master Couple Gallery (/<client-slug>/<couple-slug>)
// =========================================================================

export function renderGalleryView({ galleryState }) {
  const { loading, error, locked, unlocked, header, deliverables = [] } = galleryState;

  if (loading) {
    return `
      <main class="review-gallery-shell">
        <div class="review-skeleton-wrap">
          <div class="review-skeleton review-skeleton-line" style="width:140px;"></div>
          <div class="review-skeleton review-skeleton-line" style="width:280px;height:28px;"></div>
          <div class="review-gallery-grid" style="margin-top:20px;">
            <div class="review-skeleton review-skeleton-card"></div>
            <div class="review-skeleton review-skeleton-card"></div>
          </div>
        </div>
      </main>
    `;
  }

  if (!header && error) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="pin-gate-card">
          <h1 style="margin:0 0 8px;font-size:22px;color:var(--ink,#f0f0f0);">Gallery Not Found</h1>
          <p style="margin:0;color:#9a9a9a;font-size:13px;">${escapeHtml(error)}</p>
        </div>
      </main>
    `;
  }

  if (!unlocked) {
    const title = header?.coupleNames || 'Wedding Films';
    const sub = header?.clientName
      ? `${header.clientName} - Enter your PIN to watch your films.`
      : 'Enter your PIN to watch your films.';
    return `
      <main class="review-shell review-shell--narrow">
        ${renderPinGateCard({ title, subtitle: sub, error, locked })}
      </main>
    `;
  }

  const coupleTitle = header?.coupleNames || 'Wedding Films';
  const clientSub = header?.clientName || '';

  return `
    <main class="review-gallery-shell">
      <header class="review-gallery-header">
        ${clientSub ? `<div class="review-gallery-kicker">${escapeHtml(clientSub)}</div>` : ''}
        <h1 class="review-gallery-title">${escapeHtml(coupleTitle)}</h1>
        <p class="review-gallery-sub">${deliverables.length ? `${deliverables.length} film${deliverables.length === 1 ? '' : 's'} ready for review` : ''}</p>
      </header>

      ${
        deliverables.length
          ? `
        <div class="review-gallery-grid">
          ${deliverables
            .map((item) => {
              const draftLbl = formatClientDraftLabel(item.latestApprovedDraftNumber || 1);
              const dt = formatShortDate(item.updatedAt);
              return `
                <button type="button" class="review-gallery-card" data-gallery-open="${escapeHtml(item.path)}">
                  <div class="review-gallery-card-title">${escapeHtml(formatDeliverableTitle(item.title || 'Film'))}</div>
                  <div class="review-gallery-card-meta">
                    <span class="review-gallery-draft-pill">${escapeHtml(draftLbl)}</span>
                    <span>${escapeHtml(dt)}</span>
                  </div>
                </button>`;
            })
            .join('')}
        </div>`
          : `
        <div class="review-gallery-empty">
          <h2>Your films are being prepared.</h2>
          <p>Check back soon - approved cuts will appear here automatically.</p>
        </div>`
      }
    </main>
  `;
}

export function bindGalleryEvents({ gallerySlug, galleryState, onStateChange, onNavigate }) {
  if (!galleryState.unlocked) {
    bindFourDigitPinInput(document.getElementById('review-pin-input'));
    document.getElementById('review-pin-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = String(document.getElementById('review-pin-input')?.value || '').replace(/\D/g, '').slice(0, 4);
      const res = await unlockPublicGallery(gallerySlug, pin);
      if (!res.ok) {
        onStateChange({
          ...galleryState,
          error: res.error || 'Incorrect PIN.',
          locked: Boolean(res.locked)
        });
        return;
      }
      try {
        sessionStorage.setItem(`wedhub_review_pin:${gallerySlug}`, pin);
      } catch {
        // ignore storage quota / private mode
      }
      onStateChange({
        ...galleryState,
        unlocked: true,
        pin,
        error: '',
        locked: false,
        header: res.gallery || galleryState.header,
        deliverables: Array.isArray(res.deliverables) ? res.deliverables : [],
        settings: res.settings || galleryState.settings
      });
    });
    return;
  }

  document.querySelectorAll('[data-gallery-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.galleryOpen;
      if (target) onNavigate?.(target);
    });
  });
}

// =========================================================================
// Independent Couple Deliverable View (/<client>/<couple>/<year>/<deliverable> & /r/<slug>)
// =========================================================================

function renderPubMiniAudioHtml(srcUrl, durationSec) {
  const safeSrc = safePubAudioSrc(srcUrl || '');
  if (!safeSrc) return '';
  const durStr = formatMiniDuration(durationSec);
  return `
    <div class="review-mini-audio" data-pub-audio-src="${escapeHtml(safeSrc)}" data-pub-audio-dur="${escapeHtml(Number(durationSec) || 0)}">
      <button type="button" class="review-mini-audio-play" aria-label="Play voice note">${MINI_PLAY_SVG}</button>
      <div class="review-mini-audio-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
        <div class="review-mini-audio-fill"></div>
      </div>
      <span class="review-mini-audio-time">${escapeHtml(durStr)}</span>
    </div>
  `;
}

function bindPubMiniAudioPlayers(scopeEl) {
  if (!scopeEl) return;
  scopeEl.querySelectorAll('[data-pub-audio-src]').forEach((wrap) => {
    const src = wrap.dataset.pubAudioSrc || '';
    const declaredDur = Number(wrap.dataset.pubAudioDur) || 0;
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
        if (pubCurrentMiniAudio?.audio === audio) pubCurrentMiniAudio = null;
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
        if (pubCurrentMiniAudio?.audio === a) pubCurrentMiniAudio = null;
        return;
      }
      stopPubMiniAudio();
      pubCurrentMiniAudio = { audio: a, btn: playBtn, fill, timeEl, duration: declaredDur };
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

function renderPubNoteEntry(c, replies, { isTimestamped = false, canReply = true } = {}) {
  const voiceUrl = safePubAudioSrc(c.voice_note_signed_url || '');
  const hasVoice = Boolean(voiceUrl || c.voice_r2_key || c.voice_note_url);
  const hasTranscript = Boolean(c.voice_note_transcript && String(c.voice_note_transcript).trim());
  const transcriptEn = String(c.transcript_en || '').trim();
  const hasTranslation = Boolean(transcriptEn && transcriptEn.toLowerCase() !== String(c.body || '').trim().toLowerCase());
  const isTranslated = hasTranslation && pubTranslatedCommentIds.has(c.id);
  const displayText = isTranslated ? transcriptEn : c.body;
  const isDefaultVoicePlaceholder =
    hasVoice && !hasTranscript && String(displayText || '').trim().toLowerCase() === 'voice note';
  const showBodyText = Boolean(displayText) && !isDefaultVoicePlaceholder;
  const dateLabel = formatShortDate(c.created_at);
  const tcLabel = isTimestamped ? formatTimecodeRange(c.timecode_seconds, c.end_time_seconds) : '';
  const canSelfEdit = Boolean(canReply && c.canEdit);
  const isEditing = canSelfEdit && pubEditingCommentId === c.id;
  const isConfirmDelete = canSelfEdit && pubConfirmDeleteId === c.id;

  return `
    <article class="review-note-entry ${c.resolved ? 'is-resolved' : ''} ${isTimestamped ? 'is-timestamped is-clickable-seek' : ''}" data-comment-id="${escapeHtml(c.id)}" ${isTimestamped ? `data-pub-seek-card="${escapeHtml(c.timecode_seconds)}"` : ''}>
      <div class="review-note-head">
        <div class="review-note-head-left">
          ${
            isTimestamped
              ? `<button type="button" class="review-note-tc" data-pub-seek="${escapeHtml(c.timecode_seconds)}">${escapeHtml(tcLabel)}</button>`
              : ''
          }
          <span class="review-note-author">${escapeHtml(c.author_name)}</span>
        </div>
        <span class="review-note-date">${escapeHtml(c.resolved ? 'Resolved' : dateLabel)}</span>
      </div>
      ${
        c._transcribing
          ? `<div class="review-note-voice-label">Transcribing...</div>`
          : hasVoice
            ? `<div class="review-note-voice-label">${hasTranscript ? 'Voice note · transcribed' : 'Voice note'}</div>`
            : ''
      }
      ${
        isEditing
          ? `
        <form class="review-note-edit-form pub-edit-form" data-pub-edit-id="${escapeHtml(c.id)}">
          <textarea class="review-textarea review-textarea--compact" required>${escapeHtml(c.body || '')}</textarea>
          <div class="review-note-edit-actions">
            <button type="button" class="review-text-action" data-pub-cancel-edit>Cancel</button>
            <button type="submit" class="review-btn review-btn--sm review-btn--primary">Save</button>
          </div>
        </form>`
          : showBodyText
            ? `<div class="review-note-text">${escapeHtml(displayText)}</div>${
                hasTranslation
                  ? `<button type="button" class="review-translate-btn" data-pub-translate="${escapeHtml(c.id)}">${isTranslated ? 'Show original' : 'Translate'}</button>`
                  : ''
              }`
            : ''
      }
      ${voiceUrl ? renderPubMiniAudioHtml(voiceUrl, c.voice_note_duration_sec) : ''}
      ${
        canReply && !isEditing
          ? `<div class="review-note-actions">
              ${
                isConfirmDelete
                  ? `<span class="review-delete-confirm">Delete? <button type="button" class="review-text-action is-danger" data-pub-confirm-delete="${escapeHtml(c.id)}">Yes</button> <button type="button" class="review-text-action" data-pub-cancel-delete>No</button></span>`
                  : `
                ${canSelfEdit ? `<button type="button" class="review-text-action" data-pub-edit="${escapeHtml(c.id)}">Edit</button><button type="button" class="review-text-action" data-pub-delete="${escapeHtml(c.id)}">Delete</button>` : ''}
                <button type="button" class="review-text-action" data-pub-reply="${escapeHtml(c.id)}">Reply</button>`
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
        canReply && replyingToId === c.id
          ? `
        <form class="pub-reply-form review-reply-form" data-parent-id="${escapeHtml(c.id)}" data-parent-vis="${escapeHtml(c.visibility || 'public')}">
          <input class="review-reply-input" placeholder="Write a reply..." required />
          <button type="submit" class="review-btn review-btn--sm review-btn--primary">Send</button>
          <button type="button" class="review-text-action" data-pub-cancel-reply>Cancel</button>
        </form>`
          : ''
      }
    </article>
  `;
}

function renderPubNotesSections(verComments, { canReply = true } = {}) {
  const topComments = verComments.filter((c) => !c.parent_id);
  const repliesByParent = new Map();
  for (const c of verComments) {
    if (!c.parent_id) continue;
    if (!repliesByParent.has(c.parent_id)) repliesByParent.set(c.parent_id, []);
    repliesByParent.get(c.parent_id).push(c);
  }
  const general = topComments
    .filter((c) => c.timecode_seconds === null || c.timecode_seconds === undefined)
    .sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
  const timestamped = topComments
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
          ${general.map((c) => renderPubNoteEntry(c, repliesByParent.get(c.id) || [], { isTimestamped: false, canReply })).join('')}
        </div>
      </section>
    `);
  }
  if (timestamped.length) {
    parts.push(`
      <section class="review-notes-section">
        <div class="review-notes-section-label">Timestamped (${timestamped.length})</div>
        <div class="review-notes-timeline">
          ${timestamped.map((c) => renderPubNoteEntry(c, repliesByParent.get(c.id) || [], { isTimestamped: true, canReply })).join('')}
        </div>
      </section>
    `);
  }
  return parts.join('');
}

export function renderPublicView({ state, gallerySlug = '' }) {
  const { loading, error, locked, expired, header, unlocked, data, settings } = state;

  if (loading) {
    return `
      <main class="review-shell review-shell--theater">
        <div class="review-skeleton-theater">
          <div class="review-skeleton review-skeleton-player"></div>
          <div class="review-skeleton review-skeleton-sidebar"></div>
        </div>
      </main>
    `;
  }

  if (expired) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="pin-gate-card">
          <h1 style="margin:0 0 8px;font-size:22px;color:var(--ink,#f0f0f0);">Review Link Expired</h1>
          <p style="margin:0;color:#9a9a9a;font-size:13px;">${escapeHtml(error || 'This review link has expired. Ask your filmmaker for an updated link.')}</p>
        </div>
      </main>
    `;
  }

  if (!header && error) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="pin-gate-card">
          <h1 style="margin:0 0 8px;font-size:22px;color:var(--ink,#f0f0f0);">Review Link Not Found</h1>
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
      ? `${subParts.join(' · ')} - Enter your PIN to watch and leave notes.`
      : 'Enter your PIN to watch and leave notes.';
    return `
      <main class="review-shell review-shell--narrow">
        ${renderPinGateCard({
          title: formatDeliverableTitle(header?.title || 'Wedding Film Review'),
          subtitle: sub,
          error,
          locked
        })}
      </main>
    `;
  }

  const { project, versions = [], comments = [] } = data;
  const isRecalled = Boolean(
    state.recalled || data?.recalled === true || data?.hasCoupleDraft === false || versions.length === 0
  );
  if (isRecalled) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="review-recalled-card" role="status" aria-live="polite">
          <h1 class="review-recalled-title">Cut being updated</h1>
          <p class="review-recalled-desc">This cut is currently being updated by your studio. Please check back shortly.</p>
          ${
            gallerySlug
              ? `<button type="button" class="review-btn" id="pub-recalled-back-gallery">← All Films</button>`
              : ''
          }
        </div>
      </main>
    `;
  }

  const activeVersion = versions.find((v) => v.id === selectedVersionId) || versions[0] || null;
  if (activeVersion) {
    if (pubLastVersionId && pubLastVersionId !== activeVersion.id) {
      resetPubLockState();
      pubLivePlayheadSec = 0;
    }
    selectedVersionId = activeVersion.id;
    pubLastVersionId = activeVersion.id;
  }

  const verComments = activeVersion ? comments.filter((c) => c.version_id === activeVersion.id) : [];
  const topCount = verComments.filter((c) => !c.parent_id).length;
  const feedbackClosed = Boolean(project.feedbackClosed || state.feedbackClosed);
  const showApproval = !feedbackClosed && settings?.visibility_toggles?.showGuestApprovalButton !== false;
  const displayTc = formatTimecode(getPubDisplaySec());
  const isTs = composerMode === 'timestamped';

  if (pubConfirmation) {
    const isApproved = pubConfirmation.status === 'approved';
    const title = isApproved ? 'Cut Approved' : 'Changes Requested';
    const desc = isApproved
      ? `Your approval for ${pubConfirmation.draftLabel || 'this film'} has been sent to the studio. You can safely close this tab, or go back if you forgot to add a note.`
      : `Your feedback for ${pubConfirmation.draftLabel || 'this film'} has been sent to the studio. You can safely close this tab, or go back if you forgot to add a note.`;
    return `
      <main class="review-shell review-shell--narrow">
        <div class="review-confirm-card" role="status" aria-live="polite">
          <div class="review-confirm-icon" aria-hidden="true">${isApproved ? '✓' : '↺'}</div>
          <h1 class="review-confirm-title">${escapeHtml(title)}</h1>
          <p class="review-confirm-desc">${escapeHtml(desc)}</p>
          <div class="review-confirm-actions">
            <button type="button" class="review-btn review-btn--primary" id="pub-confirm-back-btn">← Back to film</button>
            ${
              gallerySlug
                ? `<button type="button" class="review-btn" id="pub-confirm-gallery-btn">View all films</button>`
                : ''
            }
          </div>
        </div>
      </main>
    `;
  }

  return `
    <main class="review-shell review-shell--theater">
      <div class="review-theater-header">
        <div class="review-theater-header-left">
          ${
            gallerySlug
              ? `<button type="button" class="review-back-btn" id="pub-back-gallery">← All Films</button>`
              : ''
          }
          <h1 class="review-theater-title">${escapeHtml(formatDeliverableTitle(project.title))}</h1>
        </div>
        <div class="review-theater-header-right">
          ${
            versions.length > 1
              ? `<div class="review-draft-switcher" role="tablist" aria-label="Select draft">
                  ${versions
                    .map(
                      (v) => `
                    <button type="button" class="review-draft-btn ${v.id === activeVersion?.id ? 'is-active' : ''}" data-pub-version="${escapeHtml(v.id)}">
                      ${escapeHtml(formatClientDraftLabel(v))}
                    </button>`
                    )
                    .join('')}
                </div>`
              : activeVersion
                ? `<span class="review-gallery-draft-pill">${escapeHtml(formatClientDraftLabel(activeVersion))}</span>`
                : ''
          }
          ${
            activeVersion && showApproval
              ? `<button type="button" class="review-btn review-btn--sm" id="pub-req-changes">Request Changes</button>
                 <button type="button" class="review-approve-draft-btn" id="pub-approve-cut">Approve Cut</button>`
              : ''
          }
        </div>
      </div>

      <div class="review-theater review-theater--editorial">
        <div class="review-player-col">
          ${renderVideoPlayerHtml(activeVersion)}

          ${
            !activeVersion
              ? `<div class="review-feedback-closed-banner">Your film is being prepared. Check back soon.</div>`
              : feedbackClosed
                ? `<div class="review-feedback-closed-banner" id="pub-closed-banner">Feedback is closed for this film. You can continue watching it here.</div>`
                : `
            <form class="review-composer-deck" id="pub-comment-form">
              <div class="review-composer-modes">
                <button type="button" class="review-mode-chip ${isTs ? 'is-active' : ''}" id="pub-mode-at-tc" ${pubFallbackManualMode ? 'hidden' : ''}>
                  At <span id="pub-mode-tc-label">${escapeHtml(displayTc)}</span>
                </button>
                <input class="review-drive-input" id="pub-tc-input" placeholder="mm:ss" ${pubFallbackManualMode && isTs ? '' : 'hidden'} />
                <button type="button" class="review-mode-chip ${!isTs ? 'is-active' : ''}" id="pub-mode-general">General feedback</button>
              </div>

              <div id="pub-name-container">
                ${
                  guestName && !pubEditingName
                    ? `<div class="review-name-pill">
                        <span>Commenting as <strong>${escapeHtml(guestName)}</strong></span>
                        <span class="review-name-pill-dot" aria-hidden="true">·</span>
                        <button type="button" class="review-text-action" id="pub-change-name-btn">Edit</button>
                      </div>`
                    : `<div class="review-name-edit-row">
                        <input class="field-input" id="pub-author-name" placeholder="Your name" value="${escapeHtml(guestName)}" style="flex:1;max-width:260px;padding:7px 10px;font-size:12.5px;" required />
                        <button type="button" class="review-btn review-btn--sm" id="pub-save-name-btn">Save</button>
                      </div>`
                }
              </div>

              <textarea
                class="review-textarea review-textarea--wide"
                id="pub-comment-body"
                placeholder="${isTs ? `Note at ${escapeHtml(displayTc)}...` : 'Leave general feedback...'}"
              ></textarea>

              <div class="review-voice-panel" id="pub-voice-panel" hidden></div>

              <div class="review-composer-footer">
                <div class="review-composer-footer-left">
                  <button type="button" class="review-voice-btn" id="pub-mic-btn" title="Record voice note">
                    ${MIC_SVG}
                    <span>Voice</span>
                  </button>
                  <div class="review-composer-audio-chip" id="pub-attached-audio" hidden></div>
                </div>
                <button type="submit" class="review-add-note-btn" id="pub-comment-submit">+ Add note</button>
              </div>
              <div class="review-voice-tx-note" id="pub-voice-tx-note" hidden></div>
            </form>`
          }
        </div>

        <aside class="review-notes-flat review-notes-flat--full">
          <div class="review-notes-head">
            <span class="review-notes-title">Notes (${topCount})</span>
          </div>
          <div class="review-notes-scroll" id="pub-notes-list">
            ${renderPubNotesSections(verComments, { canReply: !feedbackClosed })}
          </div>
        </aside>
      </div>
    </main>
  `;
}

export function bindPublicEvents({ slug, gallerySlug = '', state, onStateChange, onNavigate }) {
  destroyPublicPlayer();

  if (!state.unlocked) {
    bindFourDigitPinInput(document.getElementById('review-pin-input'));
    document.getElementById('review-pin-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = String(document.getElementById('review-pin-input')?.value || '').replace(/\D/g, '').slice(0, 4);
      let shouldLogView = true;
      try {
        shouldLogView = sessionStorage.getItem(`wedhub_review_viewed:${slug}`) !== '1';
      } catch {
        shouldLogView = true;
      }
      const res = await unlockPublicProject(slug, pin, getOrCreateGuestToken(), { logView: shouldLogView });
      if (!res.ok) {
        onStateChange({
          ...state,
          error: res.error || 'Incorrect PIN.',
          locked: Boolean(res.locked),
          expired: Boolean(res.expired || res.status === 410)
        });
        return;
      }
      try {
        if (shouldLogView) sessionStorage.setItem(`wedhub_review_viewed:${slug}`, '1');
        sessionStorage.setItem(`wedhub_review_pin_slug:${slug}`, pin);
        if (gallerySlug) {
          sessionStorage.setItem(`wedhub_review_pin:${gallerySlug}`, pin);
        }
      } catch {
        // ignore
      }
      const isRecalledRes = Boolean(res.recalled || res.hasCoupleDraft === false || (Array.isArray(res.versions) && res.versions.length === 0));
      onStateChange({
        ...state,
        pin,
        unlocked: true,
        recalled: isRecalledRes,
        error: '',
        locked: false,
        feedbackClosed: false,
        data: {
          project: res.project,
          hasCoupleDraft: !isRecalledRes,
          recalled: isRecalledRes,
          versions: isRecalledRes ? [] : res.versions || [],
          comments: isRecalledRes ? [] : res.comments || []
        },
        settings: res.settings || state.settings
      });
    });
    return;
  }

  document.getElementById('pub-recalled-back-gallery')?.addEventListener('click', () => {
    pubConfirmation = null;
    if (gallerySlug) onNavigate?.(`/${gallerySlug}`);
  });

  if (state.recalled || state.data?.recalled === true || state.data?.hasCoupleDraft === false || (state.data?.versions || []).length === 0) {
    return;
  }

  if (pubConfirmation) {
    document.getElementById('pub-confirm-back-btn')?.addEventListener('click', () => {
      pubConfirmation = null;
      onStateChange({ ...state });
    });
    document.getElementById('pub-confirm-gallery-btn')?.addEventListener('click', () => {
      pubConfirmation = null;
      if (gallerySlug) onNavigate?.(`/${gallerySlug}`);
    });
    return;
  }

  document.getElementById('pub-back-gallery')?.addEventListener('click', () => {
    pubConfirmation = null;
    if (gallerySlug) onNavigate?.(`/${gallerySlug}`);
  });

  const versions = state.data?.versions || [];
  const comments = state.data?.comments || [];
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || versions[0] || null;
  const feedbackClosed = Boolean(
    state.data?.project?.feedbackClosed ||
      state.feedbackClosed
  );
  const verComments = activeVersion ? comments.filter((c) => c.version_id === activeVersion.id && !c.parent_id) : [];

  const syncPubComposerUi = () => {
    const atBtn = document.getElementById('pub-mode-at-tc');
    const tcLabel = document.getElementById('pub-mode-tc-label');
    const tcInput = document.getElementById('pub-tc-input');
    const genBtn = document.getElementById('pub-mode-general');
    const bodyEl = document.getElementById('pub-comment-body');
    const isTs = composerMode === 'timestamped';
    const tcStr = formatTimecode(getPubDisplaySec());
    if (atBtn) {
      atBtn.hidden = pubFallbackManualMode;
      atBtn.classList.toggle('is-active', isTs);
    }
    if (tcLabel) tcLabel.textContent = tcStr;
    if (tcInput) tcInput.hidden = !(pubFallbackManualMode && isTs);
    if (genBtn) genBtn.classList.toggle('is-active', !isTs);
    if (bodyEl) {
      if (!isTs) bodyEl.placeholder = 'Leave general feedback...';
      else if (pubFallbackManualMode) bodyEl.placeholder = 'Enter timestamp above & leave a note...';
      else bodyEl.placeholder = `Note at ${tcStr}...`;
    }
  };

  if (activeVersion) {
    publicPlayer = createPlayerController({
      version: activeVersion,
      comments: verComments,
      resolveDriveStreamUrl: () =>
        fetchPublicDriveStreamUrl({
          slug: state.data?.project?.slug || state.publicSlug || '',
          pin: state.pin || '',
          versionId: activeVersion.id
        }),
      onTimeUpdate: (sec) => {
        pubLivePlayheadSec = sec;
        if (composerMode === 'timestamped' && pubLockedTimecode === null && !pubFallbackManualMode) {
          syncPubComposerUi();
        }
      },
      onSelectComment: (commentId) => highlightPubComment(commentId),
      onCapabilitiesChange: (caps) => {
        pubFallbackManualMode = !caps?.timeSync;
        syncPubComposerUi();
      },
      onOpenFileDetails: (videoInfo) =>
        openPubFileDetailsModal({ project: state.data?.project, version: activeVersion, videoInfo })
    });
    pubFallbackManualMode = !publicPlayer.capabilities?.timeSync;
    syncPubComposerUi();
  }

  bindPubMiniAudioPlayers(document.getElementById('pub-notes-list'));

  const handleClosed403 = (res) => {
    if (res?.recalled) {
      destroyPublicPlayer();
      onStateChange({
        ...state,
        recalled: true,
        data: {
          ...state.data,
          recalled: true,
          hasCoupleDraft: false,
          versions: [],
          comments: []
        }
      });
      showToast(res?.error || 'This cut is currently being updated by your studio. Please check back shortly.', 'info');
      return;
    }
    onStateChange({
      ...state,
      feedbackClosed: true,
      data: {
        ...state.data,
        project: { ...state.data.project, feedbackClosed: true, commentsEnabled: false }
      }
    });
    showToast(res?.error || 'Feedback is closed for this film.', 'info');
  };

  const renderPubAudioChip = () => {
    const chip = document.getElementById('pub-attached-audio');
    const txNote = document.getElementById('pub-voice-tx-note');
    if (!chip) return;
    if (!pubAttachedVoice) {
      chip.hidden = true;
      chip.innerHTML = '';
      if (txNote) {
        txNote.hidden = true;
        txNote.innerHTML = '';
      }
      return;
    }
    const src = pubAttachedVoice.previewUrl || pubAttachedVoice.signedUrl || '';
    const statusSuffix = pubAttachedVoice.uploading
      ? ' · Uploading...'
      : pubAttachedVoice.error
        ? ' · Upload failed'
        : pubAttachedVoice.transcribing
          ? ' · Ready · Transcribing...'
          : ' · Ready';
    chip.hidden = false;
    chip.innerHTML = `
      <button type="button" class="review-chip-play" id="pub-chip-play" aria-label="Preview voice note">${MINI_PLAY_SVG}</button>
      <span class="review-chip-dur">${escapeHtml(formatMiniDuration(pubAttachedVoice.durationSec))}${statusSuffix}</span>
      ${!pubAttachedVoice.uploading && pubAttachedVoice.error ? `<button type="button" class="review-voice-tx-retry" id="pub-voice-upload-retry">Retry</button>` : ''}
      <button type="button" class="review-chip-remove" id="pub-chip-remove" aria-label="Remove voice note">×</button>
    `;
    chip.querySelector('#pub-voice-upload-retry')?.addEventListener('click', () => {
      if (pubAttachedVoice && typeof pubAttachedVoice.retryUpload === 'function') {
        pubAttachedVoice.retryUpload();
      }
    });
    if (txNote) {
      if (pubAttachedVoice.transcriptFailed && !pubAttachedVoice.transcribing) {
        txNote.hidden = false;
        txNote.innerHTML = `<span>Transcript unavailable - you can still post this voice note</span> <button type="button" class="review-voice-tx-retry" id="pub-tx-retry-btn">Retry</button>`;
        txNote.querySelector('#pub-tx-retry-btn')?.addEventListener('click', () => {
          if (pubAttachedVoice && typeof pubAttachedVoice.retryTranscribe === 'function') {
            pubAttachedVoice.retryTranscribe();
          }
        });
      } else {
        txNote.hidden = true;
        txNote.innerHTML = '';
      }
    }
    let chipAudio = null;
    chip.querySelector('#pub-chip-play')?.addEventListener('click', () => {
      if (!src) return;
      if (!chipAudio) {
        chipAudio = new Audio(src);
        chipAudio.addEventListener('ended', () => {
          const b = chip.querySelector('#pub-chip-play');
          if (b) b.innerHTML = MINI_PLAY_SVG;
        });
        chipAudio.addEventListener('pause', () => {
          const b = chip.querySelector('#pub-chip-play');
          if (b) b.innerHTML = MINI_PLAY_SVG;
        });
        chipAudio.addEventListener('play', () => {
          const b = chip.querySelector('#pub-chip-play');
          if (b) b.innerHTML = MINI_PAUSE_SVG;
        });
      }
      if (chipAudio.paused) chipAudio.play().catch(() => {});
      else chipAudio.pause();
    });
    chip.querySelector('#pub-chip-remove')?.addEventListener('click', () => {
      if (chipAudio) chipAudio.pause();
      pubAttachedVoice = null;
      renderPubAudioChip();
    });
  };
  renderPubAudioChip();

  const autoPauseAndLockPub = () => {
    if (!publicPlayer?.capabilities?.timeSync) return;
    if (composerMode !== 'timestamped' || pubLockedTimecode !== null) return;
    if (publicPlayer.isPlaying?.()) publicPlayer.pause();
    const cur = publicPlayer.getCurrentTime();
    pubLivePlayheadSec = cur;
    pubLockedTimecode = Number(cur.toFixed(3));
    syncPubComposerUi();
  };

  if (activeVersion && !feedbackClosed) {
    const bindPubNameControls = () => {
      const wrap = document.getElementById('pub-name-container');
      if (!wrap) return;
      const commitName = () => {
        const val = String(wrap.querySelector('#pub-author-name')?.value || '').trim();
        if (!val) {
          wrap.querySelector('#pub-author-name')?.focus();
          return;
        }
        guestName = val;
        saveStoredGuestName(val);
        pubEditingName = false;
        wrap.innerHTML = `
          <div class="review-name-pill">
            <span>Commenting as <strong>${escapeHtml(guestName)}</strong></span>
            <span class="review-name-pill-dot" aria-hidden="true">·</span>
            <button type="button" class="review-text-action" id="pub-change-name-btn">Edit</button>
          </div>`;
        bindPubNameControls();
      };
      wrap.querySelector('#pub-change-name-btn')?.addEventListener('click', () => {
        pubEditingName = true;
        wrap.innerHTML = `
          <div class="review-name-edit-row">
            <input class="field-input" id="pub-author-name" placeholder="Your name" value="${escapeHtml(guestName)}" style="flex:1;max-width:260px;padding:7px 10px;font-size:12.5px;" required />
            <button type="button" class="review-btn review-btn--sm" id="pub-save-name-btn">Save</button>
          </div>`;
        bindPubNameControls();
        wrap.querySelector('#pub-author-name')?.focus();
      });
      wrap.querySelector('#pub-save-name-btn')?.addEventListener('click', commitName);
      wrap.querySelector('#pub-author-name')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitName();
        }
      });
      wrap.querySelector('#pub-author-name')?.addEventListener('input', (e) => {
        const val = String(e.target.value || '').trim();
        guestName = val;
        if (val) saveStoredGuestName(val);
      });
    };
    bindPubNameControls();
    document.getElementById('pub-comment-body')?.addEventListener('focus', autoPauseAndLockPub);
    document.getElementById('pub-mode-at-tc')?.addEventListener('click', () => {
      composerMode = 'timestamped';
      pubLockedTimecode = null;
      if (publicPlayer?.capabilities?.timeSync) pubLivePlayheadSec = publicPlayer.getCurrentTime();
      syncPubComposerUi();
    });
    document.getElementById('pub-mode-general')?.addEventListener('click', () => {
      composerMode = 'general';
      pubLockedTimecode = null;
      syncPubComposerUi();
    });

    const maxVoiceSec = Math.max(10, Math.min(300, Number(state.data?.project?.maxVoiceNoteSeconds) || 60));
    const voicePanel = document.getElementById('pub-voice-panel');
    const micBtn = document.getElementById('pub-mic-btn');
    const submitBtn = document.getElementById('pub-comment-submit');

    const renderPubVoicePanel = (recState, extra = {}) => {
      if (!voicePanel) return;
      if (recState === 'idle') {
        voicePanel.hidden = true;
        voicePanel.innerHTML = '';
        if (micBtn) micBtn.disabled = false;
        if (submitBtn) submitBtn.disabled = false;
        return;
      }
      voicePanel.hidden = false;
      if (micBtn) micBtn.disabled = true;
      if (submitBtn) submitBtn.disabled = true;

      if (recState === 'recording') {
        voicePanel.innerHTML = `
          <div class="review-voice-header">
            <span class="review-voice-status"><span class="review-voice-rec-dot"></span> Recording</span>
            <span class="review-voice-duration" id="pub-voice-timer">${escapeHtml(formatCountdown(extra.elapsed || 0, maxVoiceSec))}</span>
          </div>
          <div class="review-voice-meter"><div class="review-voice-meter-fill" id="pub-voice-level"></div></div>
          <div style="display:flex;justify-content:flex-end;gap:8px;align-items:center;">
            <button type="button" class="review-text-action" id="pub-voice-cancel">Cancel</button>
            <button type="button" class="review-btn review-btn--sm review-btn--warn" id="pub-voice-stop">Stop</button>
          </div>
        `;
        voicePanel.querySelector('#pub-voice-cancel')?.addEventListener('click', () => pubRecorder?.discard());
        voicePanel.querySelector('#pub-voice-stop')?.addEventListener('click', () => pubRecorder?.stop());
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

    pubRecorder = createVoiceRecorder({
      maxSeconds: maxVoiceSec,
      onStateChange: (next) => {
        if (next === 'idle' && !pubIsTranscribing) renderPubVoicePanel('idle');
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
      onRecorded: (recording) => {
        let localPreviewUrl = '';
        if (recording?.blob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          try {
            localPreviewUrl = URL.createObjectURL(recording.blob);
          } catch {
            localPreviewUrl = '';
          }
        }

        pubRecorder?.discard();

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
          if (pubAttachedVoice === voiceObj) renderPubAudioChip();

          // Preferred path: tiny 180-byte JSON referencing voiceR2Key (zero double audio upload!)
          const txPromise = voiceObj.voiceR2Key
            ? transcribeR2VoiceNote({
                voiceR2Key: voiceObj.voiceR2Key,
                mimeType: cleanMime,
                slug,
                pin: state.pin || '',
                versionId: activeVersion.id,
                durationSec: recording.durationSec,
                timecodeSeconds: composerMode === 'timestamped' && pubLockedTimecode !== null ? pubLockedTimecode : null,
                isStudio: false
              })
            : (() => {
                const txFd = new FormData();
                txFd.append('mode', 'transcribe_only');
                txFd.append('audio', cleanBlob, 'voice-note.audio');
                txFd.append('mimeType', cleanMime);
                txFd.append('slug', slug);
                txFd.append('pin', state.pin || '');
                txFd.append('authorName', guestName || 'Guest');
                txFd.append('versionId', activeVersion.id);
                txFd.append('durationSec', String(recording.durationSec));
                if (composerMode === 'timestamped' && pubLockedTimecode !== null) {
                  txFd.append('timecodeSeconds', String(pubLockedTimecode));
                }
                return uploadPublicVoiceNote(txFd);
              })();

          txPromise
            .then((txRes) => {
              voiceObj.transcribing = false;
              const okTx = Boolean(txRes?.ok && txRes.transcriptionStatus === 'ok' && txRes.transcript);
              if (okTx) {
                voiceObj.transcript = txRes.transcript;
                voiceObj.transcriptEn = txRes.transcriptEn || '';
                voiceObj.transcriptFailed = false;
                if (pubAttachedVoice === voiceObj) {
                  const bodyEl = document.getElementById('pub-comment-body');
                  if (bodyEl) {
                    const existing = bodyEl.value.trim();
                    bodyEl.value = existing ? `${existing}\n${txRes.transcript}` : txRes.transcript;
                  }
                }
              } else {
                console.error(`[review/voice] transcribe failed status=${txRes?.status} code=${txRes?.transcriptionCode}: ${txRes?.transcriptionError || txRes?.error || 'unknown'}`);
                voiceObj.transcriptFailed = true;
              }
              if (pubAttachedVoice === voiceObj) renderPubAudioChip();
            })
            .catch((err) => {
              console.error(`[review/voice] transcribe exception: ${err?.message || err}`);
              voiceObj.transcribing = false;
              voiceObj.transcriptFailed = true;
              if (pubAttachedVoice === voiceObj) renderPubAudioChip();
            });
        };
        voiceObj.retryTranscribe = runBestEffortTranscribe;

        const runVoiceUpload = () => {
          voiceObj.uploading = true;
          voiceObj.transcribing = false;
          voiceObj.transcriptFailed = false;
          voiceObj.error = '';
          if (pubAttachedVoice === voiceObj) renderPubAudioChip();

          const uploadPromise = (async () => {
            try {
              const directRes = await uploadVoiceDirectToR2({
                blob: cleanBlob,
                mimeType: cleanMime,
                slug,
                pin: state.pin || ''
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
                fd.append('slug', slug);
                fd.append('pin', state.pin || '');
                fd.append('authorName', guestName || 'Guest');
                fd.append('versionId', activeVersion.id);
                fd.append('durationSec', String(recording.durationSec));
                return await uploadPublicVoiceNote(fd);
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
                if (pubAttachedVoice === voiceObj) {
                  if (res?.status === 403 || res?.feedbackClosed) {
                    handleClosed403(res);
                    return;
                  }
                  showToast(voiceObj.error, 'error');
                }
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
              if (pubAttachedVoice === voiceObj) showToast(voiceObj.error, 'error');
            })
            .finally(() => {
              voiceObj.uploading = false;
              if (pubAttachedVoice === voiceObj) renderPubAudioChip();
            });
        };
        voiceObj.retryUpload = runVoiceUpload;

        pubAttachedVoice = voiceObj;
        pubIsTranscribing = false;
        renderPubVoicePanel('idle');
        renderPubAudioChip();
        runVoiceUpload();
      },
      onError: (msg) => {
        pubIsTranscribing = false;
        renderPubVoicePanel('idle');
        showToast(msg, 'error');
      }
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

  const seekToPubComment = (commentId, sec) => {
    if (!Number.isFinite(sec)) return;
    if (publicPlayer?.supportsTimeSync) publicPlayer.seekTo(sec);
    document.querySelectorAll('#pub-notes-list .review-note-entry.is-active-seek').forEach((el) => el.classList.remove('is-active-seek'));
    const card = commentId ? document.querySelector(`#pub-notes-list [data-comment-id="${CSS.escape(commentId)}"]`) : null;
    if (card) {
      card.classList.add('is-active-seek');
      setTimeout(() => card.classList.remove('is-active-seek'), 1600);
    }
    if (commentId) publicPlayer?.highlightPin?.(commentId);
  };

  const bindPubNotesInteractions = (listEl) => {
    if (!listEl) return;
    bindPubMiniAudioPlayers(listEl);
    listEl.querySelectorAll('[data-pub-seek]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const card = btn.closest('[data-comment-id]');
        seekToPubComment(card?.dataset.commentId || '', Number(btn.dataset.pubSeek));
      });
    });
    listEl.querySelectorAll('[data-pub-seek-card]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target?.closest?.('button, a, input, textarea, form, .review-mini-audio')) return;
        seekToPubComment(card.dataset.commentId || '', Number(card.dataset.pubSeekCard));
      });
    });
    listEl.querySelectorAll('[data-pub-translate]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cid = btn.dataset.pubTranslate || '';
        if (!cid) return;
        if (pubTranslatedCommentIds.has(cid)) pubTranslatedCommentIds.delete(cid);
        else pubTranslatedCommentIds.add(cid);
        refreshPubNotesInPlace();
      });
    });
    listEl.querySelectorAll('[data-pub-edit]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        pubEditingCommentId = btn.dataset.pubEdit || '';
        replyingToId = '';
        pubConfirmDeleteId = '';
        refreshPubNotesInPlace();
        const ta = listEl.querySelector('.pub-edit-form textarea');
        if (ta) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
      });
    });
    listEl.querySelectorAll('[data-pub-cancel-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pubEditingCommentId = '';
        refreshPubNotesInPlace();
      });
    });
    listEl.querySelectorAll('.pub-edit-form').forEach((form) => {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const commentId = form.dataset.pubEditId;
        const nextBody = String(form.querySelector('textarea')?.value || '').trim();
        if (!commentId || !nextBody) return;
        const target = (state.data.comments || []).find((c) => c.id === commentId);
        if (!target) return;
        const prevBody = target.body;
        target.body = nextBody;
        pubEditingCommentId = '';
        refreshPubNotesInPlace();

        if (!String(commentId).startsWith('temp-')) {
          editPublicComment({
            slug,
            pin: state.pin || '',
            commentId,
            guestToken: getOrCreateGuestToken(),
            body: nextBody
          }).then((res) => {
            if (!res.ok) {
              target.body = prevBody;
              refreshPubNotesInPlace();
              if (res.status === 403 || res.feedbackClosed) {
                handleClosed403(res);
                return;
              }
              showToast(res.error || 'Could not update note.', 'error');
            }
          });
        }
      });
    });
    listEl.querySelectorAll('[data-pub-delete]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        pubConfirmDeleteId = btn.dataset.pubDelete || '';
        pubEditingCommentId = '';
        replyingToId = '';
        refreshPubNotesInPlace();
      });
    });
    listEl.querySelectorAll('[data-pub-cancel-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pubConfirmDeleteId = '';
        refreshPubNotesInPlace();
      });
    });
    listEl.querySelectorAll('[data-pub-confirm-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const commentId = btn.dataset.pubConfirmDelete;
        if (!commentId) return;
        const prevComments = [...(state.data.comments || [])];
        stopPubMiniAudio();
        state.data.comments = (state.data.comments || []).filter((c) => c.id !== commentId && c.parent_id !== commentId);
        pubConfirmDeleteId = '';
        refreshPubNotesInPlace();

        if (!String(commentId).startsWith('temp-')) {
          deletePublicComment({
            slug,
            pin: state.pin || '',
            commentId,
            guestToken: getOrCreateGuestToken()
          }).then((res) => {
            if (!res.ok) {
              state.data.comments = prevComments;
              refreshPubNotesInPlace();
              if (res.status === 403 || res.feedbackClosed) {
                handleClosed403(res);
                return;
              }
              showToast(res.error || 'Could not delete note.', 'error');
            }
          });
        }
      });
    });
    listEl.querySelectorAll('[data-pub-reply]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        replyingToId = btn.dataset.pubReply;
        pubEditingCommentId = '';
        pubConfirmDeleteId = '';
        refreshPubNotesInPlace();
      });
    });
    listEl.querySelectorAll('[data-pub-cancel-reply]').forEach((btn) => {
      btn.addEventListener('click', () => {
        replyingToId = '';
        refreshPubNotesInPlace();
      });
    });
    listEl.querySelectorAll('.pub-reply-form').forEach((form) => {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!activeVersion) return;
        const name = String(guestName || document.getElementById('pub-author-name')?.value || '').trim() || 'Guest';
        guestName = name;
        saveStoredGuestName(name);
        const body = String(form.querySelector('input')?.value || '').trim();
        if (!body) return;
        const guestToken = getOrCreateGuestToken();
        const tempId = `temp-${crypto.randomUUID ? crypto.randomUUID() : Date.now()}`;
        const optReply = {
          id: tempId,
          _optimistic: true,
          version_id: activeVersion.id,
          parent_id: form.dataset.parentId,
          author_name: name,
          author_role: 'couple',
          visibility: 'public',
          canEdit: Boolean(guestToken),
          body,
          created_at: new Date().toISOString()
        };
        state.data.comments = [...(state.data.comments || []), optReply];
        replyingToId = '';
        refreshPubNotesInPlace();
        postPublicComment({
          slug,
          pin: state.pin || '',
          versionId: activeVersion.id,
          parentId: form.dataset.parentId,
          authorName: name,
          authorRole: 'couple',
          guestToken,
          visibility: 'public',
          body
        }).then((res) => {
          if (!res.ok) {
            state.data.comments = (state.data.comments || []).filter((c) => c.id !== tempId);
            refreshPubNotesInPlace();
            if (res.status === 403 || res.feedbackClosed) {
              handleClosed403(res);
              return;
            }
            showToast(res.error || 'Could not post reply.', 'error');
            return;
          }
          state.data.comments = (state.data.comments || []).map((c) => (c.id === tempId ? res.comment : c));
          refreshPubNotesInPlace();
        });
      });
    });
  };

  const refreshPubNotesInPlace = () => {
    const listEl = document.getElementById('pub-notes-list');
    const verC = activeVersion ? (state.data?.comments || []).filter((c) => c.version_id === activeVersion.id) : [];
    const topC = verC.filter((c) => !c.parent_id);
    if (listEl) {
      preserveScroll(() => {
        stopPubMiniAudio();
        listEl.innerHTML = renderPubNotesSections(verC, { canReply: !feedbackClosed });
        bindPubNotesInteractions(listEl);
      });
    }
    const titleEl = document.querySelector('#pub-notes-list')?.previousElementSibling?.querySelector('.review-notes-title');
    if (titleEl) titleEl.textContent = `Notes (${topC.length})`;
    publicPlayer?.updateComments(topC);
  };

  bindPubNotesInteractions(document.getElementById('pub-notes-list'));

  document.getElementById('pub-comment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeVersion) return;

    const submitBtn = document.getElementById('pub-comment-submit');
    const origSubmitHtml = submitBtn ? submitBtn.innerHTML : '+ Add note';
    const setSubmitSaving = (saving) => {
      if (!submitBtn) return;
      submitBtn.disabled = saving;
      submitBtn.innerHTML = saving
        ? `<span class="review-btn-spinner" aria-hidden="true"></span><span>Saving...</span>`
        : origSubmitHtml;
    };

    const nameInput = document.getElementById('pub-author-name');
    guestName = String(nameInput ? nameInput.value : guestName || '').trim();
    if (!guestName) {
      pubEditingName = true;
      nameInput?.focus();
      showToast('Please enter your name.', 'error');
      return;
    }
    saveStoredGuestName(guestName);
    if (pubEditingName) {
      pubEditingName = false;
      const wrap = document.getElementById('pub-name-container');
      if (wrap) {
        wrap.innerHTML = `
          <div class="review-name-pill">
            <span>Commenting as <strong>${escapeHtml(guestName)}</strong></span>
            <span class="review-name-pill-dot" aria-hidden="true">·</span>
            <button type="button" class="review-text-action" id="pub-change-name-btn">Edit</button>
          </div>`;
        wrap.querySelector('#pub-change-name-btn')?.addEventListener('click', () => {
          pubEditingName = true;
          onStateChange({ ...state });
        });
      }
    }

    let tcSec = null;
    if (composerMode === 'timestamped') {
      if (publicPlayer?.capabilities?.timeSync) {
        const cur = pubLockedTimecode !== null ? pubLockedTimecode : publicPlayer.getCurrentTime();
        tcSec = Number(Math.max(0, cur).toFixed(3));
      } else {
        const parsedTc = parseTimecodeInput(document.getElementById('pub-tc-input')?.value || '');
        if (Number.isNaN(parsedTc)) {
          showToast('Use mm:ss or hh:mm:ss for timecode.', 'error');
          return;
        }
        tcSec = parsedTc;
      }
    }

    const bodyEl = document.getElementById('pub-comment-body');
    const rawBody = String(bodyEl?.value || '').trim();
    if (!rawBody && !pubAttachedVoice) {
      bodyEl?.focus();
      return;
    }

    const voiceObj = pubAttachedVoice;
    let resolvedVoice = voiceObj;
    const isVoicePending = Boolean(voiceObj?.uploading && voiceObj?.uploadPromise);
    if (voiceObj && !isVoicePending && !voiceObj.objectPath && !voiceObj.voiceR2Key) {
      showToast(voiceObj.error || 'Voice note upload failed. Remove it and record again.', 'error');
      return;
    }
    const guestToken = getOrCreateGuestToken();

    // For voice comments, await R2 upload + Postgres INSERT before clearing composer
    if (voiceObj) {
      setSubmitSaving(true);
      try {
        if (isVoicePending) {
          const upRes = await voiceObj.uploadPromise;
          if (!upRes?.ok || (!upRes.objectPath && !upRes.voiceR2Key)) {
            if (upRes?.status === 403 || upRes?.feedbackClosed) {
              handleClosed403(upRes);
              return;
            }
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
          slug,
          pin: state.pin || '',
          versionId: activeVersion.id,
          authorName: guestName,
          authorRole: 'couple',
          guestToken,
          visibility: 'public',
          timecodeSeconds: tcSec,
          body: finalBody,
          voiceNoteDurationSec: resolvedVoice.durationSec,
          voiceNoteTranscript: resolvedVoice.transcript || ''
        };
        if (resolvedVoice.objectPath) payload.voiceNoteUrl = resolvedVoice.objectPath;
        if (resolvedVoice.voiceR2Key) {
          payload.voiceR2Key = resolvedVoice.voiceR2Key;
          if (resolvedVoice.voiceSizeBytes) payload.voiceSizeBytes = resolvedVoice.voiceSizeBytes;
        }
        if (resolvedVoice.transcriptEn) payload.transcriptEn = resolvedVoice.transcriptEn;

        const res = await postPublicComment(payload);
        if (!res.ok || !res.comment) {
          if (res.status === 403 || res.feedbackClosed) {
            handleClosed403(res);
            return;
          }
          showToast(res.error || 'Could not save voice note comment.', 'error');
          setSubmitSaving(false);
          return;
        }

        const localUrl = voiceObj.previewUrl || '';
        if (localUrl) {
          pubRetainedPreviewUrls.add(localUrl);
          voiceObj.previewUrl = '';
        }
        const stableAudioUrl = localUrl || res.comment?.voice_note_signed_url || resolvedVoice.signedUrl || '';
        const finalComment = stableAudioUrl
          ? { ...res.comment, voice_note_signed_url: stableAudioUrl }
          : res.comment;

        state.data.comments = [...(state.data.comments || []), finalComment];
        if (bodyEl) bodyEl.value = '';
        pubAttachedVoice = null;
        resetPubLockState();
        renderPubAudioChip();
        syncPubComposerUi();
        refreshPubNotesInPlace();
      } catch (err) {
        showToast(err?.message || 'Could not save voice note comment.', 'error');
      } finally {
        setSubmitSaving(false);
      }
      return;
    }

    const tempId = `temp-${crypto.randomUUID ? crypto.randomUUID() : Date.now()}`;
    const optComment = {
      id: tempId,
      _optimistic: true,
      _transcribing: false,
      version_id: activeVersion.id,
      parent_id: null,
      timecode_seconds: tcSec,
      author_name: guestName,
      author_role: 'couple',
      visibility: 'public',
      canEdit: Boolean(guestToken),
      body: rawBody,
      resolved: false,
      created_at: new Date().toISOString()
    };

    state.data.comments = [...(state.data.comments || []), optComment];
    if (bodyEl) bodyEl.value = '';
    resetPubLockState();
    syncPubComposerUi();
    refreshPubNotesInPlace();

    const res = await postPublicComment({
      slug,
      pin: state.pin || '',
      versionId: activeVersion.id,
      authorName: guestName,
      authorRole: 'couple',
      guestToken,
      visibility: 'public',
      timecodeSeconds: tcSec,
      body: rawBody
    });
    if (!res.ok || !res.comment) {
      state.data.comments = (state.data.comments || []).filter((c) => c.id !== tempId);
      if (bodyEl && rawBody && !bodyEl.value) bodyEl.value = rawBody;
      refreshPubNotesInPlace();
      if (res.status === 403 || res.feedbackClosed) {
        handleClosed403(res);
        return;
      }
      showToast(res.error || 'Could not post note.', 'error');
      return;
    }

    state.data.comments = (state.data.comments || []).map((c) => (c.id === tempId ? res.comment : c));
    refreshPubNotesInPlace();
  });

  const handleApproval = (status) => {
    if (!activeVersion) return;
    const approverName =
      String(guestName || document.getElementById('pub-author-name')?.value || '').trim() ||
      window.prompt('Enter your name to confirm:')?.trim() ||
      '';
    if (!approverName) return;
    guestName = approverName;
    saveStoredGuestName(approverName);

    const prevStatus = state.data.project?.status;
    const prevVersions = [...(state.data.versions || [])];
    const optimisticVer = {
      ...activeVersion,
      status,
      approved_at: status === 'approved' ? new Date().toISOString() : activeVersion.approved_at,
      approved_by_name: approverName
    };
    const optimisticVersions = prevVersions.map((v) => (v.id === activeVersion.id ? optimisticVer : v));

    // Optimistic confirmation (< 50ms) — zero skeleton hang
    pubConfirmation = {
      status,
      draftLabel: formatClientDraftLabel(activeVersion)
    };
    onStateChange({
      ...state,
      data: {
        ...state.data,
        project: { ...state.data.project, status },
        versions: optimisticVersions
      }
    });

    submitPublicApproval({
      slug,
      pin: state.pin || '',
      versionId: activeVersion.id,
      status,
      approverName
    }).then((res) => {
      if (!res.ok) {
        pubConfirmation = null;
        if (res.status === 403 || res.feedbackClosed) {
          handleClosed403(res);
          return;
        }
        onStateChange({
          ...state,
          data: {
            ...state.data,
            project: { ...state.data.project, status: prevStatus },
            versions: prevVersions
          }
        });
        showToast(res.error || 'Could not update status.', 'error');
        return;
      }
      const finalVersions = prevVersions.map((v) => (v.id === activeVersion.id ? res.version : v));
      state.data.project = { ...state.data.project, status: res.projectStatus || status };
      state.data.versions = finalVersions;
    });
  };

  document.getElementById('pub-approve-cut')?.addEventListener('click', () => handleApproval('approved'));
  document.getElementById('pub-req-changes')?.addEventListener('click', () => handleApproval('changes_requested'));
}
