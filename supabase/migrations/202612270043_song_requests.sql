-- Additive migration: user-submitted song curation requests with RLS and shared rate limiting.
-- Does NOT store audio files; metadata and optional http(s) reference link only.

create table if not exists public.song_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  workspace_id uuid references public.workspaces(id) on delete set null,
  title text not null check (char_length(trim(title)) between 1 and 200),
  artist text check (artist is null or char_length(artist) <= 200),
  reference_url text check (
    reference_url is null
    or (char_length(reference_url) <= 500 and reference_url ~* '^https?://[^[:space:]]+$')
  ),
  notes text check (notes is null or char_length(notes) <= 500),
  search_query text check (search_query is null or char_length(search_query) <= 200),
  status text not null default 'pending' check (status in ('pending', 'approved', 'added', 'declined')),
  created_at timestamptz not null default now()
);

create index if not exists idx_song_requests_user_created
  on public.song_requests (user_id, created_at desc);

create index if not exists idx_song_requests_status_created
  on public.song_requests (status, created_at desc);

alter table public.song_requests enable row level security;

revoke all on table public.song_requests from anon, public;
grant select, insert, update on table public.song_requests to authenticated;

drop policy if exists song_requests_insert_own on public.song_requests;
create policy song_requests_insert_own
  on public.song_requests
  for insert
  to authenticated
  with check (
    (select auth.uid()) is not null
    and user_id = (select auth.uid())
    and (workspace_id is null or workspace_id = public.my_workspace_id())
  );

drop policy if exists song_requests_select_own_or_curator on public.song_requests;
create policy song_requests_select_own_or_curator
  on public.song_requests
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or public.is_wedhub_admin()
    or public.is_wedhub_curator()
  );

drop policy if exists song_requests_curator_update on public.song_requests;
create policy song_requests_curator_update
  on public.song_requests
  for update
  to authenticated
  using (public.is_wedhub_admin() or public.is_wedhub_curator())
  with check (public.is_wedhub_admin() or public.is_wedhub_curator());

-- Rate-limited RPC (10 requests / 10 min per authenticated user) reusing public.api_rate_limit_hit.
create or replace function public.submit_song_request(
  p_title text,
  p_artist text default null,
  p_reference_url text default null,
  p_notes text default null,
  p_search_query text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ws_id uuid;
  v_title text := left(trim(coalesce(p_title, '')), 200);
  v_artist text := nullif(left(trim(coalesce(p_artist, '')), 200), '');
  v_url text := nullif(left(trim(coalesce(p_reference_url, '')), 500), '');
  v_notes text := nullif(left(trim(coalesce(p_notes, '')), 500), '');
  v_query text := nullif(left(trim(coalesce(p_search_query, '')), 200), '');
  v_rl jsonb;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  if v_title = '' then
    return jsonb_build_object('ok', false, 'error', 'Please enter a song or track title.');
  end if;

  if v_url is not null and v_url !~* '^https?://[^[:space:]]+$' then
    return jsonb_build_object('ok', false, 'error', 'Please enter a valid http:// or https:// link.');
  end if;

  v_rl := public.api_rate_limit_hit('song_request:' || v_uid::text, 10, 600);
  if coalesce((v_rl->>'allowed')::boolean, false) is not true then
    return jsonb_build_object(
      'ok', false,
      'rate_limited', true,
      'retry_after_seconds', coalesce((v_rl->>'retry_after_seconds')::integer, 60),
      'error', 'Too many song requests. Please wait a few minutes and try again.'
    );
  end if;

  v_ws_id := public.my_workspace_id();

  insert into public.song_requests (
    user_id,
    workspace_id,
    title,
    artist,
    reference_url,
    notes,
    search_query,
    status
  )
  values (
    v_uid,
    v_ws_id,
    v_title,
    v_artist,
    v_url,
    v_notes,
    v_query,
    'pending'
  )
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

revoke all on function public.submit_song_request(text, text, text, text, text) from anon, public;
grant execute on function public.submit_song_request(text, text, text, text, text) to authenticated;
