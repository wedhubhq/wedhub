// Supabase Edge Function: send-invite
// Optional secret: RESEND_API_KEY (same re_... API key from Resend)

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
    const resendKey = Deno.env.get('RESEND_API_KEY');
    const { email, name, roleLabel, workspaceName, inviterName, inviteUrl } = await req.json();

    if (!email || !inviteUrl) {
      return new Response(JSON.stringify({ sent: false, reason: 'Missing email or inviteUrl' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (!resendKey) {
      return new Response(
        JSON.stringify({ sent: false, reason: 'RESEND_API_KEY not configured in Edge Function Secrets' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const html = `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#16181d;">
        <h2 style="margin:0 0 12px;">You're invited to WedHub</h2>
        <p style="font-size:15px;line-height:1.55;margin:0 0 16px;">
          Hi ${name || 'there'},<br/><br/>
          <strong>${inviterName || 'Your team'}</strong> invited you to join
          <strong>${workspaceName || 'WedHub'}</strong> as <strong>${roleLabel || 'Team Member'}</strong>.
        </p>
        <p style="margin:0 0 22px;">
          <a href="${inviteUrl}" style="display:inline-block;background:#14161b;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:700;font-size:14px;">
            Accept Invite &amp; Sign In →
          </a>
        </p>
        <p style="font-size:12.5px;color:#4e5666;line-height:1.5;">
          Sign in with <strong>${email}</strong> to automatically access your workspace.<br/>
          Direct link: <a href="${inviteUrl}">${inviteUrl}</a>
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
        from: 'WedHub <login@wedhubhq.com>',
        to: [email],
        subject: `You're invited to ${workspaceName || 'WedHub'}`,
        html
      })
    });

    const data = await res.json();
    return new Response(JSON.stringify({ sent: res.ok, data }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ sent: false, reason: String(err) }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
