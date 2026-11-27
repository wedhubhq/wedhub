// Supabase Edge Function: fetch-metadata
// Deploy in Supabase Dashboard -> Edge Functions -> fetch-metadata
// Set Secrets: SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, YOUTUBE_API_KEY

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function parseIsoDuration(iso: string): string {
  const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return '';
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
    if (u.hostname.includes('youtu.be')) return u.pathname.split('/').filter(Boolean)[0] || null;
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
    const { url } = await req.json();
    if (!url || typeof url !== 'string') {
      return new Response(JSON.stringify({ error: 'Missing url' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const parsed = new URL(url.trim());
    const host = parsed.hostname.toLowerCase();

    // 1. SPOTIFY (track / album / playlist)
    if (host.includes('spotify.com')) {
      const token = await getSpotifyToken();
      if (!token) {
        return new Response(JSON.stringify({ error: 'Spotify API keys not configured yet in Supabase Secrets.' }), {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const headers = { Authorization: `Bearer ${token}` };
      const trackMatch = parsed.pathname.match(/\/track\/([A-Za-z0-9]+)/);
      const albumMatch = parsed.pathname.match(/\/album\/([A-Za-z0-9]+)/);
      const playlistMatch = parsed.pathname.match(/\/playlist\/([A-Za-z0-9]+)/);

      if (trackMatch) {
        const tRes = await fetch(`https://api.spotify.com/v1/tracks/${trackMatch[1]}`, { headers });
        if (!tRes.ok) throw new Error('Spotify track lookup failed');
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
            url,
            title: t.name || '',
            artist: (t.artists || []).map((a: { name: string }) => a.name).join(', '),
            duration: t.duration_ms ? formatDurationMs(t.duration_ms) : '',
            era: eraFromYear(t.album?.release_date),
            genre
          }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      if (albumMatch) {
        const alRes = await fetch(`https://api.spotify.com/v1/albums/${albumMatch[1]}`, { headers });
        if (!alRes.ok) throw new Error('Spotify album lookup failed');
        const album = await alRes.json();
        const items = (album.tracks?.items || []).map((t: any) => ({
          title: t.name,
          artist: (t.artists || []).map((a: any) => a.name).join(', '),
          duration: t.duration_ms ? formatDurationMs(t.duration_ms) : '3:30',
          source: 'Spotify',
          url: t.external_urls?.spotify || url,
          spotifyUrl: t.external_urls?.spotify || url,
          era: eraFromYear(album.release_date),
          event: 'Pre-Wedding',
          feel: 'Romantic'
        }));
        return new Response(
          JSON.stringify({ kind: 'batch', collectionTitle: album.name || 'Spotify Album', items }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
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
                  "Spotify's API restricts playlists under Development Mode unless accessed via user OAuth (albums & tracks work directly). Export the playlist via Exportify (.csv) and use CSV Upload -> Fetch All Metadata."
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
            artist: (t.artists || []).map((a: any) => a.name).join(', '),
            duration: t.duration_ms ? formatDurationMs(t.duration_ms) : '3:30',
            source: 'Spotify',
            url: t.external_urls?.spotify || url,
            spotifyUrl: t.external_urls?.spotify || url,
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

    // 2. YOUTUBE (single video or playlist via YouTube Data API v3)
    if (host.includes('youtube.com') || host.includes('youtu.be')) {
      const ytKey = Deno.env.get('YOUTUBE_API_KEY');
      const listId = parsed.searchParams.get('list');
      const videoId = extractYouTubeId(url);

      if (ytKey && listId && !videoId) {
        const plRes = await fetch(
          `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId=${encodeURIComponent(listId)}&key=${encodeURIComponent(ytKey)}`
        );
        if (plRes.ok) {
          const plData = await plRes.json();
          const ids = (plData.items || []).map((it: any) => it.snippet?.resourceId?.videoId).filter(Boolean);
          const durMap: Record<string, string> = {};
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
              title: it.snippet?.title || '',
              artist: (it.snippet?.videoOwnerChannelTitle || it.snippet?.channelTitle || '').replace(/ - Topic$/i, ''),
              duration: (vid && durMap[vid]) || '3:30',
              source: 'YouTube',
              url: vid ? `https://www.youtube.com/watch?v=${vid}` : url,
              youtubeUrl: vid ? `https://www.youtube.com/watch?v=${vid}` : url,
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
                url,
                title: item.snippet?.title || '',
                artist: (item.snippet?.channelTitle || '').replace(/ - Topic$/i, ''),
                duration: parseIsoDuration(item.contentDetails?.duration || ''),
                era: eraFromYear(item.snippet?.publishedAt),
                genre: ''
              }),
              { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
            );
          }
        }
      }
    }

    return new Response(JSON.stringify({ error: 'Fallback to client oEmbed' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
