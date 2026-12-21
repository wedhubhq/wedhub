import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchesExactTag,
  matchesTrackSearch,
  parseCommaTags,
  splitMultiValue
} from '../../src/utils/searchMatcher.js';

function makeTrack(overrides = {}) {
  return {
    id: overrides.id || 't-1',
    title: overrides.title || 'Sunlit Evening',
    artist: overrides.artist || 'Composer A',
    contentType: overrides.contentType || 'music',
    catalogStyle: overrides.catalogStyle || 'south_asian',
    languages: overrides.languages || ['Hindi'],
    pace: overrides.pace || 'Mid-Tempo',
    era: overrides.era || 'Modern',
    events: overrides.events || [],
    feels: overrides.feels || [],
    genre: overrides.genre || '',
    notes: overrides.notes || '',
    hiddenTags: overrides.hiddenTags || []
  };
}

test('parseCommaTags splits strictly on commas, trims, collapses whitespace, lowercases, and deduplicates', () => {
  assert.deepEqual(
    parseCommaTags('  Slow   Dance , FIRST DANCE, slow dance, Upbeat;Groove | Party  '),
    ['slow dance', 'first dance', 'upbeat;groove | party']
  );
  assert.deepEqual(
    parseCommaTags(['Slow Dance, First Dance', '  first   dance  ', '']),
    ['slow dance', 'first dance']
  );
  assert.deepEqual(parseCommaTags(null), []);
});

test('splitMultiValue splits strictly on commas across strings and array entries', () => {
  assert.deepEqual(
    splitMultiValue(['Slow Dance, First Dance', ' Acoustic / Unplugged ']),
    ['Slow Dance', 'First Dance', 'Acoustic / Unplugged']
  );
  assert.deepEqual(
    splitMultiValue('Pop; Soul, Jazz | Vintage'),
    ['Pop; Soul', 'Jazz | Vintage']
  );
});

test('matchesExactTag matches complete normalized comma-separated tags only', () => {
  assert.equal(matchesExactTag('Slow Dance, First Dance', 'slow dance'), true);
  assert.equal(matchesExactTag('Slow Dance, First Dance', '  Slow   Dance '), true);
  assert.equal(matchesExactTag('Slow Dance, First Dance', 'dance'), false);
  assert.equal(matchesExactTag('sundance', 'dance'), false);
  assert.equal(matchesExactTag('slow dance, dance', 'dance'), true);
  assert.equal(matchesExactTag(['slow dance', 'romantic'], 'dance'), false);
  assert.equal(matchesExactTag(['slow dance', 'romantic'], 'slow dance'), true);
});

test('matchesTrackSearch groups multi-word hiddenTags as exact phrases (slow dance vs dance)', () => {
  for (const hiddenTags of [
    ['slow dance', 'first dance'],
    'Slow Dance, First Dance'
  ]) {
    const track = makeTrack({ hiddenTags });
    assert.equal(matchesTrackSearch(track, 'slow dance'), true);
    assert.equal(matchesTrackSearch(track, 'slow dance song'), true);
    assert.equal(matchesTrackSearch(track, 'dance'), false);
    assert.equal(matchesTrackSearch(track, 'slow'), false);
    assert.equal(matchesTrackSearch(track, 'hindi slow dance'), true);
    assert.equal(matchesTrackSearch(track, 'hindi dance'), false);
  }

  const danceTagTrack = makeTrack({ hiddenTags: ['dance', 'upbeat'] });
  assert.equal(matchesTrackSearch(danceTagTrack, 'dance'), true);
  assert.equal(matchesTrackSearch(danceTagTrack, 'slow dance'), false);

  const sundanceTrack = makeTrack({ hiddenTags: ['sundance'] });
  assert.equal(matchesTrackSearch(sundanceTrack, 'dance'), false);

  const weddingDanceTrack = makeTrack({ hiddenTags: ['wedding dance'] });
  assert.equal(matchesTrackSearch(weddingDanceTrack, 'wedding dance'), true);
  assert.equal(matchesTrackSearch(weddingDanceTrack, 'dance'), false);

  // Title matches still behave normally even when hiddenTags contains "slow dance".
  const titleDanceTrack = makeTrack({ title: 'Dance Floor', hiddenTags: ['slow dance'] });
  assert.equal(matchesTrackSearch(titleDanceTrack, 'dance'), true);
});

test('matchesTrackSearch preserves multi-word metadata queries and free-user titleArtistOnly gating', () => {
  const retroHindi = makeTrack({
    title: 'Classic Melody',
    languages: ['Hindi'],
    era: '90s & 2000s',
    hiddenTags: ['slow dance']
  });
  assert.equal(matchesTrackSearch(retroHindi, 'old hindi songs'), true);
  assert.equal(matchesTrackSearch(retroHindi, 'slow dance', { titleArtistOnly: false }), true);
  assert.equal(matchesTrackSearch(retroHindi, 'slow dance', { titleArtistOnly: true }), false);
});
