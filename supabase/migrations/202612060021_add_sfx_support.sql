-- Migration 021: Dedicated Sound Effects (SFX) Support & Strict Couple Portal Exclusion
-- Strictly additive & non-destructive: all existing tracks default cleanly to content_type = 'music'.

alter table public.tracks
  add column if not exists content_type text not null default 'music';

alter table public.tracks
  add column if not exists sfx_category text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'tracks_content_type_check'
  ) then
    alter table public.tracks
      add constraint tracks_content_type_check check (content_type in ('music', 'sfx'));
  end if;
end;
$$;

create index if not exists idx_tracks_content_type on public.tracks (content_type);

-- Ensure public Couple Portal RPC strictly excludes SFX rows (`content_type = 'sfx'`)
create or replace function public.fetch_couple_portal_catalog(p_slug text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_portal record;
  v_attempt record;
  v_token_key text := '__TOKEN_LOCK__';
  v_computed text;
  v_tracks jsonb := '[]'::jsonb;
  v_taxonomies jsonb := '{}'::jsonb;
  v_events jsonb := '[]'::jsonb;
  v_feels jsonb := '[]'::jsonb;
  v_cli_name text;
  v_cpl_names text;
begin
  select * into v_portal
  from public.couple_portals
  where slug = trim(coalesce(p_slug, ''))
  limit 1;

  if v_portal.id is null then
    return jsonb_build_object('error', 'Portal not found');
  end if;

  select * into v_attempt
  from public.couple_portal_attempts
  where portal_slug = v_portal.slug and ip_hash = v_token_key;

  if v_attempt.locked_until is not null and v_attempt.locked_until > now() then
    return jsonb_build_object('ok', false, 'locked', true, 'error', 'Too many incorrect PIN attempts. Try again in 15 minutes.');
  end if;

  v_computed := encode(extensions.digest(convert_to(v_portal.pin_salt || ':' || trim(coalesce(p_pin, '')), 'UTF8'), 'sha256'), 'hex');
  if coalesce(v_portal.pin_hash, '') = '' or v_computed <> v_portal.pin_hash then
    insert into public.couple_portal_attempts (portal_slug, ip_hash, failed_count, locked_until, updated_at)
    values (v_portal.slug, v_token_key, 1, null, now())
    on conflict (portal_slug, ip_hash) do update
      set failed_count = public.couple_portal_attempts.failed_count + 1,
          locked_until = case when public.couple_portal_attempts.failed_count + 1 >= 5 then now() + interval '15 minutes' else null end,
          updated_at = now();
    return jsonb_build_object('ok', false, 'error', 'Incorrect PIN.');
  end if;

  delete from public.couple_portal_attempts where portal_slug = v_portal.slug and ip_hash = v_token_key;

  select name into v_cli_name from public.clients where id = v_portal.client_id;
  select names into v_cpl_names from public.couples where id = v_portal.couple_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'title', t.title, 'artist', t.artist, 'duration', t.duration,
    'length_bucket', t.length_bucket, 'source', t.source, 'url', t.url,
    'spotify_url', t.spotify_url, 'soundcloud_url', t.soundcloud_url, 'youtube_url', t.youtube_url,
    'events', t.events, 'feels', t.feels, 'genre', t.genre, 'culture', t.culture,
    'language', t.language, 'video_types', t.video_types, 'pace', t.pace, 'era', t.era,
    'vocal_type', t.vocal_type, 'notes', t.notes,
    'catalog_style', t.catalog_style, 'hidden_tags', t.hidden_tags,
    'content_type', coalesce(t.content_type, 'music'), 'sfx_category', t.sfx_category
  ) order by t.created_at desc), '[]'::jsonb) into v_tracks
  from public.tracks t
  where coalesce(t.content_type, 'music') <> 'sfx';

  select coalesce(taxonomies, '{}'::jsonb), coalesce(taxonomies->'events', '[]'::jsonb), coalesce(taxonomies->'feels', '[]'::jsonb)
  into v_taxonomies, v_events, v_feels
  from public.app_config where id = 'global';

  return jsonb_build_object(
    'ok', true,
    'portal', jsonb_build_object(
      'id', v_portal.id,
      'slug', v_portal.slug,
      'clientName', coalesce(nullif(v_portal.client_name, ''), v_cli_name, 'Studio'),
      'coupleNames', coalesce(v_cpl_names, 'Couple'),
      'catalogStyle', coalesce(v_portal.catalog_style, 'western'),
      'weddingMonth', v_portal.wedding_month,
      'weddingYear', v_portal.wedding_year,
      'editorMessage', v_portal.editor_message,
      'proposedTracks', v_portal.proposed_tracks,
      'wishlistTrackIds', v_portal.wishlist_track_ids,
      'customLinks', v_portal.custom_links
    ),
    'tracks', v_tracks,
    'taxonomies', v_taxonomies,
    'events', v_events,
    'feels', v_feels
  );
end;
$$;
