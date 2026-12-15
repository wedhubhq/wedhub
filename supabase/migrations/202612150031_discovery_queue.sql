-- Create daily music discovery review queue with strict deduplication indexes and curator/service_role RLS

create table if not exists public.discovery_queue (
  id uuid primary key default gen_random_uuid(),
  batch_date date not null default (now() at time zone 'utc')::date,
  status text not null default 'pending' check (status in ('pending', 'approved', 'dismissed')),
  title text not null,
  artist text not null default '',
  platform text not null default 'Spotify',
  language text[] not null default '{}'::text[],
  length text not null default '',
  primary_url text not null default '',
  youtube_url text not null default '',
  spotify_url text not null default '',
  suggested_event text[] not null default '{}'::text[],
  feel_mood text[] not null default '{}'::text[],
  genre text[] not null default '{}'::text[],
  pace_tempo text not null default '',
  era text not null default '',
  vocals text not null default '',
  lyrics_instrumental text not null default '',
  instrument text[] not null default '{}'::text[],
  type_of_wedding text not null default 'both',
  hidden_keywords text[] not null default '{}'::text[],
  confidence text not null default 'spot_check',
  tier_used text not null default 'paid',
  estimated_cost_inr numeric(10, 4) not null default 0,
  discovery_reason text not null default '',
  discovery_lane text not null default '',
  published_track_id uuid references public.tracks(id) on delete set null,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

-- Deduplication unique indexes so dismissed or already-queued tracks are never re-queued
create unique index if not exists idx_discovery_queue_spotify_url_uniq
  on public.discovery_queue (lower(spotify_url))
  where spotify_url <> '';

create unique index if not exists idx_discovery_queue_youtube_url_uniq
  on public.discovery_queue (lower(youtube_url))
  where youtube_url <> '';

create unique index if not exists idx_discovery_queue_title_artist_uniq
  on public.discovery_queue (lower(btrim(title)), lower(btrim(artist)));

create index if not exists idx_discovery_queue_status_batch_date
  on public.discovery_queue (status, batch_date desc, created_at desc);

alter table public.discovery_queue enable row level security;

grant all privileges on table public.discovery_queue to service_role;
grant select, insert, update, delete on table public.discovery_queue to authenticated;

drop policy if exists "discovery_queue_curator_select" on public.discovery_queue;
create policy "discovery_queue_curator_select"
  on public.discovery_queue
  for select
  to authenticated
  using (public.is_wedhub_admin() or public.is_wedhub_curator());

drop policy if exists "discovery_queue_curator_insert" on public.discovery_queue;
create policy "discovery_queue_curator_insert"
  on public.discovery_queue
  for insert
  to authenticated
  with check (public.is_wedhub_admin() or public.is_wedhub_curator());

drop policy if exists "discovery_queue_curator_update" on public.discovery_queue;
create policy "discovery_queue_curator_update"
  on public.discovery_queue
  for update
  to authenticated
  using (public.is_wedhub_admin() or public.is_wedhub_curator())
  with check (public.is_wedhub_admin() or public.is_wedhub_curator());

drop policy if exists "discovery_queue_curator_delete" on public.discovery_queue;
create policy "discovery_queue_curator_delete"
  on public.discovery_queue
  for delete
  to authenticated
  using (public.is_wedhub_admin() or public.is_wedhub_curator());
