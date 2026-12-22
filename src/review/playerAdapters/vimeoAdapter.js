// Chromeless Vimeo Player SDK adapter with unlisted hash support, ~100ms RAF time sync,
// and graceful native-controls fallback when the SDK fails or tier restricts chromeless playback.

let vimeoApiPromise = null;

function loadVimeoApi() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Vimeo Player SDK requires a browser environment.'));
  }
  if (window.Vimeo?.Player) return Promise.resolve(window.Vimeo);
  if (vimeoApiPromise) return vimeoApiPromise;

  vimeoApiPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      vimeoApiPromise = null;
      reject(new Error('Vimeo player failed to load in time.'));
    }, 10000);

    const finish = () => {
      clearTimeout(timer);
      if (window.Vimeo?.Player) resolve(window.Vimeo);
      else {
        vimeoApiPromise = null;
        reject(new Error('Vimeo Player SDK unavailable.'));
      }
    };

    const existing = document.querySelector('script[src*="player.vimeo.com/api/player.js"]');
    if (existing) {
      existing.addEventListener('load', finish, { once: true });
      existing.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          vimeoApiPromise = null;
          reject(new Error('Could not load Vimeo Player SDK.'));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://player.vimeo.com/api/player.js';
    script.async = true;
    script.onload = finish;
    script.onerror = () => {
      clearTimeout(timer);
      vimeoApiPromise = null;
      reject(new Error('Could not load Vimeo Player SDK.'));
    };
    document.head.appendChild(script);
  });

  return vimeoApiPromise;
}

function buildVimeoUrl(parsed, { chromeless = true } = {}) {
  const params = new URLSearchParams({
    controls: chromeless ? '0' : '1',
    dnt: '1',
    title: '0',
    byline: '0',
    portrait: '0',
    pip: '0'
  });
  if (parsed?.hash) params.set('h', parsed.hash);
  return `https://player.vimeo.com/video/${parsed?.videoId || ''}?${params.toString()}`;
}

