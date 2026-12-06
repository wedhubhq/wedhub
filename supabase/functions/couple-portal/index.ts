// Supabase Edge Function: couple-portal (verify_jwt = false)
// Serves PIN-protected Couple Portals using salted SHA-256 PIN verification
// and 15-minute rate-limiting after 5 failed attempts per portal token AND per IP.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store, no-cache, must-revalidate'
};

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getClientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || '';
  return fwd.split(',')[0].trim() || 'unknown';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    if (!supabaseUrl || !serviceKey) {
      return new Response(JSON.stringify({ error: 'Server configuration error' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const body = await req.json();
    const action = String(body?.action || '');
    const slug = String(body?.slug || '').trim();
    const pin = String(body?.pin || '').trim();

    if (!slug) {
      return new Response(JSON.stringify({ error: 'Missing portal slug' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const { data: portal } = await admin
      .from('couple_portals')
      .select('id, slug, client_id, couple_id, client_name, catalog_style, wedding_month, wedding_year, editor_message, proposed_tracks, wishlist_track_ids, custom_links, pin_salt, pin_hash')
      .eq('slug', slug)
      .maybeSingle();

    if (!portal) {
      return new Response(JSON.stringify({ error: 'Portal not found' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const [{ data: cli }, { data: cpl }] = await Promise.all([
      admin.from('clients').select('name').eq('id', portal.client_id).maybeSingle(),
      admin.from('couples').select('names').eq('id', portal.couple_id).maybeSingle()
    ]);

    if (action === 'header') {
      return new Response(
        JSON.stringify({
          portal: {
            id: portal.id,
            slug: portal.slug,
            clientName: portal.client_name || cli?.name || 'Studio',
            coupleNames: cpl?.names || 'Couple',
            catalogStyle: portal.catalog_style || 'western',
            weddingMonth: portal.wedding_month,
            weddingYear: portal.wedding_year,
            editorMessage: portal.editor_message || ''
          }
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Rate-limit check per IP and per portal token
    const rawIp = getClientIp(req);
    const ipHash = await sha256Hex(`${slug}:${rawIp}`);
    const tokenKey = '__TOKEN_LOCK__';
    const nowIso = new Date().toISOString();

    const { data: attempts } = await admin
      .from('couple_portal_attempts')
      .select('*')
      .eq('portal_slug', slug)
      .in('ip_hash', [ipHash, tokenKey]);

    const lockedRow = (attempts || []).find(
      (a: any) => a.locked_until && new Date(a.locked_until).getTime() > Date.now()
    );
    if (lockedRow) {
      return new Response(
        JSON.stringify({
          ok: false,
          locked: true,
          error: 'Too many incorrect PIN attempts. Try again in 15 minutes.'
        }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Verify salted cryptographic PIN hash
    const computedHash = portal.pin_salt ? await sha256Hex(`${portal.pin_salt}:${pin}`) : '';
    const pinValid = Boolean(pin && portal.pin_hash && timingSafeEqual(computedHash, portal.pin_hash));

    if (!pinValid) {
      const keys = [ipHash, tokenKey];
      for (const k of keys) {
        const existing = (attempts || []).find((a: any) => a.ip_hash === k);
        const nextCount = (existing?.failed_count || 0) + 1;
        const lockedUntil =
          nextCount >= MAX_FAILED_ATTEMPTS
            ? new Date(Date.now() + LOCK_MINUTES * 60 * 1000).toISOString()
            : null;
        await admin.from('couple_portal_attempts').upsert(
          {
            portal_slug: slug,
            ip_hash: k,
            failed_count: nextCount,
            locked_until: lockedUntil,
            updated_at: nowIso
          },
          { onConflict: 'portal_slug,ip_hash' }
        );
      }
      return new Response(
        JSON.stringify({ ok: false, error: 'Incorrect PIN.' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Clear failed attempts on valid PIN
    await admin
      .from('couple_portal_attempts')
      .delete()
      .eq('portal_slug', slug)
      .in('ip_hash', [ipHash, tokenKey]);

    let proposedTracks = portal.proposed_tracks || [];
    let wishlistTrackIds = portal.wishlist_track_ids || [];
    let customLinks = portal.custom_links || [];

    if (action === 'mutate') {
      const mut = String(body?.mutation || '');
      const payload = body?.payload || {};

      if (mut === 'respond_proposed') {
        const trackId = String(payload.trackId || '');
        const { data: trackCheck } = trackId
          ? await admin.from('tracks').select('content_type').eq('id', trackId).maybeSingle()
          : { data: null };
        if (trackCheck?.content_type === 'sfx') {
          return new Response(JSON.stringify({ error: 'Sound effects cannot be added to Couple Portals.' }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        const status = payload.status === 'approved' ? 'approved' : 'rejected';
        proposedTracks = proposedTracks.map((item: any) =>
          item.trackId === trackId ? { ...item, status } : item
        );
        if (status === 'approved' && trackId && !wishlistTrackIds.includes(trackId)) {
          wishlistTrackIds = [...wishlistTrackIds, trackId];
        } else if (status === 'rejected') {
          wishlistTrackIds = wishlistTrackIds.filter((id: string) => id !== trackId);
        }
        await admin
          .from('couple_portals')
          .update({ proposed_tracks: proposedTracks, wishlist_track_ids: wishlistTrackIds })
          .eq('id', portal.id);
      } else if (mut === 'toggle_wishlist') {
        const trackId = String(payload.trackId || '');
        const { data: trackCheck } = trackId
          ? await admin.from('tracks').select('content_type').eq('id', trackId).maybeSingle()
          : { data: null };
        if (trackCheck?.content_type === 'sfx') {
          return new Response(JSON.stringify({ error: 'Sound effects cannot be added to Couple Portals.' }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        const note = String(payload.note || '').trim().slice(0, 240);
        if (trackId) {
          if (wishlistTrackIds.includes(trackId)) {
            wishlistTrackIds = wishlistTrackIds.filter((id: string) => id !== trackId);
          } else {
            wishlistTrackIds = [...wishlistTrackIds, trackId];
            if (note) {
              const existingIdx = proposedTracks.findIndex((p: any) => p.trackId === trackId);
              if (existingIdx >= 0) {
                proposedTracks = proposedTracks.map((p: any, idx: number) =>
                  idx === existingIdx ? { ...p, note } : p
                );
              } else {
                proposedTracks = [...proposedTracks, { trackId, status: 'approved', note }];
              }
            }
          }
          await admin
            .from('couple_portals')
            .update({ wishlist_track_ids: wishlistTrackIds, proposed_tracks: proposedTracks })
            .eq('id', portal.id);
        }
      } else if (mut === 'add_custom_link') {
        const rawUrl = String(payload.url || '').trim();
        let safeUrl = '';
        try {
          const u = new URL(rawUrl);
          if (u.protocol === 'https:' || u.protocol === 'http:') safeUrl = u.toString();
        } catch {
          safeUrl = '';
        }
        if (!safeUrl || !payload.title) {
          return new Response(JSON.stringify({ error: 'Valid song title and http(s) URL required.' }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        const entry = {
          id: `cl-${Date.now()}`,
          title: String(payload.title).trim().slice(0, 140),
          url: safeUrl,
          event: String(payload.event || 'General').slice(0, 60),
          note: String(payload.note || '').trim().slice(0, 240),
          meta: payload.meta || null
        };
        customLinks = [entry, ...customLinks];
        await admin
          .from('couple_portals')
          .update({ custom_links: customLinks })
          .eq('id', portal.id);
      }
    }

    const [{ data: trackRows }, { data: configRow }, { data: filterSectionRows }] = await Promise.all([
      admin
        .from('tracks')
        .select('id, title, artist, duration, length_bucket, source, url, spotify_url, soundcloud_url, youtube_url, events, feels, genre, culture, language, video_types, pace, era, vocal_type, notes, catalog_style, hidden_tags, content_type, sfx_category, custom_filters')
        .neq('content_type', 'sfx')
        .order('created_at', { ascending: false }),
      admin.from('app_config').select('taxonomies').eq('id', 'global').maybeSingle(),
      admin
        .from('filter_sections')
        .select('id, key, label, content_type, is_visible, is_builtin, sort_order, options')
        .eq('content_type', 'music')
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true })
    ]);

    const taxonomies = configRow?.taxonomies || {};

    return new Response(
      JSON.stringify({
        ok: true,
        portal: {
          id: portal.id,
          slug: portal.slug,
          clientName: portal.client_name || cli?.name || 'Studio',
          coupleNames: cpl?.names || 'Couple',
          catalogStyle: portal.catalog_style || 'western',
          weddingMonth: portal.wedding_month,
          weddingYear: portal.wedding_year,
          editorMessage: portal.editor_message || '',
          proposedTracks,
          wishlistTrackIds,
          customLinks
        },
        tracks: trackRows || [],
        taxonomies,
        filterSections: filterSectionRows || []
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
