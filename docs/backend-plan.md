# WedHub Backend & Hardening Plan (`backup/antigravity`)

> Status: **Audit & Plan Complete — Awaiting User Confirmation on Questions Before Build**
> Branch: `backup/antigravity` (never touch `main`, `backup/mvp-v1-2026-12-05`, or `v1.0-mvp-backup`)

## 1. Current Audit Summary
- **Live Hosting & DB:** Vercel serves static ES6 modules from `main` -> `wedhubhq.com`; Supabase Mumbai project `ykydevkykmusjultutcm` holds `tracks` (existing user tracks), `prebuilt_playlists` (e.g. Upbeat), `app_config`, `profiles`, `workspaces`, `curator_team`, `studio_members`, `clients`, `couples`, `usage_history`, `couple_portals`, `playlists`, `liked_tracks`.
- **Gaps & Security Issues Found:**
  1. Coupon codes (`VEDHASFNDS001`, `VEDHASFNDS002`) & pricing are exposed in `src/data/seed.js`, `src/pages/siteSettings.js`, `src/components/modals.js`, and public `app_config`. (User wants active coupons & visible pricing removed for now.)
  2. `profiles_own_update` and `workspaces_owner_update` allow authenticated users to self-modify `role`, `plan`, or `workspace_id` via direct REST API calls. Free-plan caps (`clients`, `playlists`, `couples`) are enforced only in browser JS.
  3. `playlists_ws_all` `with check` uses an `OR` condition allowing cross-workspace writes.
  4. `supabase/config.toml` is missing; `send-invite` & `fetch-metadata` lack JWT + role verification inside the function and `fetch-metadata` lacks strict hostname SSRF allowlisting.
  5. Invites currently leak the invited email in `?invite=<email>` instead of using an opaque random `invites.token`, and `invites` table doesn't exist yet.
  6. Couple Portal currently stores plaintext 4-digit `pin` and uses public SQL RPCs without IP/token rate limiting, instead of a dedicated `couple-portal` Edge Function (`verify_jwt = false`) comparing salted hashes with a 15-minute lockout after 5 failed attempts.
  7. `get_track_history(track_id, client_id)` with server-side `site_settings` thresholds (`<30d red`, `<90d amber`, `green`) and `usage_log` edit/delete are not implemented on Postgres yet.
  8. `supabase/migrations/` does not exist yet (only monolithic `supabase/schema.sql`), `.gitignore` only lists `.env`/`.env.local` instead of `.env*`, and `supabaseClient.js` hardcodes project URL/key directly instead of reading Vercel-compatible config.

---

## 2. Resumable Build Checklist

### Phase A — Repo & Environment Hygiene
- [ ] Update `.gitignore` to cover `.env*`.
- [ ] Support `window.__ENV` / Vercel build-time env injection or clean config without committing `.env*` or secret keys.
- [ ] Create `supabase/config.toml` declaring explicit `verify_jwt` rules (`couple-portal` = `false`, all other functions = `true`).

### Phase B — Additive, Non-Destructive Database Migrations (`supabase/migrations/`)
- [ ] `001_add_hardening_tables.sql` (strictly additive — zero `DROP` / `TRUNCATE` / data deletion):
  - Add `invites` table (`id`, `token`, `studio_id`, `role`, `expires_at`, `accepted_at`, `created_by`, `created_at`) + indexes.
  - Add `coupons` table (`id`, `code`, `plan_unlocked`, `active`, `max_uses`, `used_count`, `expires_at`, `created_at`) — zero public `SELECT`, platform_admins only, no active coupons seeded.
  - Add `platform_admins` view/table sync with `curator_team` (`wedhub_admin`, `wedhub_team`).
  - Add `couple_portal_attempts` table (`portal_slug`, `ip_hash`, `failed_count`, `locked_until`, `updated_at`) for PIN brute-force rate limiting.
  - Add `pin_hash`, `pin_salt` columns to `couple_portals` (nullable backfill helper leaving existing rows readable until migrated/hashed).
  - Add server-configurable `repeat_red_days` (`30`) and `repeat_amber_days` (`90`) defaults inside `app_config` / `site_settings`.
  - Add `studio-logos` Storage bucket with owner-only write policies.
  - Add missing policy indexes (`studio_id`/`workspace_id`, `user_id`, `client_id`, `couple_id`) across tables.
