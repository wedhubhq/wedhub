// Shared validation & inline prompt rendering for "Request a song".
// Safe to import in both browser modules and Node unit tests (no DOM dependency).

function escapeAttr(raw = '') {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
