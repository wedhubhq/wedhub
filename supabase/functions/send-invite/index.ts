// Supabase Edge Function: send-invite (verify_jwt = true)
// Generates an opaque random invite token in public.invites (never putting email in URLs)
// and emails the invite via Resend when RESEND_API_KEY is configured.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

Deno.serve(async (req) => {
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

    const admin = createClient(supabaseUrl, serviceKey);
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
    const origin = String(body?.origin || 'https://wedhubhq.com').replace(/\/+$/, '');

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
      const roleLabel =
        finalRole === 'wedhub_admin'
          ? 'WedHub Admin'
          : finalRole === 'wedhub_team'
          ? 'WedHub Team'
          : finalRole === 'studio_admin'
          ? 'Studio Manager'
          : 'Studio Editor';

      const studioNoticeHtml =
        finalRole === 'studio_editor' || finalRole === 'studio_admin'
          ? `<p style="font-size:13px;line-height:1.5;margin:0 0 18px;padding:10px 12px;border-radius:8px;background:#fef3c7;color:#78350f;">
              Accepting this invite will join <strong>${workspaceName}</strong> as <strong>${roleLabel}</strong>, automatically cancel your personal Individual Pro subscription, and issue a pro-rata refund.
             </p>`
          : '';

      const html = `
        <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#16181d;">
          <h2 style="margin:0 0 12px;">You're invited to WedHub</h2>
          <p style="font-size:15px;line-height:1.55;margin:0 0 16px;">
            Hi ${name || 'there'},<br/><br/>
            <strong>${callerProfile.name || 'Your team'}</strong> invited you to join
            <strong>${workspaceName}</strong> as <strong>${roleLabel}</strong>.
          </p>
          ${studioNoticeHtml}
          <p style="margin:0 0 22px;">
            <a href="${inviteUrl}" style="display:inline-block;background:#14161b;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:700;font-size:14px;">
              Accept Invite &amp; Sign In →
            </a>
          </p>
          <p style="font-size:12.5px;color:#4e5666;line-height:1.5;">
            Sign in with <strong>${email}</strong> to review and confirm this invitation. This invite expires in 7 days.
          </p>
        </div>
      `;

      const res = await fetch('https://api.resend.com/emails', {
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
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
