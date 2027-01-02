// HTML5 <video> adapter for Dropbox (?raw=1) and direct MP4/MOV/WebM links.
// Intentionally omits `crossorigin` so Dropbox redirects do not fail CORS checks.

export function createHtml5Adapter(parsed) {
  const capabilities = {
    customChrome: true,
    timeSync: true,
    playbackRate: true,
    volume: true
  };

  let videoEl = null;
  let container = null;
  let rafId = null;
  let lastEmitTs = 0;
  let callbacks = {};
  let destroyed = false;
  let listeners = [];

  const stopRaf = () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
  };

  const emitTime = () => {
    if (!videoEl || destroyed) return;
    const t = Number(videoEl.currentTime);
    if (Number.isFinite(t) && t >= 0) callbacks.onTime?.(t);
  };

  const startRaf = () => {
    if (rafId !== null || typeof requestAnimationFrame !== 'function') return;
    const tick = (ts) => {
      if (destroyed || !videoEl || videoEl.paused || videoEl.ended) {
        rafId = null;
        return;
      }
      if (ts - lastEmitTs >= 95) {
        lastEmitTs = ts;
        emitTime();
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  };

  const addListener = (target, event, handler) => {
    target.addEventListener(event, handler);
    listeners.push([target, event, handler]);
  };

  return {
    provider: parsed?.provider || 'direct_mp4',
    capabilities,
    mount(containerEl, cbs = {}) {
      if (!containerEl) return;
      destroyed = false;
      container = containerEl;
      callbacks = cbs;
      container.innerHTML = '';

      videoEl = document.createElement('video');
      videoEl.className = 'review-player-media';
      videoEl.playsInline = true;
      videoEl.setAttribute('playsinline', '');
      videoEl.preload = parsed?.preload || (parsed?.provider === 'google_drive' ? 'metadata' : 'auto');
      videoEl.src = parsed?.embedUrl || '';

      addListener(videoEl, 'loadedmetadata', () => {
        const dur = Number(videoEl?.duration);
        if (Number.isFinite(dur) && dur >= 0) callbacks.onDuration?.(dur);
        callbacks.onVolume?.(Number(videoEl?.volume ?? 1), Boolean(videoEl?.muted));
        callbacks.onRate?.(Number(videoEl?.playbackRate ?? 1));
        callbacks.onReady?.();
      });

      addListener(videoEl, 'durationchange', () => {
        const dur = Number(videoEl?.duration);
        if (Number.isFinite(dur) && dur >= 0) callbacks.onDuration?.(dur);
      });

      addListener(videoEl, 'timeupdate', emitTime);
      addListener(videoEl, 'seeked', emitTime);

      addListener(videoEl, 'play', () => {
        callbacks.onPlayState?.(true);
        startRaf();
      });

      addListener(videoEl, 'pause', () => {
        stopRaf();
        emitTime();
        callbacks.onPlayState?.(false);
      });

      addListener(videoEl, 'ended', () => {
        stopRaf();
        emitTime();
        callbacks.onPlayState?.(false);
      });

      addListener(videoEl, 'ratechange', () => {
        const r = Number(videoEl?.playbackRate);
        if (Number.isFinite(r) && r > 0) callbacks.onRate?.(r);
      });

      addListener(videoEl, 'volumechange', () => {
        callbacks.onVolume?.(Number(videoEl?.volume ?? 1), Boolean(videoEl?.muted));
      });

      addListener(videoEl, 'error', () => {
        callbacks.onPlayState?.(false);
        const errInfo = {
          code: Number(videoEl?.error?.code) || 0,
          readyState: Number(videoEl?.readyState) || 0,
          currentTime: Number(videoEl?.currentTime) || 0
        };
        callbacks.onError?.(
          parsed?.provider === 'dropbox'
            ? 'Could not load this Dropbox video. Check that sharing is enabled and the link points to a single MP4/MOV file.'
            : 'Could not load this video URL. Check that the link is public and playable in the browser.',
          errInfo
        );
      });

      container.appendChild(videoEl);
    },
    play() {
      if (!videoEl || destroyed) return;
      const p = videoEl.play?.();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    },
    pause() {
      if (!videoEl || destroyed) return;
      videoEl.pause?.();
    },
    seekTo(seconds) {
      if (!videoEl || destroyed) return false;
      const raw = Math.max(0, Number(seconds) || 0);
      const dur = Number(videoEl.duration);
      const target = Number.isFinite(dur) && dur > 0 ? Math.min(dur, raw) : raw;
      try {
        videoEl.currentTime = target;
        emitTime();
        return true;
      } catch {
        return false;
      }
    },
    getReadyState() {
      return videoEl ? Number(videoEl.readyState) || 0 : 0;
    },
    setRate(rate) {
      if (!videoEl || destroyed) return;
      const r = Number(rate);
      if (Number.isFinite(r) && r >= 0.25 && r <= 4) {
        videoEl.playbackRate = r;
      }
    },
    setVolume(vol, muted) {
      if (!videoEl || destroyed) return;
      if (typeof vol === 'number' && Number.isFinite(vol)) {
        videoEl.volume = Math.max(0, Math.min(1, vol));
      }
      if (typeof muted === 'boolean') {
        videoEl.muted = muted;
      }
    },
    getCurrentTime() {
      const t = Number(videoEl?.currentTime);
      return Number.isFinite(t) && t >= 0 ? t : 0;
    },
    getDuration() {
      const d = Number(videoEl?.duration);
      return Number.isFinite(d) && d > 0 ? d : 0;
    },
    destroy() {
      destroyed = true;
      stopRaf();
      for (const [target, event, handler] of listeners) {
        target.removeEventListener(event, handler);
      }
      listeners = [];
      if (videoEl) {
        try {
          videoEl.pause();
          videoEl.removeAttribute('src');
          videoEl.load();
        } catch {
          // ignore cleanup errors
        }
        videoEl = null;
      }
      if (container) {
        container.innerHTML = '';
        container = null;
      }
      callbacks = {};
    }
  };
}
