// Client-side image optimization pipeline for thumbnails, event cards, and brand logos:
// Resizes proportionally to web-ready dimensions, outputs WebP (~82% quality),
// preserves SVG/ICO vectors where allowed, and enforces hard byte caps before upload.

const RASTER_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const VECTOR_OR_ICON_TYPES = new Set(['image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon']);
const MAX_RAW_INPUT_BYTES = 15 * 1024 * 1024;

function dataUrlByteSize(dataUrl = '') {
  const idx = dataUrl.indexOf(',');
  if (idx === -1) return dataUrl.length;
  const b64 = dataUrl.slice(idx + 1);
  return Math.floor((b64.length * 3) / 4);
}

function isSvgOrIcoFile(file) {
  const type = String(file?.type || '').toLowerCase();
  const name = String(file?.name || '').toLowerCase();
  return VECTOR_OR_ICON_TYPES.has(type) || /\.(?:svg|ico)$/i.test(name);
}

export function optimizeImageForUpload(
  file,
  {
    maxDim = 800,
    quality = 0.82,
    maxBytes = 150 * 1024,
    preserveAlpha = false,
    allowSvg = false,
    allowIco = false,
    strictMaxBytes = true
  } = {}
) {
  return new Promise((resolve, reject) => {
    if (!file || typeof file.name !== 'string') {
      reject(new Error('Please select a valid image file.'));
      return;
    }

    const mime = String(file.type || '').toLowerCase();
    const isSvg = mime === 'image/svg+xml' || /\.svg$/i.test(file.name);
    const isIco = mime === 'image/x-icon' || mime === 'image/vnd.microsoft.icon' || /\.ico$/i.test(file.name);

    if (isSvg) {
      if (!allowSvg) {
        reject(new Error('SVG format is only supported for logos and favicons.'));
        return;
      }
      if (file.size > maxBytes) {
        reject(new Error(`Image exceeds the ${Math.round(maxBytes / 1024)} KB limit. Please choose a smaller file.`));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to read SVG file.'));
      reader.onload = () => resolve(String(reader.result || ''));
      reader.readAsDataURL(file);
      return;
    }

    if (isIco) {
      if (!allowIco) {
        reject(new Error('ICO format is only supported for favicons.'));
        return;
      }
      if (file.size > maxBytes) {
        reject(new Error(`Favicon exceeds the ${Math.round(maxBytes / 1024)} KB limit. Please choose a smaller file.`));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to read ICO file.'));
      reader.onload = () => resolve(String(reader.result || ''));
      reader.readAsDataURL(file);
      return;
    }

    if (mime && !RASTER_IMAGE_TYPES.has(mime)) {
      const allowedText = allowSvg || allowIco ? 'SVG, PNG, WebP, JPG, or ICO' : 'PNG, JPG, or WebP';
      reject(new Error(`Unsupported format. Please upload a ${allowedText} image.`));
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

        // WebP supports full alpha transparency and produces dramatically smaller files than PNG.
        let out = canvas.toDataURL('image/webp', quality);
        const supportsWebp = out.startsWith('data:image/webp');
        const fallbackMime = preserveAlpha && mime === 'image/png' ? 'image/png' : 'image/jpeg';
        const activeMime = supportsWebp ? 'image/webp' : fallbackMime;
        if (!supportsWebp) {
          out = canvas.toDataURL(activeMime, quality);
        }

        const qualitySteps = [quality, 0.74, 0.65, 0.56];
        for (const q of qualitySteps) {
          out = canvas.toDataURL(activeMime, q);
          if (dataUrlByteSize(out) <= maxBytes || activeMime === 'image/png') break;
        }

        if (dataUrlByteSize(out) > maxBytes) {
          const factor = Math.min(0.75, Math.sqrt(maxBytes / Math.max(dataUrlByteSize(out), 1)));
          const sw = Math.max(1, Math.round(w * factor));
          const sh = Math.max(1, Math.round(h * factor));
          const c2 = document.createElement('canvas');
          c2.width = sw;
          c2.height = sh;
          const ctx2 = c2.getContext('2d');
          if (ctx2) {
            ctx2.drawImage(canvas, 0, 0, sw, sh);
            const fallbackQ = activeMime === 'image/png' ? undefined : Math.min(0.72, quality);
            out = c2.toDataURL(activeMime, fallbackQ);
          }
        }

        const finalBytes = dataUrlByteSize(out);
        if (strictMaxBytes && finalBytes > maxBytes) {
          reject(new Error(`Image exceeds the ${Math.round(maxBytes / 1024)} KB limit even after compression. Please choose a simpler or smaller image.`));
          return;
        }
        if (finalBytes > 1.8 * 1024 * 1024) {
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

export function compressImageFile(file, maxDim = 800, quality = 0.82, opts = {}) {
  return optimizeImageForUpload(file, { maxDim, quality, ...opts });
}
