const HTML_ESC = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function escapeHtml(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESC[ch]);
}

export function safeHttpUrl(raw = '', { allowRelative = true } = {}) {
  const val = String(raw || '').trim();
  if (!val) return '';
  if (allowRelative && val.startsWith('/') && !val.startsWith('//')) return val;
  try {
    const u = new URL(val);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : '';
  } catch {
    return '';
  }
}

export function slugify(raw = '') {
  return String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function formatTimecode(seconds) {
  if (seconds === null || seconds === undefined || seconds === '') return '--:--';
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) return '--:--';
  const total = Math.floor(n);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (v) => String(v).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function parseTimecodeInput(raw = '') {
  const val = String(raw ?? '').trim();
  if (!val) return null;
  if (/^\d+(?:\.\d+)?$/.test(val)) {
    const sec = Number(val);
    return Number.isFinite(sec) && sec >= 0 ? Number(sec.toFixed(3)) : NaN;
  }
  const parts = val.split(':').map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3) return NaN;
  if (parts.some((p) => !/^\d+(?:\.\d+)?$/.test(p))) return NaN;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
  let total = 0;
  if (nums.length === 2) {
    if (nums[1] >= 60) return NaN;
    total = nums[0] * 60 + nums[1];
  } else {
    if (nums[1] >= 60 || nums[2] >= 60) return NaN;
    total = nums[0] * 3600 + nums[1] * 60 + nums[2];
  }
  return Number(total.toFixed(3));
}

export function normalizeExactPhrase(value = '') {
  return String(value ?? '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Exact normalized phrase matching (no loose substring matching).
 * Supports comma-separated phrases; every phrase must match an exact normalized field
 * or an exact word-boundary phrase inside one of the fields.
 */
export function matchesExactQuery(fields = [], query = '') {
  const phrases = String(query || '')
    .split(',')
    .map(normalizeExactPhrase)
    .filter(Boolean);
  if (!phrases.length) return true;

  const normFields = (Array.isArray(fields) ? fields : [])
    .map(normalizeExactPhrase)
    .filter(Boolean);
  if (!normFields.length) return false;

  return phrases.every((phrase) => {
    const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(phrase)}(?:$|[^a-z0-9])`);
    return normFields.some((f) => f === phrase || re.test(f));
  });
}

export function parseStreamVideoUrl(rawUrl = '') {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { ok: false, error: 'Please paste a YouTube, Vimeo, or Google Drive link.' };

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid http(s) video URL.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, error: 'Only http(s) video URLs are supported.' };
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');

  // YouTube (supports unlisted & standard watch, youtu.be, shorts, live, embed)
  if (host === 'youtu.be' || host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
    let videoId = '';
    if (host === 'youtu.be') {
      videoId = url.pathname.replace(/^\/+/, '').split('/')[0] || '';
    } else if (url.pathname === '/watch') {
      videoId = url.searchParams.get('v') || '';
    } else {
      const m = url.pathname.match(/^\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{6,})/);
      if (m) videoId = m[1];
    }
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
      return { ok: false, error: 'Could not extract a valid YouTube video ID.' };
    }
    return {
      ok: true,
      provider: 'youtube',
      videoId,
      hash: '',
      canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
      embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?enablejsapi=1&rel=0&modestbranding=1`,
      supportsTimeSync: true
    };
  }

  // Vimeo (supports unlisted vimeo.com/<id>/<hash> and ?h=<hash>)
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    let videoId = '';
    let hash = String(url.searchParams.get('h') || '').trim();
    if (host === 'player.vimeo.com') {
      const m = url.pathname.match(/^\/video\/(\d+)(?:\/([A-Za-z0-9]+))?/);
      if (m) {
        videoId = m[1];
        if (!hash && m[2]) hash = m[2];
      }
    } else {
      const m = url.pathname.match(/^\/(?:channels\/[^/]+\/|groups\/[^/]+\/videos\/|video\/)?(\d+)(?:\/([A-Za-z0-9]+))?/);
      if (m) {
        videoId = m[1];
        if (!hash && m[2]) hash = m[2];
      }
    }
    if (!/^\d{5,15}$/.test(videoId)) {
      return { ok: false, error: 'Could not extract a valid Vimeo video ID.' };
    }
    const safeHash = /^[A-Za-z0-9]{4,32}$/.test(hash) ? hash : '';
    const embedParams = new URLSearchParams({ dnt: '1', title: '0', byline: '0', portrait: '0' });
    if (safeHash) embedParams.set('h', safeHash);
    return {
      ok: true,
      provider: 'vimeo',
      videoId,
      hash: safeHash,
      canonicalUrl: safeHash ? `https://vimeo.com/${videoId}/${safeHash}` : `https://vimeo.com/${videoId}`,
      embedUrl: `https://player.vimeo.com/video/${videoId}?${embedParams.toString()}`,
      supportsTimeSync: true
    };
  }

  // Google Drive
  if (host === 'drive.google.com') {
    let fileId = '';
    const pathMatch = url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]{10,})/);
    if (pathMatch) {
      fileId = pathMatch[1];
    } else if (url.pathname === '/open' || url.pathname === '/uc') {
      fileId = url.searchParams.get('id') || '';
    }
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(fileId)) {
      return { ok: false, error: 'Could not extract a valid Google Drive file ID.' };
    }
    return {
      ok: true,
      provider: 'google_drive',
      videoId: fileId,
      hash: '',
      canonicalUrl: `https://drive.google.com/file/d/${fileId}/view`,
      embedUrl: `https://drive.google.com/file/d/${fileId}/preview`,
      supportsTimeSync: false
    };
  }

  return { ok: false, error: 'Supported links: unlisted YouTube, Vimeo, or Google Drive video URLs.' };
}

export function formatStatusLabel(status = '') {
  const map = {
    draft: 'Draft',
    in_review: 'In Review',
    pending: 'Pending',
    changes_requested: 'Changes Requested',
    approved: 'Approved',
    archived: 'Archived'
  };
  return map[status] || status || 'Pending';
}

export function formatProviderLabel(provider = '') {
  const map = {
    youtube: 'YouTube',
    vimeo: 'Vimeo',
    google_drive: 'Google Drive',
    cloudflare_r2: 'Cloudflare R2',
    cloudflare_stream: 'Cloudflare Stream',
    other: 'External Link'
  };
  return map[provider] || 'Stream Link';
}
