# WedHub Beta QA & Refinement Execution Checklist

Branch: `backup/antigravity`
Supabase Project: `ykydevkykmusjultutcm` (Note: `list_projects` / `list_branches` confirmed no staging project or DB branch exists; all migrations below are strictly additive and non-destructive.)

---

## Phase 1: Database, RLS, Coupons, Feedback, Unified Auth
- [x] Write & apply strictly additive migration `202612050012_beta_qa_refinement_phase1.sql`:
  - [x] Extend `tracks` with `catalog_style` (`western` | `south_asian` | `both`, default `'both'`) and `hidden_tags` (`text[]`, default `{}`).
  - [x] Extend `prebuilt_playlists` and `playlists` with `catalog_style` (`western` | `south_asian` | `both`, default `'both'`).
  - [x] Create `playlist_items` table (`id`, `playlist_id`, `track_id`, `added_by`, `position`, `created_at`) + backfill from existing `playlists.track_ids` + sync trigger + strict RLS (`studio_editor` can delete only rows where `added_by = auth.uid()` in shared playlists; only `studio_admin`/owner can rename/delete shared playlists).
  - [x] Extend `profiles` & `workspaces` with `wedding_focus` (`western` | `south_asian`, default `'western'`); extend `profiles` with `terms_accepted_at`, `pending_manual_refund`, `previous_plan`, `cancelled_pro_at`, `coupon_code_used`, `invoice_refs`; strengthen column-guard triggers and verified-email admin check (`email_confirmed_at is not null`).
  - [x] Extend `couple_portals` with `catalog_style`, `client_name`, `wedding_month`, `wedding_year` (backfilled from `clients`/`couples`) + `fetch_couple_portal_catalog` rate-limited PIN-verified RPC fallback.
  - [x] Create `feedback` table (`id`, `user_id`, `user_name`, `user_email`, `plan`, `page_url`, `comment`, `created_at`) with tamper-proof author trigger and strict RLS (`INSERT` auth own row, `SELECT` admin only).
  - [x] Upgrade `coupons`, `coupon_redemptions` (`user_email`), & `coupon_redemption_attempts` rate limiting + atomic `redeem_coupon_code` / `redeem_coupon` RPC supporting active paid plan guards & `Individual -> Studio Pro` setup check.
  - [x] Add `get_pending_invite_details` and update `accept_invite` to support explicit confirmation when cancelling `Individual (Pro)` (marking `pending_manual_refund = true`, without fake automated refunds).
  - [x] Add admin-only RPCs: `admin_list_users`, `admin_list_feedback`, `admin_revoke_coupon_redemption`, `admin_mark_refund_resolved`, and `get_beta_coupon_stats` with redeemed email details.
- [x] Implement Unified Auth (remove Staff Login button & hardcoded `wedhubhq@gmail.com`), Google OAuth + Email OTP, Skip Intro Video, Required Terms & Privacy Checkbox + Modal (with placeholder legal draft comment), Pending Invite Confirmation Modal, and Complete Studio Setup Modal.
- [x] Verify Phase 1 DB/RLS/API checks & JS syntax; commit Phase 1.

## Phase 2: Global UI, Home, Explore, Playlists
- [x] Tighten card border radius by ~25% (`styles/main.css`) and keep left sidebar locked on scroll.
- [x] Rename `Explore Tracks` -> `Explore` (sidebar + page heading).
- [x] Rename `Use this track` -> `USE` on track rows (`src/components/trackRow.js`) with compact pill styling.
- [x] Remove duplicate top-right header plan badge; keep plan badge in bottom-left sidebar.
- [x] Add **Report an issue / Share Feedback** button below sidebar plan card + Feedback modal writing to `public.feedback`.
- [x] Update **Home**: section order (1. Pre-Built Playlists, 2. Explore Events, 3. Recently Added Songs top 10), filtered by `wedding_focus`.
- [x] Update **Explore**: per-session seeded randomization (`View More` +20 at a time without skips/duplicates), `wedding_focus` prioritization (no hidden gated content), hidden `hidden_tags` search matching.
- [x] Update **Playlists**: List View sorted by `created_at ASC`, **All** tab + Search bar, conditional origin badges (`Personal`/`Shared`/`Pre-Built` shown only in **All** tab), `added_by` attribution enforcement on shared playlist track removal & rename/delete guards.
- [x] Verify Phase 2 UI/API/syntax; commit Phase 2.

## Phase 3: Studio, Invites, Couple Portal
- [x] Keep **Studio** focused strictly on team invites & editor management (Studio Team view + remove/invite actions).
- [x] Update invite email copy (`send-invite/index.ts`) and in-app invite preview/acceptance flow with explicit Individual Pro cancellation + pending manual refund notice.
- [x] Enforce promo code rules & Complete Your Studio Setup flow in Billing & Plans.
- [x] Clean **Couple Portal (Editor View)**: remove **Preview Couple View**, add **Wedding Music Style** (`western` / `south_asian` defaulted to editor `wedding_focus`), **Client Name** selector/quick-create, **Wedding Month & Year** to Create Couple Link, add Master Search + `Client`/`Year`/`Month` filters + collapsible Client grouping (chronological inside each client + flat toggle).
- [x] Clean **Couple View**: filter initial catalog by link's `catalog_style`, keep Search open to full catalog, rename **Browse Catalogue** -> **Explore Songs** with full event/mood filters & 20-per-click **View More** pagination, minimal **"Where should we use it?"** popup on `+ Add to Wishlist`, auto-fill on URL paste without manual Auto-Fill button (`couplePortal.js`).
- [x] Verify Phase 3 UI/API/syntax; commit Phase 3.

## Phase 4: Curator Console, Admin Tabs & Full Acceptance Suite
- [x] Curator Console (`admin.js`): add **Type of Wedding** (`Western`, `South Asian`, `Both` -> `catalog_style`) & **Search Keywords / Hidden Tags** (`hidden_tags`) for tracks & prebuilt playlists (never exposed as frontend filter pills).
- [x] Site Settings (`siteSettings.js`): add **Users Tab** (searchable directory with name, email, phone, joined date, role/plan, coupon used, invoice refs, pending manual refund badge), **Feedback Tab** (chronological read-only viewer), and upgraded **Coupons Tab** (create, list active/paused, view redeemed emails, revoke single email redemption, deactivate/delete coupon).
- [x] Run full verification pass across all 7 Acceptance Checks (DB/RLS role-impersonated SQL tests rolled back cleanly, uncached headless browser landing & unified modal checks, JS module syntax check via `jsc`, secret/env scan).
- [x] Deploy updated Edge Functions (`send-invite`, `couple-portal`), commit Phase 4, push `backup/antigravity`, and prepare manual setup instructions (Custom SMTP + Google OAuth).
