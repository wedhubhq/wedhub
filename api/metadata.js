import { guardCuratorRoute } from './_lib/curatorAuth.js';
import { cleanRawTrackTitleAndArtist } from './_lib/enrichTrack.js';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function extractYouTubeId(rawUrl = '') {
  try {
    const u = new URL(rawUrl);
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
      const match = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{6,})/);
      if (match) return match[1];
    }
  } catch {
    // Fallback below
  }
  const fallback = String(rawUrl || '').match(/(?:v=|youtu\.be\/|embed\/|shorts\/|live\/)([A-Za-z0-9_-]{6,})/);
  return fallback ? fallback[1] : null;
}

function parseTitleAndArtist(rawTitle = '', authorName = '') {
  const cleanTitle = String(rawTitle || '').trim();
  const cleanAuthor = String(authorName || '').trim();
  const cleaned = cleanRawTrackTitleAndArtist(cleanTitle, cleanAuthor);
  const resolvedTitle = String(cleaned?.title || '').trim() || cleanTitle;
  let resolvedArtist = String(cleaned?.artist || '').trim();
  if (!resolvedArtist && cleanAuthor) {
    const fallback = cleanRawTrackTitleAndArtist('', cleanAuthor);
    resolvedArtist = String(fallback?.artist || '').trim();
  }
  return {
    title: resolvedTitle,
    artist: resolvedArtist
  };
}

async function fetchJsonWithTimeout(url, timeoutMs = 3000) {
  const useAbortTimeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function';
  const controller = useAbortTimeout ? null : new AbortController();
  const timer = useAbortTimeout ? null : setTimeout(() => controller.abort(), timeoutMs);
  const signal = useAbortTimeout ? AbortSignal.timeout(timeoutMs) : controller.signal;
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'WedHubMetadata/1.0 (+https://music.wedhubhq.com)'
      }
    });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Curators only. 300 lookups per 10 minutes per person.
const RATE_LIMIT = { name: 'metadata', limit: 300, windowSeconds: 600 };

export async function GET(request) {
  const guard = await guardCuratorRoute(request, RATE_LIMIT);
  if (guard.response) return guard.response;

  try {
    const reqUrl = new URL(request.url);
    const rawTarget = (reqUrl.searchParams.get('url') || '').trim();
    if (!rawTarget) {
      return jsonResponse({ ok: false, error: 'Missing url query parameter.' }, 400);
    }

    let parsed;
    try {
      parsed = new URL(rawTarget);
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid URL.' }, 400);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return jsonResponse({ ok: false, error: 'Unsupported URL protocol.' }, 400);
    }

    const host = parsed.hostname.toLowerCase();
    const ytId = extractYouTubeId(rawTarget);

    if (ytId) {
      const canonicalYtUrl = `https://www.youtube.com/watch?v=${ytId}`;
      const ytOembed = await fetchJsonWithTimeout(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalYtUrl)}&format=json`
      );
      if (ytOembed?.title) {
        const parsedMeta = parseTitleAndArtist(ytOembed.title, ytOembed.author_name || '');
        return jsonResponse({
          ok: true,
          source: 'YouTube',
          url: canonicalYtUrl,
          title: parsedMeta.title,
          artist: parsedMeta.artist
        });
      }

      const noembed = await fetchJsonWithTimeout(
        `https://noembed.com/embed?url=${encodeURIComponent(canonicalYtUrl)}`
      );
      if (noembed?.title && !noembed.error) {
        const parsedMeta = parseTitleAndArtist(noembed.title, noembed.author_name || '');
        return jsonResponse({
          ok: true,
          source: 'YouTube',
          url: canonicalYtUrl,
          title: parsedMeta.title,
          artist: parsedMeta.artist
        });
      }

      return jsonResponse({ ok: false, source: 'YouTube', url: canonicalYtUrl, title: '', artist: '' });
    }

    if (host.includes('spotify.com')) {
      const spOembed =
        (await fetchJsonWithTimeout(`https://open.spotify.com/oembed?url=${encodeURIComponent(rawTarget)}`)) ||
        (await fetchJsonWithTimeout(`https://noembed.com/embed?url=${encodeURIComponent(rawTarget)}`));
      if (spOembed?.title && !spOembed.error) {
        const parsedMeta = parseTitleAndArtist(spOembed.title, spOembed.author_name || '');
        return jsonResponse({
          ok: true,
          source: 'Spotify',
          url: rawTarget,
          title: parsedMeta.title,
          artist: parsedMeta.artist
        });
      }
      return jsonResponse({ ok: false, source: 'Spotify', url: rawTarget, title: '', artist: '' });
    }

    if (host.includes('soundcloud.com')) {
      const scOembed =
        (await fetchJsonWithTimeout(
          `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(rawTarget)}`
        )) || (await fetchJsonWithTimeout(`https://noembed.com/embed?url=${encodeURIComponent(rawTarget)}`));
      if (scOembed?.title && !scOembed.error) {
        const parsedMeta = parseTitleAndArtist(scOembed.title, scOembed.author_name || '');
        return jsonResponse({
          ok: true,
          source: 'SoundCloud',
          url: rawTarget,
          title: parsedMeta.title,
          artist: parsedMeta.artist
        });
      }
      return jsonResponse({ ok: false, source: 'SoundCloud', url: rawTarget, title: '', artist: '' });
    }

    return jsonResponse({ ok: false, error: 'Unsupported media host.' }, 400);
  } catch {
    return jsonResponse({ ok: false, error: 'Metadata lookup failed.' }, 500);
  }
}
