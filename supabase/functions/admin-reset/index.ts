// Supabase Edge Function: admin-reset (verify_jwt = true)
// Platform-admin-only reset endpoint requiring explicit confirmation string.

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
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

    if (!jwt || !supabaseUrl || !anonKey || !serviceKey) {
      return new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const userClient = createClient(supabaseUrl, anonKey);
    const { data: userData, error: userErr } = await userClient.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return new Response(JSON.stringify({ error: 'Invalid session' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const { data: profile } = await admin
      .from('profiles')
      .select('role, email')
      .eq('id', userData.user.id)
      .maybeSingle();

    const { data: pa } = await admin
      .from('platform_admins')
      .select('role')
      .ilike('email', userData.user.email || '')
      .maybeSingle();

    if (profile?.role !== 'wedhub_admin' && pa?.role !== 'wedhub_admin') {
      return new Response(JSON.stringify({ error: 'Platform Admin role required.' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const body = await req.json();
    if (body?.confirm !== 'CONFIRM_RESET_ALL_DATA') {
      return new Response(JSON.stringify({ error: 'Explicit confirmation phrase missing.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Clear operational test records if confirmed explicitly
    await admin.from('couple_portal_attempts').delete().neq('id', '00000000-0000-0000-0000-000000000000');
    await admin.from('usage_history').delete().neq('id', '00000000-0000-0000-0000-000000000000');
    await admin.from('couple_portals').delete().neq('id', '00000000-0000-0000-0000-000000000000');

    return new Response(JSON.stringify({ ok: true }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
