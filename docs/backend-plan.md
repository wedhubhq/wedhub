# WedHub Backend & Hardening Plan (`backup/antigravity`)

> Status: **Implementation Complete on `backup/antigravity` — Ready for Supabase SQL & Edge Function Deploy**
> Branch: `backup/antigravity` (never touch `main`, `backup/mvp-v1-2026-12-05`, or `v1.0-mvp-backup`)

## 1. Current Audit Summary
- **Live Hosting & DB:** Vercel serves static ES6 modules from `main` -> `wedhubhq.com` (`SUPABASE_URL`: `https://auth.wedhubhq.com`); Supabase Mumbai project `ykydevkykmusjultutcm` holds `tracks` (existing user tracks), `prebuilt_playlists` (e.g. Upbeat), `app_config`, `profiles`, `workspaces`, `curator_team`, `studio_members`, `clients`, `couples`, `usage_history`, `couple_portals`, `playlists`, `liked_tracks`.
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
- [x] Update `.gitignore` to cover `.env*`.
- [x] Support `window.__WEDHUB_ENV__` / Vercel build-time env injection (`vercel.json` -> `src/env.js`) without committing `.env*` or keys.
- [x] Create `supabase/config.toml` declaring explicit `verify_jwt` rules (`couple-portal` = `false`, all other functions = `true`).

### Phase B — Additive, Non-Destructive Database Migrations (`supabase/migrations/`)
- [x] `202612050001_add_hardening_tables.sql` (strictly additive — zero `DROP` / `TRUNCATE` / data deletion):
  - `invites` table (`id`, `token`, `studio_id`, `role`, `expires_at`, `accepted_at`, `created_by`, `created_at`) + indexes.
  - Private `coupons` table (`id`, `code`, `plan_unlocked`, `active`, `max_uses`, `used_count`, `expires_at`, `created_at`) — zero public `SELECT`, platform_admins only, no active coupons seeded.
  - `platform_admins` table synced with `curator_team` (`wedhub_admin`, `wedhub_team`).
  - `couple_portal_attempts` table (`portal_slug`, `ip_hash`, `failed_count`, `locked_until`, `updated_at`) for PIN brute-force rate limiting.
  - `pin_hash`, `pin_salt` columns + trigger on `couple_portals` scrubbing plaintext PINs.
  - Strips `coupons`/`planPricing` out of `app_config` while preserving `site_config` & adding `repeatRedDays` (`30`) and `repeatAmberDays` (`90`).
  - `studio-logos` Storage bucket with owner-only write policies.
  - Policy performance indexes (`workspace_id`, `owner_id`, `user_id`, `client_id`, `slug`, `token`).
- [x] `202612050002_rls_and_security_hardening.sql`:
  - Locks down `profiles` (`BEFORE UPDATE` trigger blocking direct changes to `role`, `plan`, `workspace_id`, `needs_onboarding`).
  - Locks down `workspaces` (`BEFORE UPDATE` trigger blocking direct self-upgrade of `plan`, `kind`, `owner_id`, `trial_ends_at`).
  - Tightens `playlists_ws_all` and `clients_owner_write` RLS policies.
  - `BEFORE INSERT` triggers enforcing server-side free-plan caps (`clients`, `couples`, `playlists`) in Postgres.
  - Hardens `SECURITY DEFINER` helpers (`SET search_path = ''`) and revokes anonymous `EXECUTE` on legacy couple portal SQL RPCs & tables.
- [x] `202612050003_server_rpcs_and_demo_studio.sql`:
  - `get_track_history(p_track_id uuid, p_client_id uuid)` returning usage list + `status` (`red` / `amber` / `green`) from `site_config` thresholds.
  - `complete_user_onboarding(...)`, `accept_invite(p_token text)`, `redeem_coupon_code(p_code text)` (server-side RPCs, `REVOKE EXECUTE ... FROM anon, public`).
  - Non-destructive `Demo Studio (Test)` (2 clients, 3 couples) preserving all existing tracks, Upbeat playlist, and site settings.

### Phase C — Edge Functions (`supabase/functions/` & `supabase/config.toml`)
- [x] `couple-portal/index.ts` (`verify_jwt = false`): verifies portal slug + salted PIN hash (`pin_hash`), rate-limits per token & IP (15 min lockout after 5 failures), returns/updates only that couple's proposed/wishlist/custom tracks.
- [x] `fetch-metadata/index.ts` (`verify_jwt = true`): requires logged-in user via `supabase.auth.getUser()`, validates URLs strictly with `new URL()` allowing only `youtube.com`, `www.youtube.com`, `m.youtube.com`, `youtu.be`, `open.spotify.com`, `soundcloud.com`, `on.soundcloud.com` (rejects all other hosts/IPs), supports oEmbed + secret API keys, returns `null` when artist/duration missing.
- [x] `send-invite/index.ts` (`verify_jwt = true`): requires `auth.getUser()`, checks caller is studio owner/admin or platform admin, creates opaque random `invites.token` (never email in URL), emails invite link via Resend.
- [x] `admin-reset/index.ts` & `redeem-coupon/index.ts` (`verify_jwt = true`): strict server-side role checks (`platform_admins`) and explicit `CONFIRM_RESET_ALL_DATA` guard for reset.

### Phase D — Minimal Frontend Integration (Zero Visual/Copy Redesign)
- [x] Removed visible pricing & active coupons (`VEDHASFNDS001`, `VEDHASFNDS002`) from `src/data/seed.js`, `src/pages/siteSettings.js`, `src/components/modals.js`, `src/services/store.js`.
- [x] Connected `store.js`, `supabaseSync.js`, `app.js`, `couplePortal.js`, `studio.js`, `admin.js`, `modals.js` to:
  - Token-based `?invite=<random_token>` invites (never email in URL).
  - `couple-portal` Edge Function for public Couple View.
  - `get_track_history` server RPC + `usage_history` edit/delete controls.
  - Duplicate detection by normalized `title + artist` as well as URL.
  - Studio logo upload to `studio-logos` Storage bucket.
  - Strict `http(s)` URL sanitization and nullable `artist`/`duration` handling.

### Phase E — Verification & Acceptance Checks
- [ ] Run JS syntax check, secret scan, and automated API/browser acceptance checks (Checks 1–9).
