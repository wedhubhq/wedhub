// End-to-end mocked tests for catalog-first /api/cron/daily-discovery, Single Track timings/grounding,
// and #discovery-run-banner summary formatting. All external HTTP calls are mocked in-memory.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://fake.supabase.test';
process.env.SUPABASE_PUBLISHABLE_KEY = 'fake-publishable';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service';
process.env.GEMINI_API_KEY_PAID = 'fake-paid-gemini';
process.env.GEMINI_API_KEY = 'fake-free-gemini';
process.env.SPOTIFY_CLIENT_ID = 'fake-sp-id';
process.env.SPOTIFY_CLIENT_SECRET = 'fake-sp-secret';
process.env.CRON_SECRET = 'test-cron-secret-12345';

const { GET: discoveryGet, POST: discoveryPost } = await import('../../api/cron/daily-discovery.js');
const { enrichTrackMetadata, clearEnrichmentCachesForTesting } = await import('../../api/_lib/enrichTrack.js');
const { formatDiscoveryRunSummary } = await import('../../src/utils/discoveryPlayer.js');

const realFetch = globalThis.fetch;

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders }
  });
}

function makeReq(method, url, { token, body } = {}) {
  const headers = new Headers();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
}

let scenario;

beforeEach(() => {
  clearEnrichmentCachesForTesting();
  scenario = {
    mode: 'happy', // happy | spotify_429 | zero_funnel | db_fail
    insertedPayloads: [],
    geminiCalls: 0,
    geminiRequests: []
  };

  const todayIso = new Date().toISOString().slice(0, 10);
  const oldIso = '2021-04-10';

  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);

    // Supabase Auth + Role + Catalog + Queue
    if (u.endsWith('/auth/v1/user')) {
      const tok = (opts.headers?.Authorization || opts.headers?.get?.('Authorization') || '').replace('Bearer ', '');
      if (tok === 'curator-token') return json({ id: 'u-curator', email: 'c@wedhub.test' });
      return json({ msg: 'Invalid JWT' }, 401);
    }
    if (u.includes('/rest/v1/profiles')) return json([{ role: 'wedhub_admin' }]);
    if (u.includes('/rest/v1/platform_admins')) return json([]);
    if (u.includes('/rest/v1/filter_sections')) return json([]);
    if (u.includes('/rest/v1/app_config')) return json([]);
    if (u.includes('/rest/v1/tracks')) {
      return json([
        {
          title: 'Existing Dup Song',
          artist: 'Dup Artist',
          spotify_url: 'https://open.spotify.com/track/dup123456789012345',
          youtube_url: 'https://www.youtube.com/watch?v=dupVid12345',
          language: ['Hindi'],
          genre: ['Indie'],
          content_type: 'music'
        }
      ]);
    }
    if (u.includes('/rest/v1/discovery_queue')) {
      if ((opts.method || 'GET').toUpperCase() === 'POST') {
        if (scenario.mode === 'db_fail') {
          return json({ message: 'Mock discovery_queue insert failure' }, 500);
        }
        const parsed = JSON.parse(opts.body || '{}');
        scenario.insertedPayloads.push(parsed);
        return json([{ id: `dq-${scenario.insertedPayloads.length}`, ...parsed }], 201);
      }
      return json([]);
    }

    // Apple Music India RSS + batched iTunes lookup
    if (u.includes('rss.marketingtools.apple.com/api/v2/in/music/most-played')) {
      if (scenario.mode === 'zero_funnel') {
        return json({
          feed: {
            results: [
              { id: '1001', name: 'Existing Dup Song', artistName: 'Dup Artist', releaseDate: todayIso, genres: [{ name: 'Hindi' }] },
              { id: '1002', name: 'Old Classic', artistName: 'Vintage Singer', releaseDate: todayIso, genres: [{ name: 'Marathi' }] },
              { id: '1003', name: 'Short Clip Song', artistName: 'Clip Artist', releaseDate: todayIso, genres: [{ name: 'Pop' }] }
            ]
          }
        });
      }
      return json({
        feed: {
          results: [
            { id: '2001', name: 'Golden Joy Track', artistName: 'Asha', releaseDate: todayIso, genres: [{ name: 'Hindi' }], url: 'https://music.apple.com/in/album/2001' },
            { id: '2002', name: 'Caution Mixed Song', artistName: 'Kabir', releaseDate: todayIso, genres: [{ name: 'Indie' }], url: 'https://music.apple.com/in/album/2002' },
            { id: '2003', name: 'Sad Heartbreak Tune', artistName: 'Blue Artist', releaseDate: todayIso, genres: [{ name: 'Pop' }], url: 'https://music.apple.com/in/album/2003' }
          ]
        }
      });
    }

    if (u.includes('itunes.apple.com/lookup')) {
      const ids = new URL(u).searchParams.get('id') || '';
      const rows = [];
      if (ids.includes('2001')) {
        rows.push({
          trackId: 2001,
          trackName: 'Golden Joy Track',
          artistName: 'Asha & Rohan',
          trackTimeMillis: 205000,
          releaseDate: `${todayIso}T00:00:00Z`,
          collectionName: 'Golden Joy Single',
          primaryGenreName: 'Hindi',
          previewUrl: 'https://audio-ssl.itunes.apple.com/golden-joy.m4a',
          trackViewUrl: 'https://music.apple.com/in/album/2001'
        });
      }
      if (ids.includes('2002')) {
        rows.push({
          trackId: 2002,
          trackName: 'Caution Mixed Song',
          artistName: 'Kabir',
          trackTimeMillis: 198000,
          releaseDate: `${todayIso}T00:00:00Z`,
          collectionName: 'Caution Single',
          primaryGenreName: 'Indie',
          previewUrl: 'https://audio-ssl.itunes.apple.com/caution-mixed.m4a',
          trackViewUrl: 'https://music.apple.com/in/album/2002'
        });
      }
      if (ids.includes('2003')) {
        rows.push({
          trackId: 2003,
          trackName: 'Sad Heartbreak Tune',
          artistName: 'Blue Artist',
          trackTimeMillis: 215000,
          releaseDate: `${todayIso}T00:00:00Z`,
          collectionName: 'Heartbreak Single',
          primaryGenreName: 'Pop',
          previewUrl: '',
          trackViewUrl: 'https://music.apple.com/in/album/2003'
        });
      }
      if (ids.includes('1003')) {
        rows.push({
          trackId: 1003,
          trackName: 'Short Clip Song',
          artistName: 'Clip Artist',
          trackTimeMillis: 45000,
          releaseDate: `${todayIso}T00:00:00Z`,
          collectionName: 'Clip',
          primaryGenreName: 'Pop',
          previewUrl: '',
          trackViewUrl: 'https://music.apple.com/in/album/1003'
        });
      }
      return json({ results: rows });
    }

    if (u.includes('itunes.apple.com/search')) {
      const term = new URL(u).searchParams.get('term') || '';
      if (/rijhaaun/i.test(term)) {
        return json({
          results: [
            {
              trackName: 'rijhaaun',
              artistName: 'ANJANA, Nakul Chugh & Anchit Magee',
              collectionName: 'rijhaaun - Single',
              trackTimeMillis: 194000,
              releaseDate: '2025-11-10T00:00:00Z',
              primaryGenreName: 'Indie',
              previewUrl: 'https://audio-ssl.itunes.apple.com/rijhaaun.m4a',
              trackViewUrl: 'https://music.apple.com/in/album/rijhaaun'
            }
          ]
        });
      }
      if (/Golden Joy Track/i.test(term)) {
        return json({
          results: [
            {
              trackName: 'Golden Joy Track',
              artistName: 'Asha & Rohan',
              collectionName: 'Golden Joy Single',
              trackTimeMillis: 205000,
              releaseDate: `${todayIso}T00:00:00Z`,
              primaryGenreName: 'Hindi',
              previewUrl: 'https://audio-ssl.itunes.apple.com/golden-joy.m4a',
              trackViewUrl: 'https://music.apple.com/in/album/2001'
            }
          ]
        });
      }
      return json({ results: [] });
    }

    // YouTube channel RSS (404 fail-open test)
    if (u.includes('youtube.com/feeds/videos.xml')) {
      return new Response('Not Found', { status: 404 });
    }

    // Spotify Token & API
    if (u.includes('accounts.spotify.com/api/token')) {
      if (scenario.mode === 'spotify_429') {
        return json({ error: 'rate_limit' }, 429, { 'Retry-After': '12' });
      }
      return json({ access_token: 'sp-token', expires_in: 3600 });
    }

    if (u.includes('api.spotify.com/v1/')) {
      if (scenario.mode === 'spotify_429') {
        return json({ error: { status: 429, message: 'Too Many Requests' } }, 429, { 'Retry-After': '12' });
      }
      if (u.includes('/search')) {
        const parsedUrl = new URL(u);
        const type = parsedUrl.searchParams.get('type') || '';
        const q = parsedUrl.searchParams.get('q') || '';
        if (type === 'album') {
          if (scenario.mode === 'zero_funnel') {
            return json({ albums: { items: [] } });
          }
          return json({
            albums: {
              items: [
                {
                  id: 'albNewSun1',
                  name: 'Sunlit Vows - Single',
                  album_type: 'single',
                  release_date: todayIso,
                  release_date_precision: 'day',
                  artists: [{ name: 'Anuv Jain' }]
                }
              ]
            }
          });
        }
        if (type === 'artist') {
          if (q.includes('Dup Artist')) {
            return json({ artists: { items: [{ id: 'artDup1', name: 'Dup Artist' }] } });
          }
          return json({ artists: { items: [{ id: 'artSeed1', name: 'Anuv Jain' }] } });
        }
        if (/rijhaaun/i.test(q)) {
          return json({
            tracks: {
              items: [
                {
                  id: '5Rijhaaun123456789012',
                  name: 'rijhaaun',
                  artists: [{ name: 'ANJANA' }, { name: 'Nakul Chugh' }, { name: 'Anchit Magee' }],
                  album: { name: 'rijhaaun - Single', release_date: '2025-11-10', release_date_precision: 'day' },
                  duration_ms: 194000,
                  preview_url: '',
                  external_urls: { spotify: 'https://open.spotify.com/track/5Rijhaaun123456789012' }
                }
              ]
            }
          });
        }
        if (/Golden Joy Track/i.test(q)) {
          return json({
            tracks: {
              items: [
                {
                  id: '5GoldenJoy123456789012',
                  name: 'Golden Joy Track',
                  artists: [{ name: 'Asha' }, { name: 'Rohan' }],
                  album: { name: 'Golden Joy Single', release_date: todayIso, release_date_precision: 'day' },
                  duration_ms: 205000,
                  preview_url: '',
                  external_urls: { spotify: 'https://open.spotify.com/track/5GoldenJoy123456789012' }
                }
              ]
            }
          });
        }
        if (/Caution Mixed Song/i.test(q)) {
          return json({
            tracks: {
              items: [
                {
                  id: '5Caution1234567890123',
                  name: 'Caution Mixed Song',
                  artists: [{ name: 'Kabir' }],
                  album: { name: 'Caution Single', release_date: todayIso, release_date_precision: 'day' },
                  duration_ms: 198000,
                  preview_url: '',
                  external_urls: { spotify: 'https://open.spotify.com/track/5Caution1234567890123' }
                }
              ]
            }
          });
        }
        if (/Old Classic/i.test(q)) {
          return json({
            tracks: {
              items: [
                {
                  id: '5OldClassic12345678901',
                  name: 'Old Classic',
                  artists: [{ name: 'Vintage Singer' }],
                  album: { name: 'Old Film', release_date: oldIso, release_date_precision: 'day' },
                  duration_ms: 210000,
                  preview_url: '',
                  external_urls: { spotify: 'https://open.spotify.com/track/5OldClassic12345678901' }
                }
              ]
            }
          });
        }
        return json({ tracks: { items: [] } });
      }
      if (u.includes('/artists/') && u.includes('/albums')) {
        if (scenario.mode === 'zero_funnel') {
          return json({
            items: [
              {
                id: 'albOldZero1',
                name: 'Old Classic',
                album_type: 'album',
                release_date: oldIso,
                release_date_precision: 'day',
                artists: [{ name: 'Vintage Singer' }]
              }
            ]
          });
        }
        return json({
          items: [
            {
              id: 'albTracked1',
              name: 'Sunlit Vows - Single',
              album_type: 'single',
              release_date: todayIso,
              release_date_precision: 'day',
              artists: [{ name: 'Anuv Jain' }]
            }
          ]
        });
      }
      if (u.includes('/albums/albNewSun1/tracks') || u.includes('/albums/albTracked1/tracks')) {
        return json({
          items: [
            {
              id: '5SunlitVows12345678901',
              name: 'Sunlit Vows',
              artists: [{ name: 'Anuv Jain' }],
              duration_ms: 210000,
              preview_url: '',
              external_urls: { spotify: 'https://open.spotify.com/track/5SunlitVows12345678901' }
            }
          ]
        });
      }
      if (u.includes('/albums/albOldZero1/tracks')) {
        return json({
          items: [
            {
              id: '5OldClassic12345678901',
              name: 'Old Classic',
              artists: [{ name: 'Vintage Singer' }],
              duration_ms: 210000,
              preview_url: '',
              external_urls: { spotify: 'https://open.spotify.com/track/5OldClassic12345678901' }
            }
          ]
        });
      }
    }

    // YouTube Search + oEmbed + Player
    if (u.includes('youtube.com/youtubei/v1/search')) {
      const parsed = JSON.parse(opts.body || '{}');
      const q = String(parsed.query || '');
      let vid = 'HappyVid111';
      if (/Caution Mixed Song/i.test(q)) vid = 'CautionVid2';
      else if (/Sunlit Vows/i.test(q)) vid = 'SunlitVid33';
      else if (/Short Clip Song/i.test(q)) vid = 'ShortVid999';
      else if (/Sad Heartbreak Tune/i.test(q)) vid = 'SadVid88888';
      return new Response(JSON.stringify({ videoId: vid }), { status: 200 });
    }
    if (u.includes('youtube.com/oembed')) {
      const target = new URL(u).searchParams.get('url') || '';
      if (target.includes('EoRu-TsPNVM')) {
        return json({
          title: 'rijhaaun (Official Music Video) - ANJANA, Nakul Chugh, Anchit Magee | harswar studios',
          author_name: 'harswar studios'
        });
      }
      if (target.includes('ShortVid999')) {
        return json({ title: 'Short Clip Song #shorts', author_name: 'Clip Artist' });
      }
      if (target.includes('CautionVid2')) {
        return json({ title: 'Caution Mixed Song (Official Video)', author_name: 'Kabir' });
      }
      if (target.includes('SunlitVid33')) {
        return json({ title: 'Sunlit Vows (Official Audio)', author_name: 'Anuv Jain' });
      }
      if (target.includes('SadVid88888')) {
        return json({ title: 'Sad Heartbreak Tune (Official Video)', author_name: 'Blue Artist' });
      }
      return json({ title: 'Golden Joy Track (Official Video)', author_name: 'Asha' });
    }
    if (u.includes('youtube.com/youtubei/v1/player')) {
      const parsed = JSON.parse(opts.body || '{}');
      if (parsed.videoId === 'EoRu-TsPNVM') {
        return json({
          videoDetails: {
            title: 'rijhaaun (Official Music Video) - ANJANA, Nakul Chugh, Anchit Magee | harswar studios',
            author: 'harswar studios',
            lengthSeconds: '194',
            shortDescription: 'Audio Credits:\nSingers - ANJANA, Nakul Chugh, Anchit Magee\nMusic - Anchit Magee'
          }
        });
      }
      if (parsed.videoId === 'ShortVid999') {
        return json({ videoDetails: { title: 'Short Clip Song #shorts', author: 'Clip Artist', lengthSeconds: '45' } });
      }
      if (parsed.videoId === 'CautionVid2') {
        return json({
          videoDetails: {
            title: 'Caution Mixed Song (Official Video)',
            author: 'Kabir',
            lengthSeconds: '198',
            shortDescription: 'A romantic song for quiet evening moments.'
          }
        });
      }
      if (parsed.videoId === 'SunlitVid33') {
        return json({
          videoDetails: {
            title: 'Sunlit Vows (Official Audio)',
            author: 'Anuv Jain',
            lengthSeconds: '210',
            shortDescription: 'Joyful acoustic wedding celebration track.'
          }
        });
      }
      return json({
        videoDetails: {
          title: 'Golden Joy Track (Official Video)',
          author: 'Asha',
          lengthSeconds: '205',
          shortDescription: 'A joyful romantic track celebrating togetherness.'
        }
      });
    }

    // MusicBrainz / LRCLIB / Deezer / Wiki
    if (u.includes('musicbrainz.org/')) return json({ recordings: [] });
    if (u.includes('lrclib.net/')) {
      const tr = new URL(u).searchParams.get('track_name') || '';
      if (/rijhaaun/i.test(tr)) {
        return json([
          {
            trackName: 'rijhaaun',
            artistName: 'ANJANA, Nakul Chugh, Anchit Magee',
            duration: 194,
            plainLyrics: 'Main kaise tujhko rijhaaun, tu maan jaana mere yaar\nTere bina adhoora lage har din mera'
          }
        ]);
      }
      return json([], 200);
    }
    if (u.includes('api.deezer.com/')) return json({ data: [] });
    if (u.includes('wikipedia.org/')) return json({ query: { search: [] } });

    // Gemini batch discovery classifier + Single Track Gemini
    if (u.includes('generativelanguage.googleapis.com')) {
      scenario.geminiCalls += 1;
      const parsedBody = JSON.parse(opts.body || '{}');
      scenario.geminiRequests.push(parsedBody);
      const bodyStr = String(opts.body || '');

      // Batched Daily Discovery schema call
      const promptText = String(parsedBody?.contents?.[0]?.parts?.[0]?.text || '');
      if (promptText.includes('Tracks JSON:\n')) {
        let batchItems = [];
        try {
          const rawJsonArr = promptText.split('Tracks JSON:\n')[1].trim();
          batchItems = JSON.parse(rawJsonArr);
        } catch {
          batchItems = [];
        }
        const tracks = batchItems.map((it) => {
          const t = String(it.title || '');
          if (/Caution Mixed/i.test(t)) {
            return {
              idx: it.idx,
              moodVerdict: 'caution_mixed_tone',
              moodWarningReason: 'Contains pleading mixed-tone themes',
              discoveryReason: 'Sweet indie melody with pleading lyrics',
              vocalType: 'With Lyrics',
              vocals: 'Male',
              language: ['Hindi'],
              pace: 'Slow',
              instruments: ['Acoustic Guitar'],
              genres: ['Indie'],
              feels: ['Romantic'],
              events: ['Pre-Wedding'],
              catalogStyle: 'south_asian',
              hiddenKeywords: ['caution mixed']
            };
          }
          if (/Sad Heartbreak/i.test(t)) {
            return {
              idx: it.idx,
              moodVerdict: 'reject_sad_breakup',
              moodWarningReason: 'Explicit heartbreak breakup theme',
              discoveryReason: 'Sad track',
              vocalType: 'With Lyrics',
              vocals: 'Male',
              language: ['Hindi'],
              pace: 'Slow',
              instruments: ['Piano'],
              genres: ['Pop'],
              feels: ['Emotional'],
              events: ['Pre-Wedding'],
              catalogStyle: 'south_asian',
              hiddenKeywords: ['sad breakup']
            };
          }
          return {
            idx: it.idx,
            moodVerdict: 'happy_wedding_safe',
            moodWarningReason: '',
            discoveryReason: 'Warm celebratory wedding-safe track',
            vocalType: 'With Lyrics',
            vocals: /Asha/.test(it.artist || '') ? 'Duet' : 'Male',
            language: ['Hindi'],
            pace: 'Mid',
            instruments: ['Acoustic Guitar'],
            genres: ['Indie'],
            feels: ['Romantic', 'Happy / Joyful'],
            events: ['Wedding'],
            catalogStyle: 'south_asian',
            hiddenKeywords: ['warm celebration', 'wedding highlight']
          };
        });
        return json({
          usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 90 },
          candidates: [{ content: { parts: [{ text: JSON.stringify({ tracks }) }] } }]
        });
      }

      // Single Track Gemini (rijhaaun)
      return json({
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 65 },
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    cleanTitle: 'rijhaaun',
                    cleanArtists: ['ANJANA', 'Nakul Chugh', 'Anchit Magee'],
                    moodVerdict: 'caution_mixed_tone',
                    moodWarningReason: 'Pleading reconciliation lyrics',
                    sadWarning: false,
                    sadReason: 'Pleading reconciliation lyrics',
                    vocalType: 'With Lyrics',
                    vocals: 'Duet',
                    language: ['Hindi'],
                    era: 'Modern',
                    pace: 'Slow',
                    instruments: ['Acoustic Guitar'],
                    genres: ['Indie'],
                    feels: ['Romantic', 'Emotional'],
                    events: ['Pre-Wedding'],
                    catalogStyle: 'south_asian',
                    hiddenKeywords: ['pleading romance', 'acoustic duet']
                  })
                }
              ]
            }
          }
        ]
      });
    }

    return json({ error: `Unmocked URL ${u}` }, 500);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test('daily-discovery: rejects unauthorized requests with 401 and accepts CRON_SECRET Bearer', async () => {
  const unauthRes = await discoveryGet(makeReq('GET', 'https://wedhub.test/api/cron/daily-discovery'));
  assert.equal(unauthRes.status, 401);

  const cronRes = await discoveryGet(
    makeReq('GET', 'https://wedhub.test/api/cron/daily-discovery', { token: 'test-cron-secret-12345' })
  );
  assert.equal(cronRes.status, 200);
  const data = await cronRes.json();
  assert.equal(data.ok, true);
  assert.equal(data.queued >= 1, true);
});

