// Client-side image optimization pipeline for thumbnails, event cards, and brand logos:
// Resizes proportionally to Retina-ready max dimensions, prefers WebP (~84% quality),
// and caps payload size cleanly before uploading to Supabase Storage.

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_RAW_INPUT_BYTES = 15 * 1024 * 1024;

function dataUrlByteSize(dataUrl = '') {
  const idx = dataUrl.indexOf(',');
  if (idx === -1) return dataUrl.length;
  const b64 = dataUrl.slice(idx + 1);
  return Math.floor((b64.length * 3) / 4);
}

export function optimizeImageForUpload(
  file,
  {
    maxDim = 1000,
    quality = 0.84,
    maxBytes = 500 * 1024,
    preserveAlpha = false
  } = {}
) {
  return new Promise((resolve, reject) => {
    if (!file || typeof file.type !== 'string') {
      reject(new Error('Please select a valid image file.'));
      return;
    }
    if (file.type && !ALLOWED_IMAGE_TYPES.has(file.type)) {
      reject(new Error('Unsupported format. Please upload a PNG, JPG, or WebP image.'));
      return;
    }
    if (file.size > MAX_RAW_INPUT_BYTES) {
      reject(new Error('Image file is larger than 15 MB. Please choose a smaller image.'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not decode image file.'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Browser canvas is unavailable to optimize image.'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);

        const preferredMime = preserveAlpha && file.type === 'image/png' ? 'image/webp' : 'image/webp';
        let out = canvas.toDataURL(preferredMime, quality);
        const supportsWebp = out.startsWith('data:image/webp');
        const fallbackMime = preserveAlpha && file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        const activeMime = supportsWebp ? 'image/webp' : fallbackMime;
        if (!supportsWebp) {
          out = canvas.toDataURL(activeMime, quality);
        }

        const qualitySteps = [quality, 0.76, 0.68, 0.58];
        for (const q of qualitySteps) {
          out = canvas.toDataURL(activeMime, q);
          if (dataUrlByteSize(out) <= maxBytes || activeMime === 'image/png') break;
        }

        if (dataUrlByteSize(out) > maxBytes * 2) {
          const smallerScale = Math.min(0.7, maxBytes / dataUrlByteSize(out));
          const sw = Math.max(1, Math.round(w * smallerScale));
          const sh = Math.max(1, Math.round(h * smallerScale));
          const c2 = document.createElement('canvas');
          c2.width = sw;
          c2.height = sh;
          const ctx2 = c2.getContext('2d');
          if (ctx2) {
            ctx2.drawImage(canvas, 0, 0, sw, sh);
            out = c2.toDataURL(activeMime === 'image/png' ? 'image/jpeg' : activeMime, 0.78);
          }
        }

        if (dataUrlByteSize(out) > 1.8 * 1024 * 1024) {
          reject(new Error('Compressed image still exceeds 1.8 MB. Please pick a smaller image.'));
          return;
        }
        resolve(out);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export function compressImageFile(file, maxDim = 1000, quality = 0.84, opts = {}) {
  return optimizeImageForUpload(file, { maxDim, quality, ...opts });
}
