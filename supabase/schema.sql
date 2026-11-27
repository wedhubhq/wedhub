-- WedHub Production Schema for Supabase (Postgres + Auth + RLS + Storage)
-- Paste into Supabase Dashboard -> SQL Editor -> Run once.

create extension if not exists "pgcrypto";

-- 1. Workspaces (Individual accounts or Studio organizations)
create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'individual' check (kind in ('individual', 'studio')),
  plan text not null default 'individual_free' check (plan in ('individual_free', 'individual_paid', 'studio_trial', 'studio_paid')),
  owner_id uuid references auth.users(id) on delete set null,
  trial_ends_at timestamptz,
  billing jsonb not null default '{"status":"Free Plan"}'::jsonb,
  created_at timestamptz not null default now()
);

-- 2. User Profiles (1-to-1 with auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text unique not null,
  name text not null default '',
  phone text not null default '',
  agency text not null default '',
  role text not null default 'individual_editor' check (
    role in ('individual_editor', 'studio_admin', 'studio_editor', 'wedhub_admin', 'wedhub_team')
  ),
  plan text not null default 'individual_free' check (
    plan in ('individual_free', 'individual_paid', 'studio_trial', 'studio_paid')
  ),
  workspace_id uuid references public.workspaces(id) on delete set null,
  avatar jsonb not null default '{"type":"character","value":"char-director"}'::jsonb,
  needs_onboarding boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Global Site Settings & Taxonomies (single row id = 'global')
create table if not exists public.app_config (
  id text primary key default 'global',
  site_config jsonb not null default '{}'::jsonb,
  taxonomies jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- 4. Curator Team (WedHub Admins & Team Curators)
create table if not exists public.curator_team (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text unique not null,
  role text not null default 'wedhub_team' check (role in ('wedhub_admin', 'wedhub_team')),
  status text not null default 'Active',
  created_at timestamptz not null default now()
);

insert into public.curator_team (name, email, role, status)
values
  ('Paritosh', 'wedhubhq@gmail.com', 'wedhub_admin', 'Active'),
  ('Paritosh', 'paritosh@wedhub.in', 'wedhub_admin', 'Active')
on conflict (email) do nothing;

-- 5. Studio Team Invites / Members
create table if not exists public.studio_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  email text not null,
  role text not null default 'studio_editor' check (role in ('studio_admin', 'studio_editor')),
  status text not null default 'Active',
  created_at timestamptz not null default now()
);

-- 6. Curated Catalogue Tracks
create table if not exists public.tracks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  artist text not null,
  source text not null default 'Spotify',
  duration text not null default '3:30',
  length_bucket text not null default '3:00 - 3:45',
  url text not null,
  spotify_url text not null default '',
  soundcloud_url text not null default '',
  youtube_url text not null default '',
  language text not null default 'Hindi',
  genre text not null default '',
  culture text not null default 'Universal',
  pace text not null default 'Mid-Tempo',
  vocal_type text not null default 'Vocals',
  era text not null default '2020s',
  events text[] not null default array['Pre-Wedding']::text[],
  feels text[] not null default array['Romantic']::text[],
  video_types text[] not null default array['Highlight Film']::text[],
  notes text not null default '',
  trending boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- 7. Pre-Built Playlists (curated by WedHub)
create table if not exists public.prebuilt_playlists (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  tag text not null default 'Wedding',
  thumbnail text not null default './assets/thumbnails/pl-golden-hour.jpg',
  track_ids uuid[] not null default array[]::uuid[],
  created_at timestamptz not null default now()
);

-- 8. User & Studio Playlists
create table if not exists public.playlists (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  scope text not null default 'personal' check (scope in ('personal', 'shared')),
  title text not null,
  tag text not null default 'Custom',
  thumbnail text not null default '',
  track_ids uuid[] not null default array[]::uuid[],
  created_at timestamptz not null default now()
);

-- 9. Liked Tracks per User
create table if not exists public.liked_tracks (
  user_id uuid not null references auth.users(id) on delete cascade,
  track_id uuid not null references public.tracks(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, track_id)
);

-- 10. Clients & Couples
create table if not exists public.clients (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  contact_email text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.couples (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  names text not null,
  wedding_date text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now()
);

-- 11. Track Repeat Usage History
create table if not exists public.usage_history (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  track_id uuid,
  custom_title text not null default '',
  custom_urls text[] not null default array[]::text[],
  normalized_title text not null default '',
  client_id uuid not null references public.clients(id) on delete cascade,
  couple_id uuid references public.couples(id) on delete set null,
  event text not null default 'Highlight',
  film_note text not null default '',
  logged_by text not null default '',
  used_at date not null default current_date,
  created_at timestamptz not null default now()
);

-- 12. Couple Portals
create table if not exists public.couple_portals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  couple_id uuid not null references public.couples(id) on delete cascade,
  slug text unique not null,
  pin text not null,
  editor_message text not null default '',
  proposed_tracks jsonb not null default '[]'::jsonb,
  wishlist_track_ids uuid[] not null default array[]::uuid[],
  custom_links jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

-- Helper Security Functions (no RLS recursion)
create or replace function public.my_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid();
$$;

create or replace function public.my_workspace_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select workspace_id from public.profiles where id = auth.uid();
$$;

create or replace function public.is_wedhub_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists(
    select 1 from public.profiles where id = auth.uid() and role = 'wedhub_admin'
  );
$$;

create or replace function public.is_wedhub_curator()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists(
    select 1 from public.profiles where id = auth.uid() and role in ('wedhub_admin', 'wedhub_team')
  );
$$;

-- Provision profile + workspace helper (used by signup trigger & self-heal RPC)
create or replace function public.provision_user_profile(p_user_id uuid, p_email text, p_meta jsonb default '{}'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_existing_id uuid;
  v_curator_role text;
  v_curator_name text;
  v_studio_role text;
  v_studio_ws uuid;
  v_studio_name text;
  v_ws_id uuid;
  v_role text := 'individual_editor';
  v_plan text := 'individual_free';
  v_name text;
begin
  select id into v_existing_id from public.profiles where id = p_user_id;
  if v_existing_id is not null then
    return v_existing_id;
  end if;

  v_email := lower(coalesce(p_email, ''));
  v_name := coalesce(nullif(p_meta->>'name', ''), split_part(v_email, '@', 1), 'User');

  select role, name into v_curator_role, v_curator_name
  from public.curator_team where lower(email) = v_email limit 1;

  select role, workspace_id, name into v_studio_role, v_studio_ws, v_studio_name
  from public.studio_members where lower(email) = v_email limit 1;

  if v_curator_role is not null then
    v_role := v_curator_role;
    v_plan := 'studio_paid';
    v_name := coalesce(nullif(v_curator_name, ''), v_name);
    insert into public.workspaces (name, kind, plan, owner_id)
    values ('WedHub Editorial', 'studio', 'studio_paid', p_user_id)
    returning id into v_ws_id;
  elsif v_studio_role is not null then
    v_role := v_studio_role;
    v_ws_id := v_studio_ws;
    select plan into v_plan from public.workspaces where id = v_ws_id;
    v_plan := coalesce(v_plan, 'studio_trial');
    v_name := coalesce(nullif(v_studio_name, ''), v_name);
  else
    insert into public.workspaces (name, kind, plan, owner_id)
    values (v_name || ' Workspace', 'individual', 'individual_free', p_user_id)
    returning id into v_ws_id;
  end if;

  insert into public.profiles (id, email, name, role, plan, workspace_id, needs_onboarding)
  values (p_user_id, v_email, v_name, v_role, v_plan, v_ws_id, (v_curator_role is null and v_studio_role is null))
  on conflict (id) do nothing;

  return p_user_id;
end;
$$;

create or replace function public.ensure_my_profile()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user record;
begin
  if auth.uid() is null then return null; end if;
  select id, email, raw_user_meta_data into v_user from auth.users where id = auth.uid();
  if v_user.id is null then return null; end if;
  return public.provision_user_profile(v_user.id, v_user.email, v_user.raw_user_meta_data);
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.provision_user_profile(new.id, new.email, new.raw_user_meta_data);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Apply pending curator or studio invites to existing users too (skips onboarding automatically)
create or replace function public.apply_invite_for_email(p_email text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_prof record;
  v_cur record;
  v_sm record;
  v_ws_plan text;
begin
  if v_email = '' then return; end if;
  select * into v_prof from public.profiles where lower(email) = v_email limit 1;
  if v_prof.id is null then return; end if;

  select * into v_cur from public.curator_team where lower(email) = v_email limit 1;
  if v_cur.id is not null then
    update public.profiles
    set role = v_cur.role,
        plan = 'studio_paid',
        needs_onboarding = false,
        updated_at = now()
    where id = v_prof.id;
    if v_prof.workspace_id is not null then
      update public.workspaces set plan = 'studio_paid', kind = 'studio' where id = v_prof.workspace_id;
    end if;
    update public.curator_team set status = 'Active' where id = v_cur.id;
    return;
  end if;

  select * into v_sm from public.studio_members where lower(email) = v_email order by created_at desc limit 1;
  if v_sm.id is not null then
    select plan into v_ws_plan from public.workspaces where id = v_sm.workspace_id;
    update public.profiles
    set role = v_sm.role,
        workspace_id = v_sm.workspace_id,
        plan = coalesce(v_ws_plan, 'studio_trial'),
        needs_onboarding = false,
        updated_at = now()
    where id = v_prof.id;
    update public.studio_members set status = 'Active' where id = v_sm.id;
  end if;
end;
$$;

create or replace function public.sync_my_pending_invites()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
begin
  select email into v_email from auth.users where id = auth.uid();
  if v_email is not null then
    perform public.apply_invite_for_email(v_email);
  end if;
end;
$$;

create or replace function public.handle_invite_inserted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.apply_invite_for_email(new.email);
  return new;
end;
$$;

drop trigger if exists on_curator_invite_sync on public.curator_team;
create trigger on_curator_invite_sync
  after insert on public.curator_team
  for each row execute function public.handle_invite_inserted();

drop trigger if exists on_studio_invite_sync on public.studio_members;
create trigger on_studio_invite_sync
  after insert on public.studio_members
  for each row execute function public.handle_invite_inserted();

-- Enable RLS across all tables
alter table public.workspaces enable row level security;
alter table public.profiles enable row level security;
alter table public.app_config enable row level security;
alter table public.curator_team enable row level security;
alter table public.studio_members enable row level security;
alter table public.tracks enable row level security;
alter table public.prebuilt_playlists enable row level security;
alter table public.playlists enable row level security;
alter table public.liked_tracks enable row level security;
alter table public.clients enable row level security;
alter table public.couples enable row level security;
alter table public.usage_history enable row level security;
alter table public.couple_portals enable row level security;

-- RLS Policies
create policy "app_config_read_all" on public.app_config for select using (true);
create policy "app_config_admin_write" on public.app_config for all using (public.is_wedhub_admin()) with check (public.is_wedhub_admin());

create policy "profiles_own_read" on public.profiles for select using (id = auth.uid() or workspace_id = public.my_workspace_id() or public.is_wedhub_admin());
create policy "profiles_own_update" on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());

create policy "workspaces_member_read" on public.workspaces for select using (id = public.my_workspace_id() or owner_id = auth.uid());
create policy "workspaces_owner_update" on public.workspaces for update using (owner_id = auth.uid());

create policy "curator_team_read" on public.curator_team for select using (public.is_wedhub_curator());
create policy "curator_team_admin_all" on public.curator_team for all using (public.is_wedhub_admin()) with check (public.is_wedhub_admin());

create policy "studio_members_ws_read" on public.studio_members for select using (workspace_id = public.my_workspace_id());
create policy "studio_members_admin_write" on public.studio_members for all
  using (workspace_id = public.my_workspace_id() and (public.my_role() = 'studio_admin' or public.is_wedhub_admin()))
  with check (workspace_id = public.my_workspace_id());

create policy "tracks_read_auth" on public.tracks for select using (auth.role() = 'authenticated');
create policy "tracks_curator_write" on public.tracks for all using (public.is_wedhub_curator()) with check (public.is_wedhub_curator());

create policy "prebuilt_read_auth" on public.prebuilt_playlists for select using (auth.role() = 'authenticated');
create policy "prebuilt_admin_insert_delete" on public.prebuilt_playlists for insert with check (public.is_wedhub_admin());
create policy "prebuilt_admin_delete" on public.prebuilt_playlists for delete using (public.is_wedhub_admin());
create policy "prebuilt_curator_update" on public.prebuilt_playlists for update using (public.is_wedhub_curator()) with check (public.is_wedhub_curator());

create policy "playlists_ws_all" on public.playlists for all
  using ((scope = 'personal' and owner_id = auth.uid()) or (scope = 'shared' and workspace_id = public.my_workspace_id()))
  with check (owner_id = auth.uid() or workspace_id = public.my_workspace_id());

create policy "liked_tracks_own" on public.liked_tracks for all using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "clients_ws_all" on public.clients for all using (workspace_id = public.my_workspace_id()) with check (workspace_id = public.my_workspace_id());
create policy "couples_ws_all" on public.couples for all using (workspace_id = public.my_workspace_id()) with check (workspace_id = public.my_workspace_id());
create policy "usage_history_ws_all" on public.usage_history for all using (workspace_id = public.my_workspace_id()) with check (workspace_id = public.my_workspace_id());
create policy "couple_portals_ws_all" on public.couple_portals for all using (workspace_id = public.my_workspace_id()) with check (workspace_id = public.my_workspace_id());

-- Secure Couple Portal Public RPCs (PIN-verified access without requiring couple signup)
create or replace function public.get_couple_portal_header(p_slug text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_portal record;
  v_client text;
  v_couple text;
begin
  select * into v_portal from public.couple_portals where slug = p_slug limit 1;
  if v_portal is null then return null; end if;
  select name into v_client from public.clients where id = v_portal.client_id;
  select names into v_couple from public.couples where id = v_portal.couple_id;
  return jsonb_build_object(
    'id', v_portal.id,
    'slug', v_portal.slug,
    'clientName', coalesce(v_client, 'Studio'),
    'coupleNames', coalesce(v_couple, 'Couple'),
    'editorMessage', v_portal.editor_message
  );
end;
$$;

create or replace function public.unlock_couple_portal(p_slug text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_portal record;
  v_client text;
  v_couple text;
  v_tracks jsonb;
begin
  select * into v_portal from public.couple_portals where slug = p_slug and pin = trim(p_pin) limit 1;
  if v_portal is null then return jsonb_build_object('ok', false); end if;
  select name into v_client from public.clients where id = v_portal.client_id;
  select names into v_couple from public.couples where id = v_portal.couple_id;
  select coalesce(jsonb_agg(t), '[]'::jsonb) into v_tracks from public.tracks t;

  return jsonb_build_object(
    'ok', true,
    'portal', jsonb_build_object(
      'id', v_portal.id,
      'slug', v_portal.slug,
      'clientName', coalesce(v_client, 'Studio'),
      'coupleNames', coalesce(v_couple, 'Couple'),
      'editorMessage', v_portal.editor_message,
      'proposedTracks', v_portal.proposed_tracks,
      'wishlistTrackIds', v_portal.wishlist_track_ids,
      'customLinks', v_portal.custom_links
    ),
    'tracks', v_tracks
  );
end;
$$;

create or replace function public.couple_portal_mutate(p_slug text, p_pin text, p_action text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_portal record;
  v_track_id uuid;
  v_wishlist uuid[];
  v_proposed jsonb;
  v_custom jsonb;
begin
  select * into v_portal from public.couple_portals where slug = p_slug and pin = trim(p_pin) limit 1;
  if v_portal is null then return jsonb_build_object('error', 'Invalid PIN'); end if;

  v_wishlist := v_portal.wishlist_track_ids;
  v_proposed := v_portal.proposed_tracks;
  v_custom := v_portal.custom_links;

  if p_action = 'toggle_wishlist' then
    v_track_id := (p_payload->>'trackId')::uuid;
    if v_track_id = any(v_wishlist) then
      v_wishlist := array_remove(v_wishlist, v_track_id);
    else
      v_wishlist := array_append(v_wishlist, v_track_id);
    end if;
    update public.couple_portals set wishlist_track_ids = v_wishlist where id = v_portal.id;
  elsif p_action = 'respond_proposed' then
    v_track_id := (p_payload->>'trackId')::uuid;
    v_proposed := (
      select coalesce(jsonb_agg(
        case when (elem->>'trackId') = (v_track_id::text)
          then jsonb_set(elem, '{status}', to_jsonb(p_payload->>'status'))
          else elem
        end
      ), '[]'::jsonb)
      from jsonb_array_elements(v_proposed) elem
    );
    if (p_payload->>'status') = 'approved' and not (v_track_id = any(v_wishlist)) then
      v_wishlist := array_append(v_wishlist, v_track_id);
    end if;
    update public.couple_portals set proposed_tracks = v_proposed, wishlist_track_ids = v_wishlist where id = v_portal.id;
  elsif p_action = 'add_custom_link' then
    v_custom := v_custom || jsonb_build_array(p_payload);
    update public.couple_portals set custom_links = v_custom where id = v_portal.id;
  end if;

  return jsonb_build_object('ok', true, 'proposedTracks', v_proposed, 'wishlistTrackIds', v_wishlist, 'customLinks', v_custom);
end;
$$;

-- Storage bucket for thumbnails
insert into storage.buckets (id, name, public)
values ('thumbnails', 'thumbnails', true)
on conflict (id) do nothing;

create policy "thumbnails_public_read" on storage.objects for select using (bucket_id = 'thumbnails');
create policy "thumbnails_auth_upload" on storage.objects for insert with check (bucket_id = 'thumbnails' and auth.role() = 'authenticated');

-- Schema, Table, and RPC Grants (RLS policies govern row-level permissions)
grant usage on schema public to anon, authenticated;

grant select on public.app_config to anon, authenticated;
grant insert, update, delete on public.app_config to authenticated;

grant select, insert, update, delete on
  public.workspaces,
  public.profiles,
  public.curator_team,
  public.studio_members,
  public.tracks,
  public.prebuilt_playlists,
  public.playlists,
  public.liked_tracks,
  public.clients,
  public.couples,
  public.usage_history,
  public.couple_portals
to authenticated;

grant execute on function
  public.my_role(),
  public.my_workspace_id(),
  public.is_wedhub_admin(),
  public.is_wedhub_curator(),
  public.ensure_my_profile(),
  public.sync_my_pending_invites()
to authenticated;

grant execute on function
  public.get_couple_portal_header(text),
  public.unlock_couple_portal(text, text),
  public.couple_portal_mutate(text, text, text, jsonb)
to anon, authenticated;
