import { supabase, getAuthHeaders } from '../services/supabaseClient.js';
import {
  durationToLengthBucket,
  normalizeCatalogStyleInput,
  normalizeEraValue,
  normalizeEventLabel,
  normalizeLanguages,
  normalizeVocalTypeValue,
  splitMultiValue,
  yearToEraBucket
} from './searchMatcher.js';

export function detectPlatform(url = '') {
  const lower = url.toLowerCase();
  if (lower.includes('spotify.com')) return 'Spotify';
  if (lower.includes('soundcloud.com')) return 'SoundCloud';
  if (lower.includes('youtube.com') || lower.includes('youtu.be')) return 'YouTube';
  return 'Spotify';
}

export function normalizeMediaUrl(raw = '') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return '';
    }
    if (u.hostname === 'music.youtube.com' || u.hostname === 'm.youtube.com') {
      u.hostname = 'www.youtube.com';
    }
    if (u.hostname.includes('spotify.com')) {
      u.searchParams.delete('si');
      u.searchParams.delete('nd');
    }
    if (u.hostname.includes('youtube.com')) {
      if (u.pathname === '/watch') {
        const v = u.searchParams.get('v');
        if (v) return `https://www.youtube.com/watch?v=${v}`;
      }
      const ytPathMatch = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{6,})/);
      if (ytPathMatch) {
        return `https://www.youtube.com/watch?v=${ytPathMatch[1]}`;
      }
    }
    if (u.hostname === 'youtu.be') {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0] || '';
      if (id) return `https://www.youtube.com/watch?v=${id}`;
    }
    return u.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function getYouTubeId(url = '') {
  const match = url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/|live\/)([A-Za-z0-9_-]{6,})/);
  return match ? match[1] : null;
}

export function getSpotifyTrackId(url = '') {
  const match = url.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/);
  return match ? match[1] : null;
}

export function getEmbedHtml(url = '', title = 'Track', { autoplay = false } = {}) {
  const clean = normalizeMediaUrl(url);
  const ytId = getYouTubeId(clean);
  const spId = getSpotifyTrackId(clean);
  if (clean.toLowerCase().includes('soundcloud.com')) {
    return `<iframe class="np-iframe np-iframe--spotify" scrolling="no" frameborder="no" allow="autoplay" src="https://w.soundcloud.com/player/?url=${encodeURIComponent(clean)}&color=%2316181d&auto_play=${autoplay ? 'true' : 'false'}&hide_related=true&show_comments=false&show_user=true&show_reposts=false&show_teaser=false"></iframe>`;
  }
  if (spId) {
    return `<iframe class="np-iframe np-iframe--spotify" src="https://open.spotify.com/embed/track/${spId}?utm_source=generator&theme=0" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy"></iframe>`;
  }
  if (ytId) {
    return `<iframe class="np-iframe" src="https://www.youtube-nocookie.com/embed/${ytId}?autoplay=${autoplay ? 1 : 0}&rel=0" title="${title.replace(/"/g, '')}" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe>`;
  }
  return '';
}

function guessFromSlug(url = '') {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1] || '';
    if (['watch', 'embed', 'shorts', 'track', 'album', 'playlist', 'sets'].includes(last.toLowerCase())) {
      return '';
    }
    const cleaned = decodeURIComponent(last)
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim();
    return cleaned && cleaned.length > 2 && !/^[a-z0-9]{18,}$/i.test(cleaned) ? cleaned : '';
  } catch {
    return '';
  }
}

