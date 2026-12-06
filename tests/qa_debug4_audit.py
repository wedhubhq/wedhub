#!/usr/bin/env python3
"""QA & Security audit script for Debug #4 + Tier Gating strictly against wedhub-staging."""

import hashlib
import json
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

STAGING_REF = "yueawarxwcfvevncwobc"
LIVE_REF = "ykydevkykmusjultutcm"


def load_env_test(repo_root: Path) -> dict[str, str]:
  env = {}
  env_path = repo_root / ".env.test"
  if not env_path.exists():
    raise RuntimeError(".env.test missing")
  for raw in env_path.read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line or line.startswith("#") or "=" not in line:
      continue
    k, v = line.split("=", 1)
    env[k.strip()] = v.strip().strip('"').strip("'")
  return env


def http_req(url: str, method="GET", headers=None, data=None, expect_json=True):
  hdrs = dict(headers or {})
  body_bytes = None
  if data is not None:
    if isinstance(data, (dict, list)):
      body_bytes = json.dumps(data).encode("utf-8")
      hdrs.setdefault("Content-Type", "application/json")
    elif isinstance(data, bytes):
      body_bytes = data
    else:
      body_bytes = str(data).encode("utf-8")
  req = urllib.request.Request(url, data=body_bytes, headers=hdrs, method=method)
  try:
    with urllib.request.urlopen(req, timeout=25) as resp:
      raw = resp.read()
      res_headers = {k.lower(): v for k, v in resp.headers.items()}
      parsed = json.loads(raw.decode("utf-8")) if (expect_json and raw) else raw.decode("utf-8", errors="ignore")
      return resp.status, res_headers, parsed
  except urllib.error.HTTPError as e:
    raw = e.read()
    res_headers = {k.lower(): v for k, v in e.headers.items()}
    try:
      parsed = json.loads(raw.decode("utf-8")) if raw else {}
    except Exception:
      parsed = raw.decode("utf-8", errors="ignore")
    return e.code, res_headers, parsed


