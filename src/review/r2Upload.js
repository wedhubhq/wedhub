// Resilient browser-to-Cloudflare-R2 multipart uploader shared between
// Add Version (projectView.js) and Create Review Portal (dashboardView.js).
import {
  abortR2VideoUpload,
  completeR2VideoUpload,
  completeR2VoiceUpload,
  initPublicR2VoiceUpload,
  initR2VideoUpload,
  initR2VoiceUpload,
  signR2VideoParts
} from './api.js';

const ALLOWED_VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v']);
const RETRY_DELAYS_MS = [600, 1500];

export function inferVideoMime(file) {
  const m = String(file?.type || '').split(';')[0].trim().toLowerCase();
  if (ALLOWED_VIDEO_MIMES.has(m)) return m;
  const name = String(file?.name || '').toLowerCase();
  if (name.endsWith('.mov')) return 'video/quicktime';
  if (name.endsWith('.webm')) return 'video/webm';
  if (name.endsWith('.m4v')) return 'video/x-m4v';
  return 'video/mp4';
}

export function emitStorageChanged() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('wedhub:storage-changed'));
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function putChunkOnce(url, chunk, onProgress, registerXhr) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    registerXhr?.(xhr);
    xhr.open('PUT', url, true);
    // Do NOT set custom headers (Content-Type, etc.): UploadPart presign signs ONLY `host`
    // and raw Blob slice keeps the request maximally CORS-safe.
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) onProgress?.(ev.loaded);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = (xhr.getResponseHeader('ETag') || xhr.getResponseHeader('etag') || '').trim();
        if (!etag) {
          const err = new Error(
            'Upload succeeded, but R2 did not expose the ETag header. Enable ExposeHeaders: ["ETag"] in your R2 CORS policy.'
          );
          err.noRetry = true;
          err.httpStatus = xhr.status;
          reject(err);
          return;
        }
        resolve({ etag });
      } else {
        const err = new Error(`Upload part failed (HTTP ${xhr.status}).`);
        err.httpStatus = xhr.status;
        err.noRetry = xhr.status >= 400 && xhr.status < 500 && xhr.status !== 429;
        reject(err);
      }
    };
    xhr.onerror = () => {
      const err = new Error(
        'Could not upload video chunk to Cloudflare R2 (network or CORS blocked). Confirm R2 CORS allows PUT from https://review.wedhubhq.com and exposes ETag.'
      );
      err.httpStatus = 0;
      reject(err);
    };
    xhr.onabort = () => {
      const err = new Error('UPLOAD_ABORTED');
      err.aborted = true;
      err.noRetry = true;
      reject(err);
    };
    xhr.send(chunk);
  });
}

async function putChunkWithRetry({ url, chunk, partNumber, onProgress, registerXhr, isCancelled }) {
  let lastErr = null;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    if (isCancelled()) {
      const err = new Error('UPLOAD_ABORTED');
      err.aborted = true;
      throw err;
    }
    try {
      return await putChunkOnce(url, chunk, onProgress, registerXhr);
    } catch (err) {
      lastErr = err;
      if (err?.aborted || err?.noRetry || isCancelled()) throw err;
      console.error(`[r2Upload] stage=put_part part=${partNumber} attempt=${attempt + 1} status=${err?.httpStatus ?? 'err'}: ${err?.message || err}`);
      if (attempt < RETRY_DELAYS_MS.length) {
        onProgress?.(0);
        await sleep(RETRY_DELAYS_MS[attempt]);
      }
    }
  }
  throw lastErr || new Error('Upload part failed.');
}

