-- Migration 008: Clear security advisor warnings by revoking anon/authenticated execute on legacy trigger/couple-portal RPCs

do $$
declare
  v_sig text;
begin
  foreach v_sig in array array[
    'public.ensure_my_profile()',
    'public.handle_new_user()'
  ]
  loop
    if to_regprocedure(v_sig) is not null then
      execute format('revoke all on function %s from anon, public', v_sig);
    end if;
  end loop;

  if to_regprocedure('public.ensure_my_profile()') is not null then
    grant execute on function public.ensure_my_profile() to authenticated;
  end if;

  foreach v_sig in array array[
    'public.handle_new_user()',
    'public.get_couple_portal_header(text)',
    'public.unlock_couple_portal(text, text)',
    'public.couple_portal_mutate(text, text, text, jsonb)'
  ]
  loop
    if to_regprocedure(v_sig) is not null then
      execute format('revoke all on function %s from anon, authenticated, public', v_sig);
    end if;
  end loop;
end;
$$;
