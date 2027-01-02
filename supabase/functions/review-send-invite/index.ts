// Supabase Edge Function: review-send-invite (verify_jwt = true)
// Sends WedHub Review-branded studio invite emails via Resend using the same
// production RESEND_API_KEY / RESEND_FROM secrets as Music's send-invite function.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVIEW_ORIGIN = 'https://review.wedhubhq.com';

function escapeHtml(raw = '') {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveReviewSender(rawFrom = '') {
  const trimmed = String(rawFrom || '').trim();
  const angleMatch = trimmed.match(/<([^>\s]+@[^>\s]+)>/);
  if (angleMatch) {
    return `WedHub Review <${angleMatch[1]}>`;
  }
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return `WedHub Review <${trimmed}>`;
  }
  return 'WedHub Review <login@wedhubhq.com>';
}

function jsonRes(body: Record<string, unknown>, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', ...extraHeaders }
  });
}

export async function handleReviewSendInvite(
  req: Request,
  deps: { createAdminClient?: typeof createClient; fetchFn?: typeof fetch } = {}
): Promise<Response> {
  const createAdmin = deps.createAdminClient || createClient;
  const fetchFn = deps.fetchFn || fetch;

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonRes({ ok: false, error: 'Method not allowed.' }, 405);
  }

  try {
    const authHeader = req.headers.get('Authorization') || '';
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

    if (!jwt || !supabaseUrl || !serviceKey) {
      return jsonRes({ ok: false, error: 'Authentication required.' }, 401);
    }

    const admin = createAdmin(supabaseUrl, serviceKey);
    const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return jsonRes({ ok: false, error: userErr?.message || 'Invalid session.' }, 401);
    }

    const body = await req.json().catch(() => ({}));
    const inviteId = String(body?.inviteId || '').trim();
    if (!UUID_RE.test(inviteId)) {
      return jsonRes({ ok: false, error: 'Valid inviteId is required.' }, 400);
    }

    const { data: inviteRow, error: invErr } = await admin
      .from('invites')
      .select('id, studio_id, token, invited_name, invited_email, role, accepted_at, expires_at')
      .eq('id', inviteId)
      .maybeSingle();

    if (invErr) {
      return jsonRes({ ok: false, error: `Could not load invite: ${invErr.message}` }, 500);
    }
    if (!inviteRow) {
      return jsonRes({ ok: false, error: 'Invite not found.' }, 404);
    }
    if (inviteRow.accepted_at) {
      return jsonRes({ ok: false, error: 'This invite has already been accepted.' }, 400);
    }
    if (inviteRow.expires_at && new Date(inviteRow.expires_at).getTime() < Date.now()) {
      return jsonRes({ ok: false, error: 'This invite has expired.' }, 400);
    }

    const callerId = userData.user.id;
    const [{ data: callerProf }, { data: wsRow }, { data: assignRow }] = await Promise.all([
      admin
        .from('profiles')
        .select('id, workspace_id, name, email, role')
        .eq('id', callerId)
        .maybeSingle(),
      admin
        .from('workspaces')
        .select('id, name, owner_id')
        .eq('id', inviteRow.studio_id)
        .maybeSingle(),
      admin
        .from('review_member_roles')
        .select('role_id')
        .eq('workspace_id', inviteRow.studio_id)
        .eq('user_id', callerId)
        .maybeSingle()
    ]);

    if (!callerProf || callerProf.workspace_id !== inviteRow.studio_id) {
      return jsonRes({ ok: false, error: 'You do not belong to this studio workspace.' }, 403);
    }

    let canManageTeam = Boolean(
      (wsRow?.owner_id && wsRow.owner_id === callerId) ||
      callerProf.role === 'wedhub_admin'
    );

    if (!canManageTeam && assignRow?.role_id) {
      const { data: roleRow } = await admin
        .from('review_roles')
        .select('is_system_owner, permissions')
        .eq('id', assignRow.role_id)
        .maybeSingle();
      canManageTeam = Boolean(
        roleRow?.is_system_owner ||
        roleRow?.permissions?.can_manage_team_roles
      );
    }

    if (!canManageTeam) {
      return jsonRes({ ok: false, error: 'You need Manage Team & Roles permission to send invites.' }, 403);
    }

    const { data: rlData, error: rlErr } = await admin.rpc('api_rate_limit_hit', {
      p_key: `review_invite_email:${callerId}`,
      p_limit: 20,
      p_window_seconds: 3600
    });
    if (!rlErr && rlData && rlData.allowed === false) {
      const retryAfter = Number(rlData.retry_after_seconds) || 3600;
      return jsonRes(
        { ok: false, error: 'Invite rate limit reached (20 per hour). Please try again later.' },
        429,
        { 'Retry-After': String(retryAfter) }
      );
    }

    const inviteUrl = `${REVIEW_ORIGIN}/?invite=${encodeURIComponent(inviteRow.token)}`;
    const resendKey = Deno.env.get('RESEND_API_KEY') || '';
    const resendFrom = resolveReviewSender(Deno.env.get('RESEND_FROM') || '');

    if (!resendKey) {
      return jsonRes({
        ok: true,
        sent: false,
        emailError: 'RESEND_API_KEY secret is not configured in Supabase Edge Functions.',
        inviteUrl
      });
    }

    const workspaceName = String(wsRow?.name || 'your studio').trim() || 'your studio';
    const inviterName = String(callerProf?.name || callerProf?.email || 'Your team').trim();
    const inviteeName = String(inviteRow.invited_name || 'there').trim() || 'there';
    const inviteeEmail = String(inviteRow.invited_email || '').trim().toLowerCase();

    const safeWorkspaceName = escapeHtml(workspaceName);
    const safeInviterName = escapeHtml(inviterName);
    const safeInviteeName = escapeHtml(inviteeName);
    const safeInviteeEmail = escapeHtml(inviteeEmail);
    const safeInviteUrl = escapeHtml(inviteUrl);

    const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>You've been invited to join ${safeWorkspaceName} on WedHub Review</title>
