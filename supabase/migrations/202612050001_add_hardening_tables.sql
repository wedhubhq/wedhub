-- Migration 001: Additive hardening tables, columns, indexes, and storage bucket
-- Non-destructive: no drops, no truncates, preserves existing tracks, playlists, and site settings.

create extension if not exists "pgcrypto";

-- 1. Platform Admins table (synced with curator_team, server-enforced)
create table if not exists public.platform_admins (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  role text not null default 'wedhub_team' check (role in ('wedhub_admin', 'wedhub_team')),
  created_at timestamptz not null default now()
);

insert into public.platform_admins (email, role)
select lower(email), role from public.curator_team
on conflict (email) do nothing;

alter table public.platform_admins enable row level security;

-- 2. Opaque token-based Invites table (never exposes email in URLs)
create table if not exists public.invites (
  id uuid primary key default gen_random_uuid(),
  token text unique not null default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  studio_id uuid not null references public.workspaces(id) on delete cascade,
  role text not null default 'studio_editor' check (role in ('studio_admin', 'studio_editor', 'wedhub_admin', 'wedhub_team')),
  invited_name text not null default '',
  invited_email text not null default '',
  expires_at timestamptz not null default (now() + interval '7 days'),
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.invites enable row level security;
create index if not exists idx_invites_token on public.invites(token);
create index if not exists idx_invites_studio_id on public.invites(studio_id);

-- 3. Private Coupons table (no active coupons seeded; zero public SELECT access)
create table if not exists public.coupons (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  plan_unlocked text not null check (plan_unlocked in ('individual_paid', 'studio_paid')),
  active boolean not null default false,
  max_uses integer not null default 100,
  used_count integer not null default 0,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.coupons enable row level security;

-- 4. Couple Portal salted PIN hash columns + brute-force attempt tracking
alter table public.couple_portals add column if not exists pin_salt text not null default '';
alter table public.couple_portals add column if not exists pin_hash text not null default '';

create table if not exists public.couple_portal_attempts (
  id uuid primary key default gen_random_uuid(),
  portal_slug text not null,
  ip_hash text not null,
  failed_count integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  unique (portal_slug, ip_hash)
);

alter table public.couple_portal_attempts enable row level security;
create index if not exists idx_portal_attempts_slug_ip on public.couple_portal_attempts(portal_slug, ip_hash);

-- Hash any existing plaintext PINs safely without losing existing portal functionality
do $$
declare
  r record;
  v_salt text;
begin
  for r in select id, pin from public.couple_portals where coalesce(pin, '') <> '' and pin <> '****' loop
    v_salt := replace(gen_random_uuid()::text, '-', '');
    update public.couple_portals
    set pin_salt = v_salt,
        pin_hash = encode(sha256(convert_to(v_salt || ':' || r.pin, 'utf8')), 'hex')
    where id = r.id;
  end loop;
end;
$$;

-- Trigger to auto-hash new/updated PINs on couple_portals and scrub plaintext pin column
create or replace function public.hash_couple_portal_pin_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salt text;
begin
  if coalesce(new.pin, '') <> '' and new.pin <> '****' then
    v_salt := replace(gen_random_uuid()::text, '-', '');
    new.pin_salt := v_salt;
    new.pin_hash := encode(pg_catalog.sha256(pg_catalog.convert_to(v_salt || ':' || new.pin, 'utf8')), 'hex');
    new.pin := '****';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_hash_couple_portal_pin on public.couple_portals;
create trigger trg_hash_couple_portal_pin
  before insert or update on public.couple_portals
  for each row execute function public.hash_couple_portal_pin_fn();

-- 5. Policy Performance Indexes on studio/workspace, user, and client columns
create index if not exists idx_profiles_workspace_id on public.profiles(workspace_id);
create index if not exists idx_studio_members_workspace_id on public.studio_members(workspace_id);
create index if not exists idx_playlists_workspace_id on public.playlists(workspace_id);
create index if not exists idx_playlists_owner_id on public.playlists(owner_id);
create index if not exists idx_liked_tracks_user_id on public.liked_tracks(user_id);
create index if not exists idx_clients_workspace_id on public.clients(workspace_id);
create index if not exists idx_couples_workspace_id on public.couples(workspace_id);
create index if not exists idx_couples_client_id on public.couples(client_id);
create index if not exists idx_usage_history_workspace_id on public.usage_history(workspace_id);
create index if not exists idx_usage_history_client_id on public.usage_history(client_id);
create index if not exists idx_couple_portals_workspace_id on public.couple_portals(workspace_id);
create index if not exists idx_couple_portals_slug on public.couple_portals(slug);

-- 6. Clean active coupons & pricing out of app_config while preserving site_config & adding repeat thresholds
update public.app_config
set site_config = (
  coalesce(site_config, '{}'::jsonb)
  - 'coupons'
  - 'planPricing'
  || jsonb_build_object(
    'repeatRedDays', coalesce((site_config->>'repeatRedDays')::int, 30),
    'repeatAmberDays', coalesce((site_config->>'repeatAmberDays')::int, 90)
  )
)
where id = 'global';

-- 7. Studio logos Storage bucket (owner-only upload/update/delete; path format: <workspace_id>/<file>)
alter table public.workspaces add column if not exists logo_url text not null default '';

insert into storage.buckets (id, name, public)
values ('studio-logos', 'studio-logos', true)
on conflict (id) do nothing;

drop policy if exists "studio_logos_public_read" on storage.objects;
create policy "studio_logos_public_read" on storage.objects
  for select using (bucket_id = 'studio-logos');

drop policy if exists "studio_logos_owner_insert" on storage.objects;
create policy "studio_logos_owner_insert" on storage.objects
  for insert with check (
    bucket_id = 'studio-logos'
    and exists (
      select 1 from public.workspaces w
      where w.id::text = (storage.foldername(name))[1]
        and w.owner_id = auth.uid()
    )
  );

drop policy if exists "studio_logos_owner_update" on storage.objects;
create policy "studio_logos_owner_update" on storage.objects
  for update using (
    bucket_id = 'studio-logos'
    and exists (
      select 1 from public.workspaces w
      where w.id::text = (storage.foldername(name))[1]
        and w.owner_id = auth.uid()
    )
  );

drop policy if exists "studio_logos_owner_delete" on storage.objects;
create policy "studio_logos_owner_delete" on storage.objects
  for delete using (
    bucket_id = 'studio-logos'
    and exists (
      select 1 from public.workspaces w
      where w.id::text = (storage.foldername(name))[1]
        and w.owner_id = auth.uid()
    )
  );
