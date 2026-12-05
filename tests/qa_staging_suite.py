#!/usr/bin/env python3
"""
Automated Supabase Staging Security & E2E Fixture Script for wedhub-staging.
Reads credentials solely from .env.test (never prints secrets, never targets live prod).
"""

import json
import os
import sys
import time
import uuid
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

REPO_ROOT = "/Users/paritosh/.gemini/antigravity/scratch/wedhub"
ENV_PATH = os.path.join(REPO_ROOT, ".env.test")
STATE_PATH = "/tmp/qa_staging_state.json"
EXPECTED_STAGING_HOST = "yueawarxwcfvevncwobc.supabase.co"


def load_env():
    env = {}
    with open(ENV_PATH, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip("'\"")
    url = env.get("SUPABASE_URL", "").rstrip("/")
    pub = env.get("SUPABASE_PUBLISHABLE_KEY", "")
    sec = env.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if EXPECTED_STAGING_HOST not in url or "ykydevkykmusjultutcm" in url or "auth.wedhubhq.com" in url:
        raise RuntimeError(f"SAFETY ABORT: Unexpected SUPABASE_URL host: {url}")
    if not pub or not sec:
        raise RuntimeError("Missing SUPABASE_PUBLISHABLE_KEY or SUPABASE_SERVICE_ROLE_KEY in .env.test")
    return url, pub, sec


def http_json(method, url, headers=None, body=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8") or "{}"
            try:
                return resp.status, json.loads(raw)
            except Exception:
                return resp.status, raw
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace") or "{}"
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw


class StagingClient:
    def __init__(self, url, pub_key, sec_key):
        self.url = url
        self.pub_key = pub_key
        self.sec_key = sec_key

    def admin_headers(self):
        return {
            "apikey": self.sec_key,
            "Authorization": f"Bearer {self.sec_key}",
            "Content-Type": "application/json",
            "Prefer": "return=representation",
        }

    def user_headers(self, jwt, extra=None):
        h = {
            "apikey": self.pub_key,
            "Authorization": f"Bearer {jwt}",
            "Content-Type": "application/json",
            "Prefer": "return=representation",
        }
        if extra:
            h.update(extra)
        return h

    def create_user(self, email, password, name):
        st, res = http_json(
            "POST",
            f"{self.url}/auth/v1/admin/users",
            headers=self.admin_headers(),
            body={
                "email": email,
                "password": password,
                "email_confirm": True,
                "user_metadata": {"name": name},
            },
        )
        if st not in (200, 201) or not isinstance(res, dict) or not res.get("id"):
            raise RuntimeError(f"create_user failed ({st}) for {email}: {res}")
        return res["id"]

    def delete_user(self, uid):
        st, _ = http_json(
            "DELETE",
            f"{self.url}/auth/v1/admin/users/{uid}",
            headers=self.admin_headers(),
        )
        return st

    def sign_in_password(self, email, password):
        st, res = http_json(
            "POST",
            f"{self.url}/auth/v1/token?grant_type=password",
            headers={"apikey": self.pub_key, "Content-Type": "application/json"},
            body={"email": email, "password": password},
        )
        if st != 200 or not isinstance(res, dict) or not res.get("access_token"):
            raise RuntimeError(f"sign_in_password failed ({st}) for {email}: {res}")
        return res["access_token"]

    def rest(self, method, path, jwt=None, body=None, admin=False, extra_headers=None):
        headers = self.admin_headers() if admin else self.user_headers(jwt, extra_headers)
        if not admin and not jwt:
            headers = {"apikey": self.pub_key, "Content-Type": "application/json"}
        return http_json(method, f"{self.url}/rest/v1/{path}", headers=headers, body=body)

    def edge(self, slug, jwt=None, body=None):
        headers = {"apikey": self.pub_key, "Content-Type": "application/json"}
        if jwt:
            headers["Authorization"] = f"Bearer {jwt}"
        return http_json("POST", f"{self.url}/functions/v1/{slug}", headers=headers, body=body or {})


def run_api_suite():
    url, pub, sec = load_env()
    sc = StagingClient(url, pub, sec)
    run_tag = uuid.uuid4().hex[:8]
    pw = f"QaTestPass!{run_tag}"

    state = {
        "run_tag": run_tag,
        "password": pw,
        "users": {},
        "user_ids": [],
        "emails": [],
        "track_ids": [],
        "playlist_ids": [],
        "workspace_ids": [],
        "client_ids": [],
        "couple_ids": [],
        "portal_ids": [],
        "portal_slugs": [],
        "coupon_ids": [],
        "invite_ids": [],
        "feedback_ids": [],
        "results": {},
    }

    try:
        # 1. Provision qa_test_ users via Supabase Admin API
        specs = {
            "admin": (f"qa_test_admin_{run_tag}@example.com", "qa_test_Admin"),
            "free": (f"qa_test_free_{run_tag}@example.com", "qa_test_Free"),
            "free2": (f"qa_test_free2_{run_tag}@example.com", "qa_test_Free2"),
            "ratelimit": (f"qa_test_rl_{run_tag}@example.com", "qa_test_RateLimit"),
            "pro": (f"qa_test_pro_{run_tag}@example.com", "qa_test_ProUser"),
            "mgr": (f"qa_test_mgr_{run_tag}@example.com", "qa_test_StudioMgr"),
            "ed": (f"qa_test_ed_{run_tag}@example.com", "qa_test_StudioEd"),
        }
        for key, (email, name) in specs.items():
            uid = sc.create_user(email, pw, name)
            state["users"][key] = {"id": uid, "email": email, "name": name}
            state["user_ids"].append(uid)
            state["emails"].append(email)

        # Record ALL auto-created personal workspaces BEFORE any profile reassignment so cleanup leaves 0 orphans
        _, init_profs = sc.rest("GET", f"profiles?id=in.({','.join(state['user_ids'])})&select=workspace_id", admin=True)
        for pr in (init_profs or []):
            wid = pr.get("workspace_id")
            if wid and wid not in state["workspace_ids"]:
                state["workspace_ids"].append(wid)

        # Configure roles/workspaces for admin, pro, mgr, ed using service_role
        admin_info = state["users"]["admin"]
        sc.rest("POST", "platform_admins?on_conflict=email", admin=True, body={"email": admin_info["email"], "role": "wedhub_admin"})
        sc.rest("POST", "curator_team?on_conflict=email", admin=True, body={"name": admin_info["name"], "email": admin_info["email"], "role": "wedhub_admin", "status": "Active"})
        sc.rest("PATCH", f"profiles?id=eq.{admin_info['id']}", admin=True, body={"role": "wedhub_admin", "plan": "studio_paid", "needs_onboarding": False, "agency": "qa_test_WedHub"})

        # Free2 & RateLimit: onboarded free users
        for k in ("free2", "ratelimit"):
            sc.rest("PATCH", f"profiles?id=eq.{state['users'][k]['id']}", admin=True, body={"needs_onboarding": False})

        # Pro user: Individual Pro (ready to accept Studio Invite -> Pending Manual Refund)
        pro_info = state["users"]["pro"]
        sc.rest("PATCH", f"profiles?id=eq.{pro_info['id']}", admin=True, body={"role": "individual_editor", "plan": "individual_paid", "needs_onboarding": False, "agency": "qa_test_IndiePro"})
        _, pro_prof = sc.rest("GET", f"profiles?id=eq.{pro_info['id']}&select=workspace_id", admin=True)
        if isinstance(pro_prof, list) and pro_prof and pro_prof[0].get("workspace_id"):
            ws_id = pro_prof[0]["workspace_id"]
            state["workspace_ids"].append(ws_id)
            sc.rest("PATCH", f"workspaces?id=eq.{ws_id}", admin=True, body={"plan": "individual_paid", "billing": {"status": "Pro Active"}})

        # Studio Manager + Studio Workspace + Studio Editor
        mgr_info = state["users"]["mgr"]
        ed_info = state["users"]["ed"]
        _, ws_res = sc.rest("POST", "workspaces", admin=True, body={"name": f"qa_test_Studio_{run_tag}", "kind": "studio", "plan": "studio_paid", "owner_id": mgr_info["id"], "billing": {"status": "Studio Pro"}})
        studio_ws_id = ws_res[0]["id"]
        state["workspace_ids"].append(studio_ws_id)
        sc.rest("PATCH", f"profiles?id=eq.{mgr_info['id']}", admin=True, body={"role": "studio_admin", "plan": "studio_paid", "workspace_id": studio_ws_id, "needs_onboarding": False, "agency": f"qa_test_Studio_{run_tag}"})
        sc.rest("PATCH", f"profiles?id=eq.{ed_info['id']}", admin=True, body={"role": "studio_editor", "plan": "studio_paid", "workspace_id": studio_ws_id, "needs_onboarding": False, "agency": f"qa_test_Studio_{run_tag}"})
        sc.rest("POST", "studio_members", admin=True, body=[
            {"workspace_id": studio_ws_id, "name": mgr_info["name"], "email": mgr_info["email"], "role": "studio_admin", "status": "Active"},
            {"workspace_id": studio_ws_id, "name": ed_info["name"], "email": ed_info["email"], "role": "studio_editor", "status": "Active"},
        ])
        state["studio_ws_id"] = studio_ws_id

        # Track auto-created workspaces for all test users so cleanup removes them cleanly
        _, prof_rows = sc.rest("GET", f"profiles?id=in.({','.join(state['user_ids'])})&select=workspace_id", admin=True)
        for pr in (prof_rows or []):
            wid = pr.get("workspace_id")
            if wid and wid not in state["workspace_ids"]:
                state["workspace_ids"].append(wid)

        # Sign in JWTs for direct API calls
        jwts = {k: sc.sign_in_password(v["email"], pw) for k, v in state["users"].items()}

        # 2. Seed 28 qa_test_ tracks (14 western, 14 south_asian, plus hidden tag on first track)
        track_payload = []
        for i in range(14):
            track_payload.append({
                "title": f"qa_test_Western Song {i+1:02d} ({run_tag})",
                "artist": f"qa_test_Artist W{i+1}",
                "source": "YouTube",
                "duration": "3:20",
                "length_bucket": "3:00 - 3:45",
                "url": f"https://www.youtube.com/watch?v=qaW{run_tag}{i:02d}",
                "youtube_url": f"https://www.youtube.com/watch?v=qaW{run_tag}{i:02d}",
                "language": "English",
                "genre": "Acoustic",
                "culture": "Universal",
                "pace": "Mid-Tempo",
                "vocal_type": "Vocals",
                "era": "2020s",
                "events": ["Pre-Wedding", "Ceremony"],
                "feels": ["Romantic", "Dreamy"],
                "video_types": ["Highlight Film"],
                "catalog_style": "western",
                "hidden_tags": [f"qa_test_hiddenkey_{run_tag}"] if i == 0 else [],
            })
        for i in range(14):
            track_payload.append({
                "title": f"qa_test_SouthAsian Song {i+1:02d} ({run_tag})",
                "artist": f"qa_test_Artist SA{i+1}",
                "source": "YouTube",
                "duration": "3:45",
                "length_bucket": "3:00 - 3:45",
                "url": f"https://www.youtube.com/watch?v=qaS{run_tag}{i:02d}",
                "youtube_url": f"https://www.youtube.com/watch?v=qaS{run_tag}{i:02d}",
                "language": "Hindi",
                "genre": "Bollywood",
                "culture": "South Asian",
                "pace": "High Energy",
                "vocal_type": "Vocals",
                "era": "2020s",
                "events": ["Haldi", "Sangeet"],
                "feels": ["Upbeat"],
                "video_types": ["Highlight Film"],
                "catalog_style": "south_asian",
                "hidden_tags": [],
            })
        for i in range(10):
            track_payload.append({
                "title": f"qa_test_Universal Song {i+1:02d} ({run_tag})",
                "artist": f"qa_test_Artist U{i+1}",
                "source": "YouTube",
                "duration": "3:10",
                "length_bucket": "3:00 - 3:45",
                "url": f"https://www.youtube.com/watch?v=qaU{run_tag}{i:02d}",
                "youtube_url": f"https://www.youtube.com/watch?v=qaU{run_tag}{i:02d}",
                "language": "English",
                "genre": "Indie",
                "culture": "Universal",
                "pace": "Mid-Tempo",
                "vocal_type": "Vocals",
                "era": "2020s",
                "events": ["Ceremony"],
                "feels": ["Romantic"],
                "video_types": ["Highlight Film"],
                "catalog_style": "both",
                "hidden_tags": [],
            })
        st_tr, inserted_tracks = sc.rest("POST", "tracks", admin=True, body=track_payload)
        if st_tr not in (200, 201) or len(inserted_tracks) != 38:
            raise RuntimeError(f"Track seed failed: {st_tr} {inserted_tracks}")
        state["track_ids"] = [t["id"] for t in inserted_tracks]

        # Seed qa_test_ shared playlist + items (1 added by mgr, 1 added by ed)
        _, pl_res = sc.rest("POST", "playlists", admin=True, body={
            "workspace_id": studio_ws_id,
            "owner_id": mgr_info["id"],
            "scope": "shared",
            "title": f"qa_test_Shared Playlist ({run_tag})",
            "tag": "Studio",
        })
        shared_pl_id = pl_res[0]["id"]
        state["playlist_ids"].append(shared_pl_id)
        st_pi, pi_res = sc.rest("POST", "playlist_items", admin=True, body=[
            {"playlist_id": shared_pl_id, "track_id": state["track_ids"][0], "added_by": mgr_info["id"], "position": 0},
            {"playlist_id": shared_pl_id, "track_id": state["track_ids"][1], "added_by": ed_info["id"], "position": 1},
        ])
        if st_pi not in (200, 201) or not isinstance(pi_res, list):
            raise RuntimeError(f"playlist_items seed failed ({st_pi}): {pi_res}")
        mgr_item_id = pi_res[0]["id"]
        ed_item_id = pi_res[1]["id"]

        # Seed qa_test_ single-use coupon
        coupon_code = f"QATEST1X{run_tag.upper()}"
        _, cp_res = sc.rest("POST", "coupons", admin=True, body={
            "code": coupon_code,
            "plan_unlocked": "individual_paid",
            "active": True,
            "max_uses": 1,
            "used_count": 0,
            "label": f"qa_test_single_{run_tag}",
        })
        coupon_id = cp_res[0]["id"]
        state["coupon_ids"].append(coupon_id)

        # Seed qa_test_ clients, couples, and Couple Portals (unlocked browser test portals + rate-limit test portal)
        _, cli_res = sc.rest("POST", "clients", admin=True, body={
            "workspace_id": studio_ws_id,
            "owner_id": mgr_info["id"],
            "name": f"qa_test_Client ({run_tag})",
        })
        cli_id = cli_res[0]["id"]
        state["client_ids"].append(cli_id)

        _, cpl_res = sc.rest("POST", "couples", admin=True, body=[
            {"client_id": cli_id, "workspace_id": studio_ws_id, "names": f"qa_test_WesternCouple ({run_tag})", "wedding_date": "Dec 2026"},
            {"client_id": cli_id, "workspace_id": studio_ws_id, "names": f"qa_test_SACouple ({run_tag})", "wedding_date": "Jan 2027"},
            {"client_id": cli_id, "workspace_id": studio_ws_id, "names": f"qa_test_LockCouple ({run_tag})", "wedding_date": "Feb 2027"},
        ])
        for c in cpl_res:
            state["couple_ids"].append(c["id"])

        slug_w = f"qa-test-w-{run_tag}"
        slug_sa = f"qa-test-sa-{run_tag}"
        slug_lock = f"qa-test-lock-{run_tag}"
        _, cp_portals = sc.rest("POST", "couple_portals", admin=True, body=[
            {
                "workspace_id": studio_ws_id,
                "client_id": cli_id,
                "couple_id": cpl_res[0]["id"],
                "client_name": f"qa_test_Client ({run_tag})",
                "catalog_style": "western",
                "wedding_month": 12,
                "wedding_year": 2026,
                "slug": slug_w,
                "pin": "1234",
                "editor_message": "qa_test Western Portal",
            },
            {
                "workspace_id": studio_ws_id,
                "client_id": cli_id,
                "couple_id": cpl_res[1]["id"],
                "client_name": f"qa_test_Client ({run_tag})",
                "catalog_style": "south_asian",
                "wedding_month": 1,
                "wedding_year": 2027,
                "slug": slug_sa,
                "pin": "1234",
                "editor_message": "qa_test South Asian Portal",
            },
            {
                "workspace_id": studio_ws_id,
                "client_id": cli_id,
                "couple_id": cpl_res[2]["id"],
                "client_name": f"qa_test_Client ({run_tag})",
                "catalog_style": "both",
                "wedding_month": 2,
                "wedding_year": 2027,
                "slug": slug_lock,
                "pin": "1234",
                "editor_message": "qa_test Lock Portal",
            },
        ])
        for p in cp_portals:
            state["portal_ids"].append(p["id"])
            state["portal_slugs"].append(p["slug"])
        state["portals"] = {"western": slug_w, "south_asian": slug_sa, "lock": slug_lock, "pin": "1234"}

        # Seed a studio invite token via send-invite Edge Function for pro user
        inv_st, inv_res = sc.edge("send-invite", jwt=jwts["mgr"], body={
            "email": pro_info["email"],
            "name": pro_info["name"],
            "role": "studio_editor",
            "origin": "http://127.0.0.1:4174",
        })
        if inv_st != 200 or not isinstance(inv_res, dict) or not inv_res.get("token"):
            raise RuntimeError(f"send-invite Edge Function failed ({inv_st}): {inv_res}")
        state["invite_token"] = inv_res["token"]
        _, inv_rows = sc.rest("GET", f"invites?token=eq.{inv_res['token']}&select=id", admin=True)
        for ir in (inv_rows or []):
            state["invite_ids"].append(ir["id"])

        # Seed qa_test_ feedback via free user JWT (return=minimal, matching supabase.from('feedback').insert())
        fb_comment = f"qa_test_feedback_{run_tag}: Testing end-to-end staging feedback flow"
        fb_st, fb_res = sc.rest("POST", "feedback", jwt=jwts["free"], body={
            "page_url": "/#/home",
            "comment": fb_comment,
        }, extra_headers={"Prefer": "return=minimal"})
        if fb_st not in (200, 201, 204):
            raise RuntimeError(f"Feedback insert failed ({fb_st}): {fb_res}")
        _, fb_chk = sc.rest("GET", f"feedback?user_id=eq.{state['users']['free']['id']}&select=id,comment", admin=True)
        if not isinstance(fb_chk, list) or not fb_chk:
            raise RuntimeError(f"Feedback verification failed: {fb_chk}")
        state["feedback_ids"].append(fb_chk[0]["id"])
        state["feedback_comment"] = fb_comment

        # ================= ACCEPTANCE CHECK 3: DIRECT RLS & SECURITY =================
        # 3a: Free user cannot update own plan, role, or non-existent/guarded flags
        st_3a, res_3a = sc.rest("PATCH", f"profiles?id=eq.{state['users']['free']['id']}", jwt=jwts["free"], body={"plan": "studio_paid", "role": "studio_admin"})
        state["results"]["rls_free_self_upgrade_blocked"] = (st_3a >= 400, st_3a, res_3a)

        # 3b: Non-admin cannot read coupons, feedback, or other users' profiles
        _, coupons_read = sc.rest("GET", "coupons?select=*", jwt=jwts["free"])
        _, fb_read = sc.rest("GET", "feedback?select=*", jwt=jwts["free"])
        _, prof_read = sc.rest("GET", "profiles?select=id,email", jwt=jwts["free"])
        st_adm_rpc, adm_rpc_res = sc.rest("POST", "rpc/admin_list_users", jwt=jwts["free"], body={})
        seen_ids = {p["id"] for p in (prof_read or [])} if isinstance(prof_read, list) else set()
        state["results"]["rls_non_admin_isolation"] = {
            "coupons_count": len(coupons_read) if isinstance(coupons_read, list) else coupons_read,
            "feedback_count": len(fb_read) if isinstance(fb_read, list) else fb_read,
            "profiles_seen_count": len(seen_ids),
            "only_own_profile": seen_ids == {state["users"]["free"]["id"]},
            "admin_rpc_status": st_adm_rpc,
            "passed": (coupons_read == [] and fb_read == [] and seen_ids == {state["users"]["free"]["id"]} and st_adm_rpc >= 400),
        }

        # 3c: Concurrent single-use coupon redemption from 2 users + invalid rate limit
        def call_redeem(user_jwt, code):
            return sc.rest("POST", "rpc/redeem_coupon_code", jwt=user_jwt, body={"p_code": code, "p_studio_name": "", "p_wedding_focus": "western"})

        with ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(call_redeem, jwts["free"], coupon_code)
            f2 = pool.submit(call_redeem, jwts["free2"], coupon_code)
            r1_st, r1_body = f1.result()
            r2_st, r2_body = f2.result()

        ok_count = sum(1 for r in (r1_body, r2_body) if isinstance(r, dict) and r.get("ok") is True)
        err_msgs = [r.get("error") for r in (r1_body, r2_body) if isinstance(r, dict) and r.get("error")]

        # Rate limit invalid attempts for dedicated ratelimit user
        rl_responses = []
        for idx in range(11):
            _, rl_body = call_redeem(jwts["ratelimit"], f"QAINVALID_{run_tag}_{idx}")
            rl_responses.append(rl_body.get("error") if isinstance(rl_body, dict) else str(rl_body))

        state["results"]["coupon_concurrency_and_ratelimit"] = {
            "concurrent_ok_count": ok_count,
            "concurrent_errors": err_msgs,
            "ratelimit_11th_msg": rl_responses[-1],
            "passed": (ok_count == 1 and len(err_msgs) == 1 and "Too many coupon attempts" in (rl_responses[-1] or "")),
        }

        # 3d: Studio Editor can delete own song from shared playlist, rejected when deleting manager's song
        sc.rest("DELETE", f"playlist_items?id=eq.{mgr_item_id}", jwt=jwts["ed"])
        _, chk_mgr_item = sc.rest("GET", f"playlist_items?id=eq.{mgr_item_id}&select=id", admin=True)
        sc.rest("DELETE", f"playlist_items?id=eq.{ed_item_id}", jwt=jwts["ed"])
        _, chk_ed_item = sc.rest("GET", f"playlist_items?id=eq.{ed_item_id}&select=id", admin=True)
        st_ren, ren_body = sc.rest("PATCH", f"playlists?id=eq.{shared_pl_id}", jwt=jwts["ed"], body={"title": "HackedByEd"})
        _, chk_pl = sc.rest("GET", f"playlists?id=eq.{shared_pl_id}&select=title", admin=True)
        state["results"]["shared_playlist_rls"] = {
            "mgr_item_still_exists": len(chk_mgr_item) == 1,
            "ed_own_item_deleted": len(chk_ed_item) == 0,
            "rename_status": st_ren,
            "rename_rows_updated": len(ren_body) if isinstance(ren_body, list) else ren_body,
            "title_unchanged": chk_pl[0]["title"] == f"qa_test_Shared Playlist ({run_tag})",
            "passed": (len(chk_mgr_item) == 1 and len(chk_ed_item) == 0 and (st_ren >= 400 or ren_body == []) and chk_pl[0]["title"].startswith("qa_test_Shared Playlist")),
        }

        # 5b (API PIN rate-limit check on slug_lock Edge Function)
        pin_statuses = []
        for _ in range(5):
            ps, _ = sc.edge("couple-portal", body={"action": "unlock", "slug": slug_lock, "pin": "0000"})
            pin_statuses.append(ps)
        ps_6, pb_6 = sc.edge("couple-portal", body={"action": "unlock", "slug": slug_lock, "pin": "1234"})
        state["results"]["couple_portal_pin_ratelimit"] = {
            "wrong_attempts_statuses": pin_statuses,
            "sixth_valid_pin_status": ps_6,
            "sixth_response": pb_6,
            "passed": (ps_6 == 429 and isinstance(pb_6, dict) and pb_6.get("locked") is True),
        }

        # Reset free user back to onboarding=true for browser onboarding check if needed (since concurrency may have left free or free2 on paid)
        # Keep free2 for browser onboarding check? Better: set free back to needs_onboarding=true, free plan so browser tests Onboarding Step 1 -> Terms & Privacy -> Legal modal cleanly!
        sc.rest("PATCH", f"profiles?id=eq.{state['users']['free']['id']}", admin=True, body={"plan": "individual_free", "role": "individual_editor", "needs_onboarding": True, "terms_accepted_at": None})

        with open(STATE_PATH, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=2)
        print("API_SUITE_COMPLETE")
        print(json.dumps(state["results"], indent=2))
    except Exception as exc:
        with open(STATE_PATH, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=2)
        print(f"API_SUITE_ERROR: {exc}")
        raise


def cleanup():
    if not os.path.exists(STATE_PATH):
        print("NO_STATE_FILE")
        return
    with open(STATE_PATH, "r", encoding="utf-8") as f:
        state = json.load(f)
    url, pub, sec = load_env()
    sc = StagingClient(url, pub, sec)

    # Delete ONLY rows/users created this run by ID/slug/email
    for fid in state.get("feedback_ids", []):
        sc.rest("DELETE", f"feedback?id=eq.{fid}", admin=True)
    for iid in state.get("invite_ids", []):
        sc.rest("DELETE", f"invites?id=eq.{iid}", admin=True)
    for pid in state.get("portal_ids", []):
        sc.rest("DELETE", f"couple_portals?id=eq.{pid}", admin=True)
    for slug in state.get("portal_slugs", []):
        sc.rest("DELETE", f"couple_portal_attempts?portal_slug=eq.{slug}", admin=True)
    for cid in state.get("couple_ids", []):
        sc.rest("DELETE", f"couples?id=eq.{cid}", admin=True)
    for clid in state.get("client_ids", []):
        sc.rest("DELETE", f"clients?id=eq.{clid}", admin=True)
    for plid in state.get("playlist_ids", []):
        sc.rest("DELETE", f"playlist_items?playlist_id=eq.{plid}", admin=True)
        sc.rest("DELETE", f"playlists?id=eq.{plid}", admin=True)
    for tid in state.get("track_ids", []):
        sc.rest("DELETE", f"tracks?id=eq.{tid}", admin=True)
    for cp_id in state.get("coupon_ids", []):
        sc.rest("DELETE", f"coupon_redemptions?coupon_id=eq.{cp_id}", admin=True)
        sc.rest("DELETE", f"coupons?id=eq.{cp_id}", admin=True)
    for em in state.get("emails", []):
        q = urllib.parse.quote(em)
        sc.rest("DELETE", f"studio_members?email=eq.{q}", admin=True)
        sc.rest("DELETE", f"curator_team?email=eq.{q}", admin=True)
        sc.rest("DELETE", f"platform_admins?email=eq.{q}", admin=True)
        sc.rest("DELETE", f"invites?invited_email=eq.{q}", admin=True)
    # Delete any playlists/tracks created by qa_test_ users during browser test too (by owner_id / created_by)
    for uid in state.get("user_ids", []):
        sc.rest("DELETE", f"feedback?user_id=eq.{uid}", admin=True)
        sc.rest("DELETE", f"playlists?owner_id=eq.{uid}", admin=True)
        sc.rest("DELETE", f"tracks?created_by=eq.{uid}", admin=True)
        sc.rest("DELETE", f"coupon_redemptions?user_id=eq.{uid}", admin=True)
        sc.rest("DELETE", f"coupon_redemption_attempts?user_id=eq.{uid}", admin=True)
    for wid in state.get("workspace_ids", []):
        sc.rest("DELETE", f"workspaces?id=eq.{wid}", admin=True)
    deleted_users = []
    for uid in state.get("user_ids", []):
        st = sc.delete_user(uid)
        deleted_users.append((uid, st))

    os.remove(STATE_PATH)
    print(f"CLEANUP_OK deleted_users={len(deleted_users)}")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--cleanup":
        cleanup()
    else:
        run_api_suite()
