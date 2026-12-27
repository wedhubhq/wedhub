import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderRequestSongInlinePrompt,
  validateSongRequestInput
} from '../../src/utils/songRequest.js';

test('validateSongRequestInput requires title and trims/normalizes valid payloads', () => {
  assert.equal(validateSongRequestInput({ title: '   ' }).ok, false);
  const ok = validateSongRequestInput({
    title: '  Ranjha  ',
    artist: '  B Praak  ',
    referenceUrl: '  https://open.spotify.com/track/12345  ',
    notes: '  Punjabi Vidaai, slow emotional  ',
    searchQuery: '  ranjha  '
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.payload, {
    title: 'Ranjha',
    artist: 'B Praak',
    referenceUrl: 'https://open.spotify.com/track/12345',
    notes: 'Punjabi Vidaai, slow emotional',
    searchQuery: 'ranjha'
  });
});

test('validateSongRequestInput validates optional http(s) URLs and length caps', () => {
  assert.equal(
    validateSongRequestInput({ title: 'Track', referenceUrl: 'javascript:alert(1)' }).ok,
    false
  );
  assert.equal(
    validateSongRequestInput({ title: 'Track', referenceUrl: 'not-a-url' }).ok,
    false
  );
  assert.equal(
    validateSongRequestInput({ title: 'Track', referenceUrl: 'http://youtu.be/abc' }).ok,
    true
  );
  assert.equal(
    validateSongRequestInput({ title: 'Track', referenceUrl: '' }).ok,
    true
  );
  assert.equal(validateSongRequestInput({ title: 'a'.repeat(201) }).ok, false);
  assert.equal(validateSongRequestInput({ title: 'ok', artist: 'a'.repeat(201) }).ok, false);
  assert.equal(validateSongRequestInput({ title: 'ok', notes: 'a'.repeat(501) }).ok, false);
});

test('renderRequestSongInlinePrompt handles 0, small (7), and large (150) result states with escaping', () => {
  const emptyHtml = renderRequestSongInlinePrompt({ count: 0, searchQuery: 'my "song" <tag>' });
  assert.ok(emptyHtml.includes("Couldn't find that track?"));
  assert.ok(emptyHtml.includes('Request a song →'));
  assert.ok(emptyHtml.includes('data-action="open-request-song"'));
  assert.ok(emptyHtml.includes('data-search-query="my &quot;song&quot; &lt;tag&gt;"'));

  const smallHtml = renderRequestSongInlinePrompt({ count: 7, searchQuery: 'haldi' });
  assert.ok(smallHtml.includes('Missing a track you love?'));
  assert.ok(smallHtml.includes('Request a song →'));
  assert.ok(smallHtml.includes('data-search-query="haldi"'));

  const largeHtml = renderRequestSongInlinePrompt({ count: 150, searchQuery: '' });
  assert.ok(largeHtml.includes('Missing a track you love?'));
  assert.ok(largeHtml.includes('data-search-query=""'));
});