- [ ] `002_rls_and_security_definer_hardening.sql`:
  - Lock down `profiles` (`BEFORE UPDATE` trigger blocking direct changes to `role`, `plan`, `workspace_id`, `needs_onboarding` unless called by trusted `security definer` functions).
  - Lock down `workspaces` (`BEFORE UPDATE` trigger blocking client self-upgrade of `plan` or `trial_ends_at`).
  - Fix `playlists_ws_all` `with check` (`owner_id = auth.uid() and (workspace_id is null or workspace_id = public.my_workspace_id())`).
  - Add `BEFORE INSERT` triggers enforcing server-side free-plan caps (`clients`, `couples`, `playlists`) directly in Postgres.
  - Enforce `SET search_path = ''` / `public` + `REVOKE EXECUTE ... FROM anon, public` on all `SECURITY DEFINER` functions, including removing anonymous execute on old `couple_portals` SQL RPCs once the `couple-portal` Edge Function is live.
- [ ] `003_server_functions_and_demo_seed.sql`:
  - `get_track_history(p_track_id uuid, p_client_id uuid)` returning usage list + `status` (`red` / `amber` / `green`) from `site_settings` thresholds.
  - `complete_user_onboarding(...)`, `accept_invite(p_token text)`, `redeem_coupon(p_code text)` (server-side RPCs).
  - Non-destructive `ensure_demo_studio()` / seed keeping the 7 existing tracks, Upbeat playlist, and site settings untouched, adding demo studio with 2 clients & 3 couples if requested.

### Phase C — Edge Functions (`supabase/functions/` & `supabase/config.toml`)
- [ ] `couple-portal/index.ts` (`verify_jwt = false`): verifies portal slug + salted PIN hash (`pin_hash`), rate-limits per token & IP (15 min lockout after 5 failures), returns/updates only that couple's proposed/wishlist/custom tracks.
- [ ] `fetch-metadata/index.ts` (`verify_jwt = true`): requires logged-in user via `supabase.auth.getUser()`, validates URLs strictly with `new URL()` allowing only `youtube.com`, `www.youtube.com`, `m.youtube.com`, `youtu.be`, `open.spotify.com`, `soundcloud.com`, `on.soundcloud.com` (rejects all other hosts/IPs), supports oEmbed + secret API keys, returns `null` when artist/duration missing.
- [ ] `send-invite/index.ts` (`verify_jwt = true`): requires `auth.getUser()`, checks caller is studio owner/admin or platform admin, creates opaque random `invites.token` (never email in URL), emails invite link via Resend.
- [ ] `admin-reset/index.ts` & `redeem-coupon/index.ts` (`verify_jwt = true`): strict server-side role checks (`platform_admins`) and explicit confirmation token for reset.

### Phase D — Minimal Frontend Integration (Zero Visual/Copy Redesign)
- [ ] Remove visible pricing & active coupons from `src/data/seed.js`, `src/pages/siteSettings.js`, `src/components/modals.js` (keep Billing/Plans modal clean & coupon-ready only if re-enabled later, no prices or active coupons shown now).
- [ ] Connect `store.js`, `supabaseSync.js`, `couplePortal.js`, `studio.js`, `admin.js`, `modals.js` to:
  - Token-based `?invite=<random_token>` invites (never email in URL).
  - `couple-portal` Edge Function for public Couple View.
  - `get_track_history` server RPC + `usage_history` edit/delete controls.
  - Duplicate detection by normalized `title + artist` as well as URL.
  - Logo upload to `studio-logos` Storage bucket.

### Phase E — Acceptance Checks (1–9) & Final Report
- [ ] Verify all 9 acceptance checks cleanly and report exact pass/fail results plus Manual Steps for the user.
