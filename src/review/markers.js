// Pure JS NLE marker timecode math, exporters (.edl, .fcpxml, .csv), parsers (.edl, .csv),
// and reverse-import diff classifier. Zero DOM dependencies (shared by browser & Node).

export const SUPPORTED_FPS = [23.976, 24, 25, 29.97, 30, 50, 60];

export const FPS_META = {
  23.976: { nominalFps: 24, frameNum: 1001, frameDen: 24000, frameDuration: '1001/24000s', exactFps: 24000 / 1001 },
  24: { nominalFps: 24, frameNum: 100, frameDen: 2400, frameDuration: '100/2400s', exactFps: 24 },
  25: { nominalFps: 25, frameNum: 100, frameDen: 2500, frameDuration: '100/2500s', exactFps: 25 },
  29.97: { nominalFps: 30, frameNum: 1001, frameDen: 30000, frameDuration: '1001/30000s', exactFps: 30000 / 1001 },
  30: { nominalFps: 30, frameNum: 100, frameDen: 3000, frameDuration: '100/3000s', exactFps: 30 },
  50: { nominalFps: 50, frameNum: 100, frameDen: 5000, frameDuration: '100/5000s', exactFps: 50 },
  60: { nominalFps: 60, frameNum: 100, frameDen: 6000, frameDuration: '100/6000s', exactFps: 60 }
};

export function resolveFpsMeta(rawFps) {
  const n = Number(rawFps);
  if (!Number.isFinite(n)) return null;
  for (const key of SUPPORTED_FPS) {
    if (Math.abs(n - key) < 0.01) return { fps: key, ...FPS_META[key] };
  }
  return null;
}

export function validateSmpteTimecode(tcStr, fps = 23.976) {
  const meta = resolveFpsMeta(fps);
  if (!meta) return { ok: false, error: `Unsupported FPS: ${fps}` };
  const raw = String(tcStr ?? '').trim();
  const m = raw.match(/^(\d{2}):(\d{2}):(\d{2})[:;](\d{2})$/);
  if (!m) return { ok: false, error: 'Use HH:MM:SS:FF format (e.g. 01:00:00:00).' };
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = Number(m[3]);
  const ff = Number(m[4]);
  if (mm >= 60 || ss >= 60 || ff >= meta.nominalFps) {
    return { ok: false, error: `Invalid timecode "${raw}" for ${meta.fps} fps.` };
  }
  return { ok: true, hh, mm, ss, ff, nominalFps: meta.nominalFps, normalized: `${m[1]}:${m[2]}:${m[3]}:${m[4]}` };
}

export function parseSmpteTimecodeToFrames(tcStr, fps = 23.976) {
  const check = validateSmpteTimecode(tcStr, fps);
  if (!check.ok) return null;
  const totalSeconds = check.hh * 3600 + check.mm * 60 + check.ss;
  return totalSeconds * check.nominalFps + check.ff;
}

