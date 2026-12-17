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

/**
 * Formats a structured Run Discovery Now response (success, 0 queued breakdown, timeout, or error)
 * into banner copy so clicking Run Discovery Now never resets silently.
 */
export function formatDiscoveryRunSummary(runResult) {
  if (!runResult || typeof runResult !== 'object') return null;

  const f = runResult.funnel || {};
  const proposed = Number(f.proposed ?? runResult.proposed ?? runResult.proposedCount ?? 0);
  const queued = Number(f.queued ?? runResult.queued ?? runResult.insertedCount ?? 0);
  const dup = Number(f.dup ?? runResult.dup ?? runResult.skippedDuplicateCount ?? 0);
  const spotify429 = Number(f.spotify429 ?? runResult.spotify429 ?? 0);
  const spotifyError = Number(f.spotifyError ?? runResult.spotifyError ?? 0);
  const spotifyMiss = Number(f.spotifyMiss ?? runResult.spotifyMiss ?? runResult.skippedUnverifiedSpotifyCount ?? 0);
  const tooOld = Number(f.tooOld ?? runResult.tooOld ?? runResult.skippedStaleCount ?? 0);
  const youtubeMiss = Number(f.youtubeMiss ?? runResult.youtubeMiss ?? 0);
  const oembedFail = Number(f.oembedFail ?? runResult.oembedFail ?? 0);
  const clipShort = Number(f.clipShort ?? runResult.clipShort ?? 0);
  const moodRejected = Number(f.moodRejected ?? runResult.moodRejected ?? runResult.droppedSadCount ?? 0);
  const enrichError = Number(f.enrichError ?? runResult.enrichError ?? runResult.failedCount ?? 0);

  const dropParts = [
    spotify429 > 0 ? `${spotify429} Spotify 429 rate-limited` : '',
    spotifyError > 0 ? `${spotifyError} Spotify auth/HTTP error` : '',
    spotifyMiss > 0 ? `${spotifyMiss} missed Spotify` : '',
    tooOld > 0 ? `${tooOld} too old` : '',
    dup > 0 ? `${dup} duplicate` : '',
    youtubeMiss > 0 ? `${youtubeMiss} missed YouTube` : '',
    oembedFail > 0 ? `${oembedFail} oEmbed fail` : '',
    clipShort > 0 ? `${clipShort} short/Shorts clip` : '',
    moodRejected > 0 ? `${moodRejected} mood-rejected` : '',
    enrichError > 0 ? `${enrichError} enrich error` : ''
  ].filter(Boolean);

  const s = runResult.sources || {};
  const sourceParts = [
    Number(s.appleRss || 0) > 0 ? `Apple RSS ${s.appleRss}` : '',
    Number(s.spotifyTagNew || 0) > 0 ? `Spotify New ${s.spotifyTagNew}` : '',
    Number(s.trackedArtists || 0) > 0 ? `Tracked Artists ${s.trackedArtists}` : '',
    Number(s.youtubeRss || 0) > 0 ? `YouTube RSS ${s.youtubeRss}` : ''
  ].filter(Boolean);
  const sourcesTag = sourceParts.length ? `Sources: ${sourceParts.join(', ')}` : '';

  const funnelLine =
    proposed > 0
      ? `${proposed} proposed → ${dropParts.length ? dropParts.join(', ') : `${queued} passed all checks`}`
      : dropParts.join(', ');

  const elapsedSec = Number(runResult.elapsedSec || 0);
  const costVal = Number(runResult.totalEstimatedCostInr || 0);
  const metaTail = [
    sourcesTag,
    elapsedSec > 0 ? `${elapsedSec.toFixed(1)}s` : '',
    costVal > 0 ? `~₹${costVal.toFixed(2)}` : ''
  ]
    .filter(Boolean)
    .join(' · ');

  if (runResult.error || runResult.ok === false) {
    const tone = runResult.timedOut ? 'timeout' : 'error';
    const headline = runResult.timedOut
      ? 'Daily Discovery hit the time budget before finishing.'
      : 'Daily Discovery failed';
    const parts = [String(runResult.error || 'Unknown discovery error.'), funnelLine, metaTail].filter(Boolean);
    return {
      tone,
      headline,
      detail: parts.join(' · ')
    };
  }

  if (queued === 0) {
    return {
      tone: 'empty',
      headline: runResult.timedOut
        ? '0 tracks queued (time budget reached)'
        : '0 new tracks queued from this run',
      detail: [funnelLine || 'No new candidates survived freshness, verification, and mood checks.', metaTail]
        .filter(Boolean)
        .join(' · ')
    };
  }

  return {
    tone: runResult.timedOut ? 'timeout' : 'success',
    headline: runResult.timedOut
      ? `Queued ${queued} track${queued === 1 ? '' : 's'} before time budget limit`
      : `Queued ${queued} fresh track${queued === 1 ? '' : 's'} for review`,
    detail: [funnelLine, metaTail].filter(Boolean).join(' · ')
  };
}
