// Resilient browser-to-Cloudflare-R2 multipart uploader shared between
// Add Version (projectView.js) and Create Review Portal (dashboardView.js).
import {
  abortR2VideoUpload,
  completeR2VideoUpload,
  initR2VideoUpload,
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
