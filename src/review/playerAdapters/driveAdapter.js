// Google Drive unified HTML5 <video> adapter via drive.usercontent.google.com,
// falling back automatically to /preview iframe only when <video> fires an error (e.g. private file).
import { createHtml5Adapter } from './html5Adapter.js';

export function createDriveAdapter(parsed) {
  const capabilities = {
    customChrome: true,
    timeSync: true,
    playbackRate: true,
    volume: true
  };

  let container = null;
  let callbacks = {};
  let html5 = null;
  let fellBack = false;
  let destroyed = false;

  const directUrl =
    parsed?.directUrl ||
    parsed?.embedUrl ||
    (parsed?.videoId
      ? `https://drive.usercontent.google.com/download?id=${parsed.videoId}&export=download&confirm=t`
      : '');
  const fallbackPreviewUrl =
    parsed?.fallbackEmbedUrl ||
    (parsed?.videoId ? `https://drive.google.com/file/d/${parsed.videoId}/preview` : '');

  const switchToPreviewIframe = () => {
    if (destroyed || fellBack || !container) return;
    fellBack = true;
    if (html5) {
      html5.destroy();
      html5 = null;
    }
    capabilities.customChrome = false;
    capabilities.timeSync = false;
    capabilities.playbackRate = false;
    capabilities.volume = false;

    const iframe = document.createElement('iframe');
    iframe.className = 'review-player-media';
    iframe.src = fallbackPreviewUrl;
    iframe.title = 'Google Drive Video Preview';
    iframe.allow = 'autoplay; fullscreen';
    iframe.allowFullscreen = true;
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    container.innerHTML = '';
    container.appendChild(iframe);

    callbacks.onPlayState?.(false);
    callbacks.onCapabilitiesChange?.({ ...capabilities });
    callbacks.onReady?.();
  };

  return {
    provider: 'google_drive',
    capabilities,
    mount(containerEl, cbs = {}) {
      if (!containerEl) return;
      destroyed = false;
      fellBack = false;
      container = containerEl;
      callbacks = cbs;

      if (!directUrl) {
        switchToPreviewIframe();
        return;
      }

      capabilities.customChrome = true;
      capabilities.timeSync = true;
      capabilities.playbackRate = true;
      capabilities.volume = true;

      html5 = createHtml5Adapter({
        ...parsed,
        provider: 'google_drive',
        embedUrl: directUrl
      });

      html5.mount(containerEl, {
        ...cbs,
        onError: () => {
          // Only fall back to /preview iframe on real <video> load/playback failure
          switchToPreviewIframe();
        }
      });
    },
    play() {
      if (!fellBack) html5?.play();
    },
    pause() {
      if (!fellBack) html5?.pause();
    },
    seekTo(seconds) {
      return !fellBack && html5 ? html5.seekTo(seconds) : false;
    },
    setRate(rate) {
      if (!fellBack) html5?.setRate(rate);
    },
    setVolume(vol, muted) {
      if (!fellBack) html5?.setVolume(vol, muted);
    },
    getCurrentTime() {
      return !fellBack && html5 ? html5.getCurrentTime() : 0;
    },
    getDuration() {
      return !fellBack && html5 ? html5.getDuration() : 0;
    },
    destroy() {
      destroyed = true;
      if (html5) {
        html5.destroy();
        html5 = null;
      }
      if (container) {
        container.innerHTML = '';
        container = null;
      }
      callbacks = {};
    }
  };
}