export function createVimeoAdapter(parsed) {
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
  let polling = false;
  let playing = false;
  let destroyed = false;
  let ready = false;
  let fellBack = false;
  let lastKnownTime = 0;
  let lastKnownDuration = 0;

  const stopRaf = () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
  };

  const pollTime = () => {
    if (!player || !ready || destroyed || polling) return;
    polling = true;
    player
      .getCurrentTime()
      .then((t) => {
        if (!destroyed && Number.isFinite(t) && t >= 0) {
          lastKnownTime = t;
          callbacks.onTime?.(t);
        }
      })
      .catch(() => {})
      .finally(() => {
        polling = false;
      });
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

  const applyFallback = () => {
    if (destroyed || fellBack || !container) return;
    fellBack = true;
    playing = false;
    ready = false;
    stopRaf();
    if (player) {
      player.destroy().catch(() => {});
      player = null;
    }
    capabilities.customChrome = false;
    capabilities.timeSync = false;
    capabilities.playbackRate = false;
    capabilities.volume = false;

    const iframe = document.createElement('iframe');
    iframe.className = 'review-player-media';
    iframe.src = buildVimeoUrl(parsed, { chromeless: false });
    iframe.allow = 'autoplay; fullscreen; picture-in-picture';
    iframe.allowFullscreen = true;
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    container.innerHTML = '';
    container.appendChild(iframe);

    callbacks.onCapabilitiesChange?.({ ...capabilities });
  };

  return {
    provider: 'vimeo',
    capabilities,
    mount(containerEl, cbs = {}) {
      if (!containerEl) return;
      destroyed = false;
      ready = false;
      playing = false;
      fellBack = false;
      container = containerEl;
      callbacks = cbs;

      const iframe = document.createElement('iframe');
      iframe.className = 'review-player-media';
      iframe.src = buildVimeoUrl(parsed, { chromeless: true });
      iframe.allow = 'autoplay; fullscreen; picture-in-picture';
      iframe.allowFullscreen = true;
      iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      container.innerHTML = '';
      container.appendChild(iframe);

      loadVimeoApi()
        .then((Vimeo) => {
          if (destroyed || fellBack || !container) return;
          player = new Vimeo.Player(iframe);

          player.on('play', () => {
            if (destroyed) return;
            playing = true;
            callbacks.onPlayState?.(true);
            startRaf();
          });

          player.on('pause', () => {
            if (destroyed) return;
            playing = false;
            stopRaf();
            pollTime();
            callbacks.onPlayState?.(false);
          });

          player.on('ended', () => {
            if (destroyed) return;
            playing = false;
            stopRaf();
            pollTime();
            callbacks.onPlayState?.(false);
          });

          player.on('timeupdate', (data) => {
            if (destroyed) return;
            const t = Number(data?.seconds);
            if (Number.isFinite(t) && t >= 0) {
              lastKnownTime = t;
              callbacks.onTime?.(t);
            }
            const d = Number(data?.duration);
            if (Number.isFinite(d) && d > 0 && d !== lastKnownDuration) {
              lastKnownDuration = d;
              callbacks.onDuration?.(d);
            }
          });

          player.on('seeked', (data) => {
            if (destroyed) return;
            const t = Number(data?.seconds);
            if (Number.isFinite(t) && t >= 0) {
              lastKnownTime = t;
              callbacks.onTime?.(t);
            }
          });

          player.on('volumechange', (data) => {
            if (destroyed) return;
            const v = Number(data?.volume ?? 1);
            callbacks.onVolume?.(Math.max(0, Math.min(1, v)), Boolean(data?.muted));
          });

          player.on('playbackratechange', (data) => {
            if (destroyed) return;
            const r = Number(data?.playbackRate);
            if (Number.isFinite(r) && r > 0) callbacks.onRate?.(r);
          });

          player.on('error', () => {
            if (destroyed) return;
            callbacks.onError?.('Could not play this Vimeo video. Verify privacy and embed permissions.');
          });

          return player
            .ready()
            .then(() => {
              if (destroyed || fellBack) return;
              ready = true;
              return Promise.all([
                player.getDuration().catch(() => 0),
                player.getVolume().catch(() => 1),
                player.getMuted().catch(() => false),
                player.getPlaybackRate().catch(() => 1)
              ]).then(([d, vol, muted, rate]) => {
                if (destroyed || fellBack) return;
                if (Number.isFinite(d) && d > 0) {
                  lastKnownDuration = d;
                  callbacks.onDuration?.(d);
                }
                callbacks.onVolume?.(Math.max(0, Math.min(1, Number(vol) || 1)), Boolean(muted));
                if (Number.isFinite(rate) && rate > 0) callbacks.onRate?.(rate);
                callbacks.onReady?.();
              });
            })
            .catch(() => {
              applyFallback();
            });
        })
        .catch(() => {
          applyFallback();
        });
    },
    play() {
      if (!player || !ready || destroyed) return;
      player.play().catch(() => {});
    },
    pause() {
      if (!player || !ready || destroyed) return;
      player.pause().catch(() => {});
    },
    seekTo(seconds) {
      const target = Math.max(0, Number(seconds) || 0);
      lastKnownTime = target;
      callbacks.onTime?.(target);
      if (!player || !ready || destroyed) return false;
      player.setCurrentTime(target).catch(() => {});
      return true;
    },
    setRate(rate) {
      if (!player || !ready || destroyed) return;
      const r = Number(rate);
      if (Number.isFinite(r) && r > 0) {
        player.setPlaybackRate(r).catch(() => {
          // Some Vimeo account tiers restrict playback rate changes; degrade gracefully
          if (!destroyed) {
            capabilities.playbackRate = false;
            callbacks.onCapabilitiesChange?.({ ...capabilities });
          }
        });
      }
    },
    setVolume(vol, muted) {
      if (!player || !ready || destroyed) return;
      if (typeof vol === 'number' && Number.isFinite(vol)) {
        player.setVolume(Math.max(0, Math.min(1, vol))).catch(() => {});
      }
      if (typeof muted === 'boolean') {
        player.setMuted(muted).catch(() => {});
      }
    },
    getCurrentTime() {
      return lastKnownTime;
    },
    getDuration() {
      return lastKnownDuration;
    },
    destroy() {
      destroyed = true;
      playing = false;
      ready = false;
      stopRaf();
      if (player) {
        player.destroy().catch(() => {});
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
