-- Migration 020: Production Security Hardening (Defense-in-Depth Table Grants,
-- Revoke Anon Staff Email Enumeration, Trigger Execute Cleanup, Studio Logo Storage RLS Fix)
-- Strictly additive & non-destructive to live user data, portals, playlists, and auth flows.

-- 1. Remove unauthenticated staff email enumeration vector (`check_staff_login_route` is unused in client)
revoke all on function public.check_staff_login_route(text) from anon, public, authenticated;

-- 2. Revoke direct table privileges from `anon` on private tables (defense-in-depth alongside RLS).
-- Public access only needs SELECT on `app_config`; couple portals go through `couple-portal` Edge Function / dedicated RPCs.
revoke all on table
  public.auth_provider_check_attempts,
  public.clients,
  public.couple_portal_attempts,
  public.couple_portals,
  public.couples,
  public.coupon_redemption_attempts,
  public.coupon_redemptions,
  public.coupons,
  public.curator_team,
  public.deleted_accounts,
  public.feedback,
  public.invites,
  public.liked_tracks,
  public.platform_admins,
  public.playlist_items,
  public.playlists,
  public.prebuilt_playlists,
  public.profiles,
  public.studio_members,
  public.tracks,
  public.usage_history,
  public.workspaces
from anon;

grant select on public.app_config to anon;

-- Tighten `authenticated` privileges cleanly (no TRUNCATE/TRIGGER/REFERENCES DDL privileges needed on tables)
revoke truncate, trigger, references on all tables in schema public from authenticated;

-- 3. Revoke direct RPC EXECUTE on internal trigger functions from anon/authenticated/public
revoke all on function
  public.guard_couple_portal_update_fn(),
  public.guard_shared_playlist_update_fn(),
  public.guard_profile_sensitive_columns_fn(),
  public.guard_workspace_sensitive_columns_fn(),
  public.enforce_free_plan_limits_fn(),
  public.hash_couple_portal_pin_fn(),
  public.on_profile_deleted_cleanup_fn(),
  public.populate_feedback_author_fn(),
  public.sync_playlist_track_ids_fn()
from anon, authenticated, public;

-- 4. Fix typo in studio_logos storage policies (`w.name` -> `storage.objects.name`)
drop policy if exists "studio_logos_owner_insert" on storage.objects;
create policy "studio_logos_owner_insert" on storage.objects
  for insert with check (
    bucket_id = 'studio-logos'
    and exists (
      select 1 from public.workspaces w
      where w.id::text = (storage.foldername(storage.objects.name))[1]
        and w.owner_id = auth.uid()
    )
  );

drop policy if exists "studio_logos_owner_update" on storage.objects;
create policy "studio_logos_owner_update" on storage.objects
  for update using (
    bucket_id = 'studio-logos'
    and exists (
      select 1 from public.workspaces w
      where w.id::text = (storage.foldername(storage.objects.name))[1]
        and w.owner_id = auth.uid()
    )
  );

drop policy if exists "studio_logos_owner_delete" on storage.objects;
create policy "studio_logos_owner_delete" on storage.objects
  for delete using (
    bucket_id = 'studio-logos'
    and exists (
      select 1 from public.workspaces w
      where w.id::text = (storage.foldername(storage.objects.name))[1]
        and w.owner_id = auth.uid()
    )
  );
