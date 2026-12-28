// Unit tests for api/review/drive-stream.js (Range 206 capping, interstitial parsing, SSRF guards, HEAD, 403/404).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const {
  GET: driveGet,
  HEAD: driveHead,
  parseDriveInterstitialHtml,
  parseRangeHeader,
  resetDriveStreamCacheForTesting
} = await import('../../api/review/drive-stream.js');

beforeEach(() => {
  resetDriveStreamCacheForTesting();
});

test('drive-stream: rejects invalid or SSRF file IDs with 400 JSON', async () => {
  for (const badId of ['', 'short', '../secret', 'https://evil.com/video', 'id with spaces']) {
    const res = await driveGet(new Request(`https://r.test/api/review/drive-stream?id=${encodeURIComponent(badId)}`));
    assert.equal(res.status, 400, `Expected 400 for id="${badId}"`);
    const body = await res.json();
    assert.equal(body.ok, false);
  }
  const headBad = await driveHead(new Request('https://r.test/api/review/drive-stream?id=bad'));
  assert.equal(headBad.status, 400);
});

test('drive-stream: parseRangeHeader caps chunks strictly at 2 MB', () => {
  const MAX = 2 * 1024 * 1024;
  assert.deepEqual(parseRangeHeader(''), { start: 0, end: MAX - 1, hadRange: false });
  assert.deepEqual(parseRangeHeader('bytes=0-1023'), { start: 0, end: 1023, hadRange: true });
  assert.deepEqual(parseRangeHeader('bytes=0-999999999'), { start: 0, end: MAX - 1, hadRange: true });
  assert.deepEqual(parseRangeHeader('bytes=5000000-'), { start: 5000000, end: 5000000 + MAX - 1, hadRange: true });
});

test('drive-stream: parseDriveInterstitialHtml parses hidden inputs & blocks non-Google hosts', () => {
  const html = `
    <html><body>
      <form id="download-form" action="https://drive.usercontent.google.com/download" method="get">
        <input type="hidden" name="id" value="1AbCdEfGhIjKlMnOpQrStUv">
        <input type="hidden" name="export" value="download">
        <input type="hidden" name="confirm" value="t">
        <input type="hidden" name="uuid" value="u-12345-abc">
        <input type="hidden" name="at" value="tok_987">
      </form>
    </body></html>
  `;
  const parsed = parseDriveInterstitialHtml(html);
  const u = new URL(parsed);
  assert.equal(u.hostname, 'drive.usercontent.google.com');
  assert.equal(u.searchParams.get('id'), '1AbCdEfGhIjKlMnOpQrStUv');
  assert.equal(u.searchParams.get('confirm'), 't');
  assert.equal(u.searchParams.get('uuid'), 'u-12345-abc');
  assert.equal(u.searchParams.get('at'), 'tok_987');

  // SSRF / open-redirect form action must be rejected
  const evilHtml = `
    <form id="download-form" action="https://evil.example.com/download" method="get">
      <input type="hidden" name="id" value="1AbCdEfGhIjKlMnOpQrStUv">
      <input type="hidden" name="confirm" value="t">
    </form>
  `;
  assert.equal(parseDriveInterstitialHtml(evilHtml), '');
});

test('drive-stream: resolves virus-scan HTML interstitial, caches URL, returns 206 Partial Content + video/mp4', async () => {
  const FILE_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz';
  const calls = [];
  const fakeVideo = new Uint8Array(1024);
  fakeVideo.fill(42);

  const mockFetch = async (url, init = {}) => {
    calls.push({ url: String(url), range: init.headers?.Range || '', cookie: init.headers?.Cookie || '' });
    if (calls.length === 1) {
      // Interstitial HTML response
      return new Response(
        `<form id="download-form" action="https://drive.usercontent.google.com/download" method="get">
          <input type="hidden" name="id" value="${FILE_ID}">
          <input type="hidden" name="export" value="download">
          <input type="hidden" name="confirm" value="t">
          <input type="hidden" name="uuid" value="scan-uuid-1">
        </form>`,
        {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'set-cookie': 'download_warning=abc; Path=/; HttpOnly'
          }
        }
      );
    }
    if (String(url).includes('scan-uuid-1') && init.headers?.Range === 'bytes=0-0') {
      return new Response(new Uint8Array([42]), {
        status: 206,
        headers: {
          'content-type': 'application/octet-stream',
          'content-range': 'bytes 0-0/50000000'
        }
      });
    }
    return new Response(fakeVideo, {
      status: 206,
      headers: {
        'content-type': 'video/mp4',
        'content-range': 'bytes 0-1023/50000000'
      }
    });
  };

  const res = await driveGet(
    new Request(`https://r.test/api/review/drive-stream?id=${FILE_ID}`, {
      headers: { Range: 'bytes=0-1023' }
    }),
    { fetchImpl: mockFetch }
  );
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  assert.equal(res.headers.get('content-range'), 'bytes 0-1023/50000000');
  assert.equal(res.headers.get('content-length'), '1024');
  assert.equal(calls.at(-1).cookie, 'download_warning=abc');

  // HEAD hits cached URL cleanly
  const headRes = await driveHead(
    new Request(`https://r.test/api/review/drive-stream?id=${FILE_ID}`),
    { fetchImpl: mockFetch }
  );
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(headRes.headers.get('content-length'), '50000000');
  assert.equal(calls.length, 3, 'HEAD must reuse cached URL');
});

test('drive-stream: passes 403/404 through cleanly for private files', async () => {
  const mock403 = async () => new Response('Forbidden', { status: 403 });
  const res = await driveGet(
    new Request('https://r.test/api/review/drive-stream?id=PrivateFileId12345'),
    { fetchImpl: mock403 }
  );
  assert.equal(res.status, 403);
  assert.equal((await res.json()).ok, false);
});
