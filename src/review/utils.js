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

export function formatDeliverableTitle(raw = '') {
  return String(raw ?? '')
    .replace(/\s*—\s*/g, ' - ')
    .trim();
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

export const DEFAULT_DELIVERABLE_TYPES = [
  'Highlight Film',
  'Teaser',
  'Full Film',
  'Sangeet Film',
  'Reel',
  'Custom'
];

export function normalizeDeliverableTypes(raw) {
  const source = Array.isArray(raw) ? raw : [];
  const seen = new Set();
  const out = [];
  for (const item of source) {
    const clean = String(item ?? '').trim().slice(0, 48);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 25) break;
  }
  if (!out.length) return [...DEFAULT_DELIVERABLE_TYPES];
  if (!seen.has('custom')) out.push('Custom');
  return out;
}

export function getDeliverableTypesFromSettings(settings) {
  const raw = settings?.deliverable_types ?? settings?.feature_flags?.deliverableTypes;
  if (!Array.isArray(raw) || !raw.length) return [...DEFAULT_DELIVERABLE_TYPES];
  return normalizeDeliverableTypes(raw);
}

export function generateFourDigitPin() {
  let num;
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    num = 1000 + (buf[0] % 9000);
  } else {
    num = 1000 + Math.floor(Math.random() * 9000);
  }
  return String(num);
}

export function buildDeliverableSlug({
  clientName = '',
  coupleNames = '',
  year = '',
  deliverableType = '',
  customTitle = '',
  existingSlugs = []
} = {}) {
  const clientPart = slugify(clientName) || 'client';
  const couplePart = slugify(coupleNames) || 'couple';
  const yearMatch = String(year || '').match(/\b(20\d{2})\b/);
  const yearPart = yearMatch ? yearMatch[1] : String(new Date().getFullYear());
  const rawDeliv = deliverableType === 'Custom' ? customTitle || 'custom' : deliverableType || customTitle || 'film';
  const delivPart =
    String(rawDeliv)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, 48) || 'film';

  const base = `${clientPart}/${couplePart}/${yearPart}/${delivPart}`;
  const taken = new Set(
    (existingSlugs instanceof Set ? Array.from(existingSlugs) : Array.isArray(existingSlugs) ? existingSlugs : [])
      .map((s) => String(s || '').trim().toLowerCase())
      .filter(Boolean)
  );
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`) && suffix < 1000) suffix += 1;
  return `${base}-${suffix}`;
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
  if (!trimmed) return { ok: false, error: 'Please paste a Dropbox, YouTube, Vimeo, Google Drive, or direct MP4 link.' };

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

  // Dropbox (supports /scl/fi/..., /s/..., /sh/... single-file links; normalizes ?raw=1 while keeping rlkey/st)
  if (host === 'dropbox.com' || host.endsWith('.dropbox.com') || host === 'dl.dropboxusercontent.com') {
    if (url.pathname.startsWith('/scl/fo/')) {
      return { ok: false, error: 'Dropbox folder links cannot be played directly. Share a single video file link instead.' };
    }
    const isFileLink =
      host === 'dl.dropboxusercontent.com' ||
      host === 'dl.dropbox.com' ||
      /^\/(?:scl\/fi|s|sh)\//.test(url.pathname);
    if (!isFileLink) {
      return { ok: false, error: 'Paste a Dropbox video file share link (/scl/fi/... or /s/...).' };
    }
    const normalized = new URL(url.toString());
    normalized.searchParams.delete('dl');
    normalized.searchParams.set('raw', '1');
    const finalUrl = normalized.toString();
    return {
      ok: true,
      provider: 'dropbox',
      videoId: url.pathname.split('/').filter(Boolean).pop() || '',
      hash: '',
      canonicalUrl: finalUrl,
      embedUrl: finalUrl,
      supportsTimeSync: true,
      useHtml5Video: true
    };
  }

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
      supportsTimeSync: true,
      useHtml5Video: false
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
      supportsTimeSync: true,
      useHtml5Video: false
    };
  }

  // Google Drive — primary direct stream via drive.usercontent.google.com, with /preview iframe fallback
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
    const directUrl = `https://drive.usercontent.google.com/download?id=${fileId}&export=download&confirm=t`;
    return {
      ok: true,
      provider: 'google_drive',
      videoId: fileId,
      hash: '',
      canonicalUrl: `https://drive.google.com/file/d/${fileId}/view`,
      embedUrl: directUrl,
      directUrl,
      fallbackEmbedUrl: `https://drive.google.com/file/d/${fileId}/preview`,
      supportsTimeSync: true,
      useHtml5Video: true
    };
  }

  // Direct MP4 / M4V / MOV / WebM link
  if (/\.(mp4|m4v|mov|webm)$/i.test(url.pathname)) {
    const finalUrl = url.toString();
    return {
      ok: true,
      provider: 'direct_mp4',
      videoId: url.pathname.split('/').filter(Boolean).pop() || '',
      hash: '',
      canonicalUrl: finalUrl,
      embedUrl: finalUrl,
      supportsTimeSync: true,
      useHtml5Video: true
    };
  }

  return { ok: false, error: 'Supported links: Dropbox, unlisted YouTube, Vimeo, Google Drive, or direct MP4/MOV/WebM URLs.' };
}

