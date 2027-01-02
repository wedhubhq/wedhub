// Native Node crypto AWS SigV4 handler for private Cloudflare R2 storage,
// multipart direct video uploads, R2 voice notes, signed streaming URLs,
// and hard per-workspace storage quotas (Free: 5 GB / 90d, Pro: 100 GB / Indefinite).
// Zero heavy SDK dependencies; routed through session-touch.js and public.js
// to stay within Vercel Hobby's 12-function limit.
import crypto from 'node:crypto';
import { jsonResponse } from '../_lib/curatorAuth.js';
import { appendActivityLog, resolveMemberCapabilities } from './_rolesHandler.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

export const FREE_STORAGE_LIMIT_BYTES = 5 * GB;
export const PRO_STORAGE_LIMIT_BYTES = 100 * GB;
export const FREE_RETENTION_DAYS = 90;
export const MAX_VIDEO_FILE_BYTES = 15 * GB;
export const MAX_VOICE_FILE_BYTES = 25 * MB;
export const MULTIPART_PART_SIZE_BYTES = 16 * MB;
export const PLAYBACK_URL_TTL_SECONDS = 7200;
export const UPLOAD_PART_URL_TTL_SECONDS = 900;
const MAX_SIGN_BATCH = 100;

export const ALLOWED_VIDEO_MIMES = new Map([
  ['video/mp4', 'mp4'],
  ['video/quicktime', 'mov'],
  ['video/webm', 'webm'],
  ['video/x-m4v', 'm4v']
]);

export const ALLOWED_VOICE_MIMES = new Map([
  ['audio/webm', 'webm'],
  ['audio/mp4', 'm4a'],
  ['audio/x-m4a', 'm4a'],
  ['audio/mpeg', 'mp3'],
  ['audio/ogg', 'ogg'],
  ['audio/wav', 'wav'],
  ['audio/x-wav', 'wav']
]);

const PRO_PLAN_KEYS = new Set([
  'studio_paid',
  'studio_pro',
  'studio_trial',
  'individual_paid',
  'freelancer_pro',
  'individual_pro'
]);

export const R2_ACTIONS = new Set([
  'r2_get_storage_usage',
  'r2_init_video_upload',
  'r2_sign_parts',
  'r2_complete_video_upload',
  'r2_abort_video_upload',
  'r2_get_playback_url',
  'r2_init_voice_upload',
  'r2_complete_voice_upload',
  'r2_sign_voice_urls',
  'r2_purge_expired_free_assets',
  'drive_stream_url',
  'import_from_drive',
  'init_drive_import',
  'complete_drive_import'
]);

export const DRIVE_FILE_ID_RE = /^[A-Za-z0-9_-]{10,120}$/;

const VIDEO_MIME_TO_EXT = new Map([
  ['video/mp4', 'mp4'],
  ['video/quicktime', 'mov'],
  ['video/webm', 'webm'],
  ['video/x-m4v', 'm4v']
]);

export function extractGoogleDriveFileId(raw = '', { allowBareId = true } = {}) {
  const input = String(raw || '').trim();
  if (!input) return '';
  if (allowBareId && DRIVE_FILE_ID_RE.test(input) && !input.includes('/') && !input.includes('?')) {
    return input;
  }
  let u;
  try {
    u = new URL(input);
  } catch {
    return '';
  }
  const host = u.hostname.toLowerCase();
  if (
    host !== 'drive.google.com' &&
    host !== 'www.drive.google.com' &&
    host !== 'drive.usercontent.google.com' &&
    host !== 'docs.google.com'
  ) {
    return '';
  }
  const dMatch = u.pathname.match(/\/file\/d\/([A-Za-z0-9_-]{10,120})/);
  if (dMatch) return dMatch[1];
  const dGenericMatch = u.pathname.match(/\/d\/([A-Za-z0-9_-]{10,120})/);
  if (dGenericMatch) return dGenericMatch[1];
  const qId = String(u.searchParams.get('id') || '').trim();
  if (DRIVE_FILE_ID_RE.test(qId)) return qId;
  return '';
}

export function readDriveProxyConfig() {
  const rawUrl = String(process.env.DRIVE_PROXY_URL || '').trim().replace(/\/+$/, '');
  let url = '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        url = parsed.origin;
      }
    } catch {
      url = '';
    }
  }
  const secret = String(process.env.DRIVE_PROXY_SECRET || '').trim();
  return {
    url,
    secret,
    configured: Boolean(url && secret)
  };
}

