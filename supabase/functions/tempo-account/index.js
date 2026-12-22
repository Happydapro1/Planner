// Tempo account service: permanent account deletion.
// Account emails (password reset links and password change alerts) use Supabase Auth.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') || 'https://pmnhsancjmkmtdotdejt.supabase.co').replace(/\/$/, '');
const SERVICE_KEY = Deno.env.get('TEMPO_SERVICE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}
function fail(error, status = 400) {
  return json({ error }, status);
}
async function requireUser(req) {
  const authHeader = req.headers.get('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const user = await res.json().catch(() => null);
  return user && user.id ? user : null;
}
async function deleteRows(path) {
  try {
    await fetch(`${SUPABASE_URL}${path}`, {
      method: 'DELETE',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    });
  } catch {
    /* cleanup of old rows is best effort */
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return fail('Method not allowed.', 405);
  let body = {};
  try { body = await req.json(); } catch { body = {}; }
  const action = String(body?.action || '');
  if (action !== 'delete-account') return fail('This action is no longer available.', 410);
  try {
    const user = await requireUser(req);
    if (!user) return fail('Log in again to delete your account.', 401);
    const id = encodeURIComponent(user.id);
    await deleteRows(`/rest/v1/login_challenges?user_id=eq.${id}`);
    await deleteRows(`/rest/v1/password_reset_codes?user_id=eq.${id}`);
    await deleteRows(`/rest/v1/user_security?user_id=eq.${id}`);
    const deleted = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${id}`, {
      method: 'DELETE',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    });
    if (!deleted.ok) {
      console.error('account delete failed', deleted.status);
      return fail('Could not delete the account. Try again.', 500);
    }
    return json({ ok: true });
  } catch (err) {
    console.error('account delete failed', err?.message || err);
    return fail('Could not delete the account. Try again.', 500);
  }
});