export function formatStatusLabel(status = '') {
  const map = {
    draft: 'In Progress',
    in_review: 'Internal Review',
    with_couple: 'With Couple',
    pending: 'In Progress',
    changes_requested: 'Changes Requested',
    approved: 'Approved',
    archived: 'Archived'
  };
  return map[status] || status || 'In Progress';
}

export function formatProviderLabel(provider = '') {
  const map = {
    youtube: 'YouTube',
    vimeo: 'Vimeo',
    google_drive: 'Google Drive',
    dropbox: 'Dropbox',
    direct_mp4: 'Direct Video',
    cloudflare_r2: 'WedHub Direct',
    cloudflare_stream: 'Cloudflare Stream',
    other: 'External Link'
  };
  return map[provider] || 'Stream Link';
}

export function formatBytes(bytes = 0) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(n >= 10 * 1024 * 1024 * 1024 ? 1 : 2)} GB`;
  if (n >= 1024 * 1024) return `${Math.round(n / (1024 * 1024))} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${Math.round(n)} B`;
}

export function formatShareRoleLabel(shareRole = 'client_view') {
  return shareRole === 'team_view' ? 'Team Link' : 'Client Link';
}

export function formatExpiryInfo(expiresAt, nowMs = Date.now()) {
  if (!expiresAt) return { isExpired: false, daysLeft: null, label: 'No expiry' };
  const expMs = new Date(expiresAt).getTime();
  if (!Number.isFinite(expMs)) return { isExpired: false, daysLeft: null, label: '' };
  const diffMs = expMs - nowMs;
  if (diffMs < 0) return { isExpired: true, daysLeft: 0, label: 'Expired' };
  const daysLeft = Math.max(0, Math.ceil(diffMs / 86400000));
  return {
    isExpired: false,
    daysLeft,
    label: daysLeft === 0 ? 'Expires today' : `Expires in ${daysLeft}d`
  };
}

// ---- Pass 2: Draft-XXvY versioning, timecode ranges, and path routing ----

const RESERVED_REVIEW_PREFIXES = new Set(['projects', 'portals', 'studio', 'admin', 'site-settings', 'project', 'api', 'r']);

export function formatDraftVersionLabel(version) {
  const draftNum = Math.max(1, Number(version?.draft_number) || 1);
  const verNum = Math.max(1, Number(version?.version_number) || 1);
  return `Draft-${String(draftNum).padStart(2, '0')}v${verNum}`;
}

export function formatClientDraftLabel(versionOrNum) {
  const raw =
    typeof versionOrNum === 'object' && versionOrNum !== null
      ? versionOrNum.draft_number
      : versionOrNum;
  const draftNum = Math.max(1, Number(raw) || 1);
  return `Draft ${String(draftNum).padStart(2, '0')}`;
}

export function sortVersionsByDraftDesc(versions = []) {
  return [...(Array.isArray(versions) ? versions : [])].sort((a, b) => {
    const da = Math.max(1, Number(a?.draft_number) || 1);
    const db = Math.max(1, Number(b?.draft_number) || 1);
    if (db !== da) return db - da;
    const va = Math.max(1, Number(a?.version_number) || 1);
    const vb = Math.max(1, Number(b?.version_number) || 1);
    return vb - va;
  });
}

export function sortVersionsByDraftAsc(versions = []) {
  return sortVersionsByDraftDesc(versions).reverse();
}

export function computeNextDraftVersion(versions = []) {
  const sorted = sortVersionsByDraftDesc(versions);
  if (!sorted.length) {
    return {
      draftNumber: 1,
      versionNumber: 1,
      label: formatDraftVersionLabel({ draft_number: 1, version_number: 1 })
    };
  }
  const latest = sorted[0];
  const latestDraft = Math.max(1, Number(latest?.draft_number) || 1);
  const latestVer = Math.max(1, Number(latest?.version_number) || 1);
  if (latest?.approved_for_client_at) {
    const draftNumber = latestDraft + 1;
    const versionNumber = 1;
    return {
      draftNumber,
      versionNumber,
      label: formatDraftVersionLabel({ draft_number: draftNumber, version_number: versionNumber })
    };
  }
  const versionNumber = latestVer + 1;
  return {
    draftNumber: latestDraft,
    versionNumber,
    label: formatDraftVersionLabel({ draft_number: latestDraft, version_number: versionNumber })
  };
}

export function formatTimecodeRange(startSec, endSec = null) {
  const startLabel = formatTimecode(startSec);
  if (startLabel === '--:--') return startLabel;
  if (endSec === null || endSec === undefined || endSec === '') return startLabel;
  const s = Number(startSec);
  const e = Number(endSec);
  if (!Number.isFinite(e) || !Number.isFinite(s) || e <= s) return startLabel;
  return `${startLabel} – ${formatTimecode(e)}`;
}

export function extractGalleryPrefix(slug = '') {
  const clean = String(slug || '').trim().replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!clean) return '';
  const segs = clean.split('/').filter(Boolean);
  if (segs.length < 2) return '';
  if (RESERVED_REVIEW_PREFIXES.has(segs[0])) return '';
  return `${segs[0]}/${segs[1]}`;
}

export function parseReviewPathname(pathname = '/', search = '') {
  const cleanSearch = String(search || '');
  const params = new URLSearchParams(cleanSearch.startsWith('?') ? cleanSearch.slice(1) : cleanSearch);

  const qReview = String(params.get('review') || '').trim().replace(/^\/+|\/+$/g, '');
  if (qReview) {
    return { route: 'public', publicSlug: qReview, gallerySlug: extractGalleryPrefix(qReview) };
  }

  const qView = String(params.get('view') || '').trim().toLowerCase();
  const cleanPath = String(pathname || '/').trim() || '/';
  if (
    qView === 'admin' ||
    qView === 'site-settings' ||
    cleanPath === '/admin' ||
    cleanPath === '/admin/' ||
    cleanPath === '/site-settings' ||
    cleanPath === '/site-settings/'
  )
    return { route: 'admin' };
  if (qView === 'studio' || cleanPath === '/studio' || cleanPath === '/studio/') return { route: 'studio' };
  if (qView === 'portals' || cleanPath === '/portals' || cleanPath === '/portals/') return { route: 'couple-portal' };
  if (qView === 'projects' || cleanPath === '/projects' || cleanPath === '/projects/') return { route: 'projects' };

  const pubMatch = cleanPath.match(/^\/r\/(.+?)\/?$/);
  if (pubMatch) {
    let decoded = pubMatch[1];
    try {
      decoded = decodeURIComponent(pubMatch[1]);
    } catch {
      decoded = pubMatch[1];
    }
    const cleanSlug = decoded.replace(/^\/+|\/+$/g, '');
    return { route: 'public', publicSlug: cleanSlug, gallerySlug: extractGalleryPrefix(cleanSlug) };
  }

  const projMatch = cleanPath.match(/^\/project\/([^/]+)\/?$/);
  if (projMatch) {
    let decodedId = projMatch[1];
    try {
      decodedId = decodeURIComponent(projMatch[1]);
    } catch {
      decodedId = projMatch[1];
    }
    return { route: 'project', projectId: decodedId };
  }

  const segs = cleanPath
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s).toLowerCase();
      } catch {
        return s.toLowerCase();
      }
    });

  if (segs.length === 2 && !RESERVED_REVIEW_PREFIXES.has(segs[0])) {
    return { route: 'gallery', gallerySlug: `${segs[0]}/${segs[1]}` };
  }

  if (segs.length === 4 && !RESERVED_REVIEW_PREFIXES.has(segs[0])) {
    const publicSlug = segs.join('/');
    return { route: 'public', publicSlug, gallerySlug: `${segs[0]}/${segs[1]}` };
  }

  return { route: 'projects' };
}

const DEFAULT_SCROLL_SELECTORS = ['#rev-page-slot', '.main-content', '.review-main', '#rev-notes-list', '#pub-notes-list'];

export function preserveScroll(fn, extraSelectors = []) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return fn();
  }
  const winX = Number(window.scrollX) || 0;
  const winY = Number(window.scrollY) || 0;
  const selectors = [...new Set([...DEFAULT_SCROLL_SELECTORS, ...(Array.isArray(extraSelectors) ? extraSelectors : [])])];
  const saved = [];
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (el) {
      saved.push({ selector, top: Number(el.scrollTop) || 0, left: Number(el.scrollLeft) || 0 });
    }
  }

  const result = fn();

  const restore = () => {
    for (const entry of saved) {
      const el = document.querySelector(entry.selector);
      if (el) {
        el.scrollTop = entry.top;
        el.scrollLeft = entry.left;
      }
    }
    if (typeof window.scrollTo === 'function') {
      window.scrollTo(winX, winY);
    }
  };

  restore();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(restore);
  }
  return result;
}
