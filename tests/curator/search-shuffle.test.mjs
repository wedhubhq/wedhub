import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildShuffleSignature,
  createRepeatVisitSeedManager,
  getLanguageMatchScore,
  getTrackSearchRelevanceTier,
  matchesTrackSearch,
  parseSearchQuery,
  seededRank,
  sortTracksWithTieredShuffle
} from '../../src/utils/searchMatcher.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    }
  };
}

function makeTrack(overrides = {}) {
  return {
    id: overrides.id || 't-1',
    title: overrides.title || 'Untitled Track',
    artist: overrides.artist || 'Unknown Artist',
    contentType: overrides.contentType || 'music',
    catalogStyle: overrides.catalogStyle || 'south_asian',
    languages: overrides.languages || ['Hindi'],
    events: overrides.events || [],
    feels: overrides.feels || [],
    genre: overrides.genre || '',
    hiddenTags: overrides.hiddenTags || []
  };
}

test('buildShuffleSignature normalizes filter keys and array ordering', () => {
  const sigA = buildShuffleSignature('explore', {
    contentType: 'music',
    focus: 'south_asian',
    filters: { language: ['Hindi', 'English'], pace: 'Slow', likedOnly: false },
    query: '  Haldi   Song '
  });
  const sigB = buildShuffleSignature('explore', {
    contentType: 'music',
    focus: 'south_asian',
    filters: { pace: 'slow', language: ['english', 'hindi'] },
    query: 'haldi song'
  });
  assert.equal(sigA, sigB);
});

test('repeat-visit seed manager stays stable mid-browse and rotates on repeat visit / new session / reseed', () => {
  const storage = createMemoryStorage();
  let counter = 0;
  const seedFactory = () => `seed-${++counter}`;

  const session1 = createRepeatVisitSeedManager({
    storage,
    storageKey: 'test_seeds',
    seedFactory
  });

  const sigA = buildShuffleSignature('explore', { contentType: 'music', focus: 'south_asian', filters: { event: 'Haldi' } });
  const sigB = buildShuffleSignature('explore', { contentType: 'music', focus: 'south_asian', filters: { event: 'Sangeet' } });

  // Same active signature (pagination / play / like / Back to untouched Explore) keeps exact same seed.
  const seedA1 = session1.getSeedForSignature(sigA);
  assert.equal(session1.getSeedForSignature(sigA), seedA1);
  assert.equal(session1.getSeedForSignature(sigA), seedA1);

  // Verify pagination stability: zero duplicates or shifts across slices.
  const catalog = Array.from({ length: 40 }, (_, i) => makeTrack({ id: `track-${i + 1}`, title: `Track ${i + 1}` }));
  const page1 = sortTracksWithTieredShuffle(catalog, { seed: seedA1 }).slice(0, 20);
  const page2 = sortTracksWithTieredShuffle(catalog, { seed: session1.getSeedForSignature(sigA) }).slice(20, 40);
  const combinedIds = new Set([...page1, ...page2].map((t) => t.id));
  assert.equal(combinedIds.size, 40);

  // Switching away to B and revisiting A in the same session rotates A's seed.
  const seedB1 = session1.getSeedForSignature(sigB);
  assert.notEqual(seedB1, seedA1);
  const seedA2 = session1.getSeedForSignature(sigA);
  assert.notEqual(seedA2, seedA1);

  // Explicit reseedActive always produces a new seed distinct from current/previous.
  const seedA3 = session1.reseedActive(sigA);
  assert.notEqual(seedA3, seedA2);
  assert.equal(session1.getActiveSeed(), seedA3);

  // New browser session backed by same storage rotates away from last persisted seed for sigA.
  const session2 = createRepeatVisitSeedManager({
    storage,
    storageKey: 'test_seeds',
    seedFactory
  });
  const seedA4 = session2.getSeedForSignature(sigA);
  assert.notEqual(seedA4, seedA3);
});