export function formatMs(ms) {
  if (!ms || Number.isNaN(ms)) return '';
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function computeLengthBucket(duration = '') {
  return durationToLengthBucket(duration, { fallback: '' });
}

export function yearToEra(year) {
  return yearToEraBucket(year);
}

function cleanTitleForSearch(raw = '') {
  return raw
    .replace(/\|.*$/, '')
    .replace(/\(official.*?\)/gi, '')
    .replace(/\[.*?\]/g, '')
    .replace(/full song|lyrical|video|audio/gi, '')
    .trim();
}

export async function fetchYouTubeBatchMetadata(rawUrls = []) {
  const ytUrls = (Array.isArray(rawUrls) ? rawUrls : [])
    .map((u) => normalizeMediaUrl(u))
    .filter((u) => u && Boolean(getYouTubeId(u)));
  if (ytUrls.length === 0) return {};
  try {
    const { data, error } = await supabase.functions.invoke('fetch-metadata', {
      body: { urls: ytUrls }
    });
    if (!error && data?.kind === 'youtube_batch' && data.byVideoId && typeof data.byVideoId === 'object') {
      return data.byVideoId;
    }
  } catch {
    // Optional Edge batch lookup
  }
  return {};
}

export async function fetchTrackMetadata(rawUrl, prefetchedYouTubeMap = null) {
  const url = normalizeMediaUrl(rawUrl);
  if (!url) {
    return {
      source: 'Spotify',
      url: '',
      title: '',
      artist: null,
      duration: null,
      year: '',
      genre: '',
      era: '',
      hiddenTags: [],
      lengthBucket: '3:00 - 3:45',
      error: 'Please enter a valid http(s) URL.'
    };
  }
  const source = detectPlatform(url);
  let title = '';
  let artist = null;
  let duration = null;
  let year = '';
  let genre = '';
  let edgeEra = '';
  let hiddenTags = [];

  const ytId = getYouTubeId(url);
  if (ytId && prefetchedYouTubeMap && prefetchedYouTubeMap[ytId]) {
    const cached = prefetchedYouTubeMap[ytId];
    return {
      source: cached.source || 'YouTube',
      url: cached.url || url,
      title: cached.title || '',
      artist: cached.artist || null,
      duration: cached.duration || null,
      year: '',
      genre: cached.genre || '',
      era: normalizeEraValue(cached.era || ''),
      hiddenTags: Array.isArray(cached.hiddenTags) ? cached.hiddenTags : [],
      lengthBucket: computeLengthBucket(cached.duration || '')
    };
  }

  // Try live Supabase Edge Function first (handles Spotify API & YouTube Data API v3 cleanly)
  try {
    const { data, error } = await supabase.functions.invoke('fetch-metadata', {
      body: { url }
    });
    if (!error && data && data.kind === 'single' && (data.title || data.duration || data.era || (Array.isArray(data.hiddenTags) && data.hiddenTags.length))) {
      duration = data.duration || null;
      edgeEra = normalizeEraValue(data.era || '');
      hiddenTags = Array.isArray(data.hiddenTags) ? data.hiddenTags : [];
      return {
        source: data.source || source,
        url: data.url || url,
        title: data.title || 'SoundCloud Track',
        artist: data.artist || null,
        duration,
        year: '',
        genre: '',
        era: edgeEra,
        hiddenTags,
        lengthBucket: computeLengthBucket(duration || '')
      };
    }
    let edgeErrMsg = data?.error || '';
    if (!edgeErrMsg && error?.context && typeof error.context.json === 'function') {
      try {
        const errBody = await error.context.json();
        edgeErrMsg = errBody?.error || errBody?.message || '';
      } catch {
        // Ignore
      }
    }
    if (edgeErrMsg && /unsupported domain|invalid url/i.test(edgeErrMsg)) {
      return {
        source,
        url,
        title: '',
        artist: null,
        duration: null,
        year: '',
        genre: '',
        era: '',
        hiddenTags: [],
        lengthBucket: '3:00 - 3:45',
        error: edgeErrMsg
      };
    }
  } catch {
    // Edge function optional; continue to client oEmbed fallback
  }

  // Server-side Vercel metadata API route (avoids browser CORS issues on YouTube oEmbed / noembed)
  try {
    const apiRes = await fetch(`/api/metadata?url=${encodeURIComponent(url)}`, {
      cache: 'no-store',
      headers: await getAuthHeaders()
    });
    if (apiRes.ok) {
      const apiData = await apiRes.json().catch(() => null);
      if (apiData?.ok && apiData.title) {
        title = apiData.title;
        artist = apiData.artist || null;
      }
    }
  } catch {
    // Optional if API route unavailable in standalone static server; fall back below
  }

  if (!title) {
    try {
      const oembedUrl = `https://noembed.com/embed?url=${encodeURIComponent(url)}`;
      const res = await fetch(oembedUrl);
      if (res.ok) {
        const data = await res.json();
        if (!data.error) {
          const rawTitle = String(data.title || '').trim();
          const rawAuthor = String(data.author_name || '').replace(/\s*-\s*Topic$/i, '').trim();
          const parts = rawTitle.split(/\s*\|\|?\s*/).map((p) => p.trim()).filter(Boolean);
          const studioRe = /(?:vevo$|^\d{2,4}s?\s*hd$|\b(?:studios?|records?|recordz|music|entertainment|films?|productions?|playback|t-series|sony\s*music|zee\s*music|saregama|tips|yrf|times\s*music|official|lyrics?|audio|video|full\s*video|full\s*song)\b)/i;
          const meaningfulParts = parts.filter((p, i) => i === 0 || !studioRe.test(p));
          const primaryPart = (meaningfulParts[0] || rawTitle)
            .replace(/\((?:official|full|lyrical|lyric|music\s*video|video|audio|studio(?:\s*version)?|4k|hd|songs?)[^)]*\)/gi, ' ')
            .replace(/(?:\s*[-–—]\s*|\b)(?:official\s+music\s+video|official\s+lyric(?:al)?\s+video|official\s+video|official\s+audio|full\s+video\s+song|full\s+song|full\s+video|lyrical\s+video|lyric\s+video|4k\s+video\s+song|hd\s+video\s+song|video\s+song|4k\s+video|hd\s+video)\b/gi, ' ')
            .replace(/\s+song(?=\s*(?:[-–—]\s*(?:movie|film)\b|\|))/gi, '')
            .replace(/\s{2,}/g, ' ')
            .trim();
          const colonMatch = primaryPart.match(/^([^:]{1,60}?)\s*:\s*(.+)$/);
          if (colonMatch && !/^\d{1,2}:\d{2}$/.test(primaryPart)) {
            title = colonMatch[1].trim();
            artist = colonMatch[2].replace(/\s*,\s*/g, ' | ').trim() || rawAuthor || null;
          } else if (primaryPart.includes(' - ')) {
            const idx = primaryPart.indexOf(' - ');
            const left = primaryPart.slice(0, idx).trim();
            const right = primaryPart.slice(idx + 3).trim();
            const rawLeft = (parts[0] || '').split(' - ')[0] || '';
            const hasReleaseTagOnLeft = /\((?:official|lyric|audio|video|song)/i.test(rawLeft);
            const authorLower = rawAuthor.toLowerCase();
            if (/^movie\s+/i.test(right)) {
              title = left;
              artist = rawAuthor && !studioRe.test(rawAuthor) ? rawAuthor : null;
            } else if (hasReleaseTagOnLeft || (authorLower && right.toLowerCase().includes(authorLower)) || right.includes(',')) {
              title = left;
              artist = right.replace(/\s*,\s*/g, ' | ') || rawAuthor || null;
            } else {
              artist = (rawAuthor && !studioRe.test(rawAuthor) ? rawAuthor : left) || null;
              title = right;
            }
          } else {
            title = rawAuthor ? primaryPart.replace(new RegExp(`\\s+${rawAuthor.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}$`, 'i'), '').trim() || primaryPart : primaryPart;
            artist = rawAuthor && !studioRe.test(rawAuthor) ? rawAuthor : null;
          }
        } else {
          title = data.title || '';
          artist = data.author_name || null;
        }
      }
    } catch {
      // Ignore CORS/offline failures
    }
  }

  if (!title && source === 'SoundCloud') {
    title = guessFromSlug(url) || '';
  }

  if (title) {
    try {
      const cleanedTitle = cleanTitleForSearch(title);
      const query =
        artist && !artist.toLowerCase().includes('music')
          ? `${cleanedTitle} ${artist}`
          : cleanedTitle;
      const itunesRes = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=1`
      );
      if (itunesRes.ok) {
        const itunesData = await itunesRes.json();
        const hit = itunesData.results?.[0];
        if (hit) {
          if (hit.trackTimeMillis) duration = formatMs(hit.trackTimeMillis) || null;
          if (
            hit.artistName &&
            (!artist ||
              artist.toLowerCase().includes('music') ||
              artist.toLowerCase().includes('series'))
          ) {
            artist = hit.artistName;
          }
          if (hit.releaseDate) year = hit.releaseDate.slice(0, 4);
          if (title.length > 55 && hit.trackName) title = hit.trackName;
        }
      }
    } catch {
      // Optional enrichment
    }
  }

  return {
    source,
    url,
    title,
    artist: artist || null,
    duration: duration || null,
    year,
    genre,
    era: year ? yearToEra(year) : '',
    hiddenTags,
    lengthBucket: computeLengthBucket(duration || '')
  };
}

export async function fetchBatchFromInput(rawInput = '') {
  const lines = rawInput
    .split(/\n+/)
    .map((l) => normalizeMediaUrl(l))
    .filter(Boolean);

  if (lines.length > 1) {
    const prefetchedYt = await fetchYouTubeBatchMetadata(lines);
    const items = await Promise.all(
      lines.map(async (link) => {
        const meta = await fetchTrackMetadata(link, prefetchedYt);
        return {
          ...meta,
          _autoEra: normalizeEraValue(meta.era || ''),
          _autoHiddenTags: Array.isArray(meta.hiddenTags) ? [...meta.hiddenTags] : [],
          url: link,
          spotifyUrl: meta.source === 'Spotify' ? link : '',
          soundcloudUrl: meta.source === 'SoundCloud' ? link : '',
          youtubeUrl: meta.source === 'YouTube' ? link : ''
        };
      })
    );
    return { collectionTitle: `${items.length} Links`, items };
  }

  const url = lines[0] || '';
  if (!url) return { collectionTitle: '', items: [] };

  // Try live Supabase Edge Function first for albums & playlists (Spotify / YouTube)
  try {
    const { data, error } = await supabase.functions.invoke('fetch-metadata', {
      body: { url }
    });
    if (!error && data && data.kind === 'batch') {
      if (data.error && (!data.items || data.items.length === 0)) {
        return { collectionTitle: data.collectionTitle || 'Playlist', items: [], error: data.error };
      }
      if (Array.isArray(data.items) && data.items.length > 0) {
        return {
          collectionTitle: data.collectionTitle || 'Collection',
          items: data.items.map((it) => ({
            ...it,
            genre: '',
            genres: [],
            era: normalizeEraValue(it.era || ''),
            _autoEra: normalizeEraValue(it.era || ''),
            hiddenTags: Array.isArray(it.hiddenTags) ? it.hiddenTags : [],
            _autoHiddenTags: Array.isArray(it.hiddenTags) ? [...it.hiddenTags] : []
          }))
        };
      }
    }
  } catch {
    // Fallback to client oEmbed + iTunes lookup
  }

  const source = detectPlatform(url);
  let collectionTitle = '';
  let author = '';

  try {
    const oembedRes = await fetch(`https://noembed.com/embed?url=${encodeURIComponent(url)}`);
    if (oembedRes.ok) {
      const data = await oembedRes.json();
      if (!data.error) {
        collectionTitle = data.title || '';
        author = data.author_name || '';
      }
    }
  } catch {
    // Ignore
  }

  const items = [];

  if (collectionTitle && url.toLowerCase().includes('/album/')) {
    try {
      const cleanName = cleanTitleForSearch(collectionTitle);
      const albRes = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(cleanName)}&entity=album&limit=1`
      );
      if (albRes.ok) {
        const albData = await albRes.json();
        const album = albData.results?.[0];
        if (album?.collectionId) {
          const tracksRes = await fetch(
            `https://itunes.apple.com/lookup?id=${album.collectionId}&entity=song&limit=25`
          );
          if (tracksRes.ok) {
            const tracksData = await tracksRes.json();
            const songs = (tracksData.results || []).filter((r) => r.wrapperType === 'track');
            songs.forEach((s) => {
              const dur = formatMs(s.trackTimeMillis);
              const yr = s.releaseDate ? s.releaseDate.slice(0, 4) : '';
              items.push({
                title: s.trackName || '',
                artist: s.artistName || author || '',
                duration: dur,
                lengthBucket: computeLengthBucket(dur),
                year: yr,
                era: yearToEra(yr),
                genre: '',
                source,
                url,
                spotifyUrl: source === 'Spotify' ? url : '',
                soundcloudUrl: source === 'SoundCloud' ? url : '',
                youtubeUrl: source === 'YouTube' ? url : ''
              });
            });
          }
        }
      }
    } catch {
      // Optional lookup
    }
  }

  return { collectionTitle: collectionTitle || 'Collection', items };
}

