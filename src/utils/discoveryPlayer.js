export function extractCanonicalYouTubeId(rawUrl = '') {
  const str = String(rawUrl || '').trim();
  if (!str) return null;
  if (/\/shorts\//i.test(str)) return null;
  try {
    const u = new URL(str);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const seg = u.pathname.replace(/^\/+/, '').split('/')[0] || '';
      return /^[A-Za-z0-9_-]{6,}$/.test(seg) ? seg : null;
    }
    if (host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
      if (u.pathname === '/watch') {
        const v = u.searchParams.get('v') || '';
        return /^[A-Za-z0-9_-]{6,}$/.test(v) ? v : null;
      }
      const match = u.pathname.match(/^\/(?:live|embed|v)\/([A-Za-z0-9_-]{6,})/);
      if (match) return match[1];
    }
  } catch {
    // Fallback below
  }
  const m = str.match(/(?:v=|youtu\.be\/|embed\/|live\/)([A-Za-z0-9_-]{6,})/);
  return m ? m[1] : null;
}

function normalizeLangList(val) {
  if (Array.isArray(val)) return val.map((v) => String(v ?? '').trim()).filter(Boolean);
  if (typeof val === 'string') {
    return val
      .split(/[,;|]+/)
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Normalizes a Daily Discovery queue item into the exact preview track object expected
 * by store.togglePreviewTrack() and Now Playing (always platform: 'YouTube' with a verified watch URL).
 */
export function buildDiscoveryPlayerTrack(item) {
  if (!item || !item.id) return null;
  const rawYt = item.youtube_url || item.youtubeUrl || '';
  const rawPrimary = item.primary_url || item.primaryUrl || '';
  const ytId = extractCanonicalYouTubeId(rawYt) || extractCanonicalYouTubeId(rawPrimary);
  if (!ytId) return null;

  const ytUrl = `https://www.youtube.com/watch?v=${ytId}`;
  const spotifyUrl = String(item.spotify_url || item.spotifyUrl || '').trim();
  const lengthStr = String(item.length || item.duration || '').trim();
  const genres = Array.isArray(item.genre)
    ? item.genre.map((g) => String(g || '').trim()).filter(Boolean)
    : Array.isArray(item.genres)
    ? item.genres.map((g) => String(g || '').trim()).filter(Boolean)
    : [];

  return {
    id: `__preview_discovery_${item.id}`,
    isPreview: true,
    contentType: 'music',
    title: String(item.title || '').trim() || 'Untitled',
    artist: String(item.artist || '').trim() || 'Unknown artist',
    platform: 'YouTube',
    source: 'YouTube',
    primary_url: ytUrl,
    url: ytUrl,
    youtube_url: ytUrl,
    youtubeUrl: ytUrl,
    spotify_url: spotifyUrl,
    spotifyUrl,
    length: lengthStr,
    duration: lengthStr,
    language: normalizeLangList(item.language),
    genres,
    genre: genres.join(', '),
    pace: String(item.pace_tempo || item.pace || '').trim(),
    notes: String(item.discovery_reason || item.notes || '').trim()
  };
}
