import { enrichTrackMetadata } from './_lib/enrichTrack.js';
import { guardCuratorRoute } from './_lib/curatorAuth.js';

// Curators only. 120 enrichments per 10 minutes per person (bulk CSV / album imports fit inside this).
const RATE_LIMIT = { name: 'enrich', limit: 120, windowSeconds: 600 };

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function validateOptionalHttpUrl(raw = '') {
  const clean = String(raw || '').trim();
  if (!clean) return { ok: true, value: '' };
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Unsupported URL protocol.' };
    }
    return { ok: true, value: parsed.toString() };
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }
}

async function handleEnrichRequest(payload = {}) {
  const urlCheck = validateOptionalHttpUrl(payload.url || '');
  if (!urlCheck.ok) return jsonResponse({ ok: false, error: urlCheck.error }, 400);

  const ytCheck = validateOptionalHttpUrl(payload.youtubeUrl || '');
  if (!ytCheck.ok) return jsonResponse({ ok: false, error: ytCheck.error }, 400);

  const spCheck = validateOptionalHttpUrl(payload.spotifyUrl || '');
  if (!spCheck.ok) return jsonResponse({ ok: false, error: spCheck.error }, 400);

  const title = String(payload.title || '').trim();
  const artist = String(payload.artist || '').trim();
  const duration = String(payload.duration || '').trim();
  const era = String(payload.era || '').trim();
  const primaryUrl = urlCheck.value || ytCheck.value || spCheck.value;

  if (!primaryUrl && !title) {
    return jsonResponse(
      { ok: false, error: 'Provide either a track url or title to enrich metadata.' },
      400
    );
  }

  try {
    const enriched = await enrichTrackMetadata(
      {
        url: primaryUrl,
        youtubeUrl: ytCheck.value,
        spotifyUrl: spCheck.value,
        title,
        artist,
        duration,
        era
      },
      {
        allowedOptions: payload.allowedOptions || null,
        bypassCache: Boolean(payload.bypassCache),
        tier: payload.tier === 'paid' ? 'paid' : 'free',
        deepReleaseDateCheck: Boolean(payload.deepReleaseDateCheck)
      }
    );
    return jsonResponse(enriched, 200);
  } catch (err) {
    console.error('[enrich-track] failed:', err?.message || err);
    return jsonResponse({ ok: false, error: 'Track enrichment failed. Please try again.' }, 500);
  }
}

export async function POST(request) {
  const guard = await guardCuratorRoute(request, RATE_LIMIT);
  if (guard.response) return guard.response;

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, error: 'Expected a JSON object body.' }, 400);
  }
  return handleEnrichRequest(body);
}

// GET is intentionally not offered: it let anyone trigger paid lookups from a plain link.
export async function GET() {
  return jsonResponse({ ok: false, error: 'Use POST.' }, 405, { Allow: 'POST' });
}
