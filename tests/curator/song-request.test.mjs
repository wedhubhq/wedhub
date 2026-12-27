import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSongRequestHandoff,
  countSongRequestsByStatus,
  detectReferenceLinkLabel,
  filterSongRequestsByStatus,
  formatSongRequestDate,
  normalizeSongRequestStatus,
  renderRequestSongInlinePrompt,
  safeExternalHttpUrl,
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

test('normalizeSongRequestStatus maps legacy and current statuses cleanly', () => {
  assert.equal(normalizeSongRequestStatus('pending'), 'pending');
  assert.equal(normalizeSongRequestStatus('added'), 'added');
  assert.equal(normalizeSongRequestStatus('approved'), 'added');
  assert.equal(normalizeSongRequestStatus('APPROVED'), 'added');
  assert.equal(normalizeSongRequestStatus('rejected'), 'rejected');
  assert.equal(normalizeSongRequestStatus('declined'), 'rejected');
  assert.equal(normalizeSongRequestStatus(''), 'pending');
  assert.equal(normalizeSongRequestStatus('unknown_state'), 'pending');
});

test('safeExternalHttpUrl and detectReferenceLinkLabel validate and classify links', () => {
  assert.equal(safeExternalHttpUrl('https://open.spotify.com/track/123'), 'https://open.spotify.com/track/123');
  assert.equal(safeExternalHttpUrl('http://youtu.be/abc'), 'http://youtu.be/abc');
  assert.equal(safeExternalHttpUrl('javascript:alert(1)'), '');
  assert.equal(safeExternalHttpUrl('data:text/html,hi'), '');
  assert.equal(safeExternalHttpUrl('not-a-url'), '');
  assert.equal(safeExternalHttpUrl(''), '');

  assert.equal(detectReferenceLinkLabel('https://open.spotify.com/track/123'), 'Spotify');
  assert.equal(detectReferenceLinkLabel('https://spoti.fi/xyz'), 'Spotify');
  assert.equal(detectReferenceLinkLabel('https://www.youtube.com/watch?v=abc'), 'YouTube');
  assert.equal(detectReferenceLinkLabel('https://youtu.be/abc'), 'YouTube');
  assert.equal(detectReferenceLinkLabel('https://example.com/song'), 'Reference Link');
  assert.equal(detectReferenceLinkLabel('javascript:alert(1)'), '');
});

test('countSongRequestsByStatus and filterSongRequestsByStatus support pending, all, added, rejected', () => {
  const rows = [
    { id: '1', status: 'pending' },
    { id: '2', status: 'added' },
    { id: '3', status: 'approved' },
    { id: '4', status: 'rejected' },
    { id: '5', status: 'declined' },
    { id: '6', status: 'something_else' }
  ];

  assert.deepEqual(countSongRequestsByStatus(rows), {
    all: 6,
    pending: 2,
    added: 2,
    rejected: 2
  });

  assert.deepEqual(filterSongRequestsByStatus(rows, 'pending').map((r) => r.id), ['1', '6']);
  assert.deepEqual(filterSongRequestsByStatus(rows, 'added').map((r) => r.id), ['2', '3']);
  assert.deepEqual(filterSongRequestsByStatus(rows, 'rejected').map((r) => r.id), ['4', '5']);
  assert.deepEqual(filterSongRequestsByStatus(rows, 'all').map((r) => r.id), ['1', '2', '3', '4', '5', '6']);
});

test('formatSongRequestDate formats valid ISO timestamps and handles invalid input', () => {
  assert.equal(formatSongRequestDate(''), '—');
  assert.equal(formatSongRequestDate(null), '—');
  assert.equal(formatSongRequestDate('not-a-date'), '—');
  const formatted = formatSongRequestDate('2026-12-27T12:00:00Z');
  assert.match(formatted, /Dec\s+27,\s+2026/);
});

test('buildSongRequestHandoff routes reference_url to link fetch and falls back to title/artist', () => {
  const withLink = buildSongRequestHandoff({
    title: '  Ranjha  ',
    artist: '  B Praak  ',
    reference_url: '  https://open.spotify.com/track/12345  ',
    notes: '  Slow Punjabi vidaai vibe  '
  });
  assert.deepEqual(withLink, {
    hasReferenceUrl: true,
    fetchInputUrl: 'https://open.spotify.com/track/12345',
    title: '',
    artist: '',
    fallbackTitle: 'Ranjha',
    requestNotes: 'Slow Punjabi vidaai vibe'
  });

  const withoutLink = buildSongRequestHandoff({
    title: '  Din Shagna Da  ',
    artist: '  Jasleen Royal  ',
    reference_url: '',
    notes: '  Bridal entry  '
  });
  assert.deepEqual(withoutLink, {
    hasReferenceUrl: false,
    fetchInputUrl: '',
    title: 'Din Shagna Da',
    artist: 'Jasleen Royal',
    fallbackTitle: 'Din Shagna Da',
    requestNotes: 'Bridal entry'
  });

  const badLink = buildSongRequestHandoff({
    title: 'Safe Track',
    artist: 'Safe Artist',
    reference_url: 'javascript:alert(1)',
    notes: ''
  });
  assert.deepEqual(badLink, {
    hasReferenceUrl: false,
    fetchInputUrl: '',
    title: 'Safe Track',
    artist: 'Safe Artist',
    fallbackTitle: 'Safe Track',
    requestNotes: ''
  });
});