def main():
  repo_root = Path(__file__).resolve().parent.parent
  env = load_env_test(repo_root)
  base_url = env.get("SUPABASE_URL", "").rstrip("/")
  anon_key = env.get("SUPABASE_PUBLISHABLE_KEY", "")
  svc_key = env.get("SUPABASE_SERVICE_ROLE_KEY", "")

  if STAGING_REF not in base_url or LIVE_REF in base_url:
    raise RuntimeError(f"Safety abort: SUPABASE_URL must point to staging ({STAGING_REF}), got {base_url}")
  if not anon_key or not svc_key:
    raise RuntimeError("Missing staging keys in .env.test")

  svc_hdrs = {"apikey": svc_key, "Authorization": f"Bearer {svc_key}"}
  anon_hdrs = {"apikey": anon_key, "Authorization": f"Bearer {anon_key}"}

  run_tag = uuid.uuid4().hex[:8]
  prefix = f"qa_test_{run_tag}"
  created_user_ids: list[str] = []
  created_emails: list[str] = []
  created_workspace_ids: list[str] = []
  created_track_ids: list[str] = []
  created_playlist_ids: list[str] = []
  created_invite_tokens: list[str] = []

  failures: list[str] = []

  def check(name: str, ok: bool, detail: str = ""):
    mark = "PASS" if ok else "FAIL"
    print(f"[{mark}] {name}" + (f" -> {detail}" if detail else ""))
    if not ok:
      failures.append(f"{name}: {detail}")

  def create_auth_user(email: str, password: str, name: str):
    st, _, res = http_req(
        f"{base_url}/auth/v1/admin/users",
        method="POST",
        headers=svc_hdrs,
        data={
            "email": email,
            "password": password,
            "email_confirm": True,
            "user_metadata": {"name": name},
        },
    )
    if st not in (200, 201) or not res.get("id"):
      raise RuntimeError(f"Failed creating user {email}: {st} {res}")
    uid = res["id"]
    created_user_ids.append(uid)
    created_emails.append(email.lower())
    return uid

  def sign_in(email: str, password: str) -> str:
    st, _, res = http_req(
        f"{base_url}/auth/v1/token?grant_type=password",
        method="POST",
        headers={"apikey": anon_key, "Content-Type": "application/json"},
        data={"email": email, "password": password},
    )
    if st != 200 or not res.get("access_token"):
      raise RuntimeError(f"Sign in failed for {email}: {st} {res}")
    return res["access_token"]

  def user_hdrs(tok: str, extra=None):
    h = {"apikey": anon_key, "Authorization": f"Bearer {tok}"}
    if extra:
      h.update(extra)
    return h

  def rpc(name: str, tok: str, payload: dict):
    return http_req(
        f"{base_url}/rest/v1/rpc/{name}",
        method="POST",
        headers=user_hdrs(tok),
        data=payload,
    )

  try:
    pw = f"QaPass!{run_tag}99"

    # Seed 11 qa_test_ tracks in catalog via service role for playlist cap testing
    for i in range(11):
      tid = str(uuid.uuid4())
      st_t, _, res_t = http_req(
          f"{base_url}/rest/v1/tracks",
          method="POST",
          headers={**svc_hdrs, "Prefer": "return=representation"},
          data={
              "id": tid,
              "title": f"{prefix}_Track_{i+1}",
              "artist": f"{prefix}_Artist",
              "source": "YouTube",
              "url": f"https://www.youtube.com/watch?v=dQw4w9WgXc{i}",
              "youtube_url": f"https://www.youtube.com/watch?v=dQw4w9WgXc{i}",
              "catalog_style": "western",
              "events": ["First Dance"],
              "feels": ["Romantic"],
              "video_types": ["Highlight Film"],
              "genre": "Pop / Soul",
              "language": "English",
              "culture": "Universal",
              "era": "2020s",
              "pace": "Mid-Tempo",
              "vocal_type": "Vocals",
              "duration": "3:15",
              "length_bucket": "Medium (2-4 min)",
          },
      )
      if st_t not in (200, 201):
        raise RuntimeError(f"Failed seeding track {i+1}: {st_t} {res_t}")
      created_track_ids.append(tid)

    def get_ws_id(uid: str) -> str:
      _, _, rows = http_req(
          f"{base_url}/rest/v1/profiles?id=eq.{uid}&select=workspace_id",
          headers=svc_hdrs,
      )
      return (rows or [{}])[0].get("workspace_id") if isinstance(rows, list) else ""

    # ---------------------------------------------------------
    # 1. STUDIO MANAGER + COUPLE PORTAL PIN + EDITOR MASKING + RLS
    # ---------------------------------------------------------
    mgr_email = f"{prefix}_mgr@example.com"
    mgr_id = create_auth_user(mgr_email, pw, f"{prefix} Manager")
    mgr_tok = sign_in(mgr_email, pw)

    st_onb, _, res_onb = rpc(
        "complete_user_onboarding",
        mgr_tok,
        {
            "p_name": f"{prefix} Studio Mgr",
            "p_phone": "9999900001",
            "p_agency": f"{prefix} Films",
            "p_workspace_type": "studio",
            "p_studio_role": "studio_admin",
            "p_avatar": {"type": "character", "value": "char-director"},
            "p_wedding_focus": "western",
            "p_terms_accepted": True,
        },
    )
    mgr_ws_id = get_ws_id(mgr_id)
    if mgr_ws_id:
      created_workspace_ids.append(mgr_ws_id)
    check("Studio Manager onboarding creates studio_trial workspace", st_onb == 200 and bool(mgr_ws_id) and isinstance(res_onb, dict) and res_onb.get("ok") is True, str(res_onb))

    # Create client, couple, portal with explicit PIN & one with empty PIN to verify auto-gen
    cid = str(uuid.uuid4())
    cpid = str(uuid.uuid4())
    pid1 = str(uuid.uuid4())
    slug1 = f"{prefix}-couple-1"
    st_cli, _, _ = http_req(
        f"{base_url}/rest/v1/clients",
        method="POST",
        headers=user_hdrs(mgr_tok),
        data={"id": cid, "workspace_id": mgr_ws_id, "owner_id": mgr_id, "name": f"{prefix} Planner"},
    )
    st_cp, _, _ = http_req(
        f"{base_url}/rest/v1/couples",
        method="POST",
        headers=user_hdrs(mgr_tok),
        data={"id": cpid, "client_id": cid, "workspace_id": mgr_ws_id, "names": f"{prefix} Priya & Raj"},
    )
    st_pt1, _, _ = http_req(
        f"{base_url}/rest/v1/couple_portals",
        method="POST",
        headers=user_hdrs(mgr_tok),
        data={
            "id": pid1,
            "workspace_id": mgr_ws_id,
            "client_id": cid,
            "couple_id": cpid,
            "slug": slug1,
            "pin": "4829",
            "editor_message": "Welcome!",
        },
    )
    pid2 = str(uuid.uuid4())
    slug2 = f"{prefix}-couple-2"
    st_pt2, _, _ = http_req(
        f"{base_url}/rest/v1/couple_portals",
        method="POST",
        headers=user_hdrs(mgr_tok),
        data={
            "id": pid2,
            "workspace_id": mgr_ws_id,
            "client_id": cid,
            "couple_id": cpid,
            "slug": slug2,
            "pin": "****",
            "editor_message": "Legacy null/masked pin test",
        },
    )
    check("Item 1 create portals (explicit + auto-gen)", st_cli in (200, 201) and st_cp in (200, 201) and st_pt1 in (200, 201) and st_pt2 in (200, 201), f"{st_cli}/{st_cp}/{st_pt1}/{st_pt2}")

    # Re-login as Manager cleanly & retrieve portals via get_workspace_couple_portals
    mgr_tok_re = sign_in(mgr_email, pw)
    st_gp, _, res_gp = rpc("get_workspace_couple_portals", mgr_tok_re, {})
    gp_list = res_gp if isinstance(res_gp, list) else []
    p1_row = next((r for r in gp_list if r.get("id") == pid1), None)
    p2_row = next((r for r in gp_list if r.get("id") == pid2), None)
    p2_pin = (p2_row or {}).get("pin", "")
    check(
        "Item 1 PIN persists after re-login (explicit 4829 + auto-gen 4 digits)",
        st_gp == 200 and (p1_row or {}).get("pin") == "4829" and len(p2_pin) == 4 and p2_pin.isdigit(),
        f"st={st_gp}, p1={(p1_row or {}).get('pin')}, p2={p2_pin}",
    )

    # Anon cannot direct-SELECT couple_portals (blocked by REVOKE + RLS)
    st_anon_pt, _, res_anon_pt = http_req(
        f"{base_url}/rest/v1/couple_portals?id=eq.{pid1}&select=id,pin",
        headers=anon_hdrs,
    )
    check(
        "Item 1 anon direct SELECT on couple_portals blocked or returns 0 rows",
        st_anon_pt in (401, 403) or (st_anon_pt == 200 and res_anon_pt == []),
        f"st={st_anon_pt}, body={res_anon_pt}",
    )

    # Couple portal Edge Function unlock with exact PIN works
    st_unlock, _, res_unlock = http_req(
        f"{base_url}/functions/v1/couple-portal",
        method="POST",
        headers=anon_hdrs,
        data={"action": "unlock", "slug": slug1, "pin": "4829"},
    )
    check("Item 1 couple-portal unlock works with persisted PIN", st_unlock == 200 and res_unlock.get("portal", {}).get("slug") == slug1, str(res_unlock))

    # ---------------------------------------------------------
    # 2. INVITED STUDIO EDITOR (DEFERRED UNTIL ONBOARDING + MASKED PIN + SHARED PLAYLIST RLS)
    # ---------------------------------------------------------
    ed_email = f"{prefix}_editor@example.com"
    ed_tok_seed = str(uuid.uuid4())
    created_invite_tokens.append(ed_tok_seed)
    created_emails.append(ed_email)
    sm_id = str(uuid.uuid4())
    inv_id = str(uuid.uuid4())
    st_sm, _, res_sm = http_req(
        f"{base_url}/rest/v1/studio_members",
        method="POST",
        headers=svc_hdrs,
        data={
            "id": sm_id,
            "workspace_id": mgr_ws_id,
            "name": f"{prefix} Editor",
            "email": ed_email,
            "role": "studio_editor",
            "status": "Invited",
        },
    )
    st_inv_ed, _, res_inv_ed = http_req(
        f"{base_url}/rest/v1/invites",
        method="POST",
        headers=svc_hdrs,
        data={
            "id": inv_id,
            "token": ed_tok_seed,
            "studio_id": mgr_ws_id,
            "invited_email": ed_email,
            "invited_name": f"{prefix} Editor",
            "role": "studio_editor",
            "created_by": mgr_id,
        },
    )
    if st_sm not in (200, 201) or st_inv_ed not in (200, 201):
      raise RuntimeError(f"Failed seeding studio invite: sm={st_sm} {res_sm}, inv={st_inv_ed} {res_inv_ed}")

    # Create fresh invited user (simulates first OAuth/OTP login with needs_onboarding=true)
    ed_id = create_auth_user(ed_email, pw, f"{prefix} Editor")
    ed_tok = sign_in(ed_email, pw)

    # Call sync_my_pending_invites: MUST defer because needs_onboarding = true!
    st_sync_ed, _, res_sync_ed = rpc("sync_my_pending_invites", ed_tok, {})
    st_det_ed, _, res_det_ed = rpc("get_pending_invite_details", ed_tok, {"p_token": ed_tok_seed})
    det_role = (res_det_ed or {}).get("pending", {}).get("role") if isinstance(res_det_ed, dict) and isinstance(res_det_ed.get("pending"), dict) else None
    check(
        "Item 2 studio invite defers sync_my_pending_invites during needs_onboarding=true",
        st_sync_ed == 200 and isinstance(res_sync_ed, dict) and res_sync_ed.get("deferredForOnboarding") is True and st_det_ed == 200 and det_role == "studio_editor",
        f"sync={res_sync_ed}, det={res_det_ed}",
    )

    # Complete Invite Onboarding (no plan/role selection -> just profile + accept_invite)
    st_onb_ed, _, _ = rpc(
        "complete_user_onboarding",
        ed_tok,
        {
            "p_name": f"{prefix} Onboarded Editor",
            "p_phone": "9999900002",
            "p_agency": "",
            "p_workspace_type": "individual",
            "p_studio_role": "studio_admin",
            "p_avatar": {"type": "character", "value": "char-director"},
            "p_wedding_focus": "western",
            "p_terms_accepted": True,
        },
    )
    ed_own_ws = get_ws_id(ed_id)
    if ed_own_ws and ed_own_ws != mgr_ws_id:
      created_workspace_ids.append(ed_own_ws)
    st_acc_ed, _, res_acc_ed = rpc("accept_invite", ed_tok, {"p_token": ed_tok_seed})
    _, _, ed_prof = http_req(f"{base_url}/rest/v1/profiles?id=eq.{ed_id}&select=name,phone,role,workspace_id,needs_onboarding", headers=svc_hdrs)
    ed_p = (ed_prof or [{}])[0]
    check(
        "Item 2 studio invite accepts cleanly with Name+Phone+role studio_editor",
        st_onb_ed == 200 and st_acc_ed == 200 and isinstance(res_acc_ed, dict) and res_acc_ed.get("ok") and ed_p.get("role") == "studio_editor" and ed_p.get("needs_onboarding") is False and ed_p.get("phone") == "9999900002",
        f"acc={res_acc_ed}, prof={ed_p}",
    )

    # Check Studio Editor CANNOT read couple_portals directly & RPC masks PIN to '****'
    st_ed_dir, _, res_ed_dir = http_req(
        f"{base_url}/rest/v1/couple_portals?workspace_id=eq.{mgr_ws_id}&select=id,pin",
        headers=user_hdrs(ed_tok),
    )
    st_ed_rpc, _, res_ed_rpc = rpc("get_workspace_couple_portals", ed_tok, {})
    ed_rpc_list = res_ed_rpc if isinstance(res_ed_rpc, list) else []
    ed_p1 = next((r for r in ed_rpc_list if r.get("id") == pid1), None)
    check(
        "Item 1 studio_editor blocked from direct table SELECT & RPC masks PIN as ****",
        st_ed_dir == 200 and res_ed_dir == [] and st_ed_rpc == 200 and (ed_p1 or {}).get("pin") == "****",
        f"dir={res_ed_dir}, rpc_pin={(ed_p1 or {}).get('pin')}",
    )

    # Studio Shared Playlist RLS check
    sh_pl_id = str(uuid.uuid4())
    created_playlist_ids.append(sh_pl_id)
    st_mgr_sh, _, _ = http_req(
        f"{base_url}/rest/v1/playlists",
        method="POST",
        headers=user_hdrs(mgr_tok),
        data={"id": sh_pl_id, "title": f"{prefix}_Shared", "scope": "shared", "owner_id": mgr_id, "workspace_id": mgr_ws_id},
    )
    ed_sh_try_id = str(uuid.uuid4())
    st_ed_sh_fail, _, _ = http_req(
        f"{base_url}/rest/v1/playlists",
        method="POST",
        headers=user_hdrs(ed_tok),
        data={"id": ed_sh_try_id, "title": f"{prefix}_EdSharedFail", "scope": "shared", "owner_id": ed_id, "workspace_id": mgr_ws_id},
    )
    sh_item_id = str(uuid.uuid4())
    st_ed_item_add, _, _ = http_req(
        f"{base_url}/rest/v1/playlist_items",
        method="POST",
        headers=user_hdrs(ed_tok),
        data={"id": sh_item_id, "playlist_id": sh_pl_id, "track_id": created_track_ids[0], "added_by": ed_id},
    )
    st_ed_item_del, _, _ = http_req(
        f"{base_url}/rest/v1/playlist_items?id=eq.{sh_item_id}",
        method="DELETE",
        headers=user_hdrs(ed_tok),
    )
    check(
        "Part 2 Studio shared playlist permissions (Manager create, Editor blocked create, Editor add/remove own item)",
        st_mgr_sh in (200, 201) and st_ed_sh_fail >= 400 and st_ed_item_add in (200, 201) and st_ed_item_del in (200, 204),
        f"mgr={st_mgr_sh}, ed_create={st_ed_sh_fail}, add={st_ed_item_add}, del={st_ed_item_del}",
    )

    # ---------------------------------------------------------
    # 3. INVITED CURATOR (DEFERRED UNTIL ONBOARDING + PROFILE PRESERVED)
    # ---------------------------------------------------------
    cur_email = f"{prefix}_curator@example.com"
    cur_tok_seed = str(uuid.uuid4())
    created_invite_tokens.append(cur_tok_seed)
    created_emails.append(cur_email)
    st_ct, _, res_ct = http_req(
        f"{base_url}/rest/v1/curator_team",
        method="POST",
        headers=svc_hdrs,
        data={
            "id": str(uuid.uuid4()),
            "name": f"{prefix} Curator",
            "email": cur_email,
            "role": "wedhub_team",
            "status": "Invited",
        },
    )
    st_cinv, _, res_cinv = http_req(
        f"{base_url}/rest/v1/invites",
        method="POST",
        headers=svc_hdrs,
        data={
            "id": str(uuid.uuid4()),
            "token": cur_tok_seed,
            "studio_id": mgr_ws_id,
            "invited_email": cur_email,
            "invited_name": f"{prefix} Curator",
            "role": "wedhub_team",
            "created_by": mgr_id,
        },
    )
    if st_ct not in (200, 201) or st_cinv not in (200, 201):
      raise RuntimeError(f"Failed seeding curator invite: ct={st_ct} {res_ct}, inv={st_cinv} {res_cinv}")
    cur_id = create_auth_user(cur_email, pw, f"{prefix} Curator")
    cur_tok = sign_in(cur_email, pw)
    st_sync_cur, _, res_sync_cur = rpc("sync_my_pending_invites", cur_tok, {})
    st_onb_cur, _, _ = rpc(
        "complete_user_onboarding",
        cur_tok,
        {
            "p_name": f"{prefix} Real Curator",
            "p_phone": "9999900003",
            "p_agency": "",
            "p_workspace_type": "individual",
            "p_studio_role": "studio_admin",
            "p_avatar": {"type": "character", "value": "char-director"},
            "p_wedding_focus": "western",
            "p_terms_accepted": True,
        },
    )
    cur_own_ws = get_ws_id(cur_id)
    if cur_own_ws and cur_own_ws != mgr_ws_id:
      created_workspace_ids.append(cur_own_ws)
    st_acc_cur, _, res_acc_cur = rpc("accept_invite", cur_tok, {"p_token": cur_tok_seed})
    _, _, cur_prof = http_req(f"{base_url}/rest/v1/profiles?id=eq.{cur_id}&select=name,phone,role,needs_onboarding", headers=svc_hdrs)
    cur_p = (cur_prof or [{}])[0]
    check(
        "Item 2 curator invite defers onboarding and preserves Name+Phone cleanly",
        st_sync_cur == 200 and isinstance(res_sync_cur, dict) and res_sync_cur.get("deferredForOnboarding") is True and st_onb_cur == 200 and st_acc_cur == 200 and cur_p.get("role") == "wedhub_team" and cur_p.get("needs_onboarding") is False and cur_p.get("phone") == "9999900003",
        f"sync={res_sync_cur}, prof={cur_p}",
    )

    # ---------------------------------------------------------
    # 4. FREE USER TIER GATING (0 CLIENTS, 0 PORTALS, MAX 2 PLAYLISTS, MAX 10 TRACKS/PLAYLIST)
    # ---------------------------------------------------------
    free_email = f"{prefix}_free@example.com"
    free_id = create_auth_user(free_email, pw, f"{prefix} Free")
    free_tok = sign_in(free_email, pw)
    st_onb_f, _, res_onb_f = rpc(
        "complete_user_onboarding",
        free_tok,
        {
            "p_name": f"{prefix} Free User",
            "p_phone": "9999900004",
            "p_agency": f"{prefix} FreeWS",
            "p_workspace_type": "individual",
            "p_studio_role": "studio_admin",
            "p_avatar": {"type": "character", "value": "char-director"},
            "p_wedding_focus": "western",
            "p_terms_accepted": True,
        },
    )
    free_ws = get_ws_id(free_id)
    if free_ws:
      created_workspace_ids.append(free_ws)

    st_f_cli, _, _ = http_req(
        f"{base_url}/rest/v1/clients",
        method="POST",
        headers=user_hdrs(free_tok),
        data={"id": str(uuid.uuid4()), "workspace_id": free_ws, "owner_id": free_id, "name": f"{prefix}_FailCli"},
    )
    f_pl1 = str(uuid.uuid4())
    f_pl2 = str(uuid.uuid4())
    f_pl3 = str(uuid.uuid4())
    created_playlist_ids.extend([f_pl1, f_pl2])
    st_f_pl1, _, _ = http_req(f"{base_url}/rest/v1/playlists", method="POST", headers=user_hdrs(free_tok), data={"id": f_pl1, "title": f"{prefix}_F1", "scope": "personal", "owner_id": free_id, "workspace_id": free_ws})
    st_f_pl2, _, _ = http_req(f"{base_url}/rest/v1/playlists", method="POST", headers=user_hdrs(free_tok), data={"id": f_pl2, "title": f"{prefix}_F2", "scope": "personal", "owner_id": free_id, "workspace_id": free_ws})
    st_f_pl3, _, _ = http_req(f"{base_url}/rest/v1/playlists", method="POST", headers=user_hdrs(free_tok), data={"id": f_pl3, "title": f"{prefix}_F3", "scope": "personal", "owner_id": free_id, "workspace_id": free_ws})

    track_statuses = []
    for i in range(11):
      st_pi, _, _ = http_req(
          f"{base_url}/rest/v1/playlist_items",
          method="POST",
          headers=user_hdrs(free_tok),
          data={"id": str(uuid.uuid4()), "playlist_id": f_pl1, "track_id": created_track_ids[i], "added_by": free_id},
      )
      track_statuses.append(st_pi)

    check(
        "Part 2 Free limits (0 clients blocked, 2 playlists max, 10 tracks/playlist max)",
        st_onb_f == 200 and st_f_cli >= 400 and st_f_pl1 in (200, 201) and st_f_pl2 in (200, 201) and st_f_pl3 >= 400 and all(s in (200, 201) for s in track_statuses[:10]) and track_statuses[10] >= 400,
        f"cli={st_f_cli}, pls=({st_f_pl1},{st_f_pl2},{st_f_pl3}), items={track_statuses}",
    )

    # ---------------------------------------------------------
    # 5. PRO USER TIER GATING (3 CLIENTS, 2 COUPLES/CLIENT, 6 TOTAL, 0 COUPLE PORTALS)
    # ---------------------------------------------------------
    pro_email = f"{prefix}_pro@example.com"
    pro_id = create_auth_user(pro_email, pw, f"{prefix} Pro")
    pro_tok = sign_in(pro_email, pw)
    st_onb_p, _, res_onb_p = rpc(
        "complete_user_onboarding",
        pro_tok,
        {
            "p_name": f"{prefix} Pro User",
            "p_phone": "9999900005",
            "p_agency": f"{prefix} ProWS",
            "p_workspace_type": "individual",
            "p_studio_role": "studio_admin",
            "p_avatar": {"type": "character", "value": "char-director"},
            "p_wedding_focus": "western",
            "p_terms_accepted": True,
        },
    )
    pro_ws = get_ws_id(pro_id)
    if pro_ws:
      created_workspace_ids.append(pro_ws)
    http_req(f"{base_url}/rest/v1/profiles?id=eq.{pro_id}", method="PATCH", headers=svc_hdrs, data={"plan": "individual_paid"})
    http_req(f"{base_url}/rest/v1/workspaces?id=eq.{pro_ws}", method="PATCH", headers=svc_hdrs, data={"plan": "individual_paid"})

    pro_cids = [str(uuid.uuid4()) for _ in range(4)]
    cli_statuses = []
    for idx, cid_p in enumerate(pro_cids):
      st_pc, _, _ = http_req(
          f"{base_url}/rest/v1/clients",
          method="POST",
          headers=user_hdrs(pro_tok),
          data={"id": cid_p, "workspace_id": pro_ws, "owner_id": pro_id, "name": f"{prefix}_ProCli_{idx+1}"},
      )
      cli_statuses.append(st_pc)

    # Add 2 couples to client 1 (succeed), 3rd on client 1 (fail)
    cp_c1_st = []
    first_cp_id = str(uuid.uuid4())
    for idx in range(3):
      cp_uuid = first_cp_id if idx == 0 else str(uuid.uuid4())
      st_pcp, _, _ = http_req(
          f"{base_url}/rest/v1/couples",
          method="POST",
          headers=user_hdrs(pro_tok),
          data={"id": cp_uuid, "client_id": pro_cids[0], "workspace_id": pro_ws, "names": f"{prefix}_C1_{idx+1}"},
      )
      cp_c1_st.append(st_pcp)

    # Pro blocked from creating Couple Portal
    st_pro_portal, _, _ = http_req(
        f"{base_url}/rest/v1/couple_portals",
        method="POST",
        headers=user_hdrs(pro_tok),
        data={"id": str(uuid.uuid4()), "workspace_id": pro_ws, "client_id": pro_cids[0], "couple_id": first_cp_id, "slug": f"{prefix}-pro-fail", "pin": "1234"},
    )
    check(
        "Part 2 Pro limits (3 clients max, 2 couples/client max, couple_portal blocked)",
        st_onb_p == 200 and all(s in (200, 201) for s in cli_statuses[:3]) and cli_statuses[3] >= 400 and all(s in (200, 201) for s in cp_c1_st[:2]) and cp_c1_st[2] >= 400 and st_pro_portal >= 400,
        f"clis={cli_statuses}, cps={cp_c1_st}, portal={st_pro_portal}",
    )

    # ---------------------------------------------------------
    # 6. ACCOUNT DELETION + RECREATION OTP FLOW (ITEM 6)
    # ---------------------------------------------------------
    del_email = f"{prefix}_del@example.com"
    del_id = create_auth_user(del_email, pw, f"{prefix} DelUser")
    del_tok = sign_in(del_email, pw)
    st_del_rpc, _, res_del_rpc = rpc("delete_my_account", del_tok, {"p_confirm": "DELETE"})
    # Delete auth.users entry cleanly (mirrors delete-account Edge Function)
    http_req(f"{base_url}/auth/v1/admin/users/{del_id}", method="DELETE", headers=svc_hdrs)
    st_chk, _, res_chk = http_req(
        f"{base_url}/functions/v1/check-auth-provider",
        method="POST",
        headers=anon_hdrs,
        data={"email": del_email},
    )
    re_id = create_auth_user(del_email, pw, f"{prefix} Recreated")
    _, _, re_prof = http_req(f"{base_url}/rest/v1/profiles?id=eq.{re_id}&select=needs_onboarding", headers=svc_hdrs)
    check(
        "Item 6 deleted OTP user can re-register cleanly with needs_onboarding=true",
        st_del_rpc == 200 and res_del_rpc.get("ok") and st_chk == 200 and res_chk.get("allowOtp") is True and (re_prof or [{}])[0].get("needs_onboarding") is True,
        f"del={res_del_rpc}, chk={res_chk}, prof={re_prof}",
    )

    # ---------------------------------------------------------
    # 7. SOUNDCLOUD DURATION EXTRACTION (ITEM 11)
    # ---------------------------------------------------------
    st_sc, _, res_sc = http_req(
        f"{base_url}/functions/v1/fetch-metadata",
        method="POST",
        headers=user_hdrs(mgr_tok),
        data={"url": "https://soundcloud.com/rick-astley-official/never-gonna-give-you-up-7"},
    )
    check(
        "Item 11 fetch-metadata extracts SoundCloud title & duration",
        st_sc == 200 and res_sc.get("kind") == "single" and bool(res_sc.get("title")) and bool(res_sc.get("duration")),
        f"status={st_sc}, body={res_sc}",
    )

  finally:
    for pid in created_playlist_ids:
      http_req(f"{base_url}/rest/v1/playlist_items?playlist_id=eq.{pid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/playlists?id=eq.{pid}", method="DELETE", headers=svc_hdrs)
    for tid in created_track_ids:
      http_req(f"{base_url}/rest/v1/tracks?id=eq.{tid}", method="DELETE", headers=svc_hdrs)
    for wid in created_workspace_ids:
      _, _, port_rows = http_req(f"{base_url}/rest/v1/couple_portals?workspace_id=eq.{wid}&select=id", headers=svc_hdrs)
      for pr in (port_rows if isinstance(port_rows, list) else []):
        http_req(f"{base_url}/rest/v1/couple_portal_attempts?portal_id=eq.{pr['id']}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/couple_portals?workspace_id=eq.{wid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/couples?workspace_id=eq.{wid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/clients?workspace_id=eq.{wid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/studio_members?workspace_id=eq.{wid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/profiles?workspace_id=eq.{wid}", method="PATCH", headers=svc_hdrs, data={"workspace_id": None})
      http_req(f"{base_url}/rest/v1/playlists?workspace_id=eq.{wid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/workspaces?id=eq.{wid}", method="DELETE", headers=svc_hdrs)
    for tok in created_invite_tokens:
      http_req(f"{base_url}/rest/v1/invites?token=eq.{tok}", method="DELETE", headers=svc_hdrs)
    for em in created_emails:
      http_req(f"{base_url}/rest/v1/invites?invited_email=eq.{em}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/curator_team?email=eq.{em}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/platform_admins?email=eq.{em}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/studio_members?email=eq.{em}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/deleted_accounts?email=eq.{em}", method="DELETE", headers=svc_hdrs)
    for uid in created_user_ids:
      http_req(f"{base_url}/rest/v1/profiles?id=eq.{uid}", method="PATCH", headers=svc_hdrs, data={"workspace_id": None})
      _, _, extra_ws = http_req(f"{base_url}/rest/v1/workspaces?owner_id=eq.{uid}", headers=svc_hdrs)
      if isinstance(extra_ws, list):
        for w in extra_ws:
          http_req(f"{base_url}/rest/v1/couple_portals?workspace_id=eq.{w['id']}", method="DELETE", headers=svc_hdrs)
          http_req(f"{base_url}/rest/v1/couples?workspace_id=eq.{w['id']}", method="DELETE", headers=svc_hdrs)
          http_req(f"{base_url}/rest/v1/clients?workspace_id=eq.{w['id']}", method="DELETE", headers=svc_hdrs)
          http_req(f"{base_url}/rest/v1/studio_members?workspace_id=eq.{w['id']}", method="DELETE", headers=svc_hdrs)
          http_req(f"{base_url}/rest/v1/workspaces?id=eq.{w['id']}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/platform_admins?user_id=eq.{uid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/profiles?id=eq.{uid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/auth/v1/admin/users/{uid}", method="DELETE", headers=svc_hdrs)
    for em in created_emails:
      em_hash = hashlib.sha256(f"email:{em}".encode("utf-8")).hexdigest()
      http_req(f"{base_url}/rest/v1/deleted_accounts?email=eq.{em}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/auth_provider_check_attempts?key_hash=eq.{em_hash}", method="DELETE", headers=svc_hdrs)
    print("CLEANUP_COMPLETE")

  if failures:
    print("\nSUMMARY: FAILED", len(failures))
    sys.exit(1)
  print("\nSUMMARY: ALL_DEBUG4_API_CHECKS_PASSED")


if __name__ == "__main__":
  main()