test('daily-discovery: catalog-first pipeline batches 1 Gemini call, filters mood, preserves YT primary_url, and reports sources + timings', async () => {
  const res = await discoveryPost(
    makeReq('POST', 'https://wedhub.test/api/cron/daily-discovery', {
      token: 'curator-token',
      body: { force: true }
    })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(scenario.geminiCalls, 1, 'Gemini must run once in a single batch over pre-verified survivors');
  assert.equal(data.queued, 2, 'Golden Joy Track + Sunlit Vows should queue; Caution & Sad should be dropped');
  assert.equal(data.moodRejected >= 2, true);
  assert.equal(data.sources.appleRss >= 1, true);
  assert.equal(data.sources.spotifyTagNew >= 1, true);
  assert.equal(data.sources.youtubeRss, 0, '404 YT RSS fails open cleanly');

  for (const k of ['ytMs', 'spotifyMs', 'itunesMs', 'mbMs', 'wikiMs', 'lyricsMs', 'geminiMs', 'totalMs']) {
    assert.equal(typeof data.timings[k], 'number');
  }

  for (const saved of scenario.insertedPayloads) {
    assert.equal(saved.platform, 'YouTube');
    assert.match(saved.primary_url, /^https:\/\/www\.youtube\.com\/watch\?v=/);
    assert.equal(saved.youtube_url, saved.primary_url);
  }

  const banner = formatDiscoveryRunSummary(data);
  assert.equal(banner.tone, 'success');
  assert.match(banner.headline, /Queued 2 fresh tracks/);
  assert.match(banner.detail, /Sources: Apple RSS/);
});

test('daily-discovery: Spotify 429 throttled keeps Apple RSS iTunes-verified fresh tracks and surfaces spotify429 in banner', async () => {
  scenario.mode = 'spotify_429';
  const res = await discoveryPost(
    makeReq('POST', 'https://wedhub.test/api/cron/daily-discovery', {
      token: 'curator-token',
      body: { force: true }
    })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.spotify429 > 0, true, 'spotify429 must be separated from spotifyMiss');
  assert.equal(data.queued, 1, 'Apple RSS + iTunes-verified Golden Joy Track must survive Spotify 429');
  assert.equal(data.items[0].spotify_url, null);
  assert.equal(data.items[0].spotifyMatched, false);
  assert.equal(data.items[0].platform, 'YouTube');
  assert.match(data.items[0].primary_url, /^https:\/\/www\.youtube\.com\/watch\?v=/);

  const banner = formatDiscoveryRunSummary(data);
  assert.equal(banner.tone, 'success');
  assert.match(banner.detail, /Spotify 429 rate-limited/);
});

test('daily-discovery: 0-track run returns explicit funnel breakdown and DB error / timeout banner states stay visible', async () => {
  scenario.mode = 'zero_funnel';
  const res = await discoveryPost(
    makeReq('POST', 'https://wedhub.test/api/cron/daily-discovery', {
      token: 'curator-token',
      body: { force: true }
    })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.queued, 0);
  assert.equal(data.dup >= 1, true);
  assert.equal(data.tooOld >= 1, true);
  assert.equal(data.clipShort >= 1, true);

  const banner = formatDiscoveryRunSummary(data);
  assert.equal(banner.tone, 'empty');
  assert.match(banner.headline, /0 new tracks queued/);
  assert.match(banner.detail, /too old/);

  scenario.mode = 'db_fail';
  const failRes = await discoveryPost(
    makeReq('POST', 'https://wedhub.test/api/cron/daily-discovery', {
      token: 'curator-token',
      body: { force: true }
    })
  );
  assert.equal(failRes.status, 500);
  const failData = await failRes.json();
  assert.equal(failData.ok, false);
  const errBanner = formatDiscoveryRunSummary(failData);
  assert.equal(errBanner.tone, 'error');
  assert.match(errBanner.detail, /Daily Discovery insert failed/);

  const timeoutBanner = formatDiscoveryRunSummary({
    ok: false,
    timedOut: true,
    error: 'Discovery request timed out after 240s',
    proposed: 20,
    queued: 0,
    spotify429: 2,
    spotifyMiss: 5,
    tooOld: 7
  });
  assert.equal(timeoutBanner.tone, 'timeout');
  assert.match(timeoutBanner.headline, /time budget/);
  assert.match(timeoutBanner.detail, /2 Spotify 429 rate-limited, 5 missed Spotify, 7 too old/);
});

test('enrichTrackMetadata: rijhaaun paid single track parses cleanly, skips search grounding when lyrics+Spotify exist, and exposes timings', async () => {
  const res = await enrichTrackMetadata(
    { url: 'https://www.youtube.com/watch?v=EoRu-TsPNVM' },
    { tier: 'paid', deepReleaseDateCheck: false, bypassCache: true }
  );
  assert.equal(res.ok, true);
  assert.equal(res.track.title, 'rijhaaun');
  assert.equal(res.track.artist, 'ANJANA | Nakul Chugh | Anchit Magee');
  assert.equal(res.moodVerdict, 'caution_mixed_tone');
  assert.equal(res.cautionWarning, true);
  assert.equal(res.spotifyStatus, 'ok');
  assert.equal(res.groundingUsed, false, 'Should skip google_search grounding when rich Spotify + LRCLIB context exist');
  for (const k of ['ytMs', 'spotifyMs', 'itunesMs', 'mbMs', 'wikiMs', 'lyricsMs', 'geminiMs', 'totalMs']) {
    assert.equal(typeof res.timings[k], 'number');
  }
  const gemBody = scenario.geminiRequests[0];
  assert.equal(Boolean(gemBody?.tools?.some?.((t) => 'google_search' in t)), false);
});
