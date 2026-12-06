-- Migration 023: Dynamic Filter Sections (Music & SFX) + tracks.custom_filters
-- Strictly additive & non-destructive.

create table if not exists public.filter_sections (
  id uuid primary key default gen_random_uuid(),
  key text not null,
  label text not null,
  content_type text not null check (content_type in ('music', 'sfx')),
  is_visible boolean not null default true,
  is_builtin boolean not null default false,
  sort_order integer not null default 0,
  options jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint filter_sections_content_type_key_unique unique (content_type, key)
);

create index if not exists idx_filter_sections_type_order
  on public.filter_sections (content_type, sort_order, created_at);

alter table public.filter_sections enable row level security;

grant select on public.filter_sections to anon, authenticated;
grant insert, update, delete on public.filter_sections to authenticated;
grant all on public.filter_sections to service_role;

drop policy if exists filter_sections_read_all on public.filter_sections;
create policy filter_sections_read_all on public.filter_sections
  for select to public
  using (true);

drop policy if exists filter_sections_curator_write on public.filter_sections;
create policy filter_sections_curator_write on public.filter_sections
  for all to public
  using (public.is_wedhub_curator())
  with check (public.is_wedhub_curator());

alter table public.tracks
  add column if not exists custom_filters jsonb default '{}'::jsonb;

do $$
declare
  v_tax jsonb := '{}'::jsonb;
  v_event_opts jsonb := '[]'::jsonb;
  v_sources jsonb := '["YouTube","Spotify","SoundCloud"]'::jsonb;
begin
  select coalesce(taxonomies, '{}'::jsonb)
  into v_tax
  from public.app_config
  where id = 'global'
  limit 1;

  if jsonb_typeof(v_tax->'events') = 'array' then
    select coalesce(jsonb_agg(e->>'id'), '[]'::jsonb)
    into v_event_opts
    from jsonb_array_elements(v_tax->'events') as e
    where coalesce(e->>'id', '') <> '';
  end if;

  if jsonb_typeof(v_tax->'sources') = 'array' and jsonb_array_length(v_tax->'sources') > 0 then
    v_sources := v_tax->'sources';
  end if;

  insert into public.filter_sections (key, label, content_type, is_visible, is_builtin, sort_order, options)
  values
    ('event', 'Event', 'music', true, true, 1, v_event_opts),
    ('feel', 'Feel / Mood', 'music', true, true, 2, coalesce(v_tax->'feels', '["Emotional","Happy","Upbeat","Romantic","Cinematic","Folk","Soulful"]'::jsonb)),
    ('genre', 'Genre', 'music', true, true, 3, coalesce(v_tax->'genres', '["Bollywood","Indie / Acoustic","Electronic / EDM","Orchestral / Ambient","Folk / Traditional","Pop / Soul"]'::jsonb)),
    ('culture', 'Cultural / Religion', 'music', true, true, 4, coalesce(v_tax->'cultures', '["Universal","Hindu","Sikh / Punjabi","Maharashtrian","South Indian","Sufi / Nikah","Western / Christian"]'::jsonb)),
    ('language', 'Language', 'music', true, true, 5, coalesce(v_tax->'languages', '["Hindi","English","Punjabi","Marathi","Instrumental","Tamil"]'::jsonb)),
    ('videoType', 'Video Type', 'music', true, true, 6, coalesce(v_tax->'videoTypes', '["Teaser / Trailer","Highlight Film","Same-Day Edit","Reel / Vertical","Full Documentary"]'::jsonb)),
    ('pace', 'Pace / Tempo', 'music', true, true, 7, coalesce(v_tax->'paces', '["Slow / Ballad","Mid-Tempo","Fast / High-Energy","Build-Up / Drop"]'::jsonb)),
    ('era', 'Year', 'music', true, true, 8, coalesce(v_tax->'eras', '[]'::jsonb)),
    ('vocalType', 'Vocal / Instrumental', 'music', true, true, 9, coalesce(v_tax->'vocalTypes', '["Vocals","Pure Instrumental","Unplugged / Lo-Fi","Mashup / Remix"]'::jsonb)),
    ('lengthBucket', 'Track Length', 'music', true, true, 10, coalesce(v_tax->'lengthBuckets', '["Under 3:00","3:00 - 3:45","3:45 - 4:15","4:15+"]'::jsonb)),
    ('source', 'Platform', 'music', true, true, 11, v_sources),
    ('sfxCategory', 'SFX Category', 'sfx', true, true, 1, '["Transitions & Whooshes","Risers & Impacts","Live Audio","Foley","Ambience","Camera & Film","Cinematic & Drones"]'::jsonb),
    ('source', 'Platform', 'sfx', true, true, 2, v_sources)
  on conflict (content_type, key) do nothing;
end;
$$;

-- Include custom_filters on tracks & live Music filterSections in public Couple Portal RPC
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
  v_filter_sections jsonb := '[]'::jsonb;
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
    'content_type', coalesce(t.content_type, 'music'), 'sfx_category', t.sfx_category,
    'custom_filters', coalesce(t.custom_filters, '{}'::jsonb)
  ) order by t.created_at desc), '[]'::jsonb) into v_tracks
  from public.tracks t
  where coalesce(t.content_type, 'music') <> 'sfx';

  select coalesce(taxonomies, '{}'::jsonb), coalesce(taxonomies->'events', '[]'::jsonb), coalesce(taxonomies->'feels', '[]'::jsonb)
  into v_taxonomies, v_events, v_feels
  from public.app_config where id = 'global';

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', fs.id,
    'key', fs.key,
    'label', fs.label,
    'content_type', fs.content_type,
    'is_visible', fs.is_visible,
    'is_builtin', fs.is_builtin,
    'sort_order', fs.sort_order,
    'options', fs.options
  ) order by fs.sort_order asc, fs.created_at asc), '[]'::jsonb)
  into v_filter_sections
  from public.filter_sections fs
  where fs.content_type = 'music';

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
    'feels', v_feels,
    'filterSections', v_filter_sections
  );
end;
$$;
