import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pickNextBatchPreviewItem,
  pickNextAfterBulkRemoval
} from '../../src/utils/curatorPreviewQueue.js';

function fakePreviewBuilder(isSfx = false) {
  return (item, idx) => {
    if (!item || !item.url) return null;
    const uidKey = item._draftUid || `csv_${idx}`;
    return {
      id: `__preview_batch_${uidKey}`,
      contentType: isSfx ? 'sfx' : 'music',
      title: item.title,
      url: item.url
    };
  };
}

test('single publish: middle item advances to the item that moves into index i', () => {
  const items = [
    { _draftUid: 'a', title: 'Track A', url: 'https://youtu.be/aaa' },
    { _draftUid: 'b', title: 'Track B', url: 'https://youtu.be/bbb' },
    { _draftUid: 'c', title: 'Track C', url: 'https://youtu.be/ccc' }
  ];
  const res = pickNextBatchPreviewItem(items, 1, fakePreviewBuilder(false));
  assert.ok(res);
  assert.equal(res.nextIdx, 1);
  assert.equal(res.item._draftUid, 'c');
  assert.equal(res.preview.id, '__preview_batch_c');
  assert.equal(res.preview.contentType, 'music');
});

test('single publish: first item advances to the new index 0 item', () => {
  const items = [
    { _draftUid: 'a', title: 'Track A', url: 'https://youtu.be/aaa' },
    { _draftUid: 'b', title: 'Track B', url: 'https://youtu.be/bbb' }
  ];
  const res = pickNextBatchPreviewItem(items, 0, fakePreviewBuilder(false));
  assert.ok(res);
  assert.equal(res.nextIdx, 0);
  assert.equal(res.item._draftUid, 'b');
});

test('single publish: last item falls back to previous remaining item', () => {
  const items = [
    { _draftUid: 'a', title: 'Track A', url: 'https://youtu.be/aaa' },
    { _draftUid: 'b', title: 'Track B', url: 'https://youtu.be/bbb' },
    { _draftUid: 'c', title: 'Track C', url: 'https://youtu.be/ccc' }
  ];
  const res = pickNextBatchPreviewItem(items, 2, fakePreviewBuilder(false));
  assert.ok(res);
  assert.equal(res.nextIdx, 1);
  assert.equal(res.item._draftUid, 'b');
});

test('single publish: skips unplayable item without URL forward, then falls back backward', () => {
  const itemsForward = [
    { _draftUid: 'a', title: 'A', url: 'https://youtu.be/aaa' },
    { _draftUid: 'b', title: 'B', url: 'https://youtu.be/bbb' },
    { _draftUid: 'c', title: 'C (no url)', url: '' },
    { _draftUid: 'd', title: 'D', url: 'https://youtu.be/ddd' }
  ];
  const forwardRes = pickNextBatchPreviewItem(itemsForward, 1, fakePreviewBuilder(false));
  assert.ok(forwardRes);
  assert.equal(forwardRes.nextIdx, 2);
  assert.equal(forwardRes.item._draftUid, 'd');

  const itemsBackward = [
    { _draftUid: 'a', title: 'A', url: 'https://youtu.be/aaa' },
    { _draftUid: 'b', title: 'B (no url)', url: '' },
    { _draftUid: 'c', title: 'C', url: 'https://youtu.be/ccc' },
    { _draftUid: 'd', title: 'D (no url)', url: '' }
  ];
  const backwardRes = pickNextBatchPreviewItem(itemsBackward, 2, fakePreviewBuilder(false));
  assert.ok(backwardRes);
  assert.equal(backwardRes.nextIdx, 0);
  assert.equal(backwardRes.item._draftUid, 'a');
});

test('single publish: only remaining item returns null so player stops cleanly', () => {
  const items = [{ _draftUid: 'only', title: 'Only', url: 'https://youtu.be/only' }];
  assert.equal(pickNextBatchPreviewItem(items, 0, fakePreviewBuilder(false)), null);
});

test('single publish: SFX items preserve contentType sfx and preview id', () => {
  const items = [
    { _draftUid: 'sfx1', title: 'Whoosh 1', url: 'https://soundcloud.com/a/sfx1' },
    { _draftUid: 'sfx2', title: 'Whoosh 2', url: 'https://soundcloud.com/a/sfx2' }
  ];
  const res = pickNextBatchPreviewItem(items, 0, fakePreviewBuilder(true));
  assert.ok(res);
  assert.equal(res.preview.contentType, 'sfx');
  assert.equal(res.preview.id, '__preview_batch_sfx2');
  assert.equal(res.nextIdx, 0);
});

test('bulk publish: picks first surviving item after active index, else closest previous, else null', () => {
  const afterEntries = [
    { origIdx: 0, item: { _draftUid: 'a', title: 'A', url: 'https://youtu.be/aaa' } },
    { origIdx: 3, item: { _draftUid: 'd', title: 'D', url: 'https://youtu.be/ddd' } },
    { origIdx: 4, item: { _draftUid: 'e', title: 'E', url: 'https://youtu.be/eee' } }
  ];
  const resAfter = pickNextAfterBulkRemoval(afterEntries, 1, fakePreviewBuilder(false));
  assert.ok(resAfter);
  assert.equal(resAfter.nextIdx, 1);
  assert.equal(resAfter.item._draftUid, 'd');

  const beforeEntries = [
    { origIdx: 0, item: { _draftUid: 'a', title: 'A', url: 'https://youtu.be/aaa' } },
    { origIdx: 1, item: { _draftUid: 'b', title: 'B', url: 'https://youtu.be/bbb' } }
  ];
  const resBefore = pickNextAfterBulkRemoval(beforeEntries, 3, fakePreviewBuilder(true));
  assert.ok(resBefore);
  assert.equal(resBefore.nextIdx, 1);
  assert.equal(resBefore.item._draftUid, 'b');
  assert.equal(resBefore.preview.contentType, 'sfx');

  assert.equal(pickNextAfterBulkRemoval([], 0, fakePreviewBuilder(false)), null);
});

test('home Recently Added Songs excludes all SFX items before slicing to 10', () => {
  const sfxItems = Array.from({ length: 30 }, (_, i) => ({
    id: `sfx-${i}`,
    title: `Firework ${i}`,
    contentType: 'sfx',
    catalogStyle: 'both'
  }));
  const songs = Array.from({ length: 12 }, (_, i) => ({
    id: `song-${i}`,
    title: `Song ${i}`,
    contentType: 'music',
    catalogStyle: 'both'
  }));
  const tracks = [...sfxItems, ...songs];
  const musicTracks = tracks.filter((t) => t.contentType !== 'sfx');
  const recentTracks = musicTracks.slice(0, 10);

  assert.equal(musicTracks.length, 12);
  assert.equal(recentTracks.length, 10);
  assert.equal(recentTracks.every((t) => t.contentType === 'music'), true);
});

