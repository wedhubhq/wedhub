import { createDriveAdapter } from './playerAdapters/driveAdapter.js';
import { createHtml5Adapter } from './playerAdapters/html5Adapter.js';
import { createVimeoAdapter } from './playerAdapters/vimeoAdapter.js';
import { createYouTubeAdapter } from './playerAdapters/youtubeAdapter.js';
import { escapeHtml, formatTimecode, formatTimecodeRange, parseStreamVideoUrl } from './utils.js';

const PLAYBACK_RATES = [0.5, 1, 1.25, 1.5, 2];

const ICONS = {
  play: `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6,4 20,12 6,20"/></svg>`,
  pause: `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4.5" height="16" rx="1"/><rect x="13.5" y="4" width="4.5" height="16" rx="1"/></svg>`,
  volume: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
  muted: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`,
  fullscreen: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`,
  exitFullscreen: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>`,
  more: `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>`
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
  if (parsed.provider === 'google_drive') return createDriveAdapter(parsed);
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
    const hasSignedR2 = Boolean(version.playback_url && /^https?:\/\//i.test(String(version.playback_url)));
    if (hasSignedR2) {
      return `
        <div class="review-player-shell" id="review-player-shell" data-provider="cloudflare_r2">
          <div class="review-video-frame" id="review-video-frame">
            <div class="review-video-stage" id="review-video-stage"></div>
            <div class="review-video-clicklayer" id="review-video-clicklayer" aria-hidden="true"></div>
            <div class="review-player-error" id="review-player-error" hidden></div>
          </div>
          <div class="review-controls-root" id="review-controls-root"></div>
        </div>
      `;
    }
    return `
      <div class="review-video-frame">
        <div class="review-video-placeholder">
          <span class="review-btn-spinner" aria-hidden="true"></span>
          <strong style="color:#e3e3e3;margin-top:8px;">Preparing secure video playback...</strong>
          <span style="font-size:12px;color:#8a8a92;">Your cut will begin playing momentarily.</span>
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
  onCapabilitiesChange = null,
  onOpenFileDetails = null,
  resolveDriveStreamUrl = null
} = {}) {
  const isDirectR2 = Boolean(
    (version?.source_type === 'direct_upload' || version?.storage_provider === 'r2') &&
      version?.playback_url &&
      /^https?:\/\//i.test(String(version.playback_url))
  );
  const parsedBase = isDirectR2
    ? {
        ok: true,
        provider: 'cloudflare_r2',
        embedUrl: version.playback_url,
        useHtml5Video: true,
        supportsTimeSync: true
      }
    : version?.source_type === 'stream_link'
      ? parseStreamVideoUrl(version.source_url || '')
      : { ok: false, provider: '', supportsTimeSync: false };

  const parsed =
    parsedBase.ok && parsedBase.provider === 'google_drive'
      ? {
          ...parsedBase,
          ...(version?.drive_stream_url ? { driveStreamUrl: version.drive_stream_url } : {}),
          ...(typeof resolveDriveStreamUrl === 'function' ? { resolveDriveStreamUrl } : {})
        }
      : parsedBase;

  if (!parsed.ok) {
    return {
      provider: '',
      capabilities: { customChrome: false, timeSync: false, playbackRate: false, volume: false },
      supportsTimeSync: false,
      isPlaying: () => false,
      play() {},
      pause() {},
      seekTo() {
        return false;
      },
      getCurrentTime: () => 0,
      getDuration: () => 0,
      getVideoInfo: () => ({ width: 0, height: 0, duration: 0, provider: '' }),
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
  let timelineZoomed = false;
  let moreMenuOpen = false;
  let fallbackReason = '';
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
        const tcLabel = formatTimecodeRange(c.timecode_seconds, c.end_time_seconds);
        const label = `${tcLabel} - ${c.author_name || 'Note'}`;
        return `<button type="button" class="review-pin-dot review-pin-dot--${kind}" data-pin-id="${escapeHtml(c.id)}" data-pin-tc="${escapeHtml(c.timecode_seconds)}" style="left:${pct.toFixed(3)}%;" aria-label="${escapeHtml(label)}"></button>`;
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

  const getVideoInfo = () => {
    const videoEl = stageEl?.querySelector('video') || null;
    const width = videoEl && Number(videoEl.videoWidth) > 0 ? Number(videoEl.videoWidth) : 0;
    const height = videoEl && Number(videoEl.videoHeight) > 0 ? Number(videoEl.videoHeight) : 0;
    return { width, height, duration, provider: adapter.provider };
  };

  const renderRulerTicksHtml = () => {
    const ticks = [];
    const total = timelineZoomed ? 80 : 40;
    for (let i = 0; i <= total; i++) {
      const pct = (i / total) * 100;
      const isMajor = i % 5 === 0;
      ticks.push(
        `<span class="review-ruler-tick ${isMajor ? 'is-major' : ''}" style="left:${pct.toFixed(2)}%;"></span>`
      );
    }
    return ticks.join('');
  };

  const closeMoreMenu = () => {
    moreMenuOpen = false;
    const menu = controlsRoot?.querySelector('#rev-more-menu');
    const btn = controlsRoot?.querySelector('#rev-ctrl-more');
    if (menu) menu.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  };

  const syncZoomUi = () => {
    const scrollEl = controlsRoot?.querySelector('#rev-ruler-scroll');
    const zoomBtn = controlsRoot?.querySelector('#rev-more-zoom');
    const ticksEl = controlsRoot?.querySelector('.review-ruler-ticks');
    if (scrollEl) scrollEl.classList.toggle('is-zoomed', timelineZoomed);
    if (zoomBtn) {
      zoomBtn.classList.toggle('is-active', timelineZoomed);
      const stateSpan = zoomBtn.querySelector('[data-zoom-state]');
      if (stateSpan) stateSpan.textContent = timelineZoomed ? 'On' : 'Off';
    }
    if (ticksEl) ticksEl.innerHTML = renderRulerTicksHtml();
    if (timelineZoomed && scrollEl && duration > 0) {
      const ratio = Math.max(0, Math.min(1, currentTime / duration));
      const target = ratio * scrollEl.scrollWidth - scrollEl.clientWidth / 2;
      scrollEl.scrollLeft = Math.max(0, target);
    }
  };

  const syncTransportUi = () => {
    if (!controlsRoot || !capabilities.customChrome) return;
    const playBtn = controlsRoot.querySelector('#rev-ctrl-play');
    if (playBtn) {
      playBtn.innerHTML = isPlaying ? ICONS.pause : ICONS.play;
      playBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
      playBtn.title = isPlaying ? 'Pause (Space / K)' : 'Play (Space / K)';
    }
    const curEl = controlsRoot.querySelector('#rev-ctrl-cur');
    const durEl = controlsRoot.querySelector('#rev-ctrl-dur');
    const rulerCurEl = controlsRoot.querySelector('#rev-ruler-cur');
    const rulerDurEl = controlsRoot.querySelector('#rev-ruler-dur');
    const curStr = formatTimecode(currentTime);
    const durStr = duration > 0 ? formatTimecode(duration) : '--:--';
    if (curEl) curEl.textContent = curStr;
    if (durEl) durEl.textContent = durStr;
    if (rulerCurEl) rulerCurEl.textContent = curStr;
    if (rulerDurEl) rulerDurEl.textContent = durStr;

    const pct = computeScrubberPercent(currentTime, duration);
    const fillEl = controlsRoot.querySelector('#rev-scrubber-fill');
    const headEl = controlsRoot.querySelector('#rev-scrubber-thumb');
    if (fillEl) fillEl.style.width = `${pct.toFixed(3)}%`;
    if (headEl) headEl.style.left = `${pct.toFixed(3)}%`;

    const muteBtn = controlsRoot.querySelector('#rev-ctrl-mute');
    if (muteBtn) {
      muteBtn.innerHTML = isMuted || volume <= 0.001 ? ICONS.muted : ICONS.volume;
      muteBtn.setAttribute('aria-label', isMuted ? 'Unmute' : 'Mute');
    }
    const volSlider = controlsRoot.querySelector('#rev-ctrl-vol');
    if (volSlider && document.activeElement !== volSlider) {
      volSlider.value = String(Math.round((isMuted ? 0 : volume) * 100));
    }
    controlsRoot.querySelectorAll('[data-speed-val]').forEach((btn) => {
      const r = Number(btn.dataset.speedVal);
      btn.disabled = !capabilities.playbackRate;
      btn.classList.toggle('is-active', Math.abs(r - playbackRate) < 0.01);
    });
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
      if (adapter.provider === 'google_drive' && typeof adapter.retryCustomPlayer === 'function') {
        const msg = fallbackReason || 'Using Google Drive preview because the direct stream failed to load.';
        controlsRoot.innerHTML = `
          <div class="review-drive-fallback-bar" role="status">
            <span>${escapeHtml(msg)}</span>
            <button type="button" class="review-drive-retry-btn" id="rev-drive-retry-player">Retry WedHub player</button>
          </div>
        `;
        controlsRoot.querySelector('#rev-drive-retry-player')?.addEventListener('click', () => {
          adapter.retryCustomPlayer();
        });
      } else {
        controlsRoot.innerHTML = '';
      }
      return;
    }

    if (clickLayerEl) clickLayerEl.style.display = 'block';
    controlsRoot.innerHTML = `
      <div class="review-controls-bar" role="group" aria-label="Video player controls">
        <div class="review-transport">
          <div class="review-transport-left">
            <button type="button" class="review-ctrl-btn" id="rev-ctrl-play" aria-label="Play" title="Play (Space / K)">${ICONS.play}</button>
            <div class="review-vol-group">
              <button type="button" class="review-ctrl-btn" id="rev-ctrl-mute" aria-label="Mute" title="Mute (M)">${ICONS.volume}</button>
              <input type="range" class="review-vol-slider" id="rev-ctrl-vol" min="0" max="100" value="100" aria-label="Volume" />
            </div>
            <div class="review-bar-timecode">
              <span class="review-tc-current" id="rev-ctrl-cur">${escapeHtml(formatTimecode(currentTime))}</span>
              <span class="review-tc-sep">/</span>
              <span class="review-tc-total" id="rev-ctrl-dur">${duration > 0 ? escapeHtml(formatTimecode(duration)) : '--:--'}</span>
            </div>
          </div>
          <div class="review-transport-right">
            <button type="button" class="review-ctrl-btn" id="rev-ctrl-fs" aria-label="Fullscreen" title="Fullscreen (F)">${ICONS.fullscreen}</button>
            <div class="review-more-wrap">
              <button type="button" class="review-ctrl-btn" id="rev-ctrl-more" aria-label="More player options" aria-expanded="${moreMenuOpen ? 'true' : 'false'}" title="More options">${ICONS.more}</button>
              <div class="review-more-menu" id="rev-more-menu" ${moreMenuOpen ? '' : 'hidden'}>
                <div class="review-more-section">
                  <div class="review-more-label">Speed</div>
                  <div class="review-speed-row">
                    ${PLAYBACK_RATES.map((r) => `<button type="button" class="review-speed-btn ${Math.abs(r - playbackRate) < 0.01 ? 'is-active' : ''}" data-speed-val="${r}">${r}x</button>`).join('')}
                  </div>
                </div>
                <button type="button" class="review-more-item ${timelineZoomed ? 'is-active' : ''}" id="rev-more-zoom">
                  <span>Zoom timeline</span>
                  <span class="review-more-state" data-zoom-state>${timelineZoomed ? 'On' : 'Off'}</span>
                </button>
                <button type="button" class="review-more-item" id="rev-more-details">
                  <span>File details</span>
                  <span class="review-more-state">›</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="review-ruler-deck">
        <div class="review-ruler-readout">
          <span class="review-ruler-cur" id="rev-ruler-cur">${escapeHtml(formatTimecode(currentTime))}</span>
          <span class="review-ruler-sep">/</span>
          <span class="review-ruler-dur" id="rev-ruler-dur">${duration > 0 ? escapeHtml(formatTimecode(duration)) : '--:--'}</span>
        </div>
        <div class="review-ruler-scroll ${timelineZoomed ? 'is-zoomed' : ''}" id="rev-ruler-scroll">
          <div class="review-scrubber review-ruler" id="rev-scrubber" role="slider" aria-label="Seek timeline" aria-valuemin="0" aria-valuemax="${Math.round(duration)}" aria-valuenow="${Math.round(currentTime)}" tabindex="0">
            <div class="review-ruler-ticks" aria-hidden="true">${renderRulerTicksHtml()}</div>
            <div class="review-scrubber-track review-ruler-track">
              <div class="review-scrubber-fill review-ruler-fill" id="rev-scrubber-fill"></div>
              <div class="review-scrubber-pins" id="rev-scrubber-pins">${renderPinDotsHtml()}</div>
            </div>
            <div class="review-ruler-playhead" id="rev-scrubber-thumb"></div>
          </div>
        </div>
      </div>
    `;

    bindPinDots();

    const scrubber = controlsRoot.querySelector('#rev-scrubber');

    const timeFromPointer = (clientX) => {
      if (!scrubber || duration <= 0) return 0;
      const rect = scrubber.getBoundingClientRect();
      if (!rect.width) return 0;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return ratio * duration;
    };

    scrubber?.addEventListener('pointermove', (e) => {
      if (isScrubbing) {
        const t = timeFromPointer(e.pointerX ?? e.clientX);
        currentTime = t;
        syncTransportUi();
      }
    });
    scrubber?.addEventListener('pointerdown', (e) => {
      if (e.target.closest('[data-pin-id]') || duration <= 0) return;
      isScrubbing = true;
      scrubber.setPointerCapture?.(e.pointerId);
      const t = timeFromPointer(e.clientX);
      currentTime = t;
      syncTransportUi();
    });
    scrubber?.addEventListener('pointerup', (e) => {
      if (!isScrubbing) return;
      isScrubbing = false;
      scrubber.releasePointerCapture?.(e.pointerId);
      const t = timeFromPointer(e.clientX);
      adapter.seekTo(t);
    });

    controlsRoot.querySelector('#rev-ctrl-play')?.addEventListener('click', togglePlay);
    controlsRoot.querySelector('#rev-ctrl-mute')?.addEventListener('click', toggleMute);
    controlsRoot.querySelector('#rev-ctrl-vol')?.addEventListener('input', (e) => {
      const v = Math.max(0, Math.min(1, Number(e.target.value) / 100));
      volume = v;
      isMuted = v <= 0.001;
      adapter.setVolume(v, isMuted);
      syncTransportUi();
    });
    controlsRoot.querySelector('#rev-ctrl-fs')?.addEventListener('click', toggleFullscreen);

    controlsRoot.querySelector('#rev-ctrl-more')?.addEventListener('click', (e) => {
      e.stopPropagation();
      moreMenuOpen = !moreMenuOpen;
      const menu = controlsRoot.querySelector('#rev-more-menu');
      if (menu) menu.hidden = !moreMenuOpen;
      e.currentTarget.setAttribute('aria-expanded', moreMenuOpen ? 'true' : 'false');
    });

    controlsRoot.querySelectorAll('[data-speed-val]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = Number(btn.dataset.speedVal) || 1;
        playbackRate = next;
        adapter.setRate(next);
        syncTransportUi();
      });
    });

    controlsRoot.querySelector('#rev-more-zoom')?.addEventListener('click', (e) => {
      e.stopPropagation();
      timelineZoomed = !timelineZoomed;
      syncZoomUi();
    });

    controlsRoot.querySelector('#rev-more-details')?.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMoreMenu();
      if (typeof onOpenFileDetails === 'function') onOpenFileDetails(getVideoInfo());
    });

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
  listen(document, 'click', (e) => {
    if (!moreMenuOpen) return;
    if (!e.target?.closest?.('.review-more-wrap')) closeMoreMenu();
  });

  listen(window, 'keydown', (e) => {
    if (destroyed || !capabilities.customChrome) return;
    if (e.key === 'Escape' && moreMenuOpen) {
      closeMoreMenu();
      return;
    }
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
      const target = Math.max(0, Number(currentTime || 0) - delta);
      adapter.seekTo(target);
    } else if (key === 'l' || key === 'L' || key === 'ArrowRight') {
      e.preventDefault();
      const delta = e.shiftKey ? 1 : 5;
      const base = Math.max(0, Number(currentTime || 0));
      const target = duration > 0 ? Math.min(duration, base + delta) : base + delta;
      adapter.seekTo(target);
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
        if (nextCaps && Object.prototype.hasOwnProperty.call(nextCaps, 'fallbackReason')) {
          fallbackReason = String(nextCaps.fallbackReason || '');
        }
        capabilities = { ...capabilities, ...nextCaps };
        renderControls();
        if (typeof onCapabilitiesChange === 'function') onCapabilitiesChange({ ...capabilities });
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
    isPlaying: () => isPlaying,
    play: () => adapter.play(),
    pause: () => adapter.pause(),
    seekTo: (sec) => adapter.seekTo(sec),
    retryCustomPlayer: () => adapter.retryCustomPlayer?.(),
    getCurrentTime: () => adapter.getCurrentTime?.() ?? currentTime,
    getDuration: () => duration,
    getVideoInfo,
    highlightPin(commentId) {
      if (!controlsRoot || !commentId) return;
      controlsRoot.querySelectorAll('.review-pin-dot.is-active-pin').forEach((el) => el.classList.remove('is-active-pin'));
      const dot = controlsRoot.querySelector(`[data-pin-id="${CSS.escape(commentId)}"]`);
      if (dot) {
        dot.classList.add('is-active-pin');
        setTimeout(() => dot.classList.remove('is-active-pin'), 1800);
      }
    },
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
