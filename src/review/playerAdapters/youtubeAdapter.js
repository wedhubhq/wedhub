// Chromeless YouTube IFrame API adapter with lazy singleton script loading and ~100ms RAF time sync.

let ytApiPromise = null;
let instanceCounter = 0;

function loadYouTubeApi() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('YouTube API requires a browser environment.'));
  }
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ytApiPromise = null;
      reject(new Error('YouTube player failed to load in time.'));
    }, 10000);

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      if (typeof prevReady === 'function') {
        try {
          prevReady();
        } catch {
          // ignore chained callback errors
        }
      }
      if (window.YT?.Player) resolve(window.YT);
      else {
        ytApiPromise = null;
        reject(new Error('YouTube Player API unavailable.'));
      }
    };

    const existing = document.querySelector('script[src*="youtube.com/iframe_api"]');
    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => {
        clearTimeout(timer);
        ytApiPromise = null;
        reject(new Error('Could not load YouTube IFrame API.'));
      };
      document.head.appendChild(script);
    }
  });

  return ytApiPromise;
}

export function createYouTubeAdapter(parsed) {
  const capabilities = {
    customChrome: true,
    timeSync: true,
    playbackRate: true,
    volume: true
  };

  let player = null;
  let container = null;
  let callbacks = {};
  let rafId = null;
  let lastEmitTs = 0;
  let playing = false;
  let destroyed = false;
  let ready = false;
  let lastKnownTime = 0;
  let lastKnownDuration = 0;

  const stopRaf = () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
  };

  const pollTime = () => {
    if (!player || !ready || destroyed) return;
    try {
      const t = Number(player.getCurrentTime?.());
      if (Number.isFinite(t) && t >= 0) {
        lastKnownTime = t;
        callbacks.onTime?.(t);
      }
      const d = Number(player.getDuration?.());
      if (Number.isFinite(d) && d > 0 && d !== lastKnownDuration) {
        lastKnownDuration = d;
        callbacks.onDuration?.(d);
      }
    } catch {
      // player may be tearing down
    }
  };

  const startRaf = () => {
    if (rafId !== null || typeof requestAnimationFrame !== 'function') return;
    const tick = (ts) => {
      if (destroyed || !playing) {
        rafId = null;
        return;
      }
      if (ts - lastEmitTs >= 95) {
        lastEmitTs = ts;
        pollTime();
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  };

  return {
    provider: 'youtube',
    capabilities,
    mount(containerEl, cbs = {}) {
      if (!containerEl) return;
      destroyed = false;
      ready = false;
      playing = false;
      container = containerEl;
      callbacks = cbs;

      const hostId = `rev-yt-host-${++instanceCounter}`;
      container.innerHTML = `<div id="${hostId}" class="review-player-media"></div>`;

      loadYouTubeApi()
        .then((YT) => {
          if (destroyed || !container) return;
          const hostEl = document.getElementById(hostId);
          if (!hostEl) return;

          player = new YT.Player(hostId, {
            host: 'https://www.youtube-nocookie.com',
            videoId: parsed?.videoId || '',
            width: '100%',
            height: '100%',
            playerVars: {
              controls: 0,
              modestbranding: 1,
              rel: 0,
              iv_load_policy: 3,
              disablekb: 1,
              playsinline: 1,
              fs: 0,
              origin: window.location.origin
            },
            events: {
              onReady: () => {
                if (destroyed) return;
                ready = true;
                try {
                  const iframe = player.getIframe?.();
                  if (iframe) iframe.className = 'review-player-media';
                  const d = Number(player.getDuration?.());
                  if (Number.isFinite(d) && d > 0) {
                    lastKnownDuration = d;
                    callbacks.onDuration?.(d);
                  }
                  const vol = Number(player.getVolume?.() ?? 100);
                  const muted = Boolean(player.isMuted?.());
                  callbacks.onVolume?.(Math.max(0, Math.min(1, vol / 100)), muted);
                  const rate = Number(player.getPlaybackRate?.() ?? 1);
                  if (Number.isFinite(rate) && rate > 0) callbacks.onRate?.(rate);
                } catch {
                  // ignore initial read errors
                }
                callbacks.onReady?.();
              },
              onStateChange: (ev) => {
                if (destroyed) return;
                const state = ev?.data;
                // YT.PlayerState: PLAYING=1, PAUSED=2, ENDED=0, BUFFERING=3
                if (state === 1) {
                  playing = true;
                  callbacks.onPlayState?.(true);
                  pollTime();
                  startRaf();
                } else if (state === 2 || state === 0) {
                  playing = false;
                  stopRaf();
                  pollTime();
                  callbacks.onPlayState?.(false);
                }
              },
              onPlaybackRateChange: (ev) => {
                if (destroyed) return;
                const r = Number(ev?.data);
                if (Number.isFinite(r) && r > 0) callbacks.onRate?.(r);
              },
              onError: (ev) => {
                if (destroyed) return;
                playing = false;
                stopRaf();
                const code = Number(ev?.data);
                const msg =
                  code === 101 || code === 150
                    ? 'YouTube embedding is disabled by the video owner.'
                    : code === 100
                      ? 'This YouTube video was removed or is private.'
                      : 'Could not play this YouTube video.';
                callbacks.onError?.(msg);
              }
            }
          });
        })
        .catch((err) => {
          if (destroyed) return;
          callbacks.onError?.(err?.message || 'Could not load YouTube player.');
        });
    },
    play() {
      if (!player || !ready || destroyed) return;
      try {
        player.playVideo?.();
      } catch {
        // ignore
      }
    },
    pause() {
      if (!player || !ready || destroyed) return;
      try {
        player.pauseVideo?.();
      } catch {
        // ignore
      }
    },
    seekTo(seconds) {
      const target = Math.max(0, Number(seconds) || 0);
      lastKnownTime = target;
      callbacks.onTime?.(target);
      if (!player || !ready || destroyed) return false;
      try {
        player.seekTo?.(target, true);
        return true;
      } catch {
        return false;
      }
    },
    setRate(rate) {
      if (!player || !ready || destroyed) return;
      const r = Number(rate);
      if (Number.isFinite(r) && r > 0) {
        try {
          player.setPlaybackRate?.(r);
        } catch {
          // ignore unsupported rate
        }
      }
    },
    setVolume(vol, muted) {
      if (!player || !ready || destroyed) return;
      try {
        if (typeof vol === 'number' && Number.isFinite(vol)) {
          player.setVolume?.(Math.round(Math.max(0, Math.min(1, vol)) * 100));
        }
        if (typeof muted === 'boolean') {
          if (muted) player.mute?.();
          else player.unMute?.();
        }
      } catch {
        // ignore
      }
    },
    getCurrentTime() {
      if (player && ready && !destroyed) {
        try {
          const t = Number(player.getCurrentTime?.());
          if (Number.isFinite(t) && t >= 0) {
            lastKnownTime = t;
            return t;
          }
        } catch {
          // fallback below
        }
      }
      return lastKnownTime;
    },
    getDuration() {
      if (player && ready && !destroyed) {
        try {
          const d = Number(player.getDuration?.());
          if (Number.isFinite(d) && d > 0) {
            lastKnownDuration = d;
            return d;
          }
        } catch {
          // fallback below
        }
      }
      return lastKnownDuration;
    },
    destroy() {
      destroyed = true;
      playing = false;
      ready = false;
      stopRaf();
      if (player) {
        try {
          player.destroy?.();
        } catch {
          // ignore teardown errors
        }
        player = null;
      }
      if (container) {
        container.innerHTML = '';
        container = null;
      }
      callbacks = {};
    }
  };
}
