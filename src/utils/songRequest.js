// Shared validation, formatting, filtering & inline prompt rendering for "Request a song".
// Safe to import in both browser modules and Node unit tests (no DOM dependency).

export const SONG_REQUEST_STATUSES = ['pending', 'added', 'rejected'];

function escapeAttr(raw = '') {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeSongRequestStatus(status) {
  const clean = String(status || '').trim().toLowerCase();
  if (clean === 'added' || clean === 'approved') return 'added';
  if (clean === 'rejected' || clean === 'declined') return 'rejected';
  return 'pending';
}

export function safeExternalHttpUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return clean;
    }
    return '';
  } catch {
    return '';
  }
}

export function detectReferenceLinkLabel(rawUrl) {
  const safe = safeExternalHttpUrl(rawUrl);
  if (!safe) return '';
  try {
    const host = new URL(safe).hostname.toLowerCase();
    if (host === 'spotify.com' || host.endsWith('.spotify.com') || host === 'spoti.fi' || host.endsWith('.spoti.fi')) {
      return 'Spotify';
    }
    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be' || host.endsWith('.youtu.be')) {
      return 'YouTube';
    }
    return 'Reference Link';
  } catch {
    return '';
  }
}

export function countSongRequestsByStatus(items = []) {
  const list = Array.isArray(items) ? items : [];
  const counts = {
    all: list.length,
    pending: 0,
    added: 0,
    rejected: 0
  };
  for (const item of list) {
    const normalized = normalizeSongRequestStatus(item?.status);
    counts[normalized] += 1;
  }
  return counts;
}

export function filterSongRequestsByStatus(items = [], filter = 'pending') {
  const list = Array.isArray(items) ? items : [];
  const cleanFilter = String(filter || 'pending').trim().toLowerCase();
  if (cleanFilter === 'all') return [...list];
  return list.filter((item) => normalizeSongRequestStatus(item?.status) === cleanFilter);
}

export function formatSongRequestDate(isoValue) {
  if (!isoValue) return '—';
  const dt = new Date(isoValue);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
}

export function buildSongRequestHandoff(req = {}) {
  const referenceUrl = safeExternalHttpUrl(req?.reference_url || req?.referenceUrl || '');
  const title = String(req?.title || '').trim();
  const artist = String(req?.artist || '').trim();
  const notes = String(req?.notes || '').trim();
  return {
    hasReferenceUrl: Boolean(referenceUrl),
    fetchInputUrl: referenceUrl,
    title: referenceUrl ? '' : title,
    artist: referenceUrl ? '' : artist,
    fallbackTitle: title,
    requestNotes: notes
  };
}

export function validateSongRequestInput({
  title = '',
  artist = '',
  referenceUrl = '',
  notes = '',
  searchQuery = ''
} = {}) {
  const cleanTitle = String(title || '').trim();
  const cleanArtist = String(artist || '').trim();
  const cleanUrl = String(referenceUrl || '').trim();
  const cleanNotes = String(notes || '').trim();
  const cleanQuery = String(searchQuery || '').trim();

  if (!cleanTitle) {
    return { ok: false, error: 'Please enter a song or track title.' };
  }
  if (cleanTitle.length > 200) {
    return { ok: false, error: 'Song title must be 200 characters or fewer.' };
  }
  if (cleanArtist.length > 200) {
    return { ok: false, error: 'Artist / Composer must be 200 characters or fewer.' };
  }
  if (cleanNotes.length > 500) {
    return { ok: false, error: 'Notes must be 500 characters or fewer.' };
  }

  let normalizedUrl = '';
  if (cleanUrl) {
    if (cleanUrl.length > 500) {
      return { ok: false, error: 'Reference link must be 500 characters or fewer.' };
    }
    try {
      const parsed = new URL(cleanUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: 'Please enter a valid http:// or https:// link.' };
      }
      normalizedUrl = cleanUrl;
    } catch {
      return { ok: false, error: 'Please enter a valid http:// or https:// link.' };
    }
  }

  return {
    ok: true,
    payload: {
      title: cleanTitle,
      artist: cleanArtist,
      referenceUrl: normalizedUrl,
      notes: cleanNotes,
      searchQuery: cleanQuery.slice(0, 200)
    }
  };
}

export function renderRequestSongInlinePrompt({ count = 0, searchQuery = '' } = {}) {
  const isEmpty = Number(count) <= 0;
  const leadText = isEmpty ? "Couldn't find that track?" : 'Missing a track you love?';
  const cleanQuery = String(searchQuery || '').trim().slice(0, 200);
  return `
    <div class="request-song-inline-wrap">
      <button
        type="button"
        class="request-song-inline-btn"
        data-action="open-request-song"
        data-search-query="${escapeAttr(cleanQuery)}"
      >
        <span>${leadText}</span>
        <span class="request-song-inline-cta">Request a song →</span>
      </button>
    </div>
  `;
}
