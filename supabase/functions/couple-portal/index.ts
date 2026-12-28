// Supabase Edge Function: couple-portal (verify_jwt = false)
// Serves PIN-protected Couple Portals. PIN verification and attempt limits live in the database function
// verify_couple_portal_pin (5 wrong PINs pauses that visitor 15 min; 30 wrong from all visitors pauses the portal 1 h).
// Phase 1 hardening:
// - header is rate-limited (30 req / 10 min per IP)
// - unlock returns ONLY tracks in proposed_tracks / wishlist_track_ids (no full catalog dump)
// - mutate returns ONLY updated portal selection arrays (no full tracks dump)
// - search provides paginated, rate-limited (30 req / min per portal+IP) lookup capped to 20 rows & portal.catalog_style
// - all track responses use strict display/player column projection (zero hidden_tags/notes/events/feels/gemini_* leaks)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store, no-cache, must-revalidate'
};

const COUPLE_TRACK_SELECT =
  'id, title, artist, duration, length_bucket, source, url, spotify_url, soundcloud_url, youtube_url, language, pace, vocal_type, release_year, catalog_style, content_type';

function projectCoupleTrack(row: any) {
  return {
    id: row?.id,
    title: row?.title ?? '',
    artist: row?.artist ?? '',
    duration: row?.duration ?? '',
    length_bucket: row?.length_bucket ?? '',
    source: row?.source ?? '',
    url: row?.url ?? '',
    spotify_url: row?.spotify_url ?? '',
    soundcloud_url: row?.soundcloud_url ?? '',
    youtube_url: row?.youtube_url ?? '',
    language: row?.language ?? [],
    pace: row?.pace ?? '',
    vocal_type: row?.vocal_type ?? '',
    release_year: row?.release_year ?? null,
    catalog_style: row?.catalog_style ?? '',
    content_type: row?.content_type ?? 'music'
  };
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function getClientIp(req: Request): string {
  // cf-connecting-ip is set by Cloudflare itself (a visitor cannot fake it). x-forwarded-for is only a fallback.
  const cf = (req.headers.get('cf-connecting-ip') || '').trim();
  if (cf) return cf;
  const fwd = (req.headers.get('x-forwarded-for') || '').split(',').map((p) => p.trim()).filter(Boolean);
  return fwd.length ? fwd[fwd.length - 1] : 'unknown';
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
    const ip = getClientIp(req);

    if (!slug) {
      return new Response(JSON.stringify({ error: 'Missing portal slug' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (action === 'header') {
      const headerKey = `portal_header:${await sha256Hex(ip)}`;
      const { data: rl } = await admin.rpc('api_rate_limit_hit', {
        p_key: headerKey,
        p_limit: 30,
        p_window_seconds: 600
      });
      if (rl && rl.allowed === false) {
        return new Response(
          JSON.stringify({
            ok: false,
            rate_limited: true,
            error: 'Too many requests. Please wait a few minutes and try again.'
          }),
          {
            status: 429,
            headers: {
              ...corsHeaders,
              'Content-Type': 'application/json',
              'Retry-After': String(rl.retry_after_seconds || 600)
            }
          }
        );
      }
    }

    const { data: portal } = await admin
      .from('couple_portals')
      .select('id, workspace_id, slug, client_id, couple_id, client_name, catalog_style, wedding_month, wedding_year, editor_message, proposed_tracks, wishlist_track_ids, custom_links')
      .eq('slug', slug)
      .maybeSingle();

    if (!portal) {
      return new Response(JSON.stringify({ error: 'Portal not found' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Determine whether the owning Studio workspace is currently active (non-destructive read-only mode on downgrade).
    // Never expose billing or downgrade status details to the couple.
    let portalReadOnly = false;
    if (portal.workspace_id) {
      const { data: ws } = await admin
        .from('workspaces')
        .select('plan, plan_expires_at, trial_ends_at, grace_period_ends_at, last_plan_ended_at, owner_id')
        .eq('id', portal.workspace_id)
        .maybeSingle();
      if (ws) {
        let ownerIsStaff = false;
        if (ws.owner_id) {
          const { data: ownerProf } = await admin
            .from('profiles')
            .select('role')
            .eq('id', ws.owner_id)
            .maybeSingle();
          ownerIsStaff = ownerProf?.role === 'wedhub_admin' || ownerProf?.role === 'wedhub_team';
        }
        const nowMs = Date.now();
        const planExpMs = ws.plan_expires_at ? new Date(ws.plan_expires_at).getTime() : null;
        const trialEndMs = ws.trial_ends_at ? new Date(ws.trial_ends_at).getTime() : null;
        const isPlanActive =
          (ws.plan === 'studio_paid' && (!planExpMs || planExpMs > nowMs)) ||
          (ws.plan === 'studio_trial' && (!planExpMs || planExpMs > nowMs) && (!trialEndMs || trialEndMs > nowMs));
        if (!ownerIsStaff && !isPlanActive) {
          portalReadOnly = true;
        }
      }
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

    // PIN check + attempt limits happen in ONE database call (verify_couple_portal_pin).
    // The database serialises attempts per portal, so parallel guesses cannot slip past the limit,
    // and a wrong-PIN streak from one visitor only pauses that visitor, not the couple.
    const visitorKey = await sha256Hex(`${slug}:${ip}`);
    const { data: check, error: checkErr } = await admin.rpc('verify_couple_portal_pin', {
      p_slug: slug,
      p_pin: pin,
      p_visitor: visitorKey
    });
    if (checkErr || !check) {
      console.error('verify_couple_portal_pin failed', checkErr?.message);
      return new Response(JSON.stringify({ error: 'Could not verify PIN right now. Please try again.' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
    if (check.locked) {
      return new Response(
        JSON.stringify({ ok: false, locked: true, scope: check.scope, error: check.error }),
        {
          status: 429,
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json',
            'Retry-After': String(check.retry_after_seconds || 900)
          }
        }
      );
    }
    if (!check.ok) {
      const notFound = check.error === 'Portal not found';
      return new Response(JSON.stringify({ ok: false, error: check.error || 'Incorrect PIN.' }), {
        status: notFound ? 404 : 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    let proposedTracks = Array.isArray(portal.proposed_tracks) ? portal.proposed_tracks : [];
    let wishlistTrackIds = Array.isArray(portal.wishlist_track_ids) ? portal.wishlist_track_ids : [];
    let customLinks = Array.isArray(portal.custom_links) ? portal.custom_links : [];

    if (action === 'search') {
      const searchKey = `portal_search:${await sha256Hex(`${slug}:${ip}`)}`;
      const { data: rl } = await admin.rpc('api_rate_limit_hit', {
        p_key: searchKey,
        p_limit: 30,
        p_window_seconds: 60
      });
      if (rl && rl.allowed === false) {
        return new Response(
          JSON.stringify({
            ok: false,
            rate_limited: true,
            error: 'Too many searches. Please wait a moment and try again.'
          }),
          {
            status: 429,
            headers: {
              ...corsHeaders,
              'Content-Type': 'application/json',
              'Retry-After': String(rl.retry_after_seconds || 60)
            }
          }
        );
      }

      const limit = Math.min(20, Math.max(1, Number.parseInt(String(body?.limit ?? 20), 10) || 20));
      const offset = Math.min(200, Math.max(0, Number.parseInt(String(body?.offset ?? 0), 10) || 0));
      const rawQuery = String(body?.query || '').trim().slice(0, 100);
      const safeQuery = rawQuery.replace(/[,()%*\\]/g, ' ').replace(/\s+/g, ' ').trim();
      const portalStyle = String(portal.catalog_style || 'western').trim().toLowerCase();

      let queryBuilder = admin
        .from('tracks')
        .select(COUPLE_TRACK_SELECT, { count: 'exact' })
        .neq('content_type', 'sfx');

      if (portalStyle === 'western' || portalStyle === 'south_asian') {
        queryBuilder = queryBuilder.in('catalog_style', [portalStyle, 'both']);
      }
      if (safeQuery) {
        queryBuilder = queryBuilder.or(`title.ilike.%${safeQuery}%,artist.ilike.%${safeQuery}%`);
      }

      const { data: rows, count, error: searchErr } = await queryBuilder
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

      if (searchErr) {
        return new Response(JSON.stringify({ ok: false, error: 'Could not search songs right now.' }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const projected = (rows || []).map(projectCoupleTrack);
      const total = typeof count === 'number' ? count : offset + projected.length;
      return new Response(
        JSON.stringify({
          ok: true,
          tracks: projected,
          total,
          limit,
          offset,
          hasMore: offset + projected.length < total && offset + limit < 220
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (action === 'mutate') {
      if (portalReadOnly) {
        return new Response(
          JSON.stringify({ ok: false, readOnly: true, error: 'This wishlist is currently read-only.' }),
          {
            status: 403,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          }
        );
      }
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
        const rawMeta = payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)
          ? payload.meta
          : null;
        const safeMeta = rawMeta
          ? {
              artist: String(rawMeta.artist || '').trim().slice(0, 120),
              duration: String(rawMeta.duration || '').trim().slice(0, 24),
              genre: String(rawMeta.genre || '').trim().slice(0, 80)
            }
          : null;
        const entry = {
          id: `cl-${Date.now()}`,
          title: String(payload.title).trim().slice(0, 140),
          url: safeUrl,
          event: String(payload.event || 'General').slice(0, 60),
          note: String(payload.note || '').trim().slice(0, 240),
          meta: safeMeta
        };
        customLinks = [entry, ...customLinks].slice(0, 100);
        await admin
          .from('couple_portals')
          .update({ custom_links: customLinks })
          .eq('id', portal.id);
      }

      return new Response(
        JSON.stringify({
          ok: true,
          portal: {
            id: portal.id,
            slug: portal.slug,
            proposedTracks,
            wishlistTrackIds,
            customLinks
          }
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // unlock: return ONLY tracks explicitly referenced by this portal's proposed_tracks / wishlist_track_ids
    const portalTrackIds = Array.from(
      new Set(
        [
          ...proposedTracks.map((p: any) => String(p?.trackId || '').trim()),
          ...wishlistTrackIds.map((id: any) => String(id || '').trim())
        ].filter(Boolean)
      )
    );

    let trackRows: any[] = [];
    if (portalTrackIds.length > 0) {
      const { data: rows } = await admin
        .from('tracks')
        .select(COUPLE_TRACK_SELECT)
        .in('id', portalTrackIds)
        .neq('content_type', 'sfx')
        .order('created_at', { ascending: false });
      trackRows = Array.isArray(rows) ? rows : [];
    }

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
          readOnly: portalReadOnly,
          proposedTracks,
          wishlistTrackIds,
          customLinks
        },
        tracks: trackRows.map(projectCoupleTrack)
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    console.error('[couple-portal] failed:', err);
    return new Response(JSON.stringify({ error: 'Could not load Couple Portal. Please try again.' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
