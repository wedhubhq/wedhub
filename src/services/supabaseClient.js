// Supabase Client Configuration for WedHub
// Safe public configuration (RLS enforces per-user & per-role access)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

export const SUPABASE_URL = 'https://ykydevkykmusjultutcm.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_8uEtuygkp8LUZCEVzEyOKQ_NBvPfwIG';

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  }
});
