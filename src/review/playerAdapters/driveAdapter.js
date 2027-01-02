// Google Drive unified HTML5 <video> adapter via our Range-capable proxy
// (/api/review/drive-stream?id=<FILE_ID>), falling back to /preview iframe ONLY
// when the proxy returns an error (e.g. genuinely private unshared file).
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
  let initialRetries = 0;
  let seekRecoveryCount = 0;
  let hasLoadedStream = false;
  let lastKnownTime = 0;
  let wasPlaying = false;
  let pendingResumeTime = null;
  let pendingResumePlay = false;
  let recoveryTimer = null;
  let attemptSeq = 0;
  let manualRetryCount = 0;

  const baseDirectUrl = parsed?.videoId
    ? `/api/review/drive-stream?id=${encodeURIComponent(parsed.videoId)}`
    : parsed?.directUrl || parsed?.embedUrl || '';
  const fallbackPreviewUrl =
    parsed?.fallbackEmbedUrl ||
    (parsed?.videoId ? `https://drive.google.com/file/d/${parsed.videoId}/preview` : '');

  const clearRecoveryTimer = () => {
    if (recoveryTimer !== null) {
      clearTimeout(recoveryTimer);
      recoveryTimer = null;
    }
  };

  const buildStreamUrl = ({ retry = 0 } = {}) => {
    if (!baseDirectUrl) return '';
    attemptSeq += 1;
    const sep = baseDirectUrl.includes('?') ? '&' : '?';
    const params = [];
    if (retry > 0) params.push(`retry=${encodeURIComponent(String(retry))}`);
    params.push(`t=${Date.now()}`, `a=${attemptSeq}`);
    return `${baseDirectUrl}${sep}${params.join('&')}`;
  };

  const switchToPreviewIframe = () => {
    if (destroyed || fellBack || !container) return;
    clearRecoveryTimer();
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

  const mountHtml5Attempt = (srcUrl) => {
    if (destroyed || fellBack || !container) return;
    clearRecoveryTimer();
    if (html5) {
      html5.destroy();
      html5 = null;
    }
    html5 = createHtml5Adapter({
      ...parsed,
      provider: 'google_drive',
      preload: 'metadata',
      embedUrl: srcUrl
    });

    html5.mount(container, {
      ...callbacks,
      onReady: () => {
        if (destroyed || fellBack) return;
        hasLoadedStream = true;
        if (pendingResumeTime !== null) {
          const resumeSec = Math.max(0, pendingResumeTime);
          const shouldPlay = pendingResumePlay;
          pendingResumeTime = null;
          pendingResumePlay = false;
          html5?.seekTo(resumeSec);
          if (shouldPlay) html5?.play();
        }
        callbacks.onReady?.();
      },
      onDuration: (dur) => {
        if (destroyed || fellBack) return;
        if (Number(dur) > 0) hasLoadedStream = true;
        callbacks.onDuration?.(dur);
      },
      onTime: (t) => {
        if (destroyed || fellBack) return;
        const sec = Number(t);
        if (Number.isFinite(sec) && sec >= 0) {
          lastKnownTime = sec;
          if (sec > 0) hasLoadedStream = true;
          if (seekRecoveryCount > 0 && pendingResumeTime === null) {
            seekRecoveryCount = 0;
          }
        }
        callbacks.onTime?.(t);
      },
      onPlayState: (playing) => {
        if (destroyed || fellBack) return;
        wasPlaying = Boolean(playing);
        if (wasPlaying && seekRecoveryCount > 0 && pendingResumeTime === null) {
          seekRecoveryCount = 0;
        }
        callbacks.onPlayState?.(playing);
      },
      onError: async (_msg, errInfo = {}) => {
        if (destroyed || fellBack) return;
        const readyState = Math.max(Number(errInfo?.readyState) || 0, Number(html5?.getReadyState?.()) || 0);
        const errTime = Number(errInfo?.currentTime) || 0;
        const isMidPlaybackOrSeek =
          hasLoadedStream || readyState >= 2 || lastKnownTime > 0 || errTime > 0;

        if (isMidPlaybackOrSeek) {
          if (seekRecoveryCount < 3) {
            seekRecoveryCount += 1;
            pendingResumeTime = Math.max(0, lastKnownTime || errTime || 0);
            pendingResumePlay = wasPlaying;
            clearRecoveryTimer();
            recoveryTimer = setTimeout(() => {
              recoveryTimer = null;
              if (destroyed || fellBack) return;
              mountHtml5Attempt(buildStreamUrl({ retry: seekRecoveryCount }));
            }, 250);
            return;
          }
          switchToPreviewIframe();
          return;
        }

        if (initialRetries < 1 && parsed?.videoId) {
          initialRetries += 1;
          try {
            const headRes = await fetch(buildStreamUrl({ retry: initialRetries }), {
              method: 'HEAD',
              cache: 'no-store'
            });
            if (destroyed || fellBack) return;
            if (headRes.status === 403 || headRes.status === 404) {
              switchToPreviewIframe();
              return;
            }
            mountHtml5Attempt(buildStreamUrl({ retry: initialRetries }));
            return;
          } catch {
            if (destroyed || fellBack) return;
            mountHtml5Attempt(buildStreamUrl({ retry: initialRetries }));
            return;
          }
        }
        switchToPreviewIframe();
      }
    });
  };

  const restoreCustomCapabilities = () => {
    capabilities.customChrome = true;
    capabilities.timeSync = true;
    capabilities.playbackRate = true;
    capabilities.volume = true;
  };

  return {
    provider: 'google_drive',
    capabilities,
    mount(containerEl, cbs = {}) {
      if (!containerEl) return;
      clearRecoveryTimer();
      destroyed = false;
      fellBack = false;
      initialRetries = 0;
      seekRecoveryCount = 0;
      hasLoadedStream = false;
      lastKnownTime = 0;
      wasPlaying = false;
      pendingResumeTime = null;
      pendingResumePlay = false;
      container = containerEl;
      callbacks = cbs;

      if (!baseDirectUrl) {
        switchToPreviewIframe();
        return;
      }

      restoreCustomCapabilities();
      mountHtml5Attempt(buildStreamUrl());
    },
    retryCustomPlayer() {
      if (destroyed || !container || !baseDirectUrl) return;
      clearRecoveryTimer();
      fellBack = false;
      initialRetries = 0;
      seekRecoveryCount = 0;
      hasLoadedStream = false;
      pendingResumeTime = lastKnownTime > 0 ? lastKnownTime : null;
      pendingResumePlay = false;
      restoreCustomCapabilities();
      callbacks.onCapabilitiesChange?.({ ...capabilities });
      manualRetryCount += 1;
      mountHtml5Attempt(buildStreamUrl({ retry: manualRetryCount }));
    },
    play() {
      if (!fellBack) html5?.play();
    },
    pause() {
      if (!fellBack) html5?.pause();
    },
    seekTo(seconds) {
      if (fellBack || !html5) return false;
      const dur = Number(html5.getDuration?.()) || 0;
      const raw = Math.max(0, Number(seconds) || 0);
      const clamped = dur > 0 ? Math.min(dur, raw) : raw;
      lastKnownTime = clamped;
      return html5.seekTo(clamped);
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
      clearRecoveryTimer();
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