export async function uploadVideoDirectToR2({
  projectId,
  file,
  draftNumber = 1,
  versionNumber = 1,
  versionLabel = 'Draft-01v1',
  videoLabel = 'Film Cut',
  notes = '',
  onProgress = null,
  onController = null
}) {
  let cancelled = false;
  let activeXhr = null;
  let activeMeta = null;

  const cancel = async () => {
    cancelled = true;
    try {
      activeXhr?.abort();
    } catch {
      // ignore
    }
    if (activeMeta) {
      const meta = activeMeta;
      activeMeta = null;
      await abortR2VideoUpload(meta).catch(() => null);
      emitStorageChanged();
    }
    activeXhr = null;
  };
  onController?.({ cancel });

  const mimeType = inferVideoMime(file);
  onProgress?.({ pct: 0, uploadedBytes: 0, totalBytes: file.size, statusText: 'Reserving storage...' });

  const initRes = await initR2VideoUpload({
    projectId,
    fileName: file.name,
    mimeType,
    sizeBytes: file.size
  });
  if (!initRes?.ok) {
    console.error(`[r2Upload] stage=init status=${initRes?.status ?? 'err'}: ${initRes?.error || 'init failed'}`);
    return { ok: false, stage: 'init', error: initRes?.error || 'Could not start video upload.' };
  }

  activeMeta = {
    objectKey: initRes.objectKey,
    uploadId: initRes.uploadId,
    storageObjectId: initRes.storageObjectId
  };

  try {
    const partSize = initRes.partSize;
    const partCount = initRes.partCount;
    const partUrlMap = new Map((initRes.partUrls || []).map((p) => [p.partNumber, p.url]));
    const completedParts = [];
    let committedBytes = 0;

    for (let partNum = 1; partNum <= partCount; partNum += 1) {
      if (cancelled) throw Object.assign(new Error('UPLOAD_ABORTED'), { aborted: true });
      if (!partUrlMap.has(partNum)) {
        const need = [];
        for (let n = partNum; n <= Math.min(partCount, partNum + 99); n += 1) need.push(n);
        const more = await signR2VideoParts({
          objectKey: initRes.objectKey,
          uploadId: initRes.uploadId,
          partNumbers: need
        });
        if (!more?.ok) throw new Error(more?.error || 'Could not sign next upload batch.');
        for (const p of more.partUrls || []) partUrlMap.set(p.partNumber, p.url);
      }

      const start = (partNum - 1) * partSize;
      const end = Math.min(file.size, start + partSize);
      // Slice without forcing Content-Type header to match host-only UploadPart SigV4 signing.
      const chunk = file.slice(start, end);
      onProgress?.({
        pct: file.size > 0 ? (committedBytes / file.size) * 100 : 0,
        uploadedBytes: committedBytes,
        totalBytes: file.size,
        statusText: `Uploading part ${partNum} of ${partCount}...`
      });

      const { etag } = await putChunkWithRetry({
        url: partUrlMap.get(partNum),
        chunk,
        partNumber: partNum,
        isCancelled: () => cancelled,
        registerXhr: (xhr) => {
          activeXhr = xhr;
        },
        onProgress: (loaded) => {
          const uploadedBytes = committedBytes + loaded;
          onProgress?.({
            pct: file.size > 0 ? (uploadedBytes / file.size) * 100 : 100,
            uploadedBytes,
            totalBytes: file.size,
            statusText: `Uploading part ${partNum} of ${partCount}...`
          });
        }
      });

      committedBytes += chunk.size;
      onProgress?.({
        pct: file.size > 0 ? (committedBytes / file.size) * 100 : 100,
        uploadedBytes: committedBytes,
        totalBytes: file.size,
        statusText: `Uploading part ${partNum} of ${partCount}...`
      });
      completedParts.push({ PartNumber: partNum, ETag: etag });
    }

    if (cancelled) throw Object.assign(new Error('UPLOAD_ABORTED'), { aborted: true });
    onProgress?.({ pct: 100, uploadedBytes: file.size, totalBytes: file.size, statusText: 'Finalizing video...' });

    const doneRes = await completeR2VideoUpload({
      projectId,
      objectKey: initRes.objectKey,
      uploadId: initRes.uploadId,
      storageObjectId: initRes.storageObjectId,
      parts: completedParts,
      sizeBytes: file.size,
      draft_number: draftNumber,
      version_number: versionNumber,
      version_label: versionLabel,
      video_label: videoLabel,
      notes
    });
    if (!doneRes?.ok || !doneRes.version) {
      console.error(`[r2Upload] stage=complete status=${doneRes?.status ?? 'err'}: ${doneRes?.error || 'complete failed'}`);
      throw new Error(doneRes?.error || 'Could not finalize upload.');
    }

    activeMeta = null;
    activeXhr = null;
    emitStorageChanged();
    return { ok: true, version: doneRes.version, playbackUrl: doneRes.playbackUrl };
  } catch (err) {
    if (err?.aborted || err?.message === 'UPLOAD_ABORTED' || cancelled) {
      await cancel();
      return { ok: false, aborted: true, error: 'Upload cancelled — storage quota released.' };
    }
    await cancel();
    return { ok: false, stage: 'put_part', error: err?.message || 'Upload failed.' };
  }
}