export function signDriveStreamToken({
  fileId = '',
  secret = '',
  ttlSeconds = PLAYBACK_URL_TTL_SECONDS,
  nowSec = Math.floor(Date.now() / 1000)
} = {}) {
  const cleanId = String(fileId || '').trim();
  const cleanSecret = String(secret || '').trim();
  if (!DRIVE_FILE_ID_RE.test(cleanId) || !cleanSecret) return '';
  const exp = Math.floor(nowSec + Math.max(60, Number(ttlSeconds) || PLAYBACK_URL_TTL_SECONDS));
  const payloadB64 = Buffer.from(JSON.stringify({ fileId: cleanId, exp }), 'utf8').toString('base64url');
  const sigB64 = crypto.createHmac('sha256', cleanSecret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

export function signDriveImportToken({
  fileId = '',
  r2Key = '',
  maxBytes = 0,
  secret = '',
  ttlSeconds = 1800,
  nowSec = Math.floor(Date.now() / 1000)
} = {}) {
  const cleanId = String(fileId || '').trim();
  const cleanKey = sanitizeObjectKey(r2Key);
  const cleanMaxBytes = Math.floor(Number(maxBytes));
  const cleanSecret = String(secret || '').trim();
  if (
    !DRIVE_FILE_ID_RE.test(cleanId) ||
    !cleanKey ||
    !cleanKey.startsWith('workspaces/') ||
    !Number.isFinite(cleanMaxBytes) ||
    cleanMaxBytes <= 0 ||
    !cleanSecret
  ) {
    return '';
  }
  const exp = Math.floor(nowSec + Math.max(60, Number(ttlSeconds) || 1800));
  const payloadB64 = Buffer.from(
    JSON.stringify({ fileId: cleanId, r2Key: cleanKey, maxBytes: cleanMaxBytes, exp }),
    'utf8'
  ).toString('base64url');
  const sigB64 = crypto.createHmac('sha256', cleanSecret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

export function buildSignedDriveProxyStreamUrl(
  fileId,
  proxyCfg = readDriveProxyConfig(),
  ttlSeconds = PLAYBACK_URL_TTL_SECONDS
) {
  if (!proxyCfg?.configured) return '';
  const token = signDriveStreamToken({ fileId, secret: proxyCfg.secret, ttlSeconds });
  if (!token) return '';
  return `${proxyCfg.url}/stream?token=${encodeURIComponent(token)}`;
}

export function readR2Config() {
  const accountId = String(process.env.R2_ACCOUNT_ID || '').trim();
  const accessKeyId = String(process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = String(process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucket = String(process.env.R2_BUCKET_NAME || '').trim();
  const host = accountId ? `${accountId}.r2.cloudflarestorage.com` : '';
  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    host,
    endpoint: host ? `https://${host}` : '',
    region: 'auto',
    service: 's3'
  };
}

export function isR2Configured(r2 = readR2Config()) {
  return Boolean(r2.accountId && r2.accessKeyId && r2.secretAccessKey && r2.bucket);
}

function rfc3986Encode(str = '') {
  return encodeURIComponent(String(str)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeObjectKey(objectKey = '') {
  return String(objectKey || '')
    .split('/')
    .map((seg) => rfc3986Encode(seg))
    .join('/');
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function getSigV4Dates(now = new Date()) {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso, // YYYYMMDDTHHMMSSZ
    dateStamp: iso.slice(0, 8) // YYYYMMDD
  };
}

function deriveSigningKey(secretAccessKey, dateStamp, region = 'auto', service = 's3') {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function asciiCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildCanonicalQuery(queryObj = {}) {
  const entries = [];
  for (const [k, v] of Object.entries(queryObj || {})) {
    if (v === undefined || v === null) continue;
    entries.push([rfc3986Encode(k), rfc3986Encode(String(v))]);
  }
  // AWS SigV4 requires strict ASCII code-point sorting (uppercase 'X' before lowercase 'p'/'u'),
  // NOT localeCompare which sorts case-insensitively and breaks UploadPart signatures.
  entries.sort((a, b) => (a[0] === b[0] ? asciiCompare(a[1], b[1]) : asciiCompare(a[0], b[0])));
  return entries.map(([k, v]) => `${k}=${v}`).join('&');
}

function sanitizeObjectKey(key = '') {
  const s = String(key || '').trim();
  if (
    !s ||
    s.startsWith('/') ||
    s.includes('..') ||
    s.includes('\\') ||
    s.includes('//') ||
    /%2e|%2f|%5c/i.test(s) ||
    /[\x00-\x1f\x7f]/.test(s) ||
    /^https?:/i.test(s)
  ) {
    return '';
  }
  return s;
}

export function normalizeBaseMime(raw = '') {
  return String(raw || '').split(';')[0].trim().toLowerCase();
}

export function presignR2Url({
  method = 'GET',
  objectKey = '',
  query = {},
  signedHeaders = {},
  expiresIn = PLAYBACK_URL_TTL_SECONDS,
  r2 = readR2Config(),
  now = new Date()
} = {}) {
  if (!isR2Configured(r2)) return '';
  const cleanKey = sanitizeObjectKey(objectKey);
  if (!cleanKey) return '';

  const { amzDate, dateStamp } = getSigV4Dates(now);
  const credentialScope = `${dateStamp}/${r2.region}/${r2.service}/aws4_request`;

  const hdrs = { host: r2.host };
  for (const [k, v] of Object.entries(signedHeaders || {})) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      hdrs[k.toLowerCase().trim()] = String(v).trim();
    }
  }
  const signedHeaderKeys = Object.keys(hdrs).sort();
  const signedHeadersStr = signedHeaderKeys.join(';');
  const canonicalHeaders = signedHeaderKeys.map((k) => `${k}:${hdrs[k]}\n`).join('');

  const fullQuery = {
    ...query,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${r2.accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(Math.max(1, Math.min(604800, Math.floor(Number(expiresIn) || 3600)))),
    'X-Amz-SignedHeaders': signedHeadersStr
  };
  const canonicalQuery = buildCanonicalQuery(fullQuery);
  const canonicalUri = `/${rfc3986Encode(r2.bucket)}/${encodeObjectKey(cleanKey)}`;

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeadersStr,
    'UNSIGNED-PAYLOAD'
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n');

  const signingKey = deriveSigningKey(r2.secretAccessKey, dateStamp, r2.region, r2.service);
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  return `${r2.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export function signR2GetUrl(objectKey, expiresIn = PLAYBACK_URL_TTL_SECONDS, r2 = readR2Config()) {
  if (!isR2Configured(r2) || !objectKey) return '';
  return presignR2Url({ method: 'GET', objectKey, expiresIn, r2 });
}

export async function r2SignedRequest({
  method = 'GET',
  objectKey = '',
  query = {},
  body = '',
  contentType = '',
  r2 = readR2Config(),
  now = new Date()
} = {}) {
  if (!isR2Configured(r2)) {
    return { ok: false, status: 500, text: 'R2 storage is not configured.' };
  }
  const cleanKey = sanitizeObjectKey(objectKey);
  if (!cleanKey) {
    return { ok: false, status: 400, text: 'Invalid object key.' };
  }

  const { amzDate, dateStamp } = getSigV4Dates(now);
  const credentialScope = `${dateStamp}/${r2.region}/${r2.service}/aws4_request`;
  const payloadBuf = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body || []);
  const payloadHash = sha256Hex(payloadBuf);

  const hdrs = {
    host: r2.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate
  };
  if (contentType) hdrs['content-type'] = contentType;
  if (payloadBuf.length > 0) hdrs['content-length'] = String(payloadBuf.length);

  const signedHeaderKeys = Object.keys(hdrs).sort();
  const signedHeadersStr = signedHeaderKeys.join(';');
  const canonicalHeaders = signedHeaderKeys.map((k) => `${k}:${hdrs[k]}\n`).join('');
  const canonicalQuery = buildCanonicalQuery(query);
  const canonicalUri = `/${rfc3986Encode(r2.bucket)}/${encodeObjectKey(cleanKey)}`;

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeadersStr,
    payloadHash
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n');

  const signingKey = deriveSigningKey(r2.secretAccessKey, dateStamp, r2.region, r2.service);
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  const fetchHeaders = {
    ...hdrs,
    Authorization: `AWS4-HMAC-SHA256 Credential=${r2.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeadersStr}, Signature=${signature}`
  };
  delete fetchHeaders.host;

  const url = `${r2.endpoint}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`;
  const hasBody = method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD' && payloadBuf.length > 0;
  const res = await fetch(url, {
    method: method.toUpperCase(),
    headers: fetchHeaders,
    ...(hasBody ? { body: payloadBuf } : {})
  }).catch((err) => ({ ok: false, status: 502, text: async () => err?.message || 'R2 network error' }));

  const text = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
  return { ok: Boolean(res.ok), status: res.status || 0, text };
}

function escapeXml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function extractUploadIdFromXml(xml = '') {
  const m = String(xml || '').match(/<UploadId>([^<]+)<\/UploadId>/i);
  return m ? m[1].trim() : '';
}

function normalizeReviewPlanKey(raw = '') {
  const k = String(raw || '').trim().toLowerCase();
  if (k === 'studio_paid' || k === 'studio_pro' || k === 'studio_trial') return 'studio_pro';
  if (k === 'individual_paid' || k === 'freelancer_pro' || k === 'individual_pro') return 'freelancer_pro';
  return 'freelancer_basic';
}

function getReviewPlanLabel(planKey = '') {
  if (planKey === 'studio_pro') return 'Studio Pro';
  if (planKey === 'freelancer_pro') return 'Solo (Pro)';
  return 'Solo (Basic)';
}

export function resolveReviewPlanFromSources({ ws = null, cust = null, profile = null, nowMs = Date.now() } = {}) {
  const wsName = String(ws?.name || '').trim().toLowerCase();
  const profRole = String(profile?.role || '').trim().toLowerCase();

  let custPlan = '';
  if (cust && String(cust?.status || 'active').trim().toLowerCase() === 'active') {
    const isBetaExpired =
      String(cust?.billing_cycle || '').trim().toLowerCase() === 'beta' &&
      cust?.beta_end_at &&
      new Date(cust.beta_end_at).getTime() <= nowMs;
    if (!isBetaExpired && cust?.plan_key) {
      custPlan = normalizeReviewPlanKey(cust.plan_key);
    }
  }

  const wsExpired =
    Boolean(ws?.plan_expires_at) &&
    new Date(ws.plan_expires_at).getTime() <= nowMs;
  const wsMappedPlan = !wsExpired && ws?.plan ? normalizeReviewPlanKey(ws.plan) : 'freelancer_basic';

  let planKey = 'freelancer_basic';
  if (profRole === 'wedhub_admin' || wsName === 'vedhas studios') {
    planKey = 'studio_pro';
  } else if (custPlan === 'studio_pro' || custPlan === 'freelancer_pro') {
    planKey = custPlan;
  } else if (wsMappedPlan === 'studio_pro' || wsMappedPlan === 'freelancer_pro') {
    planKey = wsMappedPlan;
  }

  return {
    planKey,
    planLabel: getReviewPlanLabel(planKey),
    isPro: planKey === 'studio_pro' || planKey === 'freelancer_pro'
  };
}

export async function resolveWorkspaceQuota(config, workspaceId, uid, profile, helpers) {
  const { restGet } = helpers;
  if (!workspaceId) {
    return {
      tier: 'free',
      planKey: 'freelancer_basic',
      planLabel: 'Solo (Basic)',
      limitBytes: FREE_STORAGE_LIMIT_BYTES,
      retentionDays: FREE_RETENTION_DAYS,
      usedBytes: 0
    };
  }

  const [wsRes, custRes, objRes] = await Promise.all([
    restGet(config, `workspaces?id=eq.${encodeURIComponent(workspaceId)}&select=id,name,plan,plan_status,plan_expires_at&limit=1`),
    uid
      ? restGet(config, `review_customers?user_id=eq.${encodeURIComponent(uid)}&select=plan_key,status,billing_cycle,beta_end_at,coupon_code&limit=1`)
      : Promise.resolve({ ok: true, data: [] }),
    restGet(
      config,
      `review_storage_objects?workspace_id=eq.${encodeURIComponent(workspaceId)}&asset_kind=eq.video&status=in.(uploading,ready)&select=size_bytes&limit=5000`
    )
  ]);

  const ws = Array.isArray(wsRes.data) ? wsRes.data[0] || null : null;
  const cust = Array.isArray(custRes.data) ? custRes.data[0] || null : null;
  const { planKey, planLabel, isPro } = resolveReviewPlanFromSources({ ws, cust, profile });

  const usedBytes = (Array.isArray(objRes.data) ? objRes.data : []).reduce(
    (sum, row) => sum + Math.max(0, Number(row?.size_bytes) || 0),
    0
  );

  return {
    tier: isPro ? 'pro' : 'free',
    planKey,
    planLabel,
    limitBytes: isPro ? PRO_STORAGE_LIMIT_BYTES : FREE_STORAGE_LIMIT_BYTES,
    retentionDays: isPro ? null : FREE_RETENTION_DAYS,
    usedBytes
  };
}

function computeExpiresAtIso(retentionDays) {
  if (!retentionDays || !Number.isFinite(retentionDays)) return null;
  return new Date(Date.now() + retentionDays * 86400_000).toISOString();
}

export async function deleteR2ObjectsForKeys(
  config,
  { workspaceId = '', storageObjectIds = [], objectKeys = [] } = {},
  helpers,
  r2 = readR2Config()
) {
  if (!workspaceId) return { deletedCount: 0 };
  const keySet = new Set();
  for (const raw of Array.isArray(objectKeys) ? objectKeys : []) {
    const clean = sanitizeObjectKey(raw);
    if (clean && clean.startsWith(`workspaces/${workspaceId}/`)) {
      keySet.add(clean);
    }
  }
  const idSet = new Set(
    (Array.isArray(storageObjectIds) ? storageObjectIds : [])
      .map((id) => String(id || '').trim())
      .filter((id) => UUID_RE.test(id))
  );

  // Also resolve any storage object rows matching those keys so status stays accurate
  for (const key of keySet) {
    const resByKey = await helpers.restGet(
      config,
      `review_storage_objects?workspace_id=eq.${encodeURIComponent(workspaceId)}&object_key=eq.${encodeURIComponent(key)}&status=in.(uploading,ready)&select=id,object_key&limit=10`
    );
    if (Array.isArray(resByKey?.data)) {
      for (const r of resByKey.data) {
        if (r?.id) idSet.add(r.id);
        if (r?.object_key && r.object_key.startsWith(`workspaces/${workspaceId}/`)) {
          keySet.add(r.object_key);
        }
      }
    }
  }

  let deletedCount = 0;
  for (const key of keySet) {
    if (isR2Configured(r2)) {
      // Missing / 404 R2 objects are treated as already deleted
      await r2SignedRequest({ method: 'DELETE', objectKey: key, r2 }).catch(() => null);
    }
    deletedCount += 1;
  }

  for (const rowId of idSet) {
    await helpers
      .restPatch(
        config,
        `review_storage_objects?id=eq.${encodeURIComponent(rowId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
        { status: 'deleted' }
      )
      .catch(() => null);
  }

  return { deletedCount };
}

export async function deleteR2ObjectsForProject(config, projectId, helpers, r2 = readR2Config()) {
  if (!projectId) return { deletedCount: 0 };
  const objRes = await helpers.restGet(
    config,
    `review_storage_objects?project_id=eq.${encodeURIComponent(projectId)}&status=in.(uploading,ready)&select=id,object_key&limit=500`
  );
  const rows = Array.isArray(objRes.data) ? objRes.data : [];
  if (!rows.length) return { deletedCount: 0 };

  for (const row of rows) {
    if (isR2Configured(r2) && row.object_key) {
      await r2SignedRequest({ method: 'DELETE', objectKey: row.object_key, r2 }).catch(() => null);
    }
    await helpers.restPatch(config, `review_storage_objects?id=eq.${encodeURIComponent(row.id)}`, {
      status: 'deleted'
    });
  }
  return { deletedCount: rows.length };
}

export async function deleteR2ObjectsForVersion(
  config,
  { versionId, objectKey = '', extraObjectKeys = [], workspaceId = '' } = {},
  helpers,
  r2 = readR2Config()
) {
  const seenKeys = new Set();
  const rows = [];
  if (versionId && workspaceId) {
    const resByVer = await helpers.restGet(
      config,
      `review_storage_objects?workspace_id=eq.${encodeURIComponent(workspaceId)}&version_id=eq.${encodeURIComponent(versionId)}&status=in.(uploading,ready)&select=id,object_key&limit=50`
    );
    if (Array.isArray(resByVer?.data)) {
      for (const r of resByVer.data) {
        if (r?.id) rows.push(r);
        if (r?.object_key) seenKeys.add(r.object_key);
      }
    }
  }
  const candidateKeys = [objectKey, ...(Array.isArray(extraObjectKeys) ? extraObjectKeys : [])]
    .map((k) => sanitizeObjectKey(k))
    .filter(Boolean);
  for (const key of candidateKeys) {
    if (seenKeys.has(key) || !workspaceId || !key.startsWith(`workspaces/${workspaceId}/`)) continue;
    const resByKey = await helpers.restGet(
      config,
      `review_storage_objects?workspace_id=eq.${encodeURIComponent(workspaceId)}&object_key=eq.${encodeURIComponent(key)}&status=in.(uploading,ready)&select=id,object_key&limit=10`
    );
    if (Array.isArray(resByKey?.data)) {
      for (const r of resByKey.data) {
        if (r?.id && !rows.some((x) => x.id === r.id)) rows.push(r);
        if (r?.object_key) seenKeys.add(r.object_key);
      }
    }
  }

  let deletedCount = 0;
  for (const row of rows) {
    if (isR2Configured(r2) && row.object_key) {
      await r2SignedRequest({ method: 'DELETE', objectKey: row.object_key, r2 }).catch(() => null);
    }
    await helpers.restPatch(config, `review_storage_objects?id=eq.${encodeURIComponent(row.id)}`, {
      status: 'deleted'
    });
    deletedCount += 1;
  }

  for (const key of candidateKeys) {
    if (seenKeys.has(key) || !workspaceId || !key.startsWith(`workspaces/${workspaceId}/`)) continue;
    seenKeys.add(key);
    if (isR2Configured(r2)) {
      await r2SignedRequest({ method: 'DELETE', objectKey: key, r2 }).catch(() => null);
      deletedCount += 1;
    }
  }

  return { deletedCount };
}

export async function attachR2PlaybackUrlsToVersions(versions = [], r2 = readR2Config()) {
  const list = Array.isArray(versions) ? versions : [];
  if (!isR2Configured(r2)) return list;
  return list.map((v) => {
    const key = v?.r2_object_key || (v?.storage_provider === 'r2' ? v?.storage_key : '');
    if (!key) return v;
    const playbackUrl = signR2GetUrl(key, PLAYBACK_URL_TTL_SECONDS, r2);
    return playbackUrl ? { ...v, playback_url: playbackUrl } : v;
  });
}

export async function attachR2VoiceUrlsToComments(comments = [], r2 = readR2Config()) {
  const list = Array.isArray(comments) ? comments : [];
  if (!isR2Configured(r2)) return list;
  return list.map((c) => {
    if (!c?.voice_r2_key) return c;
    const signed = signR2GetUrl(c.voice_r2_key, PLAYBACK_URL_TTL_SECONDS, r2);
    return signed ? { ...c, voice_note_signed_url: signed } : c;
  });
}

export async function initGuestR2VoiceUpload({ config, project, body, helpers, r2 = readR2Config() }) {
  if (!isR2Configured(r2)) {
    return jsonResponse({ ok: false, error: 'R2 storage is not configured.' }, 500);
  }
  const mimeType = normalizeBaseMime(body?.mimeType || body?.mime_type || 'audio/webm');
  const ext = ALLOWED_VOICE_MIMES.get(mimeType);
  if (!ext) {
    return jsonResponse({ ok: false, error: 'Unsupported audio format.' }, 400);
  }
  const sizeBytes = Math.floor(Number(body?.sizeBytes ?? body?.size_bytes));
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_VOICE_FILE_BYTES) {
    return jsonResponse({ ok: false, error: 'Voice note must be between 1 byte and 25 MB.' }, 400);
  }

  const quota = await resolveWorkspaceQuota(config, project.workspace_id, null, null, helpers);
  const objectKey = `workspaces/${project.workspace_id}/voice-notes/${crypto.randomUUID()}.${ext}`;
  const expiresAt = computeExpiresAtIso(quota.retentionDays);

  const ins = await helpers.restInsert(config, 'review_storage_objects', {
    workspace_id: project.workspace_id,
    project_id: project.id,
    object_key: objectKey,
    asset_kind: 'voice_note',
    mime_type: mimeType,
    size_bytes: sizeBytes,
    status: 'uploading',
    expires_at: expiresAt,
    uploaded_by: null
  });
  if (!ins.ok || !Array.isArray(ins.data) || !ins.data[0]) {
    return jsonResponse({ ok: false, error: 'Could not reserve storage for voice note.' }, 502);
  }

  const uploadUrl = presignR2Url({
    method: 'PUT',
    objectKey,
    expiresIn: 600,
    r2
  });
  const playbackUrl = signR2GetUrl(objectKey, PLAYBACK_URL_TTL_SECONDS, r2);

  return jsonResponse({
    ok: true,
    storageObjectId: ins.data[0].id,
    objectKey,
    uploadUrl,
    playbackUrl,
    mimeType,
    sizeBytes,
    expiresAt
  });
}

export async function handleR2Action(action, body, auth, config, helpers) {
  const { restGet, restPatch, restInsert } = helpers;
  const uid = auth.user.id;
  const r2 = readR2Config();
  const caps = await resolveMemberCapabilities(config, uid, helpers);
  const wsId = caps.workspaceId;
  const actorName = caps.profile?.name || auth.user.email || 'Team Member';

  if (!wsId) {
    return jsonResponse({ ok: false, error: 'No workspace assigned to your account.' }, 403);
  }

  if (action === 'r2_get_storage_usage') {
    const quota = await resolveWorkspaceQuota(config, wsId, uid, caps.profile, helpers);
    return jsonResponse({
      ok: true,
      ...quota,
      configured: isR2Configured(r2)
    });
  }

  if (action === 'r2_purge_expired_free_assets') {
    if (caps.profile?.role !== 'wedhub_admin') {
      return jsonResponse({ ok: false, error: 'Admin permission required.' }, 403);
    }
    if (!isR2Configured(r2)) {
      return jsonResponse({ ok: false, error: 'R2 storage is not configured.' }, 500);
    }
    const nowIso = new Date().toISOString();
    const expRes = await restGet(
      config,
      `review_storage_objects?status=eq.ready&expires_at=lt.${encodeURIComponent(nowIso)}&select=id,object_key,size_bytes&limit=200`
    );
    const rows = Array.isArray(expRes.data) ? expRes.data : [];
    let purgedCount = 0;
    let reclaimedBytes = 0;
    for (const row of rows) {
      if (row.object_key) {
        const del = await r2SignedRequest({ method: 'DELETE', objectKey: row.object_key, r2 });
        if (!del.ok && del.status !== 404) continue;
      }
      await restPatch(config, `review_storage_objects?id=eq.${encodeURIComponent(row.id)}`, { status: 'deleted' });
      purgedCount += 1;
      reclaimedBytes += Number(row.size_bytes) || 0;
    }
    return jsonResponse({ ok: true, purgedCount, reclaimedBytes });
  }

  if (action === 'drive_stream_url') {
    const versionId = String(body?.versionId || body?.version_id || '').trim();
    const rawIdOrUrl = String(body?.fileId || body?.driveUrl || body?.url || '').trim();
    let fileId = '';

    if (versionId && UUID_RE.test(versionId)) {
      const vRes = await restGet(
        config,
        `review_versions?id=eq.${encodeURIComponent(versionId)}&select=id,project_id,workspace_id,source_provider,source_url&limit=1`
      );
      const ver = Array.isArray(vRes.data) ? vRes.data[0] || null : null;
      if (!ver) return jsonResponse({ ok: false, error: 'Version not found.' }, 404);
      if (ver.workspace_id !== wsId) {
        const emailLower = String(auth.user.email || '').trim().toLowerCase();
        const colRes = await restGet(
          config,
          `review_collaborators?project_id=eq.${encodeURIComponent(ver.project_id)}&email=eq.${encodeURIComponent(emailLower)}&select=id&limit=1`
        );
        const isCollab = Array.isArray(colRes.data) && colRes.data.length > 0;
        if (!isCollab) return jsonResponse({ ok: false, error: 'Version not found in your workspace.' }, 404);
      }
      fileId = extractGoogleDriveFileId(ver.source_url || '', { allowBareId: false });
    } else if (rawIdOrUrl) {
      fileId = extractGoogleDriveFileId(rawIdOrUrl, { allowBareId: Boolean(!body?.driveUrl && !body?.url && body?.fileId) });
    }

    if (!fileId) {
      return jsonResponse({ ok: false, error: 'Valid Google Drive file ID or versionId is required.' }, 400);
    }

    const proxyCfg = readDriveProxyConfig();
    if (proxyCfg.configured) {
      const signedUrl = buildSignedDriveProxyStreamUrl(fileId, proxyCfg, PLAYBACK_URL_TTL_SECONDS);
      return jsonResponse({
        ok: true,
        configured: true,
        url: signedUrl,
        fileId,
        expiresIn: PLAYBACK_URL_TTL_SECONDS
      });
    }
    return jsonResponse({
      ok: true,
      configured: false,
      url: `/api/review/drive-stream?id=${encodeURIComponent(fileId)}`,
      fileId
    });
  }

  if (action === 'init_drive_import') {
    if (!caps.permissions.can_upload_cuts) {
      return jsonResponse({ ok: false, error: 'You need Upload & Submit Cuts permission.' }, 403);
    }
    if (!isR2Configured(r2)) {
      return jsonResponse({ ok: false, error: 'Cloudflare R2 storage is not configured.' }, 500);
    }
    const proxyCfg = readDriveProxyConfig();
    if (!proxyCfg.configured) {
      return jsonResponse(
        {
          ok: false,
          error: 'Google Drive import is not configured yet. Deploy the Drive proxy worker and set DRIVE_PROXY_URL and DRIVE_PROXY_SECRET.'
        },
        503
      );
    }

    const projectId = String(body?.projectId || body?.project_id || '').trim();
    if (!UUID_RE.test(projectId)) {
      return jsonResponse({ ok: false, error: 'Valid projectId is required.' }, 400);
    }
    const rawDriveUrl = String(body?.driveUrl || body?.url || body?.fileId || '').trim();
    const fileId = extractGoogleDriveFileId(rawDriveUrl, {
      allowBareId: Boolean(!body?.driveUrl && !body?.url && body?.fileId)
    });
    if (!fileId) {
      return jsonResponse({ ok: false, error: 'Enter a valid Google Drive file link.' }, 400);
    }

    const projRes = await restGet(
      config,
      `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,title&limit=1`
    );
    const proj = Array.isArray(projRes.data) ? projRes.data[0] || null : null;
    if (!proj) return jsonResponse({ ok: false, error: 'Deliverable not found in your workspace.' }, 404);

    const quota = await resolveWorkspaceQuota(config, wsId, uid, caps.profile, helpers);
    const remainingBytes = Math.max(0, quota.limitBytes - quota.usedBytes);
    if (remainingBytes <= 0) {
      return jsonResponse(
        { ok: false, error: 'Storage limit reached. Delete older cuts or upgrade to Pro for 100 GB.', quota },
        413
      );
    }

    const maxBytes = Math.min(remainingBytes, MAX_VIDEO_FILE_BYTES);
    const objectKey = `workspaces/${wsId}/projects/${projectId}/versions/${crypto.randomUUID()}.mp4`;
    const importToken = signDriveImportToken({
      fileId,
      r2Key: objectKey,
      maxBytes,
      secret: proxyCfg.secret,
      ttlSeconds: 1800
    });
    if (!importToken) {
      return jsonResponse({ ok: false, error: 'Could not initialize Google Drive import token.' }, 500);
    }

    return jsonResponse({
      ok: true,
      workerUrl: proxyCfg.url,
      importToken,
      objectKey,
      fileId,
      maxBytes,
      quota
    });
  }

  if (action === 'complete_drive_import') {
    if (!caps.permissions.can_upload_cuts) {
      return jsonResponse({ ok: false, error: 'You need Upload & Submit Cuts permission.' }, 403);
    }
    if (!isR2Configured(r2)) {
      return jsonResponse({ ok: false, error: 'Cloudflare R2 storage is not configured.' }, 500);
    }

    const projectId = String(body?.projectId || body?.project_id || '').trim();
    const objectKey = sanitizeObjectKey(body?.objectKey || body?.r2Key || '');
    if (
      !UUID_RE.test(projectId) ||
      !objectKey ||
      !objectKey.startsWith(`workspaces/${wsId}/projects/${projectId}/`)
    ) {
      return jsonResponse({ ok: false, error: 'Valid projectId and objectKey are required.' }, 400);
    }

    const sizeBytes = Math.floor(Number(body?.sizeBytes ?? body?.size_bytes));
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_VIDEO_FILE_BYTES) {
      return jsonResponse({ ok: false, error: 'Imported video file size is invalid.' }, 400);
    }

    const rawMime = normalizeBaseMime(body?.contentType || body?.mimeType || 'video/mp4');
    const mimeType = VIDEO_MIME_TO_EXT.has(rawMime) ? rawMime : '';
    if (!mimeType) {
      return jsonResponse({ ok: false, error: 'Unsupported imported video MIME type.' }, 400);
    }

    const projRes = await restGet(
      config,
      `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,title&limit=1`
    );
    const proj = Array.isArray(projRes.data) ? projRes.data[0] || null : null;
    if (!proj) return jsonResponse({ ok: false, error: 'Deliverable not found in your workspace.' }, 404);

    const quota = await resolveWorkspaceQuota(config, wsId, uid, caps.profile, helpers);
    if (quota.usedBytes + sizeBytes > quota.limitBytes) {
      await r2SignedRequest({ method: 'DELETE', objectKey, r2 }).catch(() => null);
      return jsonResponse(
        { ok: false, error: 'This Google Drive video exceeds your remaining storage quota.', quota },
        413
      );
    }

    const expiresAt = computeExpiresAtIso(quota.retentionDays);
    const objIns = await restInsert(config, 'review_storage_objects', {
      workspace_id: wsId,
      project_id: projectId,
      object_key: objectKey,
      asset_kind: 'video',
      mime_type: mimeType,
      size_bytes: sizeBytes,
      status: 'ready',
      expires_at: expiresAt,
      uploaded_by: uid
    });
    const storageObj = Array.isArray(objIns.data) ? objIns.data[0] || null : null;

    const draftNumber = Math.max(1, Number(body?.draft_number ?? body?.draftNumber) || 1);
    const versionNumber = Math.max(1, Number(body?.version_number ?? body?.versionNumber) || 1);
    const defaultLabel = `Draft-${String(draftNumber).padStart(2, '0')}v${versionNumber}`;
    const versionLabel = String(body?.version_label || body?.versionLabel || defaultLabel).trim().slice(0, 60) || defaultLabel;
    const videoLabel = String(body?.video_label || body?.videoLabel || proj.title || 'Film Cut').trim().slice(0, 120);
    const notes = String(body?.notes || '').trim().slice(0, 4000);

    const vIns = await restInsert(config, 'review_versions', {
      project_id: projectId,
      workspace_id: wsId,
      uploaded_by: uid,
      draft_number: draftNumber,
      version_number: versionNumber,
      version_label: versionLabel,
      video_label: videoLabel,
      source_type: 'direct_upload',
      source_provider: 'cloudflare_r2',
      source_url: '',
      storage_key: objectKey,
      storage_provider: 'r2',
      r2_object_key: objectKey,
      file_size_bytes: sizeBytes,
      expires_at: expiresAt,
      status: 'pending',
      notes
    });
    if (!vIns.ok || !Array.isArray(vIns.data) || !vIns.data[0]) {
      await r2SignedRequest({ method: 'DELETE', objectKey, r2 }).catch(() => null);
      if (storageObj?.id) {
        await restPatch(config, `review_storage_objects?id=eq.${encodeURIComponent(storageObj.id)}`, { status: 'deleted' });
      }
      return jsonResponse({ ok: false, error: 'Could not create imported video version.' }, 502);
    }
    const version = vIns.data[0];

    if (storageObj?.id) {
      await restPatch(config, `review_storage_objects?id=eq.${encodeURIComponent(storageObj.id)}`, {
        status: 'ready',
        version_id: version.id
      });
    }

    await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: projectId,
      version_id: version.id,
      event_type: 'version_uploaded',
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: {
        versionLabel,
        videoLabel,
        provider: 'cloudflare_r2',
        importedFrom: 'google_drive',
        sizeBytes
      }
    });

    const playbackUrl = signR2GetUrl(objectKey, PLAYBACK_URL_TTL_SECONDS, r2);
    return jsonResponse(
      {
        ok: true,
        version: { ...version, playback_url: playbackUrl },
        playbackUrl,
        quota: { ...quota, usedBytes: quota.usedBytes + sizeBytes }
      },
      201
    );
  }

  if (action === 'import_from_drive') {
    if (!caps.permissions.can_upload_cuts) {
      return jsonResponse({ ok: false, error: 'You need Upload & Submit Cuts permission.' }, 403);
    }
    if (!isR2Configured(r2)) {
      return jsonResponse({ ok: false, error: 'Cloudflare R2 storage is not configured.' }, 500);
    }
    const proxyCfg = readDriveProxyConfig();
    if (!proxyCfg.configured) {
      return jsonResponse(
        {
          ok: false,
          error: 'Google Drive import is not configured yet. Deploy the Drive proxy worker and set DRIVE_PROXY_URL and DRIVE_PROXY_SECRET.'
        },
        503
      );
    }

    const projectId = String(body?.projectId || body?.project_id || '').trim();
    if (!UUID_RE.test(projectId)) {
      return jsonResponse({ ok: false, error: 'Valid projectId is required.' }, 400);
    }
    const rawDriveUrl = String(body?.driveUrl || body?.url || body?.fileId || '').trim();
    const fileId = extractGoogleDriveFileId(rawDriveUrl, {
      allowBareId: Boolean(!body?.driveUrl && !body?.url && body?.fileId)
    });
    if (!fileId) {
      return jsonResponse({ ok: false, error: 'Enter a valid Google Drive file link.' }, 400);
    }

    const projRes = await restGet(
      config,
      `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,title&limit=1`
    );
    const proj = Array.isArray(projRes.data) ? projRes.data[0] || null : null;
    if (!proj) return jsonResponse({ ok: false, error: 'Deliverable not found in your workspace.' }, 404);

    const quota = await resolveWorkspaceQuota(config, wsId, uid, caps.profile, helpers);
    const remainingBytes = Math.max(0, quota.limitBytes - quota.usedBytes);
    if (remainingBytes <= 0) {
      return jsonResponse(
        { ok: false, error: 'Storage limit reached. Delete older cuts or upgrade to Pro for 100 GB.', quota },
        413
      );
    }

    const maxBytes = Math.min(remainingBytes, MAX_VIDEO_FILE_BYTES);
    const objectKey = `workspaces/${wsId}/projects/${projectId}/versions/${crypto.randomUUID()}.mp4`;

    let workerRes;
    try {
      workerRes = await fetch(`${proxyCfg.url}/import`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${proxyCfg.secret}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ fileId, r2Key: objectKey, maxBytes })
      });
    } catch {
      return jsonResponse({ ok: false, error: 'Could not reach Google Drive import worker.' }, 502);
    }

    const workerData = await workerRes.json().catch(() => ({}));
    if (!workerRes.ok || !workerData?.ok) {
      const code = String(workerData?.code || '');
      if (workerRes.status === 413 || code === 'quota_exceeded_storage') {
        return jsonResponse(
          {
            ok: false,
            error: workerData?.error || 'This Google Drive video exceeds your remaining storage quota.',
            quota
          },
          413
        );
      }
      if (code === 'quota_exceeded') {
        return jsonResponse(
          { ok: false, code, error: workerData?.error || 'Google Drive download quota exceeded for this file.' },
          403
        );
      }
      if (code === 'not_public' || workerRes.status === 404) {
        return jsonResponse(
          { ok: false, code: 'not_public', error: workerData?.error || 'Google Drive file is not publicly shared.' },
          404
        );
      }
      const status = workerRes.status >= 400 && workerRes.status < 600 ? workerRes.status : 502;
      return jsonResponse(
        { ok: false, error: workerData?.error || 'Could not import video from Google Drive.' },
        status
      );
    }

    const sizeBytes = Math.floor(Number(workerData.sizeBytes)) || 0;
    const rawMime = normalizeBaseMime(workerData.contentType || 'video/mp4');
    const mimeType = VIDEO_MIME_TO_EXT.has(rawMime) ? rawMime : 'video/mp4';
    const expiresAt = computeExpiresAtIso(quota.retentionDays);

    const objIns = await restInsert(config, 'review_storage_objects', {
      workspace_id: wsId,
      project_id: projectId,
      object_key: objectKey,
      asset_kind: 'video',
      mime_type: mimeType,
      size_bytes: sizeBytes,
      status: 'ready',
      expires_at: expiresAt,
      uploaded_by: uid
    });
    const storageObj = Array.isArray(objIns.data) ? objIns.data[0] || null : null;

    const draftNumber = Math.max(1, Number(body?.draft_number ?? body?.draftNumber) || 1);
    const versionNumber = Math.max(1, Number(body?.version_number ?? body?.versionNumber) || 1);
    const defaultLabel = `Draft-${String(draftNumber).padStart(2, '0')}v${versionNumber}`;
    const versionLabel = String(body?.version_label || body?.versionLabel || defaultLabel).trim().slice(0, 60) || defaultLabel;
    const videoLabel = String(body?.video_label || body?.videoLabel || proj.title || 'Film Cut').trim().slice(0, 120);
    const notes = String(body?.notes || '').trim().slice(0, 4000);

    const vIns = await restInsert(config, 'review_versions', {
      project_id: projectId,
      workspace_id: wsId,
      uploaded_by: uid,
      draft_number: draftNumber,
      version_number: versionNumber,
      version_label: versionLabel,
      video_label: videoLabel,
      source_type: 'direct_upload',
      source_provider: 'cloudflare_r2',
      source_url: '',
      storage_key: objectKey,
      storage_provider: 'r2',
      r2_object_key: objectKey,
      file_size_bytes: sizeBytes,
      expires_at: expiresAt,
      status: 'pending',
      notes
    });
    if (!vIns.ok || !Array.isArray(vIns.data) || !vIns.data[0]) {
      await r2SignedRequest({ method: 'DELETE', objectKey, r2 }).catch(() => null);
      if (storageObj?.id) {
        await restPatch(config, `review_storage_objects?id=eq.${encodeURIComponent(storageObj.id)}`, { status: 'deleted' });
      }
      return jsonResponse({ ok: false, error: 'Could not create imported video version.' }, 502);
    }
    const version = vIns.data[0];

    if (storageObj?.id) {
      await restPatch(config, `review_storage_objects?id=eq.${encodeURIComponent(storageObj.id)}`, {
        status: 'ready',
        version_id: version.id
      });
    }

    await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: projectId,
      version_id: version.id,
      event_type: 'version_uploaded',
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: {
        versionLabel,
        videoLabel,
        provider: 'cloudflare_r2',
        importedFrom: 'google_drive',
        sizeBytes
      }
    });

    const playbackUrl = signR2GetUrl(objectKey, PLAYBACK_URL_TTL_SECONDS, r2);
    return jsonResponse(
      {
        ok: true,
        version: { ...version, playback_url: playbackUrl },
        playbackUrl,
        quota: { ...quota, usedBytes: quota.usedBytes + sizeBytes }
      },
      201
    );
  }

  if (!isR2Configured(r2)) {
    return jsonResponse({ ok: false, error: 'Cloudflare R2 storage is not configured.' }, 500);
  }

  if (action === 'r2_init_video_upload') {
    if (!caps.permissions.can_upload_cuts) {
      return jsonResponse({ ok: false, error: 'You need Upload & Submit Cuts permission.' }, 403);
    }
    const projectId = String(body?.projectId || body?.project_id || '').trim();
    if (!UUID_RE.test(projectId)) return jsonResponse({ ok: false, error: 'Valid projectId is required.' }, 400);

    const mimeType = normalizeBaseMime(body?.mimeType || body?.mime_type || '');
    const ext = ALLOWED_VIDEO_MIMES.get(mimeType);
    if (!ext) {
      return jsonResponse({ ok: false, error: 'Unsupported video format. Use MP4, MOV, WebM, or M4V.' }, 400);
    }

    const sizeBytes = Math.floor(Number(body?.sizeBytes ?? body?.size_bytes));
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_VIDEO_FILE_BYTES) {
      return jsonResponse({ ok: false, error: 'Video file must be between 1 byte and 15 GB.' }, 400);
    }

    const projRes = await restGet(
      config,
      `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,title&limit=1`
    );
    const proj = Array.isArray(projRes.data) ? projRes.data[0] || null : null;
    if (!proj) return jsonResponse({ ok: false, error: 'Deliverable not found in your workspace.' }, 404);

    const quota = await resolveWorkspaceQuota(config, wsId, uid, caps.profile, helpers);
    if (quota.usedBytes + sizeBytes > quota.limitBytes) {
      return jsonResponse(
        { ok: false, error: 'Storage limit reached. Delete older cuts or upgrade to Pro for 100 GB.', quota },
        413
      );
    }

    const objectKey = `workspaces/${wsId}/projects/${projectId}/versions/${crypto.randomUUID()}.${ext}`;
    const initRes = await r2SignedRequest({
      method: 'POST',
      objectKey,
      query: { uploads: '' },
      contentType: mimeType,
      r2
    });
    const uploadId = initRes.ok ? extractUploadIdFromXml(initRes.text) : '';
    if (!initRes.ok || !uploadId) {
      return jsonResponse({ ok: false, error: 'Could not start multipart upload on R2.' }, 502);
    }

    const expiresAt = computeExpiresAtIso(quota.retentionDays);
    const objIns = await restInsert(config, 'review_storage_objects', {
      workspace_id: wsId,
      project_id: projectId,
      object_key: objectKey,
      asset_kind: 'video',
      mime_type: mimeType,
      size_bytes: sizeBytes,
      status: 'uploading',
      expires_at: expiresAt,
      uploaded_by: uid
    });
    if (!objIns.ok || !Array.isArray(objIns.data) || !objIns.data[0]) {
      await r2SignedRequest({ method: 'DELETE', objectKey, query: { uploadId }, r2 }).catch(() => null);
      return jsonResponse({ ok: false, error: 'Could not reserve storage quota.' }, 502);
    }

    const partSize = MULTIPART_PART_SIZE_BYTES;
    const partCount = Math.max(1, Math.ceil(sizeBytes / partSize));
    const initialBatchCount = Math.min(partCount, MAX_SIGN_BATCH);
    const partUrls = [];
    for (let i = 1; i <= initialBatchCount; i += 1) {
      partUrls.push({
        partNumber: i,
        url: presignR2Url({
          method: 'PUT',
          objectKey,
          query: { partNumber: String(i), uploadId },
          expiresIn: UPLOAD_PART_URL_TTL_SECONDS,
          r2
        })
      });
    }

    return jsonResponse(
      {
        ok: true,
        uploadId,
        objectKey,
        storageObjectId: objIns.data[0].id,
        partSize,
        partCount,
        partUrls,
        expiresAt,
        quota: { ...quota, usedBytes: quota.usedBytes + sizeBytes }
      },
      201
    );
  }

  if (action === 'r2_sign_parts') {
    if (!caps.permissions.can_upload_cuts) {
      return jsonResponse({ ok: false, error: 'You need Upload & Submit Cuts permission.' }, 403);
    }
    const objectKey = sanitizeObjectKey(body?.objectKey || '');
    const uploadId = String(body?.uploadId || '').trim();
    const partNumbers = Array.isArray(body?.partNumbers) ? body.partNumbers.slice(0, MAX_SIGN_BATCH) : [];
    if (!objectKey || !objectKey.startsWith(`workspaces/${wsId}/`) || !uploadId || !partNumbers.length) {
      return jsonResponse({ ok: false, error: 'Valid objectKey, uploadId, and partNumbers are required.' }, 400);
    }
    const upRes = await restGet(
      config,
      `review_storage_objects?object_key=eq.${encodeURIComponent(objectKey)}&workspace_id=eq.${encodeURIComponent(wsId)}&status=eq.uploading&select=id&limit=1`
    );
    if (!Array.isArray(upRes.data) || !upRes.data[0]) {
      return jsonResponse({ ok: false, error: 'Active upload session not found.' }, 404);
    }
    const partUrls = partNumbers
      .map((n) => Math.floor(Number(n)))
      .filter((n) => Number.isFinite(n) && n >= 1 && n <= 10000)
      .map((partNumber) => ({
        partNumber,
        url: presignR2Url({
          method: 'PUT',
          objectKey,
          query: { partNumber: String(partNumber), uploadId },
          expiresIn: UPLOAD_PART_URL_TTL_SECONDS,
          r2
        })
      }));
    return jsonResponse({ ok: true, partUrls });
  }

  if (action === 'r2_complete_video_upload') {
    if (!caps.permissions.can_upload_cuts) {
      return jsonResponse({ ok: false, error: 'You need Upload & Submit Cuts permission.' }, 403);
    }
    const projectId = String(body?.projectId || body?.project_id || '').trim();
    const objectKey = sanitizeObjectKey(body?.objectKey || '');
    const uploadId = String(body?.uploadId || '').trim();
    const storageObjectId = String(body?.storageObjectId || '').trim();
    const parts = Array.isArray(body?.parts) ? body.parts : [];

    if (
      !UUID_RE.test(projectId) ||
      !objectKey ||
      !objectKey.startsWith(`workspaces/${wsId}/projects/${projectId}/`) ||
      !uploadId ||
      !parts.length
    ) {
      return jsonResponse({ ok: false, error: 'Valid upload completion payload is required.' }, 400);
    }

    const sortedParts = parts
      .map((p) => ({
        partNumber: Math.floor(Number(p?.PartNumber ?? p?.partNumber)),
        etag: String(p?.ETag ?? p?.etag ?? '').trim()
      }))
      .filter((p) => Number.isFinite(p.partNumber) && p.partNumber >= 1 && p.etag)
      .sort((a, b) => a.partNumber - b.partNumber);
    if (!sortedParts.length) {
      return jsonResponse({ ok: false, error: 'Uploaded part ETags are required.' }, 400);
    }

    const xmlBody =
      `<CompleteMultipartUpload>` +
      sortedParts
        .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`)
        .join('') +
      `</CompleteMultipartUpload>`;

    const completeRes = await r2SignedRequest({
      method: 'POST',
      objectKey,
      query: { uploadId },
      body: xmlBody,
      contentType: 'application/xml',
      r2
    });
    if (!completeRes.ok) {
      return jsonResponse({ ok: false, error: 'Could not finalize upload on R2.' }, 502);
    }

    const objRes = storageObjectId && UUID_RE.test(storageObjectId)
      ? await restGet(config, `review_storage_objects?id=eq.${encodeURIComponent(storageObjectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=*&limit=1`)
      : await restGet(config, `review_storage_objects?object_key=eq.${encodeURIComponent(objectKey)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=*&limit=1`);
    const storageObj = Array.isArray(objRes.data) ? objRes.data[0] || null : null;
    const fileSizeBytes = Number(storageObj?.size_bytes ?? body?.sizeBytes) || 0;
    const expiresAt = storageObj?.expires_at || null;

    const draftNumber = Math.max(1, Number(body?.draft_number ?? body?.draftNumber) || 1);
    const versionNumber = Math.max(1, Number(body?.version_number ?? body?.versionNumber) || 1);
    const defaultLabel = `Draft-${String(draftNumber).padStart(2, '0')}v${versionNumber}`;
    const versionLabel = String(body?.version_label || body?.versionLabel || defaultLabel).trim().slice(0, 60) || defaultLabel;
    const videoLabel = String(body?.video_label || body?.videoLabel || 'Film Cut').trim().slice(0, 120);
    const notes = String(body?.notes || '').trim().slice(0, 4000);

    const vIns = await restInsert(config, 'review_versions', {
      project_id: projectId,
      workspace_id: wsId,
      uploaded_by: uid,
      draft_number: draftNumber,
      version_number: versionNumber,
      version_label: versionLabel,
      video_label: videoLabel,
      source_type: 'direct_upload',
      source_provider: 'cloudflare_r2',
      source_url: '',
      storage_key: objectKey,
      storage_provider: 'r2',
      r2_object_key: objectKey,
      file_size_bytes: fileSizeBytes,
      expires_at: expiresAt,
      status: 'pending',
      notes
    });
    if (!vIns.ok || !Array.isArray(vIns.data) || !vIns.data[0]) {
      return jsonResponse({ ok: false, error: vIns.data?.message || 'Could not create video version.' }, 502);
    }
    const version = vIns.data[0];

    if (storageObj?.id) {
      await restPatch(config, `review_storage_objects?id=eq.${encodeURIComponent(storageObj.id)}`, {
        status: 'ready',
        version_id: version.id
      });
    }

    await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: projectId,
      version_id: version.id,
      event_type: 'version_uploaded',
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: {
        versionLabel,
        videoLabel,
        provider: 'cloudflare_r2',
        sizeBytes: fileSizeBytes
      }
    });

    const playbackUrl = signR2GetUrl(objectKey, PLAYBACK_URL_TTL_SECONDS, r2);
    return jsonResponse({ ok: true, version: { ...version, playback_url: playbackUrl }, playbackUrl }, 201);
  }

  if (action === 'r2_abort_video_upload') {
    if (!caps.permissions.can_upload_cuts) {
      return jsonResponse({ ok: false, error: 'You need Upload & Submit Cuts permission.' }, 403);
    }
    const objectKey = sanitizeObjectKey(body?.objectKey || '');
    const uploadId = String(body?.uploadId || '').trim();
    const storageObjectId = String(body?.storageObjectId || '').trim();
    if (!objectKey || !objectKey.startsWith(`workspaces/${wsId}/`) || !uploadId) {
      return jsonResponse({ ok: false, error: 'Valid objectKey and uploadId are required.' }, 400);
    }

    await r2SignedRequest({ method: 'DELETE', objectKey, query: { uploadId }, r2 }).catch(() => null);
    if (storageObjectId && UUID_RE.test(storageObjectId)) {
      await restPatch(
        config,
        `review_storage_objects?id=eq.${encodeURIComponent(storageObjectId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        { status: 'deleted' }
      );
    } else {
      await restPatch(
        config,
        `review_storage_objects?object_key=eq.${encodeURIComponent(objectKey)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        { status: 'deleted' }
      );
    }
    const quota = await resolveWorkspaceQuota(config, wsId, uid, caps.profile, helpers);
    return jsonResponse({ ok: true, quota });
  }

  if (action === 'r2_get_playback_url') {
    const versionId = String(body?.versionId || '').trim();
    const directKey = sanitizeObjectKey(body?.objectKey || '');
    let key = '';
    if (versionId && UUID_RE.test(versionId)) {
      const vRes = await restGet(
        config,
        `review_versions?id=eq.${encodeURIComponent(versionId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,r2_object_key,storage_key,storage_provider&limit=1`
      );
      const ver = Array.isArray(vRes.data) ? vRes.data[0] || null : null;
      if (!ver) return jsonResponse({ ok: false, error: 'Version not found.' }, 404);
      key = ver.r2_object_key || (ver.storage_provider === 'r2' ? ver.storage_key : '');
    } else if (directKey && directKey.startsWith(`workspaces/${wsId}/`)) {
      const [objRes, verRes] = await Promise.all([
        restGet(
          config,
          `review_storage_objects?object_key=eq.${encodeURIComponent(directKey)}&workspace_id=eq.${encodeURIComponent(wsId)}&status=in.(uploading,ready)&select=id&limit=1`
        ),
        restGet(
          config,
          `review_versions?r2_object_key=eq.${encodeURIComponent(directKey)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id&limit=1`
        )
      ]);
      const exists =
        (Array.isArray(objRes.data) && objRes.data.length > 0) ||
        (Array.isArray(verRes.data) && verRes.data.length > 0);
      if (!exists) {
        return jsonResponse({ ok: false, error: 'Object not found in your workspace.' }, 404);
      }
      key = directKey;
    }
    if (!key) return jsonResponse({ ok: false, error: 'No R2 object for this version.' }, 404);
    const url = signR2GetUrl(key, PLAYBACK_URL_TTL_SECONDS, r2);
    return jsonResponse({ ok: true, url, expiresIn: PLAYBACK_URL_TTL_SECONDS });
  }

  if (action === 'r2_init_voice_upload') {
    if (!caps.permissions.can_internal_notes) {
      return jsonResponse({ ok: false, error: 'You need Internal Notes permission to record voice notes.' }, 403);
    }
    const projectId = String(body?.projectId || '').trim() || null;
    if (projectId && !UUID_RE.test(projectId)) return jsonResponse({ ok: false, error: 'Invalid projectId.' }, 400);
    if (projectId) {
      const projRes = await restGet(
        config,
        `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id&limit=1`
      );
      if (!Array.isArray(projRes.data) || !projRes.data[0]) {
        return jsonResponse({ ok: false, error: 'Deliverable not found in your workspace.' }, 404);
      }
    }
    const mimeType = normalizeBaseMime(body?.mimeType || body?.mime_type || 'audio/webm');
    const ext = ALLOWED_VOICE_MIMES.get(mimeType);
    if (!ext) return jsonResponse({ ok: false, error: 'Unsupported audio format.' }, 400);
    const sizeBytes = Math.floor(Number(body?.sizeBytes ?? body?.size_bytes));
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_VOICE_FILE_BYTES) {
      return jsonResponse({ ok: false, error: 'Voice note must be between 1 byte and 25 MB.' }, 400);
    }

    const quota = await resolveWorkspaceQuota(config, wsId, uid, caps.profile, helpers);
    const objectKey = `workspaces/${wsId}/voice-notes/${crypto.randomUUID()}.${ext}`;
    const expiresAt = computeExpiresAtIso(quota.retentionDays);
    const ins = await restInsert(config, 'review_storage_objects', {
      workspace_id: wsId,
      project_id: projectId,
      object_key: objectKey,
      asset_kind: 'voice_note',
      mime_type: mimeType,
      size_bytes: sizeBytes,
      status: 'uploading',
      expires_at: expiresAt,
      uploaded_by: uid
    });
    if (!ins.ok || !Array.isArray(ins.data) || !ins.data[0]) {
      return jsonResponse({ ok: false, error: 'Could not reserve storage for voice note.' }, 502);
    }

    const uploadUrl = presignR2Url({
      method: 'PUT',
      objectKey,
      expiresIn: 600,
      r2
    });
    const playbackUrl = signR2GetUrl(objectKey, PLAYBACK_URL_TTL_SECONDS, r2);
    return jsonResponse({
      ok: true,
      storageObjectId: ins.data[0].id,
      objectKey,
      uploadUrl,
      playbackUrl,
      mimeType,
      sizeBytes,
      expiresAt
    });
  }

  if (action === 'r2_complete_voice_upload') {
    const objectKey = sanitizeObjectKey(body?.objectKey || '');
    const storageObjectId = String(body?.storageObjectId || '').trim();
    const commentId = String(body?.commentId || '').trim() || null;
    if (!objectKey || !objectKey.startsWith(`workspaces/${wsId}/voice-notes/`)) {
      return jsonResponse({ ok: false, error: 'Invalid voice object key.' }, 400);
    }
    const patch = { status: 'ready' };
    if (commentId && UUID_RE.test(commentId)) patch.comment_id = commentId;
    if (storageObjectId && UUID_RE.test(storageObjectId)) {
      await restPatch(
        config,
        `review_storage_objects?id=eq.${encodeURIComponent(storageObjectId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        patch
      );
    } else {
      await restPatch(
        config,
        `review_storage_objects?object_key=eq.${encodeURIComponent(objectKey)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        patch
      );
    }
    const playbackUrl = signR2GetUrl(objectKey, PLAYBACK_URL_TTL_SECONDS, r2);
    return jsonResponse({ ok: true, objectKey, playbackUrl });
  }

  if (action === 'r2_sign_voice_urls') {
    const rawKeys = Array.isArray(body?.keys) ? body.keys.slice(0, 200) : [];
    const candidateKeys = [];
    const seen = new Set();
    for (const rawKey of rawKeys) {
      const k = sanitizeObjectKey(rawKey);
      if (k && k.startsWith(`workspaces/${wsId}/voice-notes/`) && !seen.has(k)) {
        seen.add(k);
        candidateKeys.push(k);
      }
    }
    const urls = {};
    if (!candidateKeys.length) return jsonResponse({ ok: true, urls });

    const inList = `(${candidateKeys.map((k) => `"${k.replace(/"/g, '')}"`).join(',')})`;
    const [objRes, cmtRes] = await Promise.all([
      restGet(
        config,
        `review_storage_objects?workspace_id=eq.${encodeURIComponent(wsId)}&asset_kind=eq.voice_note&status=in.(uploading,ready)&object_key=in.${encodeURIComponent(inList)}&select=object_key&limit=200`
      ),
      restGet(
        config,
        `review_comments?workspace_id=eq.${encodeURIComponent(wsId)}&voice_r2_key=in.${encodeURIComponent(inList)}&select=voice_r2_key&limit=200`
      )
    ]);
    const allowed = new Set();
    if (Array.isArray(objRes.data)) {
      for (const r of objRes.data) {
        if (r?.object_key) allowed.add(r.object_key);
      }
    }
    if (Array.isArray(cmtRes.data)) {
      for (const c of cmtRes.data) {
        if (c?.voice_r2_key) allowed.add(c.voice_r2_key);
      }
    }
    for (const k of candidateKeys) {
      if (allowed.has(k)) {
        urls[k] = signR2GetUrl(k, PLAYBACK_URL_TTL_SECONDS, r2);
      }
    }
    return jsonResponse({ ok: true, urls });
  }

  return jsonResponse({ ok: false, error: 'Unsupported R2 action.' }, 400);
}
