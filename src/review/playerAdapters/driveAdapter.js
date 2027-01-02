// Google Drive unified HTML5 <video> adapter:
// Prefers signed Cloudflare Worker Drive API v3 Range proxy (/stream?token=...) when configured,
// falling back to /api/review/drive-stream?id=<FILE_ID>, and switching to /preview iframe ONLY
// when the stream genuinely fails (e.g. quota_exceeded / not_public / repeated load failure).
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
  let activeStreamBaseUrl = String(parsed?.driveStreamUrl || '').trim();
  let isWorkerStream = activeStreamBaseUrl.includes('/stream?token=');
  let fallbackReason = '';

  const legacyBaseUrl = parsed?.videoId
    ? `/api/review/drive-stream?id=${encodeURIComponent(parsed.videoId)}`
    : parsed?.directUrl || parsed?.embedUrl || '';
  const fallbackPreviewUrl =
    parsed?.fallbackEmbedUrl ||
    (parsed?.videoId ? `https://drive.google.com/file/d/${parsed.videoId}/preview` : '');

  const getBaseDirectUrl = () => activeStreamBaseUrl || legacyBaseUrl;

  const clearRecoveryTimer = () => {
    if (recoveryTimer !== null) {
      clearTimeout(recoveryTimer);
      recoveryTimer = null;
    }
  };

  const buildStreamUrl = ({ retry = 0 } = {}) => {
    const base = getBaseDirectUrl();
    if (!base) return '';
    attemptSeq += 1;
    const sep = base.includes('?') ? '&' : '?';
    const params = [];
    if (retry > 0) params.push(`retry=${encodeURIComponent(String(retry))}`);
    params.push(`t=${Date.now()}`, `a=${attemptSeq}`);
    return `${base}${sep}${params.join('&')}`;
  };

  const switchToPreviewIframe = (reason = '') => {
    if (destroyed || fellBack || !container) return;
    clearRecoveryTimer();
    fellBack = true;
    fallbackReason = String(reason || '').trim();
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
    callbacks.onCapabilitiesChange?.({ ...capabilities, ...(fallbackReason ? { fallbackReason } : {}) });
    callbacks.onReady?.();
  };

  const probeStreamError = async (probeUrl) => {
    try {
      const probeRes = await fetch(probeUrl, {
        method: isWorkerStream ? 'GET' : 'HEAD',
        cache: 'no-store',
        ...(isWorkerStream ? { headers: { Range: 'bytes=0-1023' } } : {})
      });
      if (probeRes.ok || probeRes.status === 206) {
        if (typeof probeRes.body?.cancel === 'function') {
          probeRes.body.cancel().catch(() => {});
        }
        return { fatal: false, status: probeRes.status, code: '', error: '' };
      }
      let payload = null;
      if (isWorkerStream) {
        payload = await probeRes.json().catch(() => null);
      }
      const code = String(payload?.code || '');
      const error = String(payload?.error || '').trim();
      const formattedError = error && code ? `${error} (${code})` : error;
      if (code === 'quota_exceeded' || code === 'not_public') {
        return { fatal: true, status: probeRes.status, code, error: formattedError };
      }
      if (probeRes.status === 403 || probeRes.status === 404) {
        return {
          fatal: true,
          status: probeRes.status,
          code: probeRes.status === 403 ? 'quota_exceeded' : 'not_public',
          error: formattedError || 'Google Drive file is not publicly shared or cannot be downloaded.'
        };
      }
      return { fatal: false, status: probeRes.status, code, error: formattedError };
    } catch {
      return { fatal: false, status: 0, code: '', error: '' };
    }
  };

  const resolveStreamAndMount = async ({ retry = 0 } = {}) => {
    if (destroyed || fellBack || !container) return;
    if (!activeStreamBaseUrl && typeof parsed?.resolveDriveStreamUrl === 'function') {
      try {
        const res = await parsed.resolveDriveStreamUrl();
        if (destroyed || fellBack) return;
        if (res?.ok && res?.url) {
          activeStreamBaseUrl = String(res.url).trim();
          isWorkerStream = Boolean(res.configured) || activeStreamBaseUrl.includes('/stream?token=');
        }
      } catch {
        // Fallback smoothly to legacy Edge proxy URL below
      }
    }
    const url = buildStreamUrl({ retry });
    if (!url) {
      switchToPreviewIframe('Google Drive preview link could not be loaded.');
      return;
    }
    mountHtml5Attempt(url);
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
          switchToPreviewIframe('Direct Google Drive stream was interrupted. Switch to retry playback.');
          return;
        }

        if (initialRetries < 1 && parsed?.videoId) {
          initialRetries += 1;
          const probe = await probeStreamError(buildStreamUrl({ retry: initialRetries }));
          if (destroyed || fellBack) return;
          if (probe.fatal) {
            switchToPreviewIframe(probe.error || 'Google Drive file could not be streamed directly.');
            return;
          }
          if (probe.error) fallbackReason = probe.error;
          mountHtml5Attempt(buildStreamUrl({ retry: initialRetries }));
          return;
        }
        const finalProbe = isWorkerStream && parsed?.videoId ? await probeStreamError(buildStreamUrl({ retry: initialRetries + 1 })) : null;
        if (destroyed || fellBack) return;
        switchToPreviewIframe(
          finalProbe?.error || fallbackReason || 'Direct Google Drive stream failed to load.'
        );
      }
    });
  };

  const restoreCustomCapabilities = () => {
    fallbackReason = '';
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
      fallbackReason = '';
      container = containerEl;
      callbacks = cbs;

      if (!activeStreamBaseUrl && !legacyBaseUrl && typeof parsed?.resolveDriveStreamUrl !== 'function') {
        switchToPreviewIframe('Google Drive preview link could not be loaded.');
        return;
      }

      restoreCustomCapabilities();
      if (!activeStreamBaseUrl && typeof parsed?.resolveDriveStreamUrl === 'function') {
        resolveStreamAndMount();
      } else {
        mountHtml5Attempt(buildStreamUrl());
      }
    },
    retryCustomPlayer() {
      if (destroyed || !container) return;
      clearRecoveryTimer();
      fellBack = false;
      initialRetries = 0;
      seekRecoveryCount = 0;
      hasLoadedStream = false;
      pendingResumeTime = lastKnownTime > 0 ? lastKnownTime : null;
      pendingResumePlay = false;
      restoreCustomCapabilities();
      callbacks.onCapabilitiesChange?.({ ...capabilities, fallbackReason: '' });
      manualRetryCount += 1;
      if (!activeStreamBaseUrl && typeof parsed?.resolveDriveStreamUrl === 'function') {
        resolveStreamAndMount({ retry: manualRetryCount });
      } else {
        mountHtml5Attempt(buildStreamUrl({ retry: manualRetryCount }));
      }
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
