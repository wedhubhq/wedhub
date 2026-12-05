#!/usr/bin/env python3
"""
Targeted QA & Security Audit Suite on wedhub-staging for all Beta Fixes (Items 1-16).
Strictly targets wedhub-staging via .env.test, never touches live production,
tags all rows with qa_test_, and cleans up every created record by ID.
"""

import json
import os
import sys
import uuid
import urllib.error
import urllib.request

REPO_ROOT = "/Users/paritosh/.gemini/antigravity/scratch/wedhub"
ENV_PATH = os.path.join(REPO_ROOT, ".env.test")
BROWSER_FIXTURE_PATH = "/tmp/qa_fixes_browser_state.json"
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
        raise RuntimeError(f"SAFETY ABORT: Unexpected SUPABASE_URL: {url}")
    if not pub or not sec:
        raise RuntimeError("Missing staging keys in .env.test")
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

    def user_headers(self, jwt=None):
        h = {
            "apikey": self.pub_key,
            "Content-Type": "application/json",
            "Prefer": "return=representation",
        }
        if jwt:
            h["Authorization"] = f"Bearer {jwt}"
        return h

    def create_user(self, email, password, name, app_metadata=None):
        body = {
            "email": email,
            "password": password,
            "email_confirm": True,
            "user_metadata": {"name": name},
        }
        if app_metadata:
            body["app_metadata"] = app_metadata
        st, res = http_json("POST", f"{self.url}/auth/v1/admin/users", headers=self.admin_headers(), body=body)
        if st not in (200, 201) or not isinstance(res, dict) or not res.get("id"):
            raise RuntimeError(f"create_user failed ({st}) for {email}: {res}")
        return res["id"]

    def delete_user(self, uid):
        st, _ = http_json("DELETE", f"{self.url}/auth/v1/admin/users/{uid}", headers=self.admin_headers())
        return st

    def sign_in_password(self, email, password):
        st, res = http_json(
            "POST",
            f"{self.url}/auth/v1/token?grant_type=password",
            headers={"apikey": self.pub_key, "Content-Type": "application/json"},
            body={"email": email, "password": password},
        )
        if st != 200 or not isinstance(res, dict) or not res.get("access_token"):
            raise RuntimeError(f"sign_in failed ({st}) for {email}: {res}")
        return res["access_token"]

    def rest(self, method, path, jwt=None, body=None, admin=False):
        headers = self.admin_headers() if admin else self.user_headers(jwt)
        return http_json(method, f"{self.url}/rest/v1/{path}", headers=headers, body=body)

    def rpc(self, fn_name, jwt=None, body=None, admin=False):
        headers = self.admin_headers() if admin else self.user_headers(jwt)
        return http_json("POST", f"{self.url}/rest/v1/rpc/{fn_name}", headers=headers, body=body or {})

    def edge(self, slug, jwt=None, body=None, ip_hint=None):
        headers = {
            "apikey": self.pub_key,
            "Content-Type": "application/json",
            "Authorization": f"Bearer {jwt or self.pub_key}",
        }
        if ip_hint:
            headers["x-forwarded-for"] = ip_hint
        return http_json("POST", f"{self.url}/functions/v1/{slug}", headers=headers, body=body or {})


