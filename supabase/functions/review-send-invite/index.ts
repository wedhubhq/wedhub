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
const REVIEW_LOGO_WHITE_URL = `${REVIEW_ORIGIN}/assets/review-logo-white.png`;

function escapeHtml(raw = '') {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatEmailNoAutoLink(email = '') {
  return escapeHtml(String(email || '').trim().toLowerCase()).replace('@', '&#8203;@');
}

export function buildReviewInviteEmailHtml({
  workspaceName = 'your studio',
  inviteeName = 'there',
  inviteeEmail = '',
  roleLabel = 'Editor',
  inviteUrl = REVIEW_ORIGIN
}: {
  workspaceName?: string;
  inviteeName?: string;
  inviteeEmail?: string;
  roleLabel?: string;
  inviteUrl?: string;
}) {
  const safeWorkspaceName = escapeHtml(workspaceName);
  const safeInviteeName = escapeHtml(inviteeName);
  const safeInviteeEmail = formatEmailNoAutoLink(inviteeEmail);
  const safeRoleLabel = escapeHtml(roleLabel);
  const safeInviteUrl = escapeHtml(inviteUrl);

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>You're invited to WedHub Review</title>
</head>
<body style="margin:0;padding:0;background-color:#0B0B0B;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#E4E4E7;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0B0B0B;padding:40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#141414;border-radius:16px;border:1px solid #262626;overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 20px;text-align:center;border-bottom:1px solid #262626;">
              <img src="${REVIEW_LOGO_WHITE_URL}" alt="WedHub Review" height="32" style="display:block;margin:0 auto;height:32px;width:auto;border:0;" />
              <div style="margin-top:8px;font-size:10px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:#71717A;">REVIEW</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 32px 28px;">
              <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;font-weight:700;color:#FFFFFF;letter-spacing:-0.02em;">
                You're invited to WedHub Review
              </h1>
              <p style="margin:0 0 12px;font-size:14px;line-height:1.5;color:#A1A1AA;">
                Hi ${safeInviteeName},
              </p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#E4E4E7;">
                <strong style="color:#FFFFFF;">${safeWorkspaceName}</strong> invited you to collaborate in <strong style="color:#FFFFFF;">${safeWorkspaceName}</strong> on WedHub Review as <strong style="color:#FFFFFF;">${safeRoleLabel}</strong>.
              </p>
              <div style="margin:0 0 24px;padding:14px 16px;border-radius:10px;background-color:#1E1A0F;border:1px solid rgba(250,199,65,0.28);font-size:13px;line-height:1.55;color:#F5D576;">
                Accepting this invite joins <strong style="color:#FDE68A;">${safeWorkspaceName}</strong> as <strong style="color:#FDE68A;">${safeRoleLabel}</strong> so you can upload cuts, leave timecoded feedback, and collaborate with the team.
              </div>
              <div style="margin:0 0 24px;text-align:center;">
                <a href="${safeInviteUrl}" style="display:inline-block;background-color:#FAC741;color:#0B0B0B;text-decoration:none;padding:13px 28px;border-radius:9999px;font-weight:700;font-size:14px;letter-spacing:0.01em;outline:none;border:0;">
                  Accept Invite &amp; Sign In &rarr;
                </a>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#A1A1AA;">
                Sign in with <span style="color:#FAC741;font-weight:600;">${safeInviteeEmail}</span> to review and confirm this invitation. This invite expires in 7 days.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 32px;border-top:1px solid #262626;text-align:center;font-size:11px;line-height:1.5;color:#71717A;">
              WedHub Review &middot; Timecoded film review for wedding filmmakers &middot; <a href="${REVIEW_ORIGIN}" style="color:#A1A1AA;text-decoration:none;font-weight:600;">review.wedhubhq.com</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();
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
    const inviteeName = String(inviteRow.invited_name || 'there').trim() || 'there';
    const inviteeEmail = String(inviteRow.invited_email || '').trim().toLowerCase();
    const roleLabel = inviteRow.role === 'studio_admin' ? 'Studio Manager' : 'Editor';

    const html = buildReviewInviteEmailHtml({
      workspaceName,
      inviteeName,
      inviteeEmail,
      roleLabel,
      inviteUrl
    });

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
