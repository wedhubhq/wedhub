#!/usr/bin/env python3
"""QA & Security audit script for Debug #3 fixes strictly against wedhub-staging."""

import json
import os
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
    with urllib.request.urlopen(req, timeout=20) as resp:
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
  created_storage_paths: list[str] = []

  def create_auth_user(email: str, password: str, name: str, role: str):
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
        headers={"apikey": anon_key},
        data={"email": email, "password": password},
    )
    if st != 200 or not res.get("access_token"):
      raise RuntimeError(f"Sign in failed for {email}: {st} {res}")
    return res["access_token"]

  failures: list[str] = []

  def check(name: str, cond: bool, detail: str = ""):
    if cond:
      print(f"PASS: {name}" + (f" ({detail})" if detail else ""))
    else:
      msg = f"FAIL: {name}" + (f" ({detail})" if detail else "")
      print(msg)
      failures.append(msg)

  try:
    pw = f"QaPass!{run_tag}99"
    admin_email = f"{prefix}_admin@wedhub-qa.test"
    owner_email = f"{prefix}_owner@wedhub-qa.test"
    member_email = f"{prefix}_member@wedhub-qa.test"
    curator_email = f"{prefix}_curator@wedhub-qa.test"

    admin_id = create_auth_user(admin_email, pw, f"{prefix} Admin", "wedhub_admin")
    owner_id = create_auth_user(owner_email, pw, f"{prefix} Owner", "studio_admin")
    member_id = create_auth_user(member_email, pw, f"{prefix} Member", "studio_editor")
    curator_id = create_auth_user(curator_email, pw, f"{prefix} Curator", "wedhub_team")

    # Seed platform admin + curator team + profiles + workspaces via service role
    ws_owner_id = str(uuid.uuid4())
    ws_admin_id = str(uuid.uuid4())
    ws_member_id = str(uuid.uuid4())
    ws_curator_id = str(uuid.uuid4())
    created_workspace_ids.extend([ws_owner_id, ws_admin_id, ws_member_id, ws_curator_id])

    for uid, wid, name, kind, plan in [
        (admin_id, ws_admin_id, f"{prefix} HQ", "individual", "studio_paid"),
        (owner_id, ws_owner_id, f"{prefix} M Studios", "studio", "studio_paid"),
        (member_id, ws_member_id, "Freelance Filmmaker", "individual", "individual_free"),
        (curator_id, ws_curator_id, "WedHub HQ", "individual", "studio_paid"),
    ]:
      st, _, res = http_req(
          f"{base_url}/rest/v1/workspaces",
          method="POST",
          headers={**svc_hdrs, "Prefer": "resolution=merge-duplicates"},
          data={"id": wid, "name": name, "kind": kind, "plan": plan, "owner_id": uid},
      )
      assert st in (200, 201, 204), f"workspace insert {st} {res}"

    for uid, em, nm, rl, pl, wid, ag in [
        (admin_id, admin_email, f"{prefix} Admin", "wedhub_admin", "studio_paid", ws_admin_id, "WedHub"),
        (owner_id, owner_email, f"{prefix} Owner", "studio_admin", "studio_paid", ws_owner_id, f"{prefix} M Studios"),
        (member_id, member_email, f"{prefix} Member", "studio_editor", "studio_paid", ws_owner_id, f"{prefix} M Studios"),
        (curator_id, curator_email, f"{prefix} Curator", "wedhub_team", "studio_paid", ws_curator_id, "WedHub"),
    ]:
      st, _, res = http_req(
          f"{base_url}/rest/v1/profiles",
          method="POST",
          headers={**svc_hdrs, "Prefer": "resolution=merge-duplicates"},
          data={
              "id": uid,
              "email": em,
              "name": nm,
              "role": rl,
              "plan": pl,
              "workspace_id": wid,
              "agency": ag,
          },
      )
      assert st in (200, 201, 204), f"profile insert {st} {res}"

    st_pa, _, res_pa = http_req(
        f"{base_url}/rest/v1/platform_admins",
        method="POST",
        headers={**svc_hdrs, "Prefer": "resolution=ignore-duplicates"},
        data={"email": admin_email, "role": "wedhub_admin"},
    )
    assert st_pa in (200, 201, 204), f"platform_admins insert {st_pa} {res_pa}"

    sm_row_id = str(uuid.uuid4())
    st_sm, _, res_sm = http_req(
        f"{base_url}/rest/v1/studio_members",
        method="POST",
        headers=svc_hdrs,
        data={"id": sm_row_id, "workspace_id": ws_owner_id, "name": f"{prefix} Member", "email": member_email, "role": "studio_editor", "status": "Active"},
    )
    assert st_sm in (200, 201, 204), f"studio_members insert {st_sm} {res_sm}"

    ct_row_id = str(uuid.uuid4())
    st_ct, _, res_ct = http_req(
        f"{base_url}/rest/v1/curator_team",
        method="POST",
        headers=svc_hdrs,
        data={"id": ct_row_id, "name": f"{prefix} Curator", "email": curator_email, "role": "wedhub_team", "status": "Active"},
    )
    assert st_ct in (200, 201, 204), f"curator_team insert {st_ct} {res_ct}"

    inv_row_id = str(uuid.uuid4())
    st_inv, _, res_inv = http_req(
        f"{base_url}/rest/v1/invites",
        method="POST",
        headers=svc_hdrs,
        data={
            "id": inv_row_id,
            "studio_id": ws_curator_id,
            "invited_email": curator_email,
            "invited_name": f"{prefix} Curator",
            "role": "wedhub_team",
            "token": f"{prefix}_tok",
        },
    )
    assert st_inv in (200, 201, 204), f"invites insert {st_inv} {res_inv}"

    # 1) Test remove_studio_member resets member role/plan/agency cleanly (Item 1)
    owner_tok = sign_in(owner_email, pw)
    st, _, rm_res = http_req(
        f"{base_url}/rest/v1/rpc/remove_studio_member",
        method="POST",
        headers={**anon_hdrs, "Authorization": f"Bearer {owner_tok}"},
        data={"p_member_id": sm_row_id},
    )
    st_p, _, m_prof = http_req(
        f"{base_url}/rest/v1/profiles?id=eq.{member_id}&select=role,plan,agency,workspace_id",
        headers=svc_hdrs,
    )
    m_row = m_prof[0] if isinstance(m_prof, list) and m_prof else {}
    check(
        "Item 1 remove_studio_member syncs role/plan/agency",
        st == 200
        and isinstance(rm_res, dict)
        and rm_res.get("ok") is True
        and m_row.get("role") == "individual_editor"
        and m_row.get("plan") == "individual_free"
        and m_row.get("agency") not in (f"{prefix} M Studios", "Wedding Studio"),
        f"res={rm_res}, profile={m_row}",
    )

    # 2) Test delete_my_account cleans curator_team, invites, profile, auth & logs deleted_accounts (Item 13)
    curator_tok = sign_in(curator_email, pw)
    st, _, del_res = http_req(
        f"{base_url}/rest/v1/rpc/delete_my_account",
        method="POST",
        headers={**anon_hdrs, "Authorization": f"Bearer {curator_tok}"},
        data={"p_confirm": "DELETE"},
    )
    _, _, ct_after = http_req(f"{base_url}/rest/v1/curator_team?email=eq.{curator_email}", headers=svc_hdrs)
    _, _, inv_after = http_req(f"{base_url}/rest/v1/invites?invited_email=eq.{curator_email}", headers=svc_hdrs)
    _, _, da_after = http_req(f"{base_url}/rest/v1/deleted_accounts?email=eq.{curator_email}", headers=svc_hdrs)
    check(
        "Item 13 delete_my_account cleans curator_team & invites and records deleted_accounts",
        st == 200
        and isinstance(del_res, dict)
        and del_res.get("ok") is True
        and len(ct_after) == 0
        and len(inv_after) == 0
        and len(da_after) == 1,
        f"del={del_res}, ct={len(ct_after)}, inv={len(inv_after)}, da={len(da_after)}",
    )
    if curator_id in created_user_ids:
      created_user_ids.remove(curator_id)

    # 3) Test admin_list_users returns Active vs Deleted status (Item 9)
    admin_tok = sign_in(admin_email, pw)
    st, _, users_list = http_req(
        f"{base_url}/rest/v1/rpc/admin_list_users",
        method="POST",
        headers={**anon_hdrs, "Authorization": f"Bearer {admin_tok}"},
        data={},
    )
    by_email = {str(u.get("email", "")).lower(): u for u in (users_list or [])} if isinstance(users_list, list) else {}
    check(
        "Item 9 admin_list_users returns Active and Deleted rows",
        st == 200
        and by_email.get(owner_email.lower(), {}).get("account_status") == "Active"
        and by_email.get(curator_email.lower(), {}).get("account_status") == "Deleted"
        and bool(by_email.get(curator_email.lower(), {}).get("deleted_at")),
        f"owner_status={by_email.get(owner_email.lower(), {}).get('account_status')}, curator_status={by_email.get(curator_email.lower(), {}).get('account_status')}",
    )

    # 4) Test Item 8 Couple Portal clean slug & legacy slug via Edge Function + Cache-Control no-store
    cli_id = str(uuid.uuid4())
    cpl_id = str(uuid.uuid4())
    portal_id_clean = str(uuid.uuid4())
    portal_id_legacy = str(uuid.uuid4())
    clean_slug = f"{prefix}-m-studios/shreya-sarvesh/2026"
    legacy_slug = f"{prefix}-legacy-ef99"

    st_cli, _, res_cli = http_req(
        f"{base_url}/rest/v1/clients",
        method="POST",
        headers=svc_hdrs,
        data={"id": cli_id, "workspace_id": ws_owner_id, "owner_id": owner_id, "name": f"{prefix} M Studios"},
    )
    assert st_cli in (200, 201, 204), f"clients insert {st_cli} {res_cli}"

    st_cpl, _, res_cpl = http_req(
        f"{base_url}/rest/v1/couples",
        method="POST",
        headers=svc_hdrs,
        data={"id": cpl_id, "client_id": cli_id, "workspace_id": ws_owner_id, "names": "Shreya & Sarvesh", "wedding_date": "Dec 2026"},
    )
    assert st_cpl in (200, 201, 204), f"couples insert {st_cpl} {res_cpl}"

    st_p1, _, res_p1 = http_req(
        f"{base_url}/rest/v1/couple_portals",
        method="POST",
        headers=svc_hdrs,
        data={
            "id": portal_id_clean,
            "workspace_id": ws_owner_id,
            "client_id": cli_id,
            "couple_id": cpl_id,
            "client_name": f"{prefix} M Studios",
            "catalog_style": "south_asian",
            "wedding_month": 12,
            "wedding_year": 2026,
            "slug": clean_slug,
            "pin": "4321",
            "editor_message": "QA portal",
        },
    )
    assert st_p1 in (200, 201, 204), f"couple_portals clean insert {st_p1} {res_p1}"

    st_p2, _, res_p2 = http_req(
        f"{base_url}/rest/v1/couple_portals",
        method="POST",
        headers=svc_hdrs,
        data={
            "id": portal_id_legacy,
            "workspace_id": ws_owner_id,
            "client_id": cli_id,
            "couple_id": cpl_id,
            "client_name": f"{prefix} Legacy",
            "catalog_style": "western",
            "wedding_month": 6,
            "wedding_year": 2026,
            "slug": legacy_slug,
            "pin": "1111",
            "editor_message": "QA legacy portal",
        },
    )
    assert st_p2 in (200, 201, 204), f"couple_portals legacy insert {st_p2} {res_p2}"

    st_c, hdrs_c, data_c = http_req(
        f"{base_url}/functions/v1/couple-portal",
        method="POST",
        headers=anon_hdrs,
        data={"action": "header", "slug": clean_slug},
    )
    st_l, _, data_l = http_req(
        f"{base_url}/functions/v1/couple-portal",
        method="POST",
        headers=anon_hdrs,
        data={"action": "header", "slug": legacy_slug},
    )
    st_m, _, data_m = http_req(
        f"{base_url}/functions/v1/couple-portal",
        method="POST",
        headers=anon_hdrs,
        data={"action": "header", "slug": f"{prefix}-m-studios/nonexistent/2026"},
    )
    st_badpin, _, data_badpin = http_req(
        f"{base_url}/functions/v1/couple-portal",
        method="POST",
        headers=anon_hdrs,
        data={"action": "unlock", "slug": clean_slug, "pin": "0000"},
    )
    st_goodpin, _, data_goodpin = http_req(
        f"{base_url}/functions/v1/couple-portal",
        method="POST",
        headers=anon_hdrs,
        data={"action": "unlock", "slug": clean_slug, "pin": "4321"},
    )
    check(
        "Item 8 Couple Portal clean slug + legacy slug + Cache-Control no-store + PIN security",
        st_c == 200
        and "no-store" in hdrs_c.get("cache-control", "")
        and data_c.get("portal", {}).get("coupleNames") == "Shreya & Sarvesh"
        and st_l == 200
        and data_l.get("portal", {}).get("slug") == legacy_slug
        and data_m.get("portal") is None
        and st_badpin == 401
        and data_badpin.get("ok") is False
        and st_goodpin == 200
        and data_goodpin.get("ok") is True,
        f"clean_cc={hdrs_c.get('cache-control')}, badpin={st_badpin}, goodpin={st_goodpin}",
    )

    # 5) Test Item 7 storage bucket MIME & size limits on `thumbnails`
    tiny_png = (
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
        b"\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\nIDATx\x9cc\x00\x01\x00"
        b"\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
    )
    good_path = f"events/{prefix}-ok.png"
    bad_mime_path = f"events/{prefix}-bad.txt"
    st_ok_up, _, res_ok_up = http_req(
        f"{base_url}/storage/v1/object/thumbnails/{good_path}",
        method="POST",
        headers={
            "apikey": anon_key,
            "Authorization": f"Bearer {admin_tok}",
            "Content-Type": "image/png",
            "x-upsert": "true",
        },
        data=tiny_png,
    )
    if st_ok_up in (200, 201):
      created_storage_paths.append(good_path)
    st_bad_up, _, res_bad_up = http_req(
        f"{base_url}/storage/v1/object/thumbnails/{bad_mime_path}",
        method="POST",
        headers={
            "apikey": anon_key,
            "Authorization": f"Bearer {admin_tok}",
            "Content-Type": "text/plain",
            "x-upsert": "true",
        },
        data=b"not-an-image",
    )
    check(
        "Item 7 thumbnails bucket allows image/png and rejects text/plain",
        st_ok_up in (200, 201) and st_bad_up >= 400,
        f"ok_status={st_ok_up}, bad_mime_status={st_bad_up}",
    )

  finally:
    # Guaranteed deterministic cleanup by ID / created email / path
    for p in created_storage_paths:
      http_req(
          f"{base_url}/storage/v1/object/thumbnails/{p}",
          method="DELETE",
          headers=svc_hdrs,
      )
    for wid in created_workspace_ids:
      http_req(f"{base_url}/rest/v1/couple_portals?workspace_id=eq.{wid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/couples?workspace_id=eq.{wid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/clients?workspace_id=eq.{wid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/studio_members?workspace_id=eq.{wid}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/profiles?workspace_id=eq.{wid}", method="PATCH", headers=svc_hdrs, data={"workspace_id": None})
      http_req(f"{base_url}/rest/v1/workspaces?id=eq.{wid}", method="DELETE", headers=svc_hdrs)
    for em in created_emails:
      http_req(f"{base_url}/rest/v1/invites?invited_email=eq.{em}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/curator_team?email=eq.{em}", method="DELETE", headers=svc_hdrs)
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
      http_req(f"{base_url}/rest/v1/invites?invited_email=eq.{em}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/curator_team?email=eq.{em}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/studio_members?email=eq.{em}", method="DELETE", headers=svc_hdrs)
      http_req(f"{base_url}/rest/v1/deleted_accounts?email=eq.{em}", method="DELETE", headers=svc_hdrs)

    print("CLEANUP_COMPLETE")

  if failures:
    print("\nSUMMARY: FAILED", len(failures))
    sys.exit(1)
  print("\nSUMMARY: ALL_API_CHECKS_PASSED")


if __name__ == "__main__":
  main()
