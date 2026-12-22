import { createDriveAdapter } from './playerAdapters/driveAdapter.js';
import { createHtml5Adapter } from './playerAdapters/html5Adapter.js';
import { createVimeoAdapter } from './playerAdapters/vimeoAdapter.js';
import { createYouTubeAdapter } from './playerAdapters/youtubeAdapter.js';
import { escapeHtml, formatTimecode, parseStreamVideoUrl, parseTimecodeInput } from './utils.js';

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

const ICONS = {
  play: `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6,4 20,12 6,20"/></svg>`,
  pause: `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4.5" height="16" rx="1"/><rect x="13.5" y="4" width="4.5" height="16" rx="1"/></svg>`,
  volume: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
  muted: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`,
  fullscreen: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`,
  exitFullscreen: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>`
};

export function classifyPinDot(comment) {
  if (comment?.resolved) return 'resolved';
  if (comment?.visibility === 'team_only') return 'team';
  return 'public';
}

export function computeScrubberPercent(seconds, duration) {
  const s = Number(seconds);
  const d = Number(duration);
  if (!Number.isFinite(s) || !Number.isFinite(d) || d <= 0) return 0;
  return Math.max(0, Math.min(100, (s / d) * 100));
}

export function isEditableElement(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

function selectAdapter(parsed) {
  if (parsed.useHtml5Video) return createHtml5Adapter(parsed);
  if (parsed.provider === 'youtube') return createYouTubeAdapter(parsed);
  if (parsed.provider === 'vimeo') return createVimeoAdapter(parsed);
  return createDriveAdapter(parsed);
}

export function renderVideoPlayerHtml(version) {
  if (!version) {
    return `
      <div class="review-video-frame">
        <div class="review-video-placeholder">
          <strong style="color:#e3e3e3;">No video version yet</strong>
          <span>Add a Dropbox, YouTube, Vimeo, Google Drive, or direct MP4 link to begin review.</span>
        </div>
      </div>
    `;
  }

  if (version.source_type === 'direct_upload') {
    return `
      <div class="review-video-frame">
        <div class="review-video-placeholder">
          <strong style="color:#e3e3e3;">Direct Upload Playback</strong>
          <span>Cloudflare R2 / Stream signed playback arrives in a future step.</span>
          <span style="font-size:11.5px;color:#767676;">Key: ${escapeHtml(version.storage_key || 'pending')}</span>
        </div>
      </div>
    `;
  }

  const parsed = parseStreamVideoUrl(version.source_url || '');
  if (!parsed.ok) {
    return `
      <div class="review-video-frame">
        <div class="review-video-placeholder">
          <strong style="color:#f87171;">Unsupported video link</strong>
          <span>${escapeHtml(parsed.error)}</span>
        </div>
      </div>
    `;
  }

  return `
    <div class="review-player-shell" id="review-player-shell" data-provider="${escapeHtml(parsed.provider)}">
      <div class="review-video-frame" id="review-video-frame">
        <div class="review-video-stage" id="review-video-stage"></div>
        <div class="review-video-clicklayer" id="review-video-clicklayer" aria-hidden="true"></div>
        <div class="review-player-error" id="review-player-error" hidden></div>
      </div>
      <div class="review-controls-root" id="review-controls-root"></div>
    </div>
  `;
}

export function createPlayerController({
  version,
  comments = [],
  onTimeUpdate = null,
  onSelectComment = null,
  onManualTimestampLock = null
} = {}) {
  const parsed =
    version?.source_type === 'stream_link'
      ? parseStreamVideoUrl(version.source_url || '')
      : { ok: false, provider: '', supportsTimeSync: false };

  if (!parsed.ok) {
    return {
      provider: '',
      capabilities: { customChrome: false, timeSync: false, playbackRate: false, volume: false },
      supportsTimeSync: false,
      play() {},
      pause() {},
      seekTo() {
        return false;
      },
      getCurrentTime: () => 0,
      getDuration: () => 0,
      updateComments() {},
      destroy() {}
    };
  }

  const adapter = selectAdapter(parsed);
  let capabilities = { ...adapter.capabilities };
  let currentComments = Array.isArray(comments) ? comments : [];
  let currentTime = 0;
  let duration = Math.max(0, Number(version?.duration_seconds) || 0);
  let isPlaying = false;
  let volume = 1;
  let isMuted = false;
  let playbackRate = 1;
  let isScrubbing = false;
  let destroyed = false;

  const shellEl = document.getElementById('review-player-shell');
  const stageEl = document.getElementById('review-video-stage');
  const clickLayerEl = document.getElementById('review-video-clicklayer');
  const errorEl = document.getElementById('review-player-error');
  const controlsRoot = document.getElementById('review-controls-root');

  let cleanupFns = [];
  const listen = (target, event, handler, opts) => {
    if (!target) return;
    target.addEventListener(event, handler, opts);
    cleanupFns.push(() => target.removeEventListener(event, handler, opts));
  };

  const formatTimer = () => `${formatTimecode(currentTime)} / ${duration > 0 ? formatTimecode(duration) : '--:--'}`;

  const renderPinDotsHtml = () => {
    if (duration <= 0) return '';
    return currentComments
      .filter((c) => !c.parent_id && c.timecode_seconds !== null && c.timecode_seconds !== undefined)
      .map((c) => {
        const pct = computeScrubberPercent(c.timecode_seconds, duration);
        const kind = classifyPinDot(c);
        const code = c.short_code ? `#${c.short_code} · ` : '';
        const label = `${code}${formatTimecode(c.timecode_seconds)} — ${c.author_name || 'Note'}`;
        return `<button type="button" class="review-pin-dot review-pin-dot--${kind}" data-pin-id="${escapeHtml(c.id)}" data-pin-tc="${escapeHtml(c.timecode_seconds)}" style="left:${pct.toFixed(3)}%;" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"></button>`;
      })
      .join('');
  };

  const bindPinDots = () => {
    controlsRoot?.querySelectorAll('[data-pin-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.pinId || '';
        const tc = Number(btn.dataset.pinTc);
        if (Number.isFinite(tc) && capabilities.timeSync) adapter.seekTo(tc);
        if (id && typeof onSelectComment === 'function') onSelectComment(id);
      });
    });
  };

  const syncTransportUi = () => {
    if (!controlsRoot || !capabilities.customChrome) return;
    const playBtn = controlsRoot.querySelector('#rev-ctrl-play');
    if (playBtn) {
      playBtn.innerHTML = isPlaying ? ICONS.pause : ICONS.play;
      playBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
      playBtn.title = isPlaying ? 'Pause (Space / K)' : 'Play (Space / K)';
    }
    const timeEl = controlsRoot.querySelector('#rev-ctrl-time');
    if (timeEl) timeEl.textContent = formatTimer();

    const pct = computeScrubberPercent(currentTime, duration);
    const fillEl = controlsRoot.querySelector('#rev-scrubber-fill');
    const thumbEl = controlsRoot.querySelector('#rev-scrubber-thumb');
    if (fillEl) fillEl.style.width = `${pct.toFixed(3)}%`;
    if (thumbEl) thumbEl.style.left = `${pct.toFixed(3)}%`;

    const muteBtn = controlsRoot.querySelector('#rev-ctrl-mute');
    if (muteBtn) {
      muteBtn.innerHTML = isMuted || volume <= 0.001 ? ICONS.muted : ICONS.volume;
      muteBtn.setAttribute('aria-label', isMuted ? 'Unmute' : 'Mute');
    }
    const volSlider = controlsRoot.querySelector('#rev-ctrl-vol');
    if (volSlider && document.activeElement !== volSlider) {
      volSlider.value = String(Math.round((isMuted ? 0 : volume) * 100));
    }
    const rateSel = controlsRoot.querySelector('#rev-ctrl-rate');
    if (rateSel) {
      rateSel.disabled = !capabilities.playbackRate;
      rateSel.value = String(playbackRate);
    }
    const fsBtn = controlsRoot.querySelector('#rev-ctrl-fs');
    if (fsBtn) {
      const inFs = Boolean(document.fullscreenElement && document.fullscreenElement === shellEl);
      fsBtn.innerHTML = inFs ? ICONS.exitFullscreen : ICONS.fullscreen;
      fsBtn.setAttribute('aria-label', inFs ? 'Exit fullscreen' : 'Fullscreen');
    }
  };

  const renderControls = () => {
    if (!controlsRoot || destroyed) return;

    if (!capabilities.customChrome) {
      if (clickLayerEl) clickLayerEl.style.display = 'none';
      const stamped = currentComments.filter(
        (c) => !c.parent_id && c.timecode_seconds !== null && c.timecode_seconds !== undefined
      );
      controlsRoot.innerHTML = `
        <div class="review-drive-bar">
          <div class="review-drive-entry">
            <span class="review-drive-label">Manual timestamp</span>
            <input type="text" class="review-drive-input" id="rev-drive-tc" placeholder="MM:SS" inputmode="numeric" />
            <button type="button" class="review-btn review-btn--sm" id="rev-drive-lock">Lock Timestamp</button>
          </div>
          ${
            stamped.length
              ? `<div class="review-drive-chips">
                  ${stamped
                    .map((c) => {
                      const kind = classifyPinDot(c);
                      const code = c.short_code ? `#${c.short_code} · ` : '';
                      return `<button type="button" class="review-drive-chip review-drive-chip--${kind}" data-pin-id="${escapeHtml(c.id)}" data-pin-tc="${escapeHtml(c.timecode_seconds)}">${escapeHtml(`${code}${formatTimecode(c.timecode_seconds)}`)}</button>`;
                    })
                    .join('')}
                </div>`
              : `<span class="review-drive-hint">Enter MM:SS to pin notes to a moment in this preview.</span>`
          }
        </div>
      `;
      bindPinDots();
      const driveInput = controlsRoot.querySelector('#rev-drive-tc');
      const lockManual = () => {
        const sec = parseTimecodeInput(driveInput?.value || '');
        if (sec === null || Number.isNaN(sec)) {
          driveInput?.focus();
          return;
        }
        if (typeof onManualTimestampLock === 'function') onManualTimestampLock(sec);
      };
      controlsRoot.querySelector('#rev-drive-lock')?.addEventListener('click', lockManual);
      driveInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          lockManual();
        }
      });
      return;
    }

    if (clickLayerEl) clickLayerEl.style.display = 'block';
    controlsRoot.innerHTML = `
      <div class="review-controls-bar" role="group" aria-label="Video player controls">
        <div class="review-scrubber" id="rev-scrubber" role="slider" aria-label="Seek timeline" aria-valuemin="0" aria-valuemax="${Math.round(duration)}" aria-valuenow="${Math.round(currentTime)}" tabindex="0">
          <div class="review-scrubber-track">
            <div class="review-scrubber-fill" id="rev-scrubber-fill"></div>
            <div class="review-scrubber-pins" id="rev-scrubber-pins">${renderPinDotsHtml()}</div>
          </div>
          <div class="review-scrubber-thumb" id="rev-scrubber-thumb"></div>
          <div class="review-scrubber-tooltip" id="rev-scrubber-tooltip" hidden>00:00</div>
        </div>
        <div class="review-transport">
          <div class="review-transport-left">
            <button type="button" class="review-ctrl-btn" id="rev-ctrl-play" aria-label="Play" title="Play (Space / K)">${ICONS.play}</button>
            <span class="review-ctrl-time" id="rev-ctrl-time">${escapeHtml(formatTimer())}</span>
          </div>
          <div class="review-transport-right">
            <select class="review-ctrl-rate" id="rev-ctrl-rate" aria-label="Playback speed" title="Playback speed">
              ${PLAYBACK_RATES.map((r) => `<option value="${r}" ${r === playbackRate ? 'selected' : ''}>${r}x</option>`).join('')}
            </select>
            <div class="review-vol-group">
              <button type="button" class="review-ctrl-btn" id="rev-ctrl-mute" aria-label="Mute" title="Mute (M)">${ICONS.volume}</button>
              <input type="range" class="review-vol-slider" id="rev-ctrl-vol" min="0" max="100" value="100" aria-label="Volume" />
            </div>
            <button type="button" class="review-ctrl-btn" id="rev-ctrl-fs" aria-label="Fullscreen" title="Fullscreen (F)">${ICONS.fullscreen}</button>
          </div>
        </div>
      </div>
    `;

    bindPinDots();

    const scrubber = controlsRoot.querySelector('#rev-scrubber');
    const tooltip = controlsRoot.querySelector('#rev-scrubber-tooltip');

    const timeFromPointer = (clientX) => {
      if (!scrubber || duration <= 0) return 0;
      const rect = scrubber.getBoundingClientRect();
      if (!rect.width) return 0;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return ratio * duration;
    };

    const updateTooltip = (clientX) => {
      if (!scrubber || !tooltip || duration <= 0) return;
      const rect = scrubber.getBoundingClientRect();
      const clampedX = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const t = (clampedX / rect.width) * duration;
      tooltip.textContent = formatTimecode(t);
      tooltip.style.left = `${clampedX}px`;
      tooltip.hidden = false;
    };

    scrubber?.addEventListener('pointermove', (e) => {
      updateTooltip(e.clientX);
      if (isScrubbing) {
        const t = timeFromPointer(e.clientX);
        currentTime = t;
        syncTransportUi();
      }
    });
    scrubber?.addEventListener('pointerleave', () => {
      if (tooltip && !isScrubbing) tooltip.hidden = true;
    });
    scrubber?.addEventListener('pointerdown', (e) => {
      if (e.target.closest('[data-pin-id]') || duration <= 0) return;
      isScrubbing = true;
      scrubber.setPointerCapture?.(e.pointerId);
      const t = timeFromPointer(e.clientX);
      currentTime = t;
      updateTooltip(e.clientX);
      syncTransportUi();
    });
    scrubber?.addEventListener('pointerup', (e) => {
      if (!isScrubbing) return;
      isScrubbing = false;
      scrubber.releasePointerCapture?.(e.pointerId);
      const t = timeFromPointer(e.clientX);
      adapter.seekTo(t);
      if (tooltip) tooltip.hidden = true;
    });

    controlsRoot.querySelector('#rev-ctrl-play')?.addEventListener('click', togglePlay);
    controlsRoot.querySelector('#rev-ctrl-rate')?.addEventListener('change', (e) => {
      const next = Number(e.target.value) || 1;
      playbackRate = next;
      adapter.setRate(next);
    });
    controlsRoot.querySelector('#rev-ctrl-mute')?.addEventListener('click', toggleMute);
    controlsRoot.querySelector('#rev-ctrl-vol')?.addEventListener('input', (e) => {
      const v = Math.max(0, Math.min(1, Number(e.target.value) / 100));
      volume = v;
      isMuted = v <= 0.001;
      adapter.setVolume(v, isMuted);
      syncTransportUi();
    });
    controlsRoot.querySelector('#rev-ctrl-fs')?.addEventListener('click', toggleFullscreen);

    syncTransportUi();
  };

  const togglePlay = () => {
    if (!capabilities.customChrome) return;
    if (isPlaying) adapter.pause();
    else adapter.play();
  };

  const toggleMute = () => {
    if (!capabilities.volume) return;
    isMuted = !isMuted;
    if (!isMuted && volume <= 0.01) volume = 0.7;
    adapter.setVolume(volume, isMuted);
    syncTransportUi();
  };

  const toggleFullscreen = () => {
    if (!shellEl) return;
    if (document.fullscreenElement === shellEl) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      shellEl.requestFullscreen?.().catch(() => {});
    }
  };

  const showError = (msg) => {
    if (!errorEl) return;
    errorEl.textContent = msg;
    errorEl.hidden = false;
  };

  const updatePinsOnly = () => {
    if (!controlsRoot || destroyed) return;
    if (!capabilities.customChrome) {
      renderControls();
      return;
    }
    const pinsEl = controlsRoot.querySelector('#rev-scrubber-pins');
    if (pinsEl) {
      pinsEl.innerHTML = renderPinDotsHtml();
      bindPinDots();
    }
  };

  if (clickLayerEl) {
    listen(clickLayerEl, 'click', togglePlay);
    listen(clickLayerEl, 'dblclick', toggleFullscreen);
  }

  listen(document, 'fullscreenchange', syncTransportUi);

  listen(window, 'keydown', (e) => {
    if (destroyed || !capabilities.customChrome) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (isEditableElement(e.target) || isEditableElement(document.activeElement)) return;
    const modalRoot = document.getElementById('review-modal-root');
    if (modalRoot && modalRoot.children.length > 0) return;

    const key = e.key;
    if (key === ' ' || key === 'k' || key === 'K') {
      e.preventDefault();
      togglePlay();
    } else if (key === 'j' || key === 'J' || key === 'ArrowLeft') {
      e.preventDefault();
      const delta = e.shiftKey ? 1 : 5;
      adapter.seekTo(Math.max(0, currentTime - delta));
    } else if (key === 'l' || key === 'L' || key === 'ArrowRight') {
      e.preventDefault();
      const delta = e.shiftKey ? 1 : 5;
      const maxT = duration > 0 ? duration : currentTime + delta;
      adapter.seekTo(Math.min(maxT, currentTime + delta));
    } else if (key === 'm' || key === 'M') {
      toggleMute();
    } else if (key === 'f' || key === 'F') {
      toggleFullscreen();
    }
  });

  renderControls();

  if (stageEl) {
    adapter.mount(stageEl, {
      onReady: () => {
        if (destroyed) return;
        syncTransportUi();
      },
      onTime: (t) => {
        if (destroyed || isScrubbing) return;
        currentTime = t;
        syncTransportUi();
        const scrubber = controlsRoot?.querySelector('#rev-scrubber');
        scrubber?.setAttribute('aria-valuenow', String(Math.round(currentTime)));
        if (typeof onTimeUpdate === 'function') onTimeUpdate(currentTime);
      },
      onDuration: (d) => {
        if (destroyed || !(d > 0)) return;
        duration = d;
        const scrubber = controlsRoot?.querySelector('#rev-scrubber');
        scrubber?.setAttribute('aria-valuemax', String(Math.round(duration)));
        updatePinsOnly();
        syncTransportUi();
      },
      onPlayState: (nextPlaying) => {
        if (destroyed) return;
        isPlaying = Boolean(nextPlaying);
        syncTransportUi();
      },
      onRate: (r) => {
        if (destroyed) return;
        playbackRate = r;
        syncTransportUi();
      },
      onVolume: (v, m) => {
        if (destroyed) return;
        volume = v;
        isMuted = Boolean(m);
        syncTransportUi();
      },
      onError: (msg) => {
        if (destroyed) return;
        showError(msg);
      },
      onCapabilitiesChange: (nextCaps) => {
        if (destroyed) return;
        capabilities = { ...capabilities, ...nextCaps };
        renderControls();
      }
    });
  }

  return {
    provider: adapter.provider,
    get capabilities() {
      return { ...capabilities };
    },
    get supportsTimeSync() {
      return Boolean(capabilities.timeSync);
    },
    play: () => adapter.play(),
    pause: () => adapter.pause(),
    seekTo: (sec) => adapter.seekTo(sec),
    getCurrentTime: () => adapter.getCurrentTime?.() ?? currentTime,
    getDuration: () => duration,
    updateComments(nextComments) {
      currentComments = Array.isArray(nextComments) ? nextComments : [];
      updatePinsOnly();
    },
    destroy() {
      destroyed = true;
      for (const fn of cleanupFns) fn();
      cleanupFns = [];
      adapter.destroy();
    }
  };
}