test('repeat-visit seed manager tolerates colliding seedFactory values and keeps rotating', () => {
  const storage = createMemoryStorage();
  let calls = 0;
  const manager = createRepeatVisitSeedManager({
    storage,
    storageKey: 'collide_test',
    seedFactory: () => {
      calls += 1;
      return 'constant-seed';
    }
  });
  const s1 = manager.getSeedForSignature('sig-1');
  const s2 = manager.reseedActive('sig-1');
  assert.notEqual(s1, s2);
  assert.ok(calls > 1);
});

test('search relevance tiers rank exact title/artist matches above partial and tag matches across 25 seeds', () => {
  const tracks = [
    makeTrack({ id: 'tag-only', title: 'Sunlit Courtyard', artist: 'Composer X', hiddenTags: ['kesariya'] }),
    makeTrack({ id: 'partial-title', title: 'Kesari Anthem', artist: 'Someone Else' }),
    makeTrack({ id: 'combined', title: 'Love', artist: 'Kesariya Band', hiddenTags: [] }),
    makeTrack({ id: 'artist-exact', title: 'Phoolon Ki', artist: 'Kesariya' }),
    makeTrack({ id: 'phrase-title', title: 'My Kesariya Theme', artist: 'Studio A' }),
    makeTrack({ id: 'prefix-title', title: 'Kesariya (Dance Mix)', artist: 'DJ Z' }),
    makeTrack({ id: 'exact-title', title: 'Kesariya', artist: 'Pritam | Arijit Singh' })
  ];

  for (const query of ['kesariya', 'kesariya song']) {
    const parsed = parseSearchQuery(query);
    assert.equal(getTrackSearchRelevanceTier(tracks[6], parsed), 6);
    assert.equal(getTrackSearchRelevanceTier(tracks[5], parsed), 5);
    assert.equal(getTrackSearchRelevanceTier(tracks[3], parsed), 5);
    assert.equal(getTrackSearchRelevanceTier(tracks[4], parsed), 4);
    assert.equal(getTrackSearchRelevanceTier(tracks[0], parsed), 0);

    for (let i = 1; i <= 25; i++) {
      const seed = `trial-${query}-${i}`;
      const matched = tracks.filter((t) => matchesTrackSearch(t, parsed));
      const ranked = sortTracksWithTieredShuffle(matched, { seed, parsedQuery: parsed });
      assert.equal(ranked[0].id, 'exact-title', `exact-title must stay first for "${query}" (${seed})`);
      const tier5Ids = new Set(ranked.slice(1, 3).map((t) => t.id));
      assert.deepEqual(tier5Ids, new Set(['prefix-title', 'artist-exact']));
      assert.equal(ranked[3].id, 'phrase-title');
      assert.equal(ranked[ranked.length - 1].id, 'tag-only');
    }
  }
});

test('artist query keeps solo and pipe-delimited exact artist matches in Tier 5 and shuffles within tier', () => {
  const tracks = [
    makeTrack({ id: 'tag-1', title: 'Evening Sangeet', artist: 'Other', hiddenTags: ['Arijit Singh vibe'] }),
    makeTrack({ id: 'solo', title: 'Soulful Night', artist: 'Arijit Singh' }),
    makeTrack({ id: 'collab-1', title: 'Tum Hi Ho', artist: 'Mithoon | Arijit Singh' }),
    makeTrack({ id: 'collab-2', title: 'Apna Bana Le', artist: 'Sachin-Jigar | Arijit Singh' }),
    makeTrack({ id: 'collab-3', title: 'Channa Mereya', artist: 'Pritam | Arijit Singh' })
  ];
  const parsed = parseSearchQuery('Arijit Singh');
  assert.equal(getTrackSearchRelevanceTier(tracks[1], parsed), 5);
  assert.equal(getTrackSearchRelevanceTier(tracks[2], parsed), 5);
  assert.equal(getTrackSearchRelevanceTier(tracks[3], parsed), 5);
  assert.equal(getTrackSearchRelevanceTier(tracks[4], parsed), 5);
  assert.equal(getTrackSearchRelevanceTier(tracks[0], parsed), 0);

  const orders = new Set();
  for (let i = 1; i <= 20; i++) {
    const ranked = sortTracksWithTieredShuffle(tracks, { seed: `artist-seed-${i}`, parsedQuery: parsed });
    assert.equal(ranked[ranked.length - 1].id, 'tag-1');
    orders.add(ranked.slice(0, 4).map((t) => t.id).join(','));
  }
  assert.ok(orders.size > 1, 'Expected equal-tier exact artist matches to shuffle across seeds');
});

