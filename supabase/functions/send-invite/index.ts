// Supabase Edge Function: send-invite (verify_jwt = true)
// Generates an opaque random invite token in public.invites (never putting email in URLs)
// and emails the invite via Resend when RESEND_API_KEY is configured.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function escapeHtml(raw = '') {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ALLOWED_INVITE_ORIGINS = new Set([
  'https://music.wedhubhq.com',
  'https://review.wedhubhq.com',
  'https://wedhubhq.com'
]);
const DEFAULT_INVITE_ORIGIN = 'https://music.wedhubhq.com';

export function resolveAllowedInviteOrigin(rawOrigin: unknown): string {
  const cleaned = String(rawOrigin || '').trim().replace(/\/+$/, '');
  if (!cleaned) return DEFAULT_INVITE_ORIGIN;
  try {
    const parsed = new URL(cleaned);
    if (
      parsed.username ||
      parsed.password ||
      (parsed.pathname && parsed.pathname !== '/') ||
      parsed.search ||
      parsed.hash
    ) {
      return DEFAULT_INVITE_ORIGIN;
    }
    const normalized = parsed.origin.toLowerCase();
    return ALLOWED_INVITE_ORIGINS.has(normalized) ? normalized : DEFAULT_INVITE_ORIGIN;
  } catch {
    return DEFAULT_INVITE_ORIGIN;
  }
}

