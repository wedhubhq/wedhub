-- Migration 016: Prevent legacy on_studio_invite_sync trigger from auto-accepting studio invites
-- on INSERT into studio_members (studio invites must be explicitly accepted via accept_invite(token)
-- so Individual Pro users see the cancellation warning and receive pending_manual_refund = true).

create or replace function public.handle_invite_inserted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'studio_members' then
    return new;
  end if;
  if coalesce(new.status, 'Active') = 'Active' then
    perform public.apply_invite_for_email(new.email);
  end if;
  return new;
end;
$$;

revoke all on function public.handle_invite_inserted() from anon, authenticated, public;
