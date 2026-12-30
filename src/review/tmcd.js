// Pure JS ISO BMFF / QuickTime MP4/MOV `tmcd` start-timecode reader.
// Works in both Node and browser environments with zero dependencies.

const MAX_MOOV_BYTES = 1536 * 1024; // 1.5 MB cap
const INITIAL_PROBE_BYTES = 64 * 1024; // 64 KB
const DEFAULT_RESULT = { found: false, startTc: '00:00:00:00', fps: null, dropFrame: false };

function toUint8(input) {
  if (!input) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return new Uint8Array(0);
}

function readU32BE(buf, offset) {
  if (offset < 0 || offset + 4 > buf.length) return 0;
  return (
    ((buf[offset] << 24) >>> 0) +
    ((buf[offset + 1] << 16) >>> 0) +
    ((buf[offset + 2] << 8) >>> 0) +
    (buf[offset + 3] >>> 0)
  );
}

function readU64BE(buf, offset) {
  if (offset < 0 || offset + 8 > buf.length) return 0;
  const hi = readU32BE(buf, offset);
  const lo = readU32BE(buf, offset + 4);
  return hi * 4294967296 + lo;
}

function readType(buf, offset) {
  if (offset < 0 || offset + 4 > buf.length) return '';
  return String.fromCharCode(buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]);
}