def cleanup_resources(sc, state):
    for fid in state.get("feedback_ids", []):
        sc.rest("DELETE", f"feedback?id=eq.{fid}", admin=True)
    for tid in state.get("track_ids", []):
        sc.rest("DELETE", f"tracks?id=eq.{tid}", admin=True)
    for pid in state.get("portal_ids", []):
        sc.rest("DELETE", f"couple_portals?id=eq.{pid}", admin=True)
    for slug in state.get("portal_slugs", []):
        sc.rest("DELETE", f"couple_portal_attempts?portal_slug=eq.{slug}", admin=True)
    for cid in state.get("couple_ids", []):
        sc.rest("DELETE", f"couples?id=eq.{cid}", admin=True)
    for cli_id in state.get("client_ids", []):
        sc.rest("DELETE", f"clients?id=eq.{cli_id}", admin=True)
    for email in state.get("emails", []):
        sc.rest("DELETE", f"studio_members?email=eq.{email}", admin=True)
        sc.rest("DELETE", f"platform_admins?email=eq.{email}", admin=True)
        sc.rest("DELETE", f"curator_team?email=eq.{email}", admin=True)
    for wid in state.get("workspace_ids", []):
        sc.rest("DELETE", f"workspaces?id=eq.{wid}", admin=True)
    for uid in state.get("user_ids", []):
        sc.rest("DELETE", f"profiles?id=eq.{uid}", admin=True)
        sc.delete_user(uid)


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "full"
    url, pub, sec = load_env()
    sc = StagingClient(url, pub, sec)

    if mode == "cleanup":
        if not os.path.exists(BROWSER_FIXTURE_PATH):
            print("NO_FIXTURE_STATE_TO_CLEAN")
            return
        with open(BROWSER_FIXTURE_PATH, "r", encoding="utf-8") as f:
            state = json.load(f)
        cleanup_resources(sc, state)
        os.remove(BROWSER_FIXTURE_PATH)
        print("CLEANUP_COMPLETE")
        return

    run_tag = uuid.uuid4().hex[:8]
    pw = f"QaFix!{run_tag}"
    results = {}

    state = {
        "run_tag": run_tag,
        "password": pw,
        "users": {},
        "user_ids": [],
        "emails": [],
        "workspace_ids": [],
        "client_ids": [],
        "couple_ids": [],
        "portal_ids": [],
        "portal_slugs": [],
        "track_ids": [],
        "feedback_ids": [],
    }

    try:
        # 1. Create qa_test_ users
        users_spec = {
            "admin": (f"qa_test_admin_{run_tag}@example.com", "qa_test_Admin", None),
            "fakeadmin": (f"qa_test_fakeadmin_{run_tag}@example.com", "qa_test_FakeAdmin", None),
            "free": (f"qa_test_free_{run_tag}@example.com", "qa_test_Free", None),
            "mgr": (f"qa_test_mgr_{run_tag}@example.com", "qa_test_StudioMgr", None),
            "ed": (f"qa_test_ed_{run_tag}@example.com", "qa_test_StudioEd", None),
            "google": (
                f"qa_test_google_{run_tag}@example.com",
                "qa_test_GoogleUser",
                {"provider": "google", "providers": ["google"]},
            ),
            "otp": (
                f"qa_test_otp_{run_tag}@example.com",
                "qa_test_OtpUser",
                {"provider": "email", "providers": ["email"]},
            ),
        }

        for k, (email, name, app_meta) in users_spec.items():
            uid = sc.create_user(email, pw, name, app_metadata=app_meta)
            state["users"][k] = {"id": uid, "email": email, "name": name}
            state["user_ids"].append(uid)
            state["emails"].append(email)

        _, init_profs = sc.rest("GET", f"profiles?id=in.({','.join(state['user_ids'])})&select=workspace_id", admin=True)
        for pr in (init_profs or []):
            if pr.get("workspace_id"):
                state["workspace_ids"].append(pr["workspace_id"])

        # Promote real admin via platform_admins
        admin_info = state["users"]["admin"]
        sc.rest("POST", "platform_admins?on_conflict=email", admin=True, body={"email": admin_info["email"], "role": "wedhub_admin"})
        sc.rest("POST", "curator_team?on_conflict=email", admin=True, body={"name": admin_info["name"], "email": admin_info["email"], "role": "wedhub_admin", "status": "Active"})
        sc.rest("PATCH", f"profiles?id=eq.{admin_info['id']}", admin=True, body={"role": "wedhub_admin", "plan": "studio_paid", "needs_onboarding": False, "agency": f"qa_test_WedHub_{run_tag}"})

        # Fake admin: manually try setting role=wedhub_admin WITHOUT platform_admins entry (via service_role to simulate spoof)
        fake_info = state["users"]["fakeadmin"]
        sc.rest("PATCH", f"profiles?id=eq.{fake_info['id']}", admin=True, body={"role": "wedhub_admin", "needs_onboarding": False})

        # Studio workspace + Manager (owner) + Editor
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

        # Sign in users
        jwts = {k: sc.sign_in_password(v["email"], pw) for k, v in state["users"].items() if k in ("admin", "fakeadmin", "free", "mgr", "ed")}

        # Track for Explore & Couple Portal filters test
        track_id = str(uuid.uuid4())
        state["track_ids"].append(track_id)
        sc.rest("POST", "tracks", admin=True, body={
            "id": track_id,
            "title": f"qa_test_Track_{run_tag}",
            "artist": "qa_test_Artist",
            "duration": "3:22",
            "length_bucket": "3:00 - 3:45",
            "source": "Spotify",
            "url": "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
            "spotify_url": "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
            "youtube_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "events": ["Sangeet"],
            "feels": ["Upbeat"],
            "genre": "Bollywood",
            "culture": "Hindu",
            "language": "Hindi",
            "video_types": ["Highlight Film"],
            "pace": "Fast / High-Energy",
            "era": "2020s",
            "vocal_type": "Vocals",
            "catalog_style": "south_asian",
            "hidden_tags": ["qa_test_hidden_tag"],
        })

        # TEST 1 (Item 2): check-auth-provider blocks Google user for OTP + allows OTP/new + rate limits + exposes no auth.users
        ip_1 = f"10.0.{uuid.uuid4().int % 200}.1"
        st_g, body_g = sc.edge("check-auth-provider", body={"email": state["users"]["google"]["email"]}, ip_hint=ip_1)
        st_o, body_o = sc.edge("check-auth-provider", body={"email": state["users"]["otp"]["email"]}, ip_hint=ip_1)
        st_m, body_m = sc.edge("check-auth-provider", body={"email": f"qa_test_missing_{run_tag}@example.com"}, ip_hint=ip_1)
        rl_hit = False
        rl_email = f"qa_test_rl_{run_tag}@example.com"
        for i in range(12):
            st_rl, body_rl = sc.edge("check-auth-provider", body={"email": rl_email}, ip_hint=ip_1)
            if st_rl == 429 and isinstance(body_rl, dict) and body_rl.get("rateLimited"):
                rl_hit = True
                break
        results["item_2_check_auth_provider"] = {
            "passed": (
                st_g == 200
                and body_g.get("allowOtp") is False
                and body_g.get("message") == "This email is registered with Google. Please continue with Google instead."
                and set(body_g.keys()) <= {"allowOtp", "message"}
                and st_o == 200 and body_o.get("allowOtp") is True
                and st_m == 200 and body_m.get("allowOtp") is True
                and rl_hit
            ),
            "google_res": body_g,
            "otp_res": body_o,
            "rate_limit_429": rl_hit,
        }

        # TEST 2 (Item 1): complete_user_onboarding persists wedding_focus = south_asian
        st_ob, res_ob = sc.rpc("complete_user_onboarding", jwt=jwts["free"], body={
            "p_name": "qa_test_FreeOnboard",
            "p_phone": "9999999999",
            "p_agency": "qa_test_IndieFocus",
            "p_workspace_type": "individual",
            "p_studio_role": "studio_admin",
            "p_avatar": {"type": "character", "value": "char-fem-producer"},
            "p_wedding_focus": "south_asian",
            "p_terms_accepted": True,
        })
        _, prof_chk = sc.rest("GET", f"profiles?id=eq.{state['users']['free']['id']}&select=wedding_focus,workspace_id", admin=True)
        ws_free_id = prof_chk[0]["workspace_id"]
        _, ws_chk = sc.rest("GET", f"workspaces?id=eq.{ws_free_id}&select=wedding_focus", admin=True)
        results["item_1_onboarding_focus_db"] = {
            "passed": (
                st_ob == 200
                and prof_chk[0]["wedding_focus"] == "south_asian"
                and ws_chk[0]["wedding_focus"] == "south_asian"
            ),
            "rpc_status": st_ob,
            "profile_focus": prof_chk[0]["wedding_focus"],
            "workspace_focus": ws_chk[0]["wedding_focus"],
        }

        # TEST 3 (Item 15): admin_list_users & admin_list_feedback permission & platform_admins check
        fb_id = str(uuid.uuid4())
        state["feedback_ids"].append(fb_id)
        st_fb_ins, fb_ins_res = http_json(
            "POST",
            f"{url}/rest/v1/feedback",
            headers={"apikey": pub, "Authorization": f"Bearer {jwts['free']}", "Content-Type": "application/json", "Prefer": "return=minimal"},
            body={"id": fb_id, "user_id": state["users"]["free"]["id"], "page_url": "/#explore", "comment": f"qa_test_feedback_{run_tag}"},
        )
        assert st_fb_ins in (200, 201, 204), f"feedback insert failed ({st_fb_ins}): {fb_ins_res}"

        st_anon_u, _ = sc.rpc("admin_list_users")
        st_free_u, _ = sc.rpc("admin_list_users", jwt=jwts["free"])
        st_fake_u, _ = sc.rpc("admin_list_users", jwt=jwts["fakeadmin"])
        st_adm_u, adm_u_rows = sc.rpc("admin_list_users", jwt=jwts["admin"])
        st_adm_f, adm_f_rows = sc.rpc("admin_list_feedback", jwt=jwts["admin"])
        st_free_f, _ = sc.rpc("admin_list_feedback", jwt=jwts["free"])
        results["item_15_admin_rpcs"] = {
            "passed": (
                st_anon_u in (401, 403)
                and st_free_u == 403
                and st_fake_u == 403
                and st_free_f == 403
                and st_adm_u == 200 and isinstance(adm_u_rows, list)
                and st_adm_f == 200 and any(r.get("id") == fb_id for r in (adm_f_rows or []))
            ),
            "statuses": {
                "anon_users": st_anon_u,
                "free_users": st_free_u,
                "fakeadmin_without_platform_admins": st_fake_u,
                "real_admin_users": st_adm_u,
                "real_admin_feedback": st_adm_f,
                "free_feedback": st_free_f,
            },
        }

        # TEST 4 (Items 11 & 12): 3 distinct couple portals in a row, anon Edge Function isolation, owner/admin RLS
        cli_id = str(uuid.uuid4())
        state["client_ids"].append(cli_id)
        sc.rest("POST", "clients", jwt=jwts["mgr"], body={"id": cli_id, "workspace_id": studio_ws_id, "owner_id": mgr_info["id"], "name": f"qa_test_Client_{run_tag}"})

        portals_created = []
        for idx, (cname, cpin, style) in enumerate([
            (f"qa_test_CoupleOne_{run_tag}", "1357", "western"),
            (f"qa_test_CoupleTwo_{run_tag}", "2468", "south_asian"),
            (f"qa_test_CoupleThree_{run_tag}", "3691", "south_asian"),
        ]):
            cid = str(uuid.uuid4())
            pid = str(uuid.uuid4())
            slug = f"qa-test-c{idx}-{run_tag}"
            state["couple_ids"].append(cid)
            state["portal_ids"].append(pid)
            state["portal_slugs"].append(slug)
            sc.rest("POST", "couples", jwt=jwts["mgr"], body={"id": cid, "client_id": cli_id, "workspace_id": studio_ws_id, "names": cname, "wedding_date": "Dec 2026"})
            st_p, _ = sc.rest("POST", "couple_portals", jwt=jwts["mgr"], body={
                "id": pid, "workspace_id": studio_ws_id, "client_id": cli_id, "couple_id": cid,
                "client_name": f"qa_test_Client_{run_tag}", "catalog_style": style,
                "wedding_month": 12, "wedding_year": 2026, "slug": slug, "pin": cpin,
                "editor_message": f"Msg {idx}", "proposed_tracks": [], "wishlist_track_ids": [], "custom_links": [],
            })
            assert st_p in (200, 201)
            portals_created.append({"id": pid, "couple_id": cid, "slug": slug, "pin": cpin, "name": cname, "style": style})

        # Verify anon CANNOT read couples or couple_portals directly via REST
        st_anon_cpl, anon_cpl_rows = sc.rest("GET", f"couples?client_id=eq.{cli_id}&select=id")
        st_anon_cp, anon_cp_rows = sc.rest("GET", f"couple_portals?client_id=eq.{cli_id}&select=id")

        # Verify each of the 3 portals resolves its OWN header & catalog via Edge Function without cross-mixing
        edge_ok = True
        for p in portals_created:
            st_h, hdr = sc.edge("couple-portal", body={"action": "header", "slug": p["slug"]})
            st_u, cat = sc.edge("couple-portal", body={"action": "unlock", "slug": p["slug"], "pin": p["pin"]})
            st_bad, _ = sc.edge("couple-portal", body={"action": "unlock", "slug": p["slug"], "pin": "0000"})
            if not (
                st_h == 200 and hdr.get("portal", {}).get("coupleNames") == p["name"]
                and st_u == 200 and cat.get("ok") is True and cat.get("portal", {}).get("slug") == p["slug"]
                and any(t.get("id") == track_id and t.get("pace") == "Fast / High-Energy" for t in cat.get("tracks", []))
                and isinstance(cat.get("taxonomies"), dict) and len(cat.get("taxonomies", {})) > 0
                and st_bad == 401
            ):
                edge_ok = False

        # Verify Item 12 RLS: Studio Editor CANNOT rename couple, update portal settings, or delete portal
        target = portals_created[0]
        _, ed_edit_cpl = sc.rest("PATCH", f"couples?id=eq.{target['couple_id']}", jwt=jwts["ed"], body={"names": "HACKED"})
        st_ed_edit_cp, _ = sc.rest("PATCH", f"couple_portals?id=eq.{target['id']}", jwt=jwts["ed"], body={"editor_message": "HACKED"})
        _, ed_del_cp = sc.rest("DELETE", f"couple_portals?id=eq.{target['id']}", jwt=jwts["ed"])

        # Verify Studio Owner CAN rename couple & delete target portal without deleting portal 2 & 3
        st_mgr_edit, mgr_edit_rows = sc.rest("PATCH", f"couples?id=eq.{target['couple_id']}", jwt=jwts["mgr"], body={"names": f"qa_test_Renamed_{run_tag}"})
        st_mgr_del, mgr_del_rows = sc.rest("DELETE", f"couple_portals?id=eq.{target['id']}", jwt=jwts["mgr"])
        _, rem_portals = sc.rest("GET", f"couple_portals?client_id=eq.{cli_id}&select=id", admin=True)

        # Verify Admin CAN rename & delete portal 2
        target2 = portals_created[1]
        st_adm_edit, _ = sc.rest("PATCH", f"couples?id=eq.{target2['couple_id']}", jwt=jwts["admin"], body={"names": f"qa_test_AdminRenamed_{run_tag}"})
        st_adm_del, _ = sc.rest("DELETE", f"couple_portals?id=eq.{target2['id']}", jwt=jwts["admin"])
        _, rem_portals_after_adm = sc.rest("GET", f"couple_portals?client_id=eq.{cli_id}&select=id", admin=True)

        results["items_11_12_couples_security"] = {
            "passed": (
                (st_anon_cpl in (401, 403) or (isinstance(anon_cpl_rows, list) and len(anon_cpl_rows) == 0))
                and (st_anon_cp in (401, 403) or (isinstance(anon_cp_rows, list) and len(anon_cp_rows) == 0))
                and edge_ok
                and (ed_edit_cpl == [] or (isinstance(ed_edit_cpl, dict) and ed_edit_cpl.get("code")))
                and st_ed_edit_cp in (401, 403)
                and ed_del_cp == []
                and st_mgr_edit == 200 and mgr_edit_rows[0]["names"] == f"qa_test_Renamed_{run_tag}"
                and st_mgr_del == 200 and len(mgr_del_rows) == 1
                and len(rem_portals) == 2
                and st_adm_edit == 200
                and st_adm_del == 200
                and len(rem_portals_after_adm) == 1
            ),
            "edge_3_portals_ok": edge_ok,
            "ed_edit_portal_status": st_ed_edit_cp,
            "remaining_after_mgr_delete": len(rem_portals),
            "remaining_after_adm_delete": len(rem_portals_after_adm),
        }

        state["browser_portal"] = portals_created[2]
        with open(BROWSER_FIXTURE_PATH, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=2)

        print(json.dumps({"results": results, "browser_fixture_ready": True, "run_tag": run_tag}, indent=2))
        if not all(v["passed"] for v in results.values()):
            sys.exit(1)

    except Exception as exc:
        cleanup_resources(sc, state)
        print(json.dumps({"error": str(exc)}, indent=2))
        sys.exit(1)


if __name__ == "__main__":
    main()
