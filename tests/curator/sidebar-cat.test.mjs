import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasDanceEventTag, shouldSidebarCatDance } from '../../src/components/sidebarCat.js';

test('hasDanceEventTag matches sangeet, baraat, and afterparty variants and rejects calm events', () => {
  for (const tag of [
    'Sangeet',
    'sangeet',
    'Sangeet (Indian)',
    'Afterparty',
    'After Party',
    'after-party',
    'after_party',
    'Baraat',
    'baraat',
    ['Haldi', 'Sangeet'],
    'Mehndi | After-Party'
  ]) {
    assert.equal(hasDanceEventTag(tag), true, `expected true for ${JSON.stringify(tag)}`);
  }

  for (const calm of ['Haldi', 'Mehndi', 'Ceremony', 'First Dance', 'Reception', 'Vidaai', '', null, []]) {
    assert.equal(hasDanceEventTag(calm), false, `expected false for ${JSON.stringify(calm)}`);
  }
});

test('fresh non-curator account (events stripped by RPC) dances via isDanceEvent or active event filter', () => {
  // Simulates a brand-new Free non-curator user whose RPC payload omits track.events
  const rpcDanceTrack = { id: 't1', title: 'Sangeet Anthem', events: [], isDanceEvent: true };
  const rpcCalmTrack = { id: 't2', title: 'Haldi Morning', events: [], isDanceEvent: false };

  // Playing dance track triggers dancing; pausing stops it
  assert.equal(shouldSidebarCatDance({ isPlaying: true, track: rpcDanceTrack, isDanceTrack: true }), true);
  assert.equal(shouldSidebarCatDance({ isPlaying: false, track: rpcDanceTrack, isDanceTrack: true }), false);

  // Calm track stays calm
  assert.equal(shouldSidebarCatDance({ isPlaying: true, track: rpcCalmTrack, isDanceTrack: false }), false);

  // Active event filter triggers dancing for non-curators even without track.events or playback
  for (const filterVal of ['Sangeet', 'sangeet', 'Sangeet (Indian)', 'afterparty', 'after-party', 'After Party', 'after_party', 'Baraat']) {
    assert.equal(
      shouldSidebarCatDance({ isPlaying: false, track: null, activeEventFilter: filterVal }),
      true,
      `expected filter ${filterVal} to trigger dance`
    );
  }

  // Non-dance filter stays calm
  for (const calmFilter of ['Haldi', 'Ceremony', 'First Dance', '']) {
    assert.equal(
      shouldSidebarCatDance({ isPlaying: false, track: null, activeEventFilter: calmFilter }),
      false,
      `expected filter ${calmFilter} to stay calm`
    );
  }
});

test('curator/preview track events and handcrafted queue hints trigger dancing reliably', () => {
  const curatorSangeet = { events: ['Sangeet'] };
  const curatorAfterParty = { event: 'after-party' };
  const curatorBaraat = { customFilters: { suggested_event: 'Baraat' } };
  const curatorHaldi = { events: ['Haldi'] };

  assert.equal(shouldSidebarCatDance({ isPlaying: true, track: curatorSangeet }), true);
  assert.equal(shouldSidebarCatDance({ isPlaying: true, track: curatorAfterParty }), true);
  assert.equal(shouldSidebarCatDance({ isPlaying: true, track: curatorBaraat }), true);
  assert.equal(shouldSidebarCatDance({ isPlaying: false, track: curatorSangeet }), false);
  assert.equal(shouldSidebarCatDance({ isPlaying: true, track: curatorHaldi }), false);

  assert.equal(shouldSidebarCatDance({ isPlaying: true, queueEventHint: ['SANGEET', 'Night Hits'] }), true);
  assert.equal(shouldSidebarCatDance({ isPlaying: false, queueEventHint: ['SANGEET', 'Night Hits'] }), false);
  assert.equal(shouldSidebarCatDance({ isPlaying: true, queueEventHint: ['HALDI', 'Morning Glow'] }), false);
});
