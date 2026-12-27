-- Additive migration: single active session enforcement (1 active session per user account)
-- Does NOT lock by IP; stores a server-backed session_id token per auth.users row so the newest
-- login supersedes older sessions without disrupting same-browser tabs or public couple portals.

create table if not exists public.user_active_sessions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  session_id text not null check (char_length(trim(session_id)) > 0),
  device_hint text,
  allow_multi_session boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.user_active_sessions enable row level security;

-- Strict least-privilege access: authenticated users may only SELECT their own row.
-- All writes happen exclusively through public.claim_active_session() (SECURITY DEFINER).
revoke all on table public.user_active_sessions from anon, public;
revoke insert, update, delete, truncate on table public.user_active_sessions from authenticated;
grant select on table public.user_active_sessions to authenticated;

drop policy if exists user_active_sessions_select_own on public.user_active_sessions;
create policy user_active_sessions_select_own
  on public.user_active_sessions
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- Claim the caller's single active session slot (latest login wins).
-- Preserves allow_multi_session (which can only be flipped via service_role / SQL Editor).
create or replace function public.claim_active_session(
  p_session_id text,
  p_device_hint text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_session_id text := trim(coalesce(p_session_id, ''));
  v_device_hint text := nullif(left(trim(coalesce(p_device_hint, '')), 160), '');
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  if v_session_id = '' then
    raise exception 'session_id is required.' using errcode = '22023';
  end if;

  insert into public.user_active_sessions (user_id, session_id, device_hint, updated_at)
  values (v_uid, v_session_id, v_device_hint, now())
  on conflict (user_id) do update
    set session_id = excluded.session_id,
        device_hint = excluded.device_hint,
        updated_at = now();

  return true;
end;
$$;

-- Verify whether the caller's local session_id matches the active session stored on the server.
create or replace function public.is_active_session(
  p_session_id text
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_stored_session_id text;
  v_allow_multi boolean := false;
  v_candidate text := trim(coalesce(p_session_id, ''));
begin
  if v_uid is null then
    return false;
  end if;

  select s.session_id, s.allow_multi_session
    into v_stored_session_id, v_allow_multi
  from public.user_active_sessions s
  where s.user_id = v_uid;

  if not found then
    return false;
  end if;

  if v_allow_multi then
    return true;
  end if;

  if v_candidate = '' then
    return false;
  end if;

  return v_stored_session_id = v_candidate;
end;
$$;

revoke all on function public.claim_active_session(text, text) from anon, public;
grant execute on function public.claim_active_session(text, text) to authenticated;

revoke all on function public.is_active_session(text) from anon, public;
grant execute on function public.is_active_session(text) to authenticated;
