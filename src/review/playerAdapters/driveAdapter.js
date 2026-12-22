// Google Drive /preview iframe fallback adapter (no programmatic playhead control).

export function createDriveAdapter(parsed) {
  const capabilities = {
    customChrome: false,
    timeSync: false,
    playbackRate: false,
    volume: false
  };

  let container = null;

  return {
    provider: 'google_drive',
    capabilities,
    mount(containerEl, callbacks = {}) {
      if (!containerEl) return;
      container = containerEl;
      const iframe = document.createElement('iframe');
      iframe.className = 'review-player-media';
      iframe.src = parsed?.embedUrl || '';
      iframe.title = 'Google Drive Video Preview';
      iframe.allow = 'autoplay; fullscreen';
      iframe.allowFullscreen = true;
      iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      container.innerHTML = '';
      container.appendChild(iframe);
      callbacks.onReady?.();
    },
    play() {},
    pause() {},
    seekTo() {
      return false;
    },
    setRate() {},
    setVolume() {},
    getCurrentTime() {
      return 0;
    },
    getDuration() {
      return 0;
    },
    destroy() {
      if (container) {
        container.innerHTML = '';
        container = null;
      }
    }
  };
}