export function framesToSmpte(totalFrames, fps = 23.976) {
  const meta = resolveFpsMeta(fps);
  if (!meta) return '00:00:00:00';
  const safe = Math.max(0, Math.round(Number(totalFrames) || 0));
  const nom = meta.nominalFps;
  const ff = safe % nom;
  const totalSec = Math.floor(safe / nom);
  const ss = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mm = totalMin % 60;
  const hh = Math.floor(totalMin / 60);
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

export function secondsToFrames(seconds, fps = 23.976) {
  const meta = resolveFpsMeta(fps);
  if (!meta) return 0;
  const s = Math.max(0, Number(seconds) || 0);
  return Math.round(s * meta.nominalFps);
}

export function framesToSeconds(frames, fps = 23.976) {
  const meta = resolveFpsMeta(fps);
  if (!meta) return 0;
  const f = Number(frames) || 0;
  return Number((f / meta.nominalFps).toFixed(3));
}

export function secondsToSmpte(seconds, { fps = 23.976, timelineStartTc = '01:00:00:00' } = {}) {
  const startFrames = parseSmpteTimecodeToFrames(timelineStartTc, fps);
  if (startFrames === null) return framesToSmpte(secondsToFrames(seconds, fps), fps);
  return framesToSmpte(startFrames + secondsToFrames(seconds, fps), fps);
}

export function smpteToSeconds(tcStr, { fps = 23.976, timelineStartTc = '01:00:00:00' } = {}) {
  const targetFrames = parseSmpteTimecodeToFrames(tcStr, fps);
  if (targetFrames === null) return { ok: false, seconds: 0, clampedNegative: false, error: `Invalid timecode: ${tcStr}` };
  const startFrames = parseSmpteTimecodeToFrames(timelineStartTc, fps);
  if (startFrames === null) return { ok: false, seconds: 0, clampedNegative: false, error: `Invalid start timecode: ${timelineStartTc}` };
  const delta = targetFrames - startFrames;
  if (delta < 0) {
    return { ok: true, seconds: 0, clampedNegative: true };
  }
  return { ok: true, seconds: framesToSeconds(delta, fps), clampedNegative: false };
}

function stripEdlPipes(str = '') {
  return String(str ?? '')
    .replace(/\|/g, ' ')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeXml(str = '') {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isPlainNumericOrTimecode(str) {
  return (
    /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(str) ||
    /^[+-]?\d{1,2}:\d{2}(?::\d{2}(?:[:;]\d{2})?)?(?:\.\d+)?$/.test(str)
  );
}

function escapeCsvCell(val = '') {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str) && !isPlainNumericOrTimecode(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function pickNoteText(comment, language = 'original') {
  const body = String(comment?.body || '').trim();
  const transcript = String(comment?.voice_note_transcript || '').trim();
  const transcriptEn = String(comment?.transcript_en || '').trim();
  if (language === 'english' && transcriptEn) return transcriptEn;
  return body || transcript || 'Voice note';
}

export function resolveMarkerColor(comment) {
  if (comment?.resolved) return 'Green';
  return 'Red';
}

export function buildExportMarkerName(comment, { isGeneral = false } = {}) {
  const generalTag = isGeneral ? '[GENERAL] ' : '';
  const author = String(comment?.author_name || 'Guest').trim();
  return `${generalTag}${author}`.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function buildExportMarkerText(comment, { isGeneral = false, language = 'original' } = {}) {
  const generalTag = isGeneral ? '[GENERAL] ' : '';
  const note = pickNoteText(comment, language);
  return `${generalTag}${note}`.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function prepareExportComments(comments = [], { includeGeneral = false } = {}) {
  const top = (Array.isArray(comments) ? comments : []).filter((c) => c && !c.parent_id);
  let skippedGeneralCount = 0;
  const items = [];
  for (const c of top) {
    const isGeneral = c.timecode_seconds === null || c.timecode_seconds === undefined;
    if (isGeneral) {
      if (!includeGeneral) {
        skippedGeneralCount += 1;
        continue;
      }
      items.push({ comment: c, seconds: 0, isGeneral: true });
    } else {
      items.push({ comment: c, seconds: Math.max(0, Number(c.timecode_seconds) || 0), isGeneral: false });
    }
  }
  items.sort((a, b) => a.seconds - b.seconds || String(a.comment.created_at || '').localeCompare(String(b.comment.created_at || '')));
  return { items, skippedGeneralCount };
}

export function exportMarkersToEdl({
  title = 'WedHub Review',
  comments = [],
  fps = 23.976,
  timelineStartTc = '00:00:00:00',
  includeGeneral = false,
  dropFrame = false,
  language = 'english'
} = {}) {
  const meta = resolveFpsMeta(fps) || { fps: 23.976, ...FPS_META[23.976] };
  const safeStart = validateSmpteTimecode(timelineStartTc, meta.fps).ok ? timelineStartTc : '00:00:00:00';
  const startFrames = parseSmpteTimecodeToFrames(safeStart, meta.fps) || 0;
  const { items, skippedGeneralCount } = prepareExportComments(comments, { includeGeneral });

  const cleanTitle = stripEdlPipes(title).slice(0, 70) || 'WedHub Review';
  const fcmLine = meta.fps === 29.97 && dropFrame === true ? 'FCM: DROP FRAME' : 'FCM: NON-DROP FRAME';
  const lines = [`TITLE: ${cleanTitle}`, fcmLine, ''];

  items.forEach((item, idx) => {
    const eventNum = String(idx + 1).padStart(3, '0');
    const inFrames = startFrames + secondsToFrames(item.seconds, meta.fps);
    const outFrames = inFrames + 1;
    const tcIn = framesToSmpte(inFrames, meta.fps);
    const tcOut = framesToSmpte(outFrames, meta.fps);
    const color = resolveMarkerColor(item.comment);
    const markerText = stripEdlPipes(buildExportMarkerText(item.comment, { isGeneral: item.isGeneral, language }));
    lines.push(`${eventNum}  001      V     C        ${tcIn} ${tcOut} ${tcIn} ${tcOut}`);
    lines.push(` |C:ResolveColor${color} |M:${markerText} |D:1`);
    lines.push('');
  });

  return {
    content: lines.join('\n'),
    exportedCount: items.length,
    skippedGeneralCount,
    extension: 'edl',
    mimeType: 'text/plain;charset=utf-8'
  };
}

export function exportMarkersToFcpxml({
  title = 'WedHub Review',
  comments = [],
  fps = 23.976,
  timelineStartTc = '00:00:00:00',
  durationSeconds = 600,
  includeGeneral = false,
  language = 'original'
} = {}) {
  const meta = resolveFpsMeta(fps) || { fps: 23.976, ...FPS_META[23.976] };
  const safeStart = validateSmpteTimecode(timelineStartTc, meta.fps).ok ? timelineStartTc : '00:00:00:00';
  const startFrames = parseSmpteTimecodeToFrames(safeStart, meta.fps) || 0;
  const { items, skippedGeneralCount } = prepareExportComments(comments, { includeGeneral });

  const maxCommentSec = items.reduce((m, it) => Math.max(m, it.seconds), 0);
  const seqSec = Math.max(Number(durationSeconds) || 0, maxCommentSec + 10, 60);
  const seqFrames = secondsToFrames(seqSec, meta.fps);

  const toRational = (frames) => `${frames * meta.frameNum}/${meta.frameDen}s`;
  const tcStartRat = toRational(startFrames);
  const seqDurRat = toRational(seqFrames);
  const cleanTitle = escapeXml(String(title || 'WedHub Review').trim() || 'WedHub Review');

  const markerNodes = items.map((item) => {
    const absFrames = startFrames + secondsToFrames(item.seconds, meta.fps);
    const val = escapeXml(buildExportMarkerText(item.comment, { isGeneral: item.isGeneral, language }));
    const completedAttr = item.comment.resolved ? ' completed="1"' : '';
    return `            <marker start="${toRational(absFrames)}" duration="${meta.frameDuration}" value="${val}"${completedAttr}/>`;
  });

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE fcpxml>',
    '<fcpxml version="1.10">',
    '  <resources>',
    `    <format id="r1" name="FFVideoFormat1080p" frameDuration="${meta.frameDuration}" width="1920" height="1080"/>`,
    '  </resources>',
    '  <library>',
    `    <event name="${cleanTitle}">`,
    `      <project name="${cleanTitle}">`,
    `        <sequence format="r1" duration="${seqDurRat}" tcStart="${tcStartRat}" tcFormat="NDF">`,
    '          <spine>',
    `            <gap name="Review Timeline" offset="${tcStartRat}" duration="${seqDurRat}" start="${tcStartRat}">`,
    ...markerNodes,
    '            </gap>',
    '          </spine>',
    '        </sequence>',
    '      </project>',
    '    </event>',
    '  </library>',
    '</fcpxml>',
    ''
  ].join('\n');

  return {
    content: xml,
    exportedCount: items.length,
    skippedGeneralCount,
    extension: 'fcpxml',
    mimeType: 'application/xml;charset=utf-8'
  };
}

export function exportMarkersToCsv({
  comments = [],
  fps = 23.976,
  timelineStartTc = '00:00:00:00',
  includeGeneral = false,
  language = 'original'
} = {}) {
  const meta = resolveFpsMeta(fps) || { fps: 23.976, ...FPS_META[23.976] };
  const safeStart = validateSmpteTimecode(timelineStartTc, meta.fps).ok ? timelineStartTc : '00:00:00:00';
  const startFrames = parseSmpteTimecodeToFrames(safeStart, meta.fps) || 0;
  const { items, skippedGeneralCount } = prepareExportComments(comments, { includeGeneral });

  // Strict DaVinci Resolve Timeline Marker CSV schema
  const header = ['Record In', 'Record Out', 'Color', 'Name', 'Notes'];
  const rows = [header.join(',')];

  for (const item of items) {
    const c = item.comment;
    const inFrames = startFrames + (item.isGeneral ? 0 : secondsToFrames(item.seconds, meta.fps));
    const outFrames = inFrames + 1;
    const tcIn = framesToSmpte(inFrames, meta.fps);
    const tcOut = framesToSmpte(outFrames, meta.fps);
    const color = resolveMarkerColor(c);
    const name = buildExportMarkerName(c, { isGeneral: item.isGeneral });
    const noteSingleLine = pickNoteText(c, language).replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
    const cells = [tcIn, tcOut, color, name, noteSingleLine];
    rows.push(cells.map(escapeCsvCell).join(','));
  }

  return {
    content: rows.join('\n') + '\n',
    exportedCount: items.length,
    skippedGeneralCount,
    extension: 'csv',
    mimeType: 'text/csv;charset=utf-8'
  };
}

export function extractShortCode(text = '') {
  const m = String(text || '').match(/\[#(c[1-9][0-9]*)\]/i);
  return m ? m[1].toLowerCase() : '';
}

export function parseEdlMarkers(content = '', { fps = 23.976, timelineStartTc = '01:00:00:00' } = {}) {
  const lines = String(content || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const markers = [];
  const warnings = [];
  let pending = null;

  const flushPending = () => {
    if (!pending) return;
    const combinedText = [pending.name, pending.notes].filter(Boolean).join(' ').trim();
    const shortCode = extractShortCode(combinedText);
    markers.push({
      line: pending.line,
      timecode: pending.timecode,
      seconds: pending.seconds,
      clampedNegative: pending.clampedNegative,
      shortCode,
      name: pending.name,
      notes: pending.notes,
      rawText: combinedText
    });
    pending = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^(TITLE:|FCM:|\*)/i.test(trimmed)) continue;

    // CMX 3600 event line: 001  001      V     C        01:00:12:00 01:00:12:01 ...
    const ev = trimmed.match(/^\d+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(\d{2}:\d{2}:\d{2}[:;]\d{2})\s+(\d{2}:\d{2}:\d{2}[:;]\d{2})/);
    if (ev) {
      flushPending();
      const recIn = ev[1];
      const conv = smpteToSeconds(recIn, { fps, timelineStartTc });
      if (!conv.ok) {
        warnings.push(`Line ${i + 1}: ${conv.error}`);
        continue;
      }
      if (conv.clampedNegative) {
        warnings.push(`Line ${i + 1}: Timecode ${recIn} is before start ${timelineStartTc}; clamped to 00:00.`);
      }
      pending = {
        line: i + 1,
        timecode: recIn,
        seconds: conv.seconds,
        clampedNegative: conv.clampedNegative,
        name: '',
        notes: ''
      };
      continue;
    }

    if (pending && trimmed.includes('|M:')) {
      const mIdx = trimmed.indexOf('|M:');
      const beforePipes = trimmed.slice(0, trimmed.indexOf('|C:') >= 0 ? trimmed.indexOf('|C:') : mIdx).trim();
      const nameMatch = trimmed.match(/\|M:([^|]*)/);
      pending.name = (nameMatch ? nameMatch[1] : '').trim();
      if (beforePipes) {
        pending.notes = [pending.notes, beforePipes].filter(Boolean).join(' ').trim();
      }
      continue;
    }

    if (pending && !trimmed.startsWith('|')) {
      pending.notes = [pending.notes, trimmed].filter(Boolean).join(' ').trim();
    }
  }
  flushPending();

  return { markers, warnings };
}

function parseRfc4180Rows(text = '') {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  const input = String(text || '').replace(/^\uFEFF/, '');

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

export function parseCsvMarkers(content = '', { fps = 23.976, timelineStartTc = '01:00:00:00' } = {}) {
  const rows = parseRfc4180Rows(content);
  const warnings = [];
  if (!rows.length) return { markers: [], warnings: ['CSV file is empty.'] };

  const headers = rows[0].map((h) => String(h || '').trim().toLowerCase());
  const idxOf = (...names) => headers.findIndex((h) => names.includes(h));

  const codeCol = idxOf('shortcode', 'short_code', 'id', 'code');
  const tcCol = idxOf('timecode', 'record in', 'in', 'tc', 'start');
  const secCol = idxOf('seconds', 'time_seconds');
  const nameCol = idxOf('marker name', 'name', 'title');
  const commentCol = idxOf('comment', 'notes', 'description', 'note', 'editor note');
  const transcriptCol = idxOf('voicetranscript', 'voice_transcript', 'transcript');

  if (tcCol === -1 && secCol === -1) {
    return { markers: [], warnings: ['CSV must include a Timecode, Record In, In, or Seconds column.'] };
  }

  const markers = [];
  for (let r = 1; r < rows.length; r++) {
    const cols = rows[r];
    const tcVal = tcCol >= 0 ? String(cols[tcCol] || '').trim() : '';
    const secRaw = secCol >= 0 ? String(cols[secCol] || '').trim() : '';
    let seconds = null;
    let clampedNegative = false;
    let timecode = tcVal;

    if (tcVal) {
      const conv = smpteToSeconds(tcVal, { fps, timelineStartTc });
      if (conv.ok) {
        seconds = conv.seconds;
        clampedNegative = conv.clampedNegative;
        if (clampedNegative) {
          warnings.push(`Row ${r + 1}: Timecode ${tcVal} is before start ${timelineStartTc}; clamped to 00:00.`);
        }
      } else if (secRaw !== '' && Number.isFinite(Number(secRaw))) {
        seconds = Math.max(0, Number(Number(secRaw).toFixed(3)));
      } else {
        warnings.push(`Row ${r + 1}: ${conv.error}`);
        continue;
      }
    } else if (secRaw !== '' && Number.isFinite(Number(secRaw))) {
      seconds = Math.max(0, Number(Number(secRaw).toFixed(3)));
      timecode = secondsToSmpte(seconds, { fps, timelineStartTc });
    } else {
      warnings.push(`Row ${r + 1}: Missing timecode/seconds value.`);
      continue;
    }

    const codeCell = codeCol >= 0 ? String(cols[codeCol] || '').trim() : '';
    const name = nameCol >= 0 ? String(cols[nameCol] || '').trim() : '';
    const comment = commentCol >= 0 ? String(cols[commentCol] || '').trim() : '';
    const transcript = transcriptCol >= 0 ? String(cols[transcriptCol] || '').trim() : '';
    const combined = [codeCell, name, comment, transcript].filter(Boolean).join(' ').trim();
    const shortCode = extractShortCode(combined) || (/^c[1-9][0-9]*$/i.test(codeCell) ? codeCell.toLowerCase() : '');

    markers.push({
      line: r + 1,
      timecode,
      seconds,
      clampedNegative,
      shortCode,
      name,
      notes: comment || transcript,
      rawText: [name, comment].filter(Boolean).join(' ').trim() || transcript
    });
  }

  return { markers, warnings };
}

function normCmp(str = '') {
  return String(str || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normLooseCmp(str = '') {
  return String(str || '')
    .replace(/\|/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[.,!?;:'"()[\]{}\-—–…/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function stripShortCodePrefix(str = '') {
  return String(str || '')
    .replace(/\[#c[1-9][0-9]*\]\s*/gi, '')
    .replace(/\[GENERAL\]\s*/gi, '')
    .trim();
}

function stripLeadingAuthorPrefix(str = '', comment = null) {
  const cleaned = stripShortCodePrefix(str);
  const candidates = [comment?.author_name, comment?.guest_name, 'Guest']
    .map((v) => String(v || '').trim())
    .filter(Boolean);
  const lower = cleaned.toLowerCase();
  for (const author of candidates) {
    const prefix = `${author.toLowerCase()}:`;
    if (lower.startsWith(prefix)) {
      return cleaned.slice(prefix.length).trim();
    }
  }
  return cleaned;
}

function collectKnownCommentTexts(comment, childReplies = []) {
  const texts = [];
  const push = (val) => {
    const clean = String(val || '').trim();
    if (clean) texts.push(clean);
  };

  const body = String(comment?.body || '').trim();
  const transcript = String(comment?.voice_note_transcript || '').trim();
  const transcriptEn = String(comment?.transcript_en || '').trim();
  const origNote = pickNoteText(comment, 'original');
  const origNoteEn = pickNoteText(comment, 'english');

  push(body);
  push(transcript);
  push(transcriptEn);
  push(origNote);
  push(origNoteEn);
  push(buildExportMarkerText(comment, { language: 'original' }));
  push(buildExportMarkerText(comment, { language: 'english' }));
  push(buildExportMarkerText(comment, { isGeneral: true, language: 'original' }));
  push(buildExportMarkerText(comment, { isGeneral: true, language: 'english' }));

  const authors = [...new Set([comment?.author_name, comment?.guest_name, 'Guest'].map((v) => String(v || '').trim()).filter(Boolean))];
  for (const base of [origNote, origNoteEn, body, transcript, transcriptEn]) {
    if (!base) continue;
    push(stripEdlPipes(base));
    for (const author of authors) {
      const prefixed = `${author}: ${base}`;
      push(prefixed);
      if (comment?.short_code) push(`[#${comment.short_code}] ${prefixed}`);
    }
  }

  for (const r of childReplies || []) {
    push(r?.body);
    push(r?.voice_note_transcript);
    push(r?.transcript_en);
  }

  return [...new Set(texts)];
}

/**
 * Extracts only the NEW text added by the editor relative to the original exported comment
 * (including its English translation and existing replies).
 * Prevents translation echoes and false auto-resolves.
 */
function extractEditorDelta(marker, matched, childReplies = []) {
  const knownTexts = collectKnownCommentTexts(matched, childReplies);
  const knownNormSet = new Set();
  const knownLooseSet = new Set();
  for (const t of knownTexts) {
    const n = normCmp(t);
    const nNoCode = normCmp(stripShortCodePrefix(t));
    const l = normLooseCmp(stripShortCodePrefix(t));
    const lNoAuthor = normLooseCmp(stripLeadingAuthorPrefix(t, matched));
    if (n) knownNormSet.add(n);
    if (nNoCode) knownNormSet.add(nNoCode);
    if (l) knownLooseSet.add(l);
    if (lNoAuthor) knownLooseSet.add(lNoAuthor);
  }

  const matchesKnown = (value = '') => {
    const clean = String(value || '').trim();
    if (!clean) return true;
    const n = normCmp(clean);
    const nNoCode = normCmp(stripShortCodePrefix(clean));
    const l = normLooseCmp(stripShortCodePrefix(clean));
    const lNoAuthor = normLooseCmp(stripLeadingAuthorPrefix(clean, matched));
    return (
      knownNormSet.has(n) ||
      knownNormSet.has(nNoCode) ||
      (l && knownLooseSet.has(l)) ||
      (lNoAuthor && knownLooseSet.has(lNoAuthor))
    );
  };

  const nameNorm = normCmp(marker.name);
  const notesNorm = normCmp(marker.notes);
  const rawNorm = normCmp(marker.rawText);
  const expNameNorm = normCmp(buildExportMarkerName(matched));
  const expNameGenNorm = normCmp(buildExportMarkerName(matched, { isGeneral: true }));
  const codeOnly = matched?.short_code ? `[#${String(matched.short_code).toLowerCase()}]` : '';

  // Unchanged exact or loose match (original, English translation, or existing reply)
  if (!notesNorm && (matchesKnown(marker.rawText) || matchesKnown(marker.name))) {
    return { changed: false, editorNote: '' };
  }
  if (
    notesNorm &&
    matchesKnown(marker.notes) &&
    (!nameNorm ||
      matchesKnown(marker.name) ||
      nameNorm === expNameNorm ||
      nameNorm === expNameGenNorm ||
      (codeOnly && nameNorm === codeOnly))
  ) {
    return { changed: false, editorNote: '' };
  }

  // Case 1: Resolve put editor feedback in separate Notes field (different from any known text)
  if (marker.notes && !matchesKnown(marker.notes)) {
    const strippedNotes = stripLeadingAuthorPrefix(marker.notes, matched);
    if (strippedNotes && !matchesKnown(strippedNotes)) {
      return { changed: true, editorNote: String(marker.notes).trim() };
    }
  }

  // Case 2: Editor appended suffix after a known prefix (raw, translated, or author-prefixed)
  const candidate = String(marker.name || marker.rawText || '').trim();
  const candNorm = normCmp(candidate);
  const sortedBases = [...knownTexts].sort((a, b) => b.length - a.length);
  for (const base of sortedBases) {
    const baseClean = String(base || '').trim();
    if (!baseClean) continue;
    const baseNorm = normCmp(baseClean);
    if (candNorm.startsWith(baseNorm) && candidate.length > baseClean.length) {
      const suffix = candidate.slice(baseClean.length).replace(/^[\s—–\-:|,/]+/, '').trim();
      if (suffix && !matchesKnown(suffix)) {
        return { changed: true, editorNote: suffix };
      }
      if (!suffix || matchesKnown(suffix)) {
        return { changed: false, editorNote: '' };
      }
    }
  }

  // Case 2b: Separator-based fallback with loose punctuation normalization
  const sepParts = stripShortCodePrefix(candidate).split(/\s*(?:\||[\r\n]+|\s[—–]\s|\s-\s)\s*/).filter(Boolean);
  if (sepParts.length > 1) {
    for (let i = 1; i < sepParts.length; i++) {
      const head = sepParts.slice(0, i).join(' ');
      const tail = sepParts.slice(i).join(' | ').trim();
      if (matchesKnown(head)) {
        if (tail && !matchesKnown(tail)) {
          return { changed: true, editorNote: tail };
        }
        return { changed: false, editorNote: '' };
      }
    }
  }

  // Case 3: Replaced marker text entirely (must not match any original/translated/reply text loosely)
  const cleaned = stripShortCodePrefix(candidate);
  if (cleaned && !matchesKnown(cleaned)) {
    return { changed: true, editorNote: cleaned };
  }

  return { changed: false, editorNote: '' };
}

function isStandaloneDone(text = '') {
  const t = String(text || '').trim();
  if (!t) return false;
  return /\bdone\b/i.test(t) || /^done[.!]?$/i.test(t);
}

export function classifyMarkerImport({
  parsedMarkers = [],
  existingComments = [],
  newCommentVisibility = 'team_only'
} = {}) {
  const vis = newCommentVisibility === 'public' ? 'public' : 'team_only';
  const byCode = new Map();
  const topLevelComments = [];
  const repliesByParent = new Map();
  const replyObjsByParent = new Map();
  const existingImports = new Set();
  const matchedIds = new Set();

  for (const c of existingComments || []) {
    if (!c) continue;
    if (!c.parent_id) {
      topLevelComments.push(c);
      if (c.short_code) {
        byCode.set(String(c.short_code).toLowerCase(), c);
      }
    }
    if (c.parent_id) {
      if (!repliesByParent.has(c.parent_id)) repliesByParent.set(c.parent_id, new Set());
      if (!replyObjsByParent.has(c.parent_id)) replyObjsByParent.set(c.parent_id, []);
      repliesByParent.get(c.parent_id).add(normLooseCmp(c.body));
      if (c.voice_note_transcript) repliesByParent.get(c.parent_id).add(normLooseCmp(c.voice_note_transcript));
      if (c.transcript_en) repliesByParent.get(c.parent_id).add(normLooseCmp(c.transcript_en));
      replyObjsByParent.get(c.parent_id).push(c);
    }
    if (!c.parent_id && c.author_type === 'editor_import') {
      const secKey = Math.round(Number(c.timecode_seconds || 0));
      existingImports.add(`${secKey}:${normLooseCmp(c.body)}`);
    }
  }

  const matchesCommentLoose = (comment, needleLoose) => {
    if (!needleLoose) return false;
    const candidates = [
      comment?.body,
      comment?.voice_note_transcript,
      comment?.transcript_en,
      pickNoteText(comment, 'original'),
      pickNoteText(comment, 'english')
    ]
      .map((v) => normLooseCmp(v))
      .filter(Boolean);
    return candidates.some((cand) => needleLoose === cand || needleLoose.includes(cand) || cand.includes(needleLoose));
  };

  const findMatchForMarker = (marker) => {
    // 1) Backward compatibility: explicit [#cN] code from older exports
    if (marker.shortCode && byCode.has(marker.shortCode)) {
      return byCode.get(marker.shortCode);
    }

    // 2) Timestamp matching within 1.0s tolerance (preferring matching text if multiple nearby)
    const sec = Number(marker.seconds);
    const cleanedMarkerLoose = normLooseCmp(stripShortCodePrefix(marker.notes || marker.name || marker.rawText || ''));
    if (Number.isFinite(sec)) {
      const nearby = topLevelComments
        .filter((c) => c.timecode_seconds !== null && c.timecode_seconds !== undefined && !matchedIds.has(c.id))
        .map((c) => ({ comment: c, diff: Math.abs(Number(c.timecode_seconds) - sec) }))
        .filter((item) => item.diff <= 1.0)
        .sort((a, b) => a.diff - b.diff);
      if (nearby.length) {
        const textHit = nearby.find(({ comment }) => matchesCommentLoose(comment, cleanedMarkerLoose));
        return (textHit || nearby[0]).comment;
      }
    }

    // 3) Punctuation-insensitive exact/translated text fallback against unmatched top-level comments
    if (cleanedMarkerLoose) {
      const exactHit = topLevelComments.find((c) => {
        if (matchedIds.has(c.id)) return false;
        const candidates = [
          c.body,
          c.voice_note_transcript,
          c.transcript_en,
          pickNoteText(c, 'original'),
          pickNoteText(c, 'english')
        ]
          .map((v) => normLooseCmp(v))
          .filter(Boolean);
        return candidates.includes(cleanedMarkerLoose);
      });
      if (exactHit) return exactHit;
    }

    return null;
  };

  const toResolve = [];
  const toReply = [];
  const toCreate = [];
  const skipped = [];

  for (const marker of parsedMarkers || []) {
    const matched = findMatchForMarker(marker);
    if (matched) {
      matchedIds.add(matched.id);
      const childReplies = replyObjsByParent.get(matched.id) || [];
      const delta = extractEditorDelta(marker, matched, childReplies);
      if (!delta.changed || !delta.editorNote) {
        skipped.push({ marker, shortCode: matched.short_code || '', reason: 'Unchanged from exported marker' });
        continue;
      }
      const existingReplies = repliesByParent.get(matched.id) || new Set();
      if (isStandaloneDone(delta.editorNote)) {
        if (matched.resolved) {
          skipped.push({ marker, shortCode: matched.short_code || '', reason: 'Already resolved' });
          continue;
        }
        toResolve.push({
          commentId: matched.id,
          shortCode: matched.short_code || '',
          timecode: marker.timecode,
          originalBody: matched.body || matched.voice_note_transcript || '',
          visibility: matched.visibility || 'public',
          editorNote: delta.editorNote
        });
      } else {
        if (existingReplies.has(normLooseCmp(delta.editorNote))) {
          skipped.push({ marker, shortCode: matched.short_code || '', reason: 'Reply already imported' });
          continue;
        }
        toReply.push({
          commentId: matched.id,
          shortCode: matched.short_code || '',
          timecode: marker.timecode,
          originalBody: matched.body || matched.voice_note_transcript || '',
          visibility: matched.visibility || 'public',
          editorNote: delta.editorNote
        });
      }
      continue;
    }

    // Unmatched marker -> new locked Editor Comment
    const body = stripShortCodePrefix(marker.notes || marker.name || marker.rawText || '').trim();
    if (!body) {
      skipped.push({ marker, shortCode: marker.shortCode || '', reason: 'Empty marker text' });
      continue;
    }
    const sec = Math.max(0, Number(marker.seconds) || 0);
    const dupKey = `${Math.round(sec)}:${normLooseCmp(body)}`;
    if (existingImports.has(dupKey)) {
      skipped.push({ marker, shortCode: marker.shortCode || '', reason: 'Duplicate editor import' });
      continue;
    }
    existingImports.add(dupKey);
    toCreate.push({
      timecode: marker.timecode,
      timecodeSeconds: Number(sec.toFixed(3)),
      visibility: vis,
      body,
      clampedNegative: Boolean(marker.clampedNegative)
    });
  }

  return { toResolve, toReply, toCreate, skipped };
}
