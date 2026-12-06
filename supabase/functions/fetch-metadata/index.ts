// Supabase Edge Function: fetch-metadata (verify_jwt = true)
// Requires authenticated user, enforces strict hostname SSRF allowlist,
// supports Spotify/YouTube secret keys + oEmbed fallbacks, and returns null when metadata is unavailable.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const ALLOWED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'open.spotify.com',
  'soundcloud.com',
  'on.soundcloud.com'
]);

function formatDurationMs(ms: number): string | null {
  if (!ms || Number.isNaN(ms)) return null;
  const totalSec = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function parseIsoDuration(iso: string): string | null {
  const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return null;
  const h = Number(match[1] || 0);
  const m = Number(match[2] || 0) + h * 60;
  const s = Number(match[3] || 0);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function eraFromYear(yearStr?: string): string {
  const y = Number(String(yearStr || '').slice(0, 4));
  if (!y) return '2020s';
  if (y >= 2020) return '2020s';
  if (y >= 2010) return '2010s';
  if (y >= 2000) return '2000s';
  return 'Retro / Classic';
}

function mapGenre(raw = ''): string {
  const g = raw.toLowerCase();
  if (/bollywood|filmi|hindi|desipop|punjabi|bhangra/.test(g)) return 'Bollywood';
  if (/folk|sufi|ghazal|qawwali|classical|carnatic|hindustani/.test(g)) return 'Folk / Traditional';
  if (/edm|electronic|house|dance|electro/.test(g)) return 'Electronic / EDM';
  if (/orchestra|ambient|soundtrack|score|instrumental|neoclassical/.test(g)) return 'Orchestral / Ambient';
  if (/indie|acoustic|singer-songwriter/.test(g)) return 'Indie / Acoustic';
  if (/pop|soul|r&b/.test(g)) return 'Pop / Soul';
  return '';
}

async function getSpotifyToken(): Promise<string | null> {
  const id = Deno.env.get('SPOTIFY_CLIENT_ID');
  const secret = Deno.env.get('SPOTIFY_CLIENT_SECRET');
  if (!id || !secret) return null;

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + btoa(`${id}:${secret}`),
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials'
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.access_token || null;
}

function extractYouTubeId(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname === 'youtu.be') return u.pathname.split('/').filter(Boolean)[0] || null;
    if (u.searchParams.get('v')) return u.searchParams.get('v');
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'shorts' || parts[0] === 'embed') return parts[1] || null;
  } catch {
    return null;
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    // Explicit user authentication check inside function
    const authHeader = req.headers.get('Authorization') || '';
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    if (!jwt || !supabaseUrl || !anonKey) {
      return new Response(JSON.stringify({ error: 'Authentication required.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
    const authClient = createClient(supabaseUrl, anonKey);
    const { data: userData, error: userErr } = await authClient.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return new Response(JSON.stringify({ error: 'Invalid or expired session.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const { url } = await req.json();
    if (!url || typeof url !== 'string') {
      return new Response(JSON.stringify({ error: 'Missing url' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid URL format.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const host = parsed.hostname.toLowerCase();
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !ALLOWED_HOSTS.has(host)) {
      return new Response(
        JSON.stringify({ error: 'Unsupported domain. Only YouTube, Spotify, and SoundCloud links are allowed.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 1. SPOTIFY (track / album / playlist)
    if (host === 'open.spotify.com') {
      const token = await getSpotifyToken();
      const trackMatch = parsed.pathname.match(/\/track\/([A-Za-z0-9]+)/);
      const albumMatch = parsed.pathname.match(/\/album\/([A-Za-z0-9]+)/);
      const playlistMatch = parsed.pathname.match(/\/playlist\/([A-Za-z0-9]+)/);

      if (token) {
        const headers = { Authorization: `Bearer ${token}` };

        if (trackMatch) {
          const tRes = await fetch(`https://api.spotify.com/v1/tracks/${trackMatch[1]}`, { headers });
          if (tRes.ok) {
            const t = await tRes.json();
            let genre = '';
            if (t.artists?.[0]?.id) {
              const aRes = await fetch(`https://api.spotify.com/v1/artists/${t.artists[0].id}`, { headers });
              if (aRes.ok) {
                const a = await aRes.json();
                genre = mapGenre((a.genres || []).join(', '));
              }
            }
            return new Response(
              JSON.stringify({
                kind: 'single',
                source: 'Spotify',
                url: parsed.toString(),
                title: t.name || null,
                artist: (t.artists || []).map((a: { name: string }) => a.name).join(', ') || null,
                duration: t.duration_ms ? formatDurationMs(t.duration_ms) : null,
                thumbnailUrl: t.album?.images?.[0]?.url || null,
                era: eraFromYear(t.album?.release_date),
                genre
              }),
              { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
            );
          }
        }

        if (albumMatch) {
          const alRes = await fetch(`https://api.spotify.com/v1/albums/${albumMatch[1]}`, { headers });
          if (alRes.ok) {
            const album = await alRes.json();
            const items = (album.tracks?.items || []).map((t: any) => ({
              title: t.name || null,
              artist: (t.artists || []).map((a: any) => a.name).join(', ') || null,
              duration: t.duration_ms ? formatDurationMs(t.duration_ms) : null,
              source: 'Spotify',
              url: t.external_urls?.spotify || parsed.toString(),
              spotifyUrl: t.external_urls?.spotify || parsed.toString(),
              era: eraFromYear(album.release_date),
              event: 'Pre-Wedding',
              feel: 'Romantic'
            }));
            return new Response(
              JSON.stringify({ kind: 'batch', collectionTitle: album.name || 'Spotify Album', items }),
              { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
            );
          }
        }

        if (playlistMatch) {
          const plId = playlistMatch[1];
          const plRes = await fetch(`https://api.spotify.com/v1/playlists/${plId}`, { headers });
          let rawItems: any[] = [];
          let collectionTitle = 'Spotify Playlist';

          if (plRes.ok) {
            const pl = await plRes.json();
            collectionTitle = pl.name || collectionTitle;
            rawItems = pl.tracks?.items || pl.items?.items || pl.items || [];
          }
          if (rawItems.length === 0) {
            const itemsRes = await fetch(`https://api.spotify.com/v1/playlists/${plId}/items?limit=50`, { headers });
            if (itemsRes.ok) {
              const itemsData = await itemsRes.json();
              rawItems = itemsData.items || [];
            } else if (plRes.status === 403 || plRes.status === 404 || itemsRes.status === 403 || itemsRes.status === 404) {
              return new Response(
                JSON.stringify({
                  kind: 'batch',
                  collectionTitle: 'Spotify Playlist',
                  items: [],
                  error:
                    'Spotify restricts playlist reads under Development Mode unless owned via user OAuth (tracks & albums work directly). Use CSV Upload -> Fetch All Metadata instead.'
                }),
                { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
              );
            }
          }
          const items = rawItems
            .map((row: any) => row?.track || row?.item || row)
            .filter((t: any) => t && t.name)
            .map((t: any) => ({
              title: t.name,
              artist: (t.artists || []).map((a: any) => a.name).join(', ') || null,
              duration: t.duration_ms ? formatDurationMs(t.duration_ms) : null,
              source: 'Spotify',
              url: t.external_urls?.spotify || parsed.toString(),
              spotifyUrl: t.external_urls?.spotify || parsed.toString(),
              era: eraFromYear(t.album?.release_date),
              event: 'Pre-Wedding',
              feel: 'Romantic'
            }));
          return new Response(
            JSON.stringify({ kind: 'batch', collectionTitle, items }),
            { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }
      }

      // Spotify oEmbed fallback (returns title & thumbnail; artist/duration nullable)
      const spOembed = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(parsed.toString())}`);
      if (spOembed.ok) {
        const oe = await spOembed.json();
        return new Response(
          JSON.stringify({
            kind: 'single',
            source: 'Spotify',
            url: parsed.toString(),
            title: oe.title || null,
            artist: null,
            duration: null,
            thumbnailUrl: oe.thumbnail_url || null,
            era: '2020s',
            genre: ''
          }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    // 2. YOUTUBE (single video or playlist)
    if (host.includes('youtube.com') || host === 'youtu.be') {
      const ytKey = Deno.env.get('YOUTUBE_API_KEY');
      const listId = parsed.searchParams.get('list');
      const videoId = extractYouTubeId(parsed.toString());

      if (ytKey && listId && !videoId) {
        const plRes = await fetch(
          `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId=${encodeURIComponent(listId)}&key=${encodeURIComponent(ytKey)}`
        );
        if (plRes.ok) {
          const plData = await plRes.json();
          const ids = (plData.items || []).map((it: any) => it.snippet?.resourceId?.videoId).filter(Boolean);
          const durMap: Record<string, string | null> = {};
          if (ids.length > 0) {
            const vRes = await fetch(
              `https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${ids.join(',')}&key=${encodeURIComponent(ytKey)}`
            );
            if (vRes.ok) {
              const vData = await vRes.json();
              for (const v of vData.items || []) {
                durMap[v.id] = parseIsoDuration(v.contentDetails?.duration || '');
              }
            }
          }
          const items = (plData.items || []).map((it: any) => {
            const vid = it.snippet?.resourceId?.videoId;
            return {
              title: it.snippet?.title || null,
              artist: (it.snippet?.videoOwnerChannelTitle || it.snippet?.channelTitle || '').replace(/ - Topic$/i, '') || null,
              duration: (vid && durMap[vid]) || null,
              source: 'YouTube',
              url: vid ? `https://www.youtube.com/watch?v=${vid}` : parsed.toString(),
              youtubeUrl: vid ? `https://www.youtube.com/watch?v=${vid}` : parsed.toString(),
              era: eraFromYear(it.snippet?.publishedAt),
              event: 'Pre-Wedding',
              feel: 'Romantic'
            };
          });
          return new Response(
            JSON.stringify({ kind: 'batch', collectionTitle: 'YouTube Playlist', items }),
            { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }
      }

      if (ytKey && videoId) {
        const vRes = await fetch(
          `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(ytKey)}`
        );
        if (vRes.ok) {
          const vData = await vRes.json();
          const item = vData.items?.[0];
          if (item) {
            return new Response(
              JSON.stringify({
                kind: 'single',
                source: 'YouTube',
                url: parsed.toString(),
                title: item.snippet?.title || null,
                artist: (item.snippet?.channelTitle || '').replace(/ - Topic$/i, '') || null,
                duration: parseIsoDuration(item.contentDetails?.duration || ''),
                thumbnailUrl: item.snippet?.thumbnails?.high?.url || null,
                era: eraFromYear(item.snippet?.publishedAt),
                genre: ''
              }),
              { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
            );
          }
        }
      }

      const ytOembed = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.toString())}&format=json`);
      if (ytOembed.ok) {
        const oe = await ytOembed.json();
        return new Response(
          JSON.stringify({
            kind: 'single',
            source: 'YouTube',
            url: parsed.toString(),
            title: oe.title || null,
            artist: oe.author_name || null,
            duration: null,
            thumbnailUrl: oe.thumbnail_url || null,
            era: '2020s',
            genre: ''
          }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    // 3. SOUNDCLOUD oEmbed + track page duration parser
    if (host === 'soundcloud.com' || host === 'on.soundcloud.com') {
      const [scOembedRes, scPageRes] = await Promise.all([
        fetch(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(parsed.toString())}`).catch(() => null),
        fetch(parsed.toString(), {
          redirect: 'follow',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml'
          }
        }).catch(() => null)
      ]);

      let scTitle: string | null = null;
      let scArtist: string | null = null;
      let scThumb: string | null = null;
      let scDuration: string | null = null;

      if (scOembedRes?.ok) {
        const oe = await scOembedRes.json().catch(() => ({}));
        scTitle = oe.title || null;
        scArtist = oe.author_name || null;
        scThumb = oe.thumbnail_url || null;
      }

      if (scPageRes?.ok) {
        const html = await scPageRes.text().catch(() => '');
        if (html) {
          const metaDur =
            html.match(/<meta[^>]+itemprop=["']duration["'][^>]+content=["']([^"']+)["']/i) ||
            html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+itemprop=["']duration["']/i);
          if (metaDur?.[1]) {
            scDuration = parseIsoDuration(metaDur[1]);
          }
          if (!scDuration) {
            const fullDurMatch = html.match(/"full_duration"\s*:\s*(\d+)/);
            const durMatch = html.match(/"duration"\s*:\s*(\d+)/);
            const ms = Number(fullDurMatch?.[1] || durMatch?.[1] || 0);
            if (ms >= 5000) {
              scDuration = formatDurationMs(ms);
            }
          }
          if (!scTitle) {
            const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
            if (ogTitle?.[1]) scTitle = ogTitle[1];
          }
        }
      }

      if (scTitle || scDuration || scThumb) {
        return new Response(
          JSON.stringify({
            kind: 'single',
            source: 'SoundCloud',
            url: parsed.toString(),
            title: scTitle,
            artist: scArtist,
            duration: scDuration,
            thumbnailUrl: scThumb,
            era: '2020s',
            genre: ''
          }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    return new Response(JSON.stringify({ kind: 'single', url: parsed.toString(), title: null, artist: null, duration: null }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