function csvEscapeCell(val = '') {
  const str = String(val ?? '');
  if (!str) return '';
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function pickLiveOptions(secMap, key, preferred = [], fallback = [], { count = 1, excludeLower = [] } = {}) {
  const sec = secMap.get(key);
  const excludeSet = new Set(excludeLower.map((s) => s.toLowerCase()));
  const rawPool =
    Array.isArray(sec?.options) && sec.options.length > 0
      ? sec.options
      : fallback;
  const cleanPool = rawPool
    .map((o) => (key === 'event' ? normalizeEventLabel(o) : String(o ?? '').trim()))
    .filter((o) => o && !excludeSet.has(o.toLowerCase()));
  const deduped = Array.from(new Set(cleanPool));
  if (!deduped.length) return [];

  const picked = [];
  preferred.forEach((pref) => {
    if (picked.length >= count) return;
    const prefLower = pref.toLowerCase();
    const match =
      deduped.find((o) => o.toLowerCase() === prefLower) ||
      deduped.find((o) => o.toLowerCase().includes(prefLower));
    if (match && !picked.includes(match)) picked.push(match);
  });
  for (const item of deduped) {
    if (picked.length >= count) break;
    if (!picked.includes(item)) picked.push(item);
  }
  return picked.slice(0, count);
}

export function buildSampleCsvTemplate(filterSections = []) {
  const secMap = new Map(
    (Array.isArray(filterSections) ? filterSections : [])
      .filter((s) => s && s.key && s.contentType !== 'sfx')
      .map((s) => [s.key, s])
  );

  const r1Langs = pickLiveOptions(secMap, 'language', ['Hindi', 'French'], ['Hindi', 'French', 'English'], {
    count: 2,
    excludeLower: ['Instrumental']
  });
  const r2Langs = pickLiveOptions(secMap, 'language', ['English'], ['English', 'Hindi'], {
    count: 1,
    excludeLower: ['Instrumental']
  });

  const r1Events = pickLiveOptions(secMap, 'event', ['Reception', 'Sangeet'], ['Reception', 'Sangeet'], { count: 2 });
  const r2Events = pickLiveOptions(secMap, 'event', ['Wedding', 'Reception'], ['Wedding', 'Reception'], { count: 2 });
  const r3Events = pickLiveOptions(secMap, 'event', ['Pre-Wedding', 'Afterparty'], ['Pre-Wedding', 'Afterparty'], { count: 2 });

  const r1Feels = pickLiveOptions(secMap, 'feel', ['Romantic', 'Soulful / Intimate'], ['Romantic', 'Soulful / Intimate'], { count: 2 });
  const r2Feels = pickLiveOptions(secMap, 'feel', ['Emotional', 'Dreamy / Ethereal'], ['Emotional', 'Dreamy / Ethereal'], { count: 2 });
  const r3Feels = pickLiveOptions(secMap, 'feel', ['Uplifting', 'Cinematic / Epic'], ['Uplifting', 'Cinematic / Epic'], { count: 2 });

  const r1Genres = pickLiveOptions(secMap, 'genre', ['Indie', 'Acoustic / Unplugged'], ['Indie', 'Acoustic / Unplugged'], { count: 2 });
  const r2Genres = pickLiveOptions(secMap, 'genre', ['Pop', 'Cinematic / Score'], ['Pop', 'Cinematic / Score'], { count: 2 });
  const r3Genres = pickLiveOptions(secMap, 'genre', ['Cinematic / Score', 'Ambient / Minimal'], ['Cinematic / Score', 'Ambient / Minimal'], { count: 2 });

  const r1Insts = pickLiveOptions(secMap, 'custom_instrument', ['Acoustic Guitar', 'Piano'], ['Acoustic Guitar', 'Piano'], { count: 2 });
  const r3Insts = pickLiveOptions(secMap, 'custom_instrument', ['Flute / Bansuri'], ['Flute / Bansuri'], { count: 1 });

  const paceSlow = pickLiveOptions(secMap, 'pace', ['Slow'], ['Slow', 'Mid', 'Fast'], { count: 1 })[0] || 'Slow';
  const paceMid = pickLiveOptions(secMap, 'pace', ['Medium', 'Mid'], ['Slow', 'Medium', 'Fast'], { count: 1 })[0] || 'Medium';
  const paceFast = pickLiveOptions(secMap, 'pace', ['Fast'], ['Slow', 'Medium', 'Fast'], { count: 1 })[0] || 'Fast';

  const eraModern = pickLiveOptions(secMap, 'era', ['Modern'], ['Classic / Retro', '90s & 2000s', '2010s', 'Modern'], { count: 1 })[0] || 'Modern';
  const era2010s = pickLiveOptions(secMap, 'era', ['2010s'], ['Classic / Retro', '90s & 2000s', '2010s', 'Modern'], { count: 1 })[0] || '2010s';

  const vocalMale = pickLiveOptions(secMap, 'custom_vocal_gender', ['Male'], ['Male', 'Female', 'Duet'], { count: 1, excludeLower: ['N/A'] })[0] || 'Male';
  const vocalDuet = pickLiveOptions(secMap, 'custom_vocal_gender', ['Duet', 'Female'], ['Male', 'Female', 'Duet'], { count: 1, excludeLower: ['N/A'] })[0] || 'Duet';

  const headers = [
    'Title',
    'YouTube URL',
    'Artist',
    'Wedding Focus',
    'Language',
    'Lyrics / Instrumental',
    'Vocals',
    'Tempo',
    'Era',
    'Suggested Event',
    'Feel / Mood',
    'Genre',
    'Instrument'
  ];

  const rows = [
    [
      'Chaand Baaliyan (Bilingual Wedding Edit)',
      'https://www.youtube.com/watch?v=3qpxJEp4Ec4',
      'Aditya A',
      'Indian',
      r1Langs.join(', '),
      'Lyrics',
      vocalMale,
      paceSlow,
      eraModern,
      r1Events.join(', '),
      r1Feels.join(', '),
      r1Genres.join(', '),
      r1Insts.join(', ')
    ],
    [
      'Perfect (First Dance Duet)',
      'https://www.youtube.com/watch?v=2Vv-BfVoq4g',
      'Ed Sheeran',
      'Western',
      r2Langs.join(', '),
      'Lyrics',
      vocalDuet,
      paceMid,
      era2010s,
      r2Events.join(', '),
      r2Feels.join(', '),
      r2Genres.join(', '),
      ''
    ],
    [
      'Golden Hour Pheras Score',
      'https://www.youtube.com/watch?v=kJQP7kiw5Fk',
      'WedHub Strings',
      'Both',
      '',
      'Instrumental',
      '',
      paceFast,
      eraModern,
      r3Events.join(', '),
      r3Feels.join(', '),
      r3Genres.join(', '),
      r3Insts.join(', ')
    ]
  ];

  return [headers, ...rows]
    .map((cols) => cols.map(csvEscapeCell).join(','))
    .join('\n') + '\n';
}

export const SAMPLE_CSV_TEMPLATE = buildSampleCsvTemplate();

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

// Supports both headered CSVs AND links-only CSVs (with or without a header row)
export function parseCsvTracks(csvText = '') {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const firstCols = parseCsvLine(lines[0]);
  const firstIsUrl = firstCols[0]?.startsWith('http');
  const headers = firstIsUrl ? ['url'] : firstCols.map((h) => h.toLowerCase());
  const startRow = firstIsUrl ? 0 : 1;

  const idx = (names) => headers.findIndex((h) => names.includes(h));

  const iTitle = idx(['title', 'track', 'track name', 'song', 'name']);
  const iArtist = idx(['artist', 'artists']);
  const iLen = idx(['length', 'duration']);
  const iSource = idx(['source', 'platform', 'primary source']);
  const iUrl = idx(['url', 'link', 'links', 'primary url', 'track url']);
  const iSp = idx(['spotify', 'spotify url', 'spotify link']);
  const iYt = idx(['youtube', 'youtube url', 'youtube link']);
  const iSc = idx(['soundcloud', 'soundcloud url', 'soundcloud link']);
  const iLang = idx(['language', 'lang']);
  const iEvent = idx(['suggested event', 'event', 'events']);
  const iFeel = idx(['feel', 'feels', 'mood', 'feel / mood']);
  const iGenre = idx(['genre', 'genres']);
  const iPace = idx(['pace', 'tempo', 'pace / tempo']);
  const iVocal = idx(['lyrics / instrumental', 'vocal / instrumental', 'vocal type', 'vocal']);
  const iVocalsGender = idx(['vocals', 'vocal gender', 'custom_vocal_gender']);
  const iEra = idx(['era']);
  const iReleaseYear = idx(['release year', 'year']);
  const iStyle = idx(['type of wedding', 'wedding focus', 'catalog style', 'style']);
  const iNotes = idx(['notes', 'note', 'cue note']);
  const iTags = idx(['tags', 'hidden keywords', 'hidden tags', 'keywords']);
  const iInstrument = idx(['instrument', 'instruments', 'custom_instrument']);

  return lines
    .slice(startRow)
    .map((line) => {
      const cols = parseCsvLine(line);
      const rawUrl =
        (iUrl >= 0 ? cols[iUrl] : '') ||
        (iSp >= 0 ? cols[iSp] : '') ||
        (iYt >= 0 ? cols[iYt] : '') ||
        (iSc >= 0 ? cols[iSc] : '') ||
        (cols[0]?.startsWith('http') ? cols[0] : '');
      const url = normalizeMediaUrl(rawUrl);
      const source = (iSource >= 0 && cols[iSource]) || (url ? detectPlatform(url) : '');
      const duration = (iLen >= 0 && cols[iLen]) || '';
      const parsedEvents = iEvent >= 0 && cols[iEvent] ? splitMultiValue(cols[iEvent]).map(normalizeEventLabel) : [];
      const parsedFeels = iFeel >= 0 && cols[iFeel] ? splitMultiValue(cols[iFeel]) : [];
      const parsedGenres = iGenre >= 0 && cols[iGenre] ? splitMultiValue(cols[iGenre]) : [];
      const parsedInstruments = iInstrument >= 0 && cols[iInstrument] ? splitMultiValue(cols[iInstrument]) : [];
      const rawVocal = iVocal >= 0 && cols[iVocal] ? normalizeVocalTypeValue(cols[iVocal]) : '';
      const rawVocalsGender = iVocalsGender >= 0 && cols[iVocalsGender] ? String(cols[iVocalsGender]).trim() : '';
      const resolvedVocalsGender =
        rawVocal === 'Instrumental' || /^n\/?a$/i.test(rawVocalsGender) ? '' : rawVocalsGender;
      const customFilters = {
        ...(parsedInstruments.length ? { custom_instrument: parsedInstruments } : {}),
        ...(resolvedVocalsGender ? { custom_vocal_gender: resolvedVocalsGender } : {})
      };
      const catalogStyle = iStyle >= 0 ? normalizeCatalogStyleInput(cols[iStyle]) : '';
      return {
        title: (iTitle >= 0 && cols[iTitle]) || '',
        artist: (iArtist >= 0 && cols[iArtist]) || '',
        duration,
        lengthBucket: computeLengthBucket(duration),
        source,
        url,
        spotifyUrl: iSp >= 0 ? normalizeMediaUrl(cols[iSp]) : source === 'Spotify' ? url : '',
        youtubeUrl: iYt >= 0 ? normalizeMediaUrl(cols[iYt]) : source === 'YouTube' ? url : '',
        soundcloudUrl: iSc >= 0 ? normalizeMediaUrl(cols[iSc]) : source === 'SoundCloud' ? url : '',
        language: normalizeLanguages(iLang >= 0 && cols[iLang] ? cols[iLang] : []),
        events: parsedEvents,
        event: parsedEvents[0] || '',
        feels: parsedFeels,
        feel: parsedFeels[0] || '',
        genres: parsedGenres,
        genre: parsedGenres.join(', '),
        pace: (iPace >= 0 && cols[iPace]) || '',
        vocalType: rawVocal,
        era: normalizeEraValue((iEra >= 0 && cols[iEra]) || ''),
        releaseYear: iReleaseYear >= 0 && cols[iReleaseYear] ? Number(String(cols[iReleaseYear]).match(/\b((?:19|20)\d{2})\b/)?.[1] || '') || null : null,
        catalogStyle,
        notes: (iNotes >= 0 && cols[iNotes]) || '',
        hiddenTags:
          iTags >= 0 && cols[iTags]
            ? cols[iTags].split(/[,;|]/).map((s) => s.trim()).filter(Boolean)
            : [],
        customFilters,
        csvInstruments: parsedInstruments
      };
    })
    .filter((row) => row.title || row.url);
}