function iterBoxes(buf, start, end) {
  const boxes = [];
  let pos = start;
  const limit = Math.min(end, buf.length);
  while (pos + 8 <= limit) {
    let size = readU32BE(buf, pos);
    const type = readType(buf, pos + 4);
    let headerSize = 8;
    if (size === 1) {
      if (pos + 16 > limit) break;
      size = readU64BE(buf, pos + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = limit - pos;
    }
    if (size < headerSize || pos + size > limit) break;
    boxes.push({ type, offset: pos, size, headerSize, dataOffset: pos + headerSize, end: pos + size });
    pos += size;
  }
  return boxes;
}

function findChild(buf, start, end, type) {
  return iterBoxes(buf, start, end).find((b) => b.type === type) || null;
}

function formatFramesAsSmpte(frameNumber, nominalFps, dropFrame = false) {
  const fps = Math.max(1, Math.round(Number(nominalFps) || 24));
  let f = Math.max(0, Math.floor(Number(frameNumber) || 0));

  if (dropFrame && (fps === 30 || fps === 60)) {
    const dropFrames = fps === 60 ? 4 : 2;
    const framesPerMin = fps * 60 - dropFrames;
    const framesPer10Min = framesPerMin * 10 + dropFrames;
    const d = Math.floor(f / framesPer10Min);
    const m = f % framesPer10Min;
    if (m >= dropFrames) {
      f += dropFrames * 9 * d + dropFrames * Math.floor((m - dropFrames) / framesPerMin);
    } else {
      f += dropFrames * 9 * d;
    }
  }

  const ff = f % fps;
  const totalSec = Math.floor(f / fps);
  const ss = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mm = totalMin % 60;
  const hh = Math.floor(totalMin / 60) % 24;
  const pad = (v) => String(v).padStart(2, '0');
  const sep = dropFrame ? ';' : ':';
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}${sep}${pad(ff)}`;
}

/**
 * Parses a `moov` atom buffer to locate a QuickTime `tmcd` track and extract
 * its starting frame number via `readBytesAtOffset(fileOffset, length)`.
 */
export async function parseTmcdFromMoov(moovInput, readBytesAtOffset) {
  const buf = toUint8(moovInput);
  if (buf.length < 8) return { ...DEFAULT_RESULT };

  const moovBox = readType(buf, 4) === 'moov' ? iterBoxes(buf, 0, buf.length)[0] : null;
  const rootStart = moovBox ? moovBox.dataOffset : 0;
  const rootEnd = moovBox ? moovBox.end : buf.length;

  const traks = iterBoxes(buf, rootStart, rootEnd).filter((b) => b.type === 'trak');
  for (const trak of traks) {
    const mdia = findChild(buf, trak.dataOffset, trak.end, 'mdia');
    if (!mdia) continue;
    const hdlr = findChild(buf, mdia.dataOffset, mdia.end, 'hdlr');
    if (!hdlr || hdlr.dataOffset + 12 > hdlr.end) continue;
    const handlerType = readType(buf, hdlr.dataOffset + 8);
    if (handlerType !== 'tmcd') continue;

    // Extract mdhd timescale (fallback if stsd omits it)
    let mdhdTimescale = 0;
    const mdhd = findChild(buf, mdia.dataOffset, mdia.end, 'mdhd');
    if (mdhd && mdhd.dataOffset + 20 <= mdhd.end) {
      const version = buf[mdhd.dataOffset];
      mdhdTimescale = version === 1
        ? readU32BE(buf, mdhd.dataOffset + 20)
        : readU32BE(buf, mdhd.dataOffset + 12);
    }

    const minf = findChild(buf, mdia.dataOffset, mdia.end, 'minf');
    if (!minf) continue;
    const stbl = findChild(buf, minf.dataOffset, minf.end, 'stbl');
    if (!stbl) continue;

    const stsd = findChild(buf, stbl.dataOffset, stbl.end, 'stsd');
    if (!stsd || stsd.dataOffset + 8 > stsd.end) continue;
    const entryCount = readU32BE(buf, stsd.dataOffset + 4);
    if (entryCount < 1) continue;

    const entries = iterBoxes(buf, stsd.dataOffset + 8, stsd.end);
    const tmcdEntry = entries.find((e) => e.type === 'tmcd');
    if (!tmcdEntry || tmcdEntry.dataOffset + 26 > tmcdEntry.end) continue;

    // QuickTime tmcd sample description layout after 8-byte box header:
    //   0..5   reserved (6 bytes)
    //   6..7   data_reference_index (u16)
    //   8..11  reserved (4 bytes)
    //   12..15 flags (u32; bit 0x01 = drop frame)
    //   16..19 timescale (u32)
    //   20..23 frame_duration (u32)
    //   24     number_of_frames (u8)
    //   25     reserved (u8)
    const flags = readU32BE(buf, tmcdEntry.dataOffset + 12);
    const timescale = readU32BE(buf, tmcdEntry.dataOffset + 16) || mdhdTimescale;
    const frameDuration = readU32BE(buf, tmcdEntry.dataOffset + 20);
    const numFrames = buf[tmcdEntry.dataOffset + 24] || 0;
    const dropFrame = (flags & 0x01) === 1;

    let nominalFps = numFrames > 0 ? numFrames : 0;
    let exactFps = nominalFps;
    if (timescale > 0 && frameDuration > 0) {
      const ratio = timescale / frameDuration;
      exactFps = Number(ratio.toFixed(3));
      if (!nominalFps) nominalFps = Math.round(ratio);
    }
    if (!nominalFps || nominalFps > 240) continue;

    // First chunk offset from stco (32-bit) or co64 (64-bit)
    let sampleFileOffset = 0;
    const stco = findChild(buf, stbl.dataOffset, stbl.end, 'stco');
    if (stco && stco.dataOffset + 12 <= stco.end && readU32BE(buf, stco.dataOffset + 4) >= 1) {
      sampleFileOffset = readU32BE(buf, stco.dataOffset + 8);
    } else {
      const co64 = findChild(buf, stbl.dataOffset, stbl.end, 'co64');
      if (co64 && co64.dataOffset + 16 <= co64.end && readU32BE(buf, co64.dataOffset + 4) >= 1) {
        sampleFileOffset = readU64BE(buf, co64.dataOffset + 8);
      }
    }
    if (!sampleFileOffset || typeof readBytesAtOffset !== 'function') continue;

    const sampleBytes = toUint8(await readBytesAtOffset(sampleFileOffset, 4));
    if (sampleBytes.length < 4) continue;
    const startFrameNumber = readU32BE(sampleBytes, 0);
    const startTc = formatFramesAsSmpte(startFrameNumber, nominalFps, dropFrame);
    return {
      found: true,
      startTc,
      fps: exactFps || nominalFps,
      dropFrame
    };
  }

  return { ...DEFAULT_RESULT };
}

/**
 * Probes an MP4/MOV file via Range requests to locate `moov` and extract its `tmcd` start timecode.
 * `fetchRangeFn(start, endInclusive)` must return `{ bytes: Uint8Array, totalSize?: number } | null`.
 */
export async function detectMp4Tmcd(fetchRangeFn, totalSizeHint = 0) {
  if (typeof fetchRangeFn !== 'function') return { ...DEFAULT_RESULT };
  try {
    const head = await fetchRangeFn(0, INITIAL_PROBE_BYTES - 1);
    const headBytes = toUint8(head?.bytes);
    if (headBytes.length < 16) return { ...DEFAULT_RESULT };
    const totalSize = Number(head?.totalSize) || Number(totalSizeHint) || 0;

    // Walk top-level boxes inside the first 64 KB to find `moov` offset/size
    let pos = 0;
    let moovOffset = -1;
    let moovSize = 0;

    while (pos + 8 <= headBytes.length) {
      let size = readU32BE(headBytes, pos);
      const type = readType(headBytes, pos + 4);
      let headerSize = 8;
      if (size === 1) {
        if (pos + 16 > headBytes.length) break;
        size = readU64BE(headBytes, pos + 8);
        headerSize = 16;
      } else if (size === 0 && totalSize > pos) {
        size = totalSize - pos;
      }
      if (type === 'moov') {
        moovOffset = pos;
        moovSize = size;
        break;
      }
      if (size < headerSize) break;
      const nextPos = pos + size;
      if (nextPos <= headBytes.length) {
        pos = nextPos;
      } else {
        // Large box (usually mdat) spans past our initial probe — jump directly to its end!
        pos = nextPos;
        break;
      }
    }

    // If `moov` was after `mdat` (common in DaVinci Resolve / Premiere exports), scan box headers via Range
    let hops = 0;
    while (moovOffset === -1 && totalSize > 0 && pos + 8 <= totalSize && hops < 8) {
      hops += 1;
      const probe = await fetchRangeFn(pos, Math.min(totalSize - 1, pos + 15));
      const pb = toUint8(probe?.bytes);
      if (pb.length < 8) break;
      let size = readU32BE(pb, 0);
      const type = readType(pb, 4);
      let headerSize = 8;
      if (size === 1) {
        if (pb.length < 16) break;
        size = readU64BE(pb, 8);
        headerSize = 16;
      } else if (size === 0) {
        size = totalSize - pos;
      }
      if (type === 'moov') {
        moovOffset = pos;
        moovSize = size;
        break;
      }
      if (size < headerSize) break;
      pos += size;
    }

    if (moovOffset < 0 || moovSize <= 0 || moovSize > MAX_MOOV_BYTES) {
      return { ...DEFAULT_RESULT };
    }

    let moovBytes;
    if (moovOffset + moovSize <= headBytes.length) {
      moovBytes = headBytes.subarray(moovOffset, moovOffset + moovSize);
    } else {
      const res = await fetchRangeFn(moovOffset, moovOffset + moovSize - 1);
      moovBytes = toUint8(res?.bytes);
    }
    if (moovBytes.length < 16) return { ...DEFAULT_RESULT };

    return await parseTmcdFromMoov(moovBytes, async (fileOff, len) => {
      if (fileOff >= 0 && fileOff + len <= headBytes.length) {
        return headBytes.subarray(fileOff, fileOff + len);
      }
      const res = await fetchRangeFn(fileOff, fileOff + len - 1);
      return toUint8(res?.bytes);
    });
  } catch {
    return { ...DEFAULT_RESULT };
  }
}