</head>
<body style="margin:0;padding:0;background-color:#141414;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#f0f0f0;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#141414;padding:44px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#1c1c1c;border-radius:16px;border:1px solid #2a2a2a;overflow:hidden;">
          <tr>
            <td style="padding:28px 36px 20px;border-bottom:1px solid #2a2a2a;">
              <span style="font-size:18px;font-weight:800;letter-spacing:-0.03em;color:#f5f5f5;">wedhub</span>
              <span style="font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#FAC741;margin-left:6px;vertical-align:middle;">review</span>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 36px 28px;">
              <h1 style="margin:0 0 12px;font-size:21px;line-height:1.3;font-weight:700;color:#f5f5f5;letter-spacing:-0.02em;">
                You've been invited to join ${safeWorkspaceName} on WedHub Review
              </h1>
              <p style="margin:0 0 24px;font-size:14.5px;line-height:1.6;color:#b4b4ba;">
                Hi ${safeInviteeName},<br/><br/>
                <strong style="color:#f5f5f5;">${safeInviterName}</strong> invited you to review cuts, leave timecoded feedback, and collaborate with <strong style="color:#f5f5f5;">${safeWorkspaceName}</strong> on WedHub Review.
              </p>
              <div style="margin:0 0 24px;">
                <a href="${safeInviteUrl}" style="display:inline-block;background-color:#FAC741;color:#141414;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:700;font-size:13.5px;letter-spacing:0.01em;">
                  Accept Invite &amp; Sign In &rarr;
                </a>
              </div>
              <p style="margin:0 0 10px;font-size:12.5px;line-height:1.6;color:#8e8e94;">
                Sign in with <strong style="color:#d4d4d8;">${safeInviteeEmail}</strong> to join the studio workspace. Your default role is <strong style="color:#d4d4d8;">Editor</strong>, and your studio manager can update permissions anytime.
              </p>
              <p style="margin:0;font-size:12px;line-height:1.5;color:#727278;">
                This invite expires in 7 days. If the button does not work, copy this link into your browser:<br/>
                <a href="${safeInviteUrl}" style="color:#FAC741;word-break:break-all;text-decoration:none;">${safeInviteUrl}</a>
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 36px;background-color:#171717;border-top:1px solid #2a2a2a;font-size:11.5px;color:#76767c;">
              WedHub Review &middot; Timecoded film review for wedding filmmakers &middot; <a href="https://review.wedhubhq.com" style="color:#9a9aa0;text-decoration:none;">review.wedhubhq.com</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    const resendRes = await fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: resendFrom,
        to: [inviteeEmail],
        subject: `You've been invited to join ${workspaceName} on WedHub Review`,
        html
      })
    });

    const sent = resendRes.ok;
    let emailError = '';
    if (!sent) {
      const errBody = await resendRes.text().catch(() => '');
      emailError = `Resend rejected email (${resendRes.status}): ${errBody.slice(0, 180)}`;
    }

    return jsonRes({ ok: true, sent, emailError, inviteUrl });
  } catch (err) {
    console.error('[review-send-invite] failed:', err);
    return jsonRes({ ok: false, error: 'Could not send invite email. Please try again.' }, 500);
  }
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  Deno.serve((req) => handleReviewSendInvite(req));
}