function putBlobDirectToR2Once(url, rawBody, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (typeof XMLHttpRequest === 'undefined') {
      fetch(url, { method: 'PUT', body: rawBody })
        .then((res) =>
          res.ok
            ? resolve({ ok: true })
            : reject(Object.assign(new Error(`Could not upload voice note (HTTP ${res.status}).`), { httpStatus: res.status }))
        )
        .catch((err) => reject(Object.assign(err || new Error('Network error'), { httpStatus: 0 })));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url, true);
    xhr.timeout = timeoutMs;
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ ok: true });
      } else {
        reject(Object.assign(new Error(`Could not upload voice note (HTTP ${xhr.status}).`), { httpStatus: xhr.status }));
      }
    };
    xhr.onerror = () => {
      reject(Object.assign(new Error('Network or CORS error uploading voice note to R2.'), { httpStatus: 0 }));
    };
    xhr.ontimeout = () => {
      reject(Object.assign(new Error('Direct R2 voice upload timed out.'), { httpStatus: 504 }));
    };
    xhr.send(rawBody);
  });
}

async function putBlobDirectToR2(url, blob, timeoutMs = 10000) {
  // Use XMLHttpRequest (same proven transport as the 92 MB video multipart uploader)
  // and strip MediaRecorder MIME type so zero Content-Type header is sent on host-only presign.
  const rawBody = new Blob([blob]);
  let lastErr = null;
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    try {
      return await putBlobDirectToR2Once(url, rawBody, timeoutMs);
    } catch (err) {
      lastErr = err;
      const isTransient = err?.httpStatus === 0 || err?.httpStatus === 504;
      if (!isTransient || attempt >= 1) throw err;
      console.warn(`[r2Upload] stage=put_voice attempt=${attempt + 1} retrying transient error: ${err?.message || err}`);
      await sleep(400);
    }
  }
  throw lastErr || new Error('Could not upload voice note to R2.');
}

export async function uploadVoiceDirectToR2({
  blob,
  mimeType = 'audio/webm',
  projectId = '',
  slug = '',
  pin = ''
} = {}) {
  if (!blob || !blob.size) {
    return { ok: false, error: 'Recorded voice note is empty.' };
  }
  const cleanMime = String(mimeType || blob.type || 'audio/webm').split(';')[0].trim().toLowerCase() || 'audio/webm';
  const isGuest = Boolean(slug);

  let initRes;
  try {
    initRes = isGuest
      ? await initPublicR2VoiceUpload({ slug, pin, mimeType: cleanMime, sizeBytes: blob.size })
      : await initR2VoiceUpload({ projectId, mimeType: cleanMime, sizeBytes: blob.size });
  } catch (err) {
    console.error(`[r2Upload] stage=init_voice error: ${err?.message || err}`);
    return {
      ok: false,
      status: 0,
      fallbackToServer: true,
      error: err?.message || 'Could not initialize voice note upload.'
    };
  }

  if (!initRes?.ok || !initRes.uploadUrl || !initRes.objectKey) {
    const status = Number(initRes?.status) || 0;
    const fallbackToServer = status === 0 || status === 500 || status === 502 || status === 503 || status === 504;
    console.error(`[r2Upload] stage=init_voice status=${status}: ${initRes?.error || 'init failed'}`);
    return {
      ok: false,
      status,
      feedbackClosed: Boolean(initRes?.feedbackClosed),
      recalled: Boolean(initRes?.recalled),
      fallbackToServer,
      error: initRes?.error || 'Could not reserve storage for voice note.'
    };
  }

  try {
    await putBlobDirectToR2(initRes.uploadUrl, blob);
  } catch (err) {
    console.error(`[r2Upload] stage=put_voice status=${err?.httpStatus ?? 'err'}: ${err?.message || err}`);
    return {
      ok: false,
      status: err?.httpStatus || 0,
      fallbackToServer: true,
      error: err?.message || 'Could not upload voice note to Cloudflare R2.'
    };
  }

  if (!isGuest) {
    await completeR2VoiceUpload({
      objectKey: initRes.objectKey,
      storageObjectId: initRes.storageObjectId || ''
    }).catch((err) => {
      console.error(`[r2Upload] stage=complete_voice error: ${err?.message || err}`);
      return null;
    });
    emitStorageChanged();
  }

  return {
    ok: true,
    voiceR2Key: initRes.objectKey,
    voiceSizeBytes: blob.size,
    signedUrl: initRes.playbackUrl || ''
  };
}
