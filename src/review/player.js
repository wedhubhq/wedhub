import { escapeHtml, parseStreamVideoUrl } from './utils.js';

export function renderVideoPlayerHtml(version) {
  if (!version) {
    return `
      <div class="review-video-frame">
        <div class="review-video-placeholder">
          <strong style="color:#e3e3e3;">No video version yet</strong>
          <span>Add a YouTube, Vimeo, or Google Drive link to begin review.</span>
        </div>
      </div>
    `;
  }

  if (version.source_type === 'direct_upload') {
    return `
      <div class="review-video-frame">
        <div class="review-video-placeholder">
          <strong style="color:#e3e3e3;">Direct Upload Playback</strong>
          <span>Cloudflare R2 / Stream signed playback arrives in Phase 02 Step 4.</span>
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
    <div class="review-video-frame">
      <iframe
        id="review-embed-iframe"
        src="${escapeHtml(parsed.embedUrl)}"
        title="${escapeHtml(version.version_label || 'Review Cut')}"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
        allowfullscreen
        referrerpolicy="strict-origin-when-cross-origin"
      ></iframe>
    </div>
  `;
}

export function createPlayerController({ version, onTimeUpdate = null } = {}) {
  const parsed =
    version?.source_type === 'stream_link' ? parseStreamVideoUrl(version.source_url || '') : { ok: false, supportsTimeSync: false };
  let currentTime = 0;

  const postToIframe = (payload) => {
    const iframe = document.getElementById('review-embed-iframe');
    if (!iframe?.contentWindow) return;
    iframe.contentWindow.postMessage(typeof payload === 'string' ? payload : JSON.stringify(payload), '*');
  };

  const handleMessage = (event) => {
    if (!parsed.ok || !parsed.supportsTimeSync) return;
    const origin = String(event.origin || '');
    if (parsed.provider === 'youtube' && origin.includes('youtube')) {
      let data = event.data;
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      const t = data?.info?.currentTime;
      if (typeof t === 'number' && Number.isFinite(t) && t >= 0) {
        currentTime = t;
        if (typeof onTimeUpdate === 'function') onTimeUpdate(currentTime);
      }
    } else if (parsed.provider === 'vimeo' && origin.includes('vimeo.com')) {
      let data = event.data;
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      if (data?.event === 'ready') {
        postToIframe({ method: 'addEventListener', value: 'timeupdate' });
      }
      const t = data?.event === 'timeupdate' ? data?.data?.seconds : null;
      if (typeof t === 'number' && Number.isFinite(t) && t >= 0) {
        currentTime = t;
        if (typeof onTimeUpdate === 'function') onTimeUpdate(currentTime);
      }
    }
  };

  window.addEventListener('message', handleMessage);

  // Ask YouTube iframe to emit periodic infoDelivery messages
  let ytTimer = null;
  if (parsed.ok && parsed.provider === 'youtube') {
    ytTimer = setInterval(() => {
      postToIframe({ event: 'listening', id: 'review-embed-iframe' });
    }, 1500);
  }

  return {
    provider: parsed.ok ? parsed.provider : '',
    supportsTimeSync: Boolean(parsed.ok && parsed.supportsTimeSync),
    getCurrentTime: () => currentTime,
    seekTo(seconds) {
      const target = Math.max(0, Number(seconds) || 0);
      currentTime = target;
      if (!parsed.ok) return false;
      if (parsed.provider === 'youtube') {
        postToIframe({ event: 'command', func: 'seekTo', args: [target, true] });
        return true;
      }
      if (parsed.provider === 'vimeo') {
        postToIframe({ method: 'setCurrentTime', value: target });
        return true;
      }
      return false;
    },
    destroy() {
      window.removeEventListener('message', handleMessage);
      if (ytTimer) clearInterval(ytTimer);
    }
  };
}