test('broad keyword search shuffles equal-relevance Tier 0 tracks across seeds while staying deterministic per seed', () => {
  const tracks = Array.from({ length: 12 }, (_, i) =>
    makeTrack({ id: `rom-${i + 1}`, title: `Track ${i + 1}`, artist: `Artist ${i + 1}`, feels: ['Romantic'] })
  );
  const parsed = parseSearchQuery('romantic');
  const firstRun = sortTracksWithTieredShuffle(tracks, { seed: 's-alpha', parsedQuery: parsed }).map((t) => t.id);
  const repeatSameSeed = sortTracksWithTieredShuffle(tracks, { seed: 's-alpha', parsedQuery: parsed }).map((t) => t.id);
  assert.deepEqual(firstRun, repeatSameSeed);

  const seenOrders = new Set([firstRun.join(',')]);
  for (let i = 1; i <= 15; i++) {
    seenOrders.add(
      sortTracksWithTieredShuffle(tracks, { seed: `s-beta-${i}`, parsedQuery: parsed })
        .map((t) => t.id)
        .join(',')
    );
  }
  assert.ok(seenOrders.size > 1, 'Expected broad equal-tier keyword results to shuffle across seeds');
});

test('multi-language match score still outranks single-language matches within the same tier', () => {
  const bilingual = makeTrack({ id: 'bi', title: 'Track Bi', languages: ['Hindi', 'English'], feels: ['Romantic'] });
  const mono = makeTrack({ id: 'mono', title: 'Track Mono', languages: ['Hindi'], feels: ['Romantic'] });
  assert.equal(getLanguageMatchScore(bilingual, ['Hindi', 'English']), 2);
  assert.equal(getLanguageMatchScore(mono, ['Hindi', 'English']), 1);

  for (let i = 1; i <= 20; i++) {
    const ranked = sortTracksWithTieredShuffle([mono, bilingual], {
      seed: `lang-seed-${i}`,
      parsedQuery: parseSearchQuery('romantic'),
      selectedLanguages: ['Hindi', 'English']
    });
    assert.equal(ranked[0].id, 'bi');
  }
});

test('free-user titleArtistOnly search gating still excludes tag-only matches while preserving title/artist ranking', () => {
  const exactTitle = makeTrack({ id: 'exact', title: 'Romantic', artist: 'Singer A' });
  const tagOnly = makeTrack({ id: 'tag', title: 'Slow Waltz', artist: 'Singer B', feels: ['Romantic'] });
  const parsed = parseSearchQuery('romantic');

  const freeResults = sortTracksWithTieredShuffle(
    [tagOnly, exactTitle].filter((t) => matchesTrackSearch(t, parsed, { titleArtistOnly: true })),
    { seed: 'free-1', parsedQuery: parsed, titleArtistOnly: true }
  );
  assert.deepEqual(freeResults.map((t) => t.id), ['exact']);
});

test('seededRank is deterministic for the same seed and track ID', () => {
  assert.equal(seededRank('abc', 'track-42'), seededRank('abc', 'track-42'));
  assert.equal(typeof seededRank('abc', 'track-42'), 'number');
});