export async function handleSendInvite(
  req: Request,
  deps: { createAdminClient?: typeof createClient; fetchFn?: typeof fetch } = {}
): Promise<Response> {
  const createAdmin = deps.createAdminClient || createClient;
  const fetchFn = deps.fetchFn || fetch;
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization') || '';
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

    if (!jwt || !supabaseUrl || !serviceKey) {
      return new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const admin = createAdmin(supabaseUrl, serviceKey);
    const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return new Response(JSON.stringify({ error: userErr?.message || 'Invalid session' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const callerId = userData.user.id;
    const callerEmail = String(userData.user.email || '').toLowerCase();
    const [{ data: profileById, error: profErr }, { data: platformRow }] = await Promise.all([
      admin
        .from('profiles')
        .select('*')
        .eq('id', callerId)
        .maybeSingle(),
      callerEmail
        ? admin.from('platform_admins').select('role').ilike('email', callerEmail).maybeSingle()
        : Promise.resolve({ data: null })
    ]);

    if (profErr) {
      return new Response(JSON.stringify({ error: `Profile lookup failed: ${profErr.message}` }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    let callerProfile = profileById;
    if (!callerProfile && callerEmail) {
      const { data: profileByEmail } = await admin
        .from('profiles')
        .select('*')
        .ilike('email', callerEmail)
        .maybeSingle();
      callerProfile = profileByEmail || null;
    }

    if (!callerProfile && platformRow) {
      callerProfile = {
        id: callerId,
        name: callerEmail.split('@')[0],
        role: platformRow.role,
        workspace_id: null,
        agency: 'WedHub'
      };
    }

    if (!callerProfile) {
      return new Response(JSON.stringify({ error: `Profile not found for ${callerEmail || callerId}` }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const body = await req.json();
    const email = String(body?.email || '').trim().toLowerCase();
    const name = String(body?.name || '').trim();
    const requestedRole = String(body?.role || 'studio_editor');
    const origin = resolveAllowedInviteOrigin(body?.origin);

    const isPlatformAdmin = callerProfile.role === 'wedhub_admin' || platformRow?.role === 'wedhub_admin';
    const isStudioOwner = callerProfile.role === 'studio_admin';

    if (!isPlatformAdmin && !isStudioOwner) {
      return new Response(JSON.stringify({ error: 'Only Studio Owners or Platform Admins can send invites.' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    let finalRole = 'studio_editor';
    if (requestedRole === 'wedhub_admin' || requestedRole === 'wedhub_team') {
      if (!isPlatformAdmin) {
        return new Response(JSON.stringify({ error: 'Only Platform Admins can invite WedHub staff.' }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      finalRole = requestedRole;
    } else if (requestedRole === 'studio_admin') {
      finalRole = 'studio_admin';
    }

    if (!email || !email.includes('@')) {
      return new Response(JSON.stringify({ error: 'Valid invite email required.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const { data: rlData, error: rlErr } = await admin.rpc('api_rate_limit_hit', {
      p_key: `invite:${callerId}`,
      p_limit: 20,
      p_window_seconds: 3600
    });
    if (!rlErr && rlData && rlData.allowed === false) {
      const retryAfter = Number(rlData.retry_after_seconds) || 3600;
      return new Response(
        JSON.stringify({ error: 'Invite rate limit reached (20 per hour). Please try again later.' }),
        {
          status: 429,
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json',
            'Retry-After': String(retryAfter)
          }
        }
      );
    }

    let studioId = callerProfile.workspace_id;
    if (!studioId) {
      const { data: ownedWs } = await admin
        .from('workspaces')
        .select('id')
        .eq('owner_id', callerId)
        .limit(1)
        .maybeSingle();
      studioId = ownedWs?.id || null;
      if (!studioId) {
        const { data: createdWs } = await admin
          .from('workspaces')
          .insert({
            name: callerProfile.agency || 'WedHub Studio',
            kind: 'studio',
            plan: 'studio_paid',
            owner_id: callerId,
            billing: { status: 'Active' }
          })
          .select('id')
          .single();
        studioId = createdWs?.id || null;
        if (studioId) {
          await admin.from('profiles').update({ workspace_id: studioId }).eq('id', callerId);
        }
      }
    }
    const { data: inviteRow, error: invErr } = await admin
      .from('invites')
      .insert({
        studio_id: studioId,
        role: finalRole,
        invited_name: name,
        invited_email: email,
        created_by: callerId
      })
      .select('id, token')
      .single();

    if (invErr || !inviteRow) {
      return new Response(JSON.stringify({ error: invErr?.message || 'Failed to create invite.' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Keep track in studio_members or curator_team UI list cleanly and return memberId
    let memberId = '';
    if (finalRole === 'wedhub_admin' || finalRole === 'wedhub_team') {
      const { data: curRow } = await admin
        .from('curator_team')
        .upsert(
          { name: name || email.split('@')[0], email, role: finalRole, status: 'Invited' },
          { onConflict: 'email' }
        )
        .select('id')
        .maybeSingle();
      memberId = curRow?.id || '';
      await admin.from('platform_admins').upsert(
        { email, role: finalRole },
        { onConflict: 'email' }
      );
    } else {
      const { data: existingSm } = await admin
        .from('studio_members')
        .select('id')
        .eq('workspace_id', studioId)
        .ilike('email', email)
        .maybeSingle();
      if (existingSm?.id) {
        memberId = existingSm.id;
      } else {
        const { data: smRow } = await admin
          .from('studio_members')
          .insert({
            workspace_id: studioId,
            name: name || email.split('@')[0],
            email,
            role: finalRole,
            status: 'Invited'
          })
          .select('id')
          .maybeSingle();
        memberId = smRow?.id || '';
      }
    }

    // Opaque random token URL (never leaks email in URL)
    const inviteUrl = `${origin}/?invite=${encodeURIComponent(inviteRow.token)}`;

    const resendKey = Deno.env.get('RESEND_API_KEY');
    const resendFrom = Deno.env.get('RESEND_FROM') || 'WedHub <login@wedhubhq.com>';
    let sent = false;
    let emailError = '';
    if (!resendKey) {
      emailError = 'RESEND_API_KEY secret is not added in Supabase Edge Functions -> Secrets.';
    } else {
      const workspaceName = callerProfile.agency || 'WedHub';
      const safeWorkspaceName = escapeHtml(workspaceName);
      const safeInviteeName = escapeHtml(name || 'there');
      const safeCallerName = escapeHtml(callerProfile.name || 'Your team');
      const safeInviteeEmail = escapeHtml(email);
      const roleLabel =
        finalRole === 'wedhub_admin'
          ? 'WedHub Admin'
          : finalRole === 'wedhub_team'
          ? 'WedHub Team'
          : finalRole === 'studio_admin'
          ? 'Studio Manager'
          : 'Studio Editor';
      const safeRoleLabel = escapeHtml(roleLabel);

      const studioNoticeHtml =
        finalRole === 'studio_editor' || finalRole === 'studio_admin'
          ? `<div style="margin:0 0 22px;padding:12px 14px;border-radius:12px;background-color:#fef3c7;border:1px solid #f59e0b33;font-size:13px;line-height:1.5;color:#78350f;">
              Accepting this invite joins <strong>${safeWorkspaceName}</strong> as <strong>${safeRoleLabel}</strong>, cancels any active Individual Pro plan, and flags it for a manual pro-rata refund.
             </div>`
          : '';

      const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>You're invited to ${safeWorkspaceName} on WedHub</title>
</head>
<body style="margin:0;padding:0;background-color:#edf1f8;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#16181d;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:linear-gradient(155deg,#c3d0e8 0%,#dbe3f2 48%,#edf1f8 100%);padding:40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#ffffff;border-radius:20px;border:1px solid rgba(35,39,48,0.12);overflow:hidden;box-shadow:0 18px 45px rgba(24,34,58,0.1);">
          <tr>
            <td style="padding:32px 36px 20px;text-align:center;border-bottom:1px solid rgba(35,39,48,0.08);">
              <img src="https://www.wedhubhq.com/assets/logo-black-trimmed.png" alt="WedHub" height="32" style="display:inline-block;height:32px;width:auto;vertical-align:middle;" />
            </td>
          </tr>
          <tr>
            <td style="padding:32px 36px 28px;">
              <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;font-weight:800;color:#111317;letter-spacing:-0.02em;">
                You’re invited to ${safeWorkspaceName}
              </h1>
              <p style="margin:0 0 22px;font-size:15px;line-height:1.6;color:#4e5666;">
                Hi ${safeInviteeName},<br/><br/>
                <strong>${safeCallerName}</strong> invited you to collaborate in <strong>${safeWorkspaceName}</strong> on WedHub as <strong>${safeRoleLabel}</strong>.
              </p>
              ${studioNoticeHtml}
              <div style="margin:0 0 24px;text-align:center;">
                <a href="${escapeHtml(inviteUrl)}" style="display:inline-block;background-color:#14161b;color:#ffffff;text-decoration:none;padding:13px 26px;border-radius:999px;font-weight:700;font-size:14px;letter-spacing:0.01em;">
                  Accept Invite &amp; Sign In &rarr;
                </a>
              </div>
              <p style="margin:0;font-size:13px;line-height:1.6;color:#70798b;">
                Sign in with <strong>${safeInviteeEmail}</strong> to review and confirm this invitation. This invite expires in 7 days.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 36px;background-color:#f8fafd;border-top:1px solid rgba(35,39,48,0.08);text-align:center;font-size:12px;color:#70798b;">
              WedHub &middot; Helping wedding filmmakers tell better stories &middot; <a href="https://www.wedhubhq.com" style="color:#4e5666;text-decoration:none;font-weight:600;">wedhubhq.com</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `;

      const res = await fetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: resendFrom,
          to: [email],
          subject: `You're invited to ${workspaceName} on WedHub`,
          html
        })
      });
      sent = res.ok;
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        emailError = `Resend rejected email (${res.status}): ${errBody.slice(0, 180)}`;
      }
    }

    return new Response(
      JSON.stringify({ ok: true, sent, emailError, token: inviteRow.token, inviteUrl, memberId }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    console.error('[send-invite] failed:', err);
    return new Response(JSON.stringify({ error: 'Could not send invite. Please try again.' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  Deno.serve((req) => handleSendInvite(req));
}
