// Tempo account service: two-factor setting and permanent account deletion.
// Login codes are generated in the browser and sent with EmailJS.
// Password reset links and password change alerts use Supabase Auth.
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
async function sb(path, { method = 'GET', body, prefer } = {}) {
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  return { ok: res.ok, status: res.status, data };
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
async function getTwoFactor(userId) {
  const res = await sb(`/rest/v1/user_security?select=two_factor_enabled&user_id=eq.${encodeURIComponent(userId)}&limit=1`);
  if (!res.ok) {
    console.error('get two-factor failed', res.status, JSON.stringify(res.data));
    return false;
  }
  const row = Array.isArray(res.data) ? res.data[0] : null;
  return !!(row && row.two_factor_enabled);
}
async function setTwoFactor(userId, enabled) {
  const res = await sb('/rest/v1/user_security?on_conflict=user_id', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=representation',
    body: { user_id: userId, two_factor_enabled: !!enabled, updated_at: new Date().toISOString() },
  });
  if (!res.ok) throw new Error('Could not save the two-factor setting. Try again.');
  return !!enabled;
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
  try {
    if (action === 'security-status') {
      const user = await requireUser(req);
      if (!user) return fail('Log in again to continue.', 401);
      return json({ ok: true, two_factor_enabled: await getTwoFactor(user.id) });
    }
    if (action === 'two-factor-set') {
      const user = await requireUser(req);
      if (!user) return fail('Log in again to continue.', 401);
      if (typeof body.enabled !== 'boolean') return fail('Could not update the two-factor setting.', 400);
      const twoFactor = await setTwoFactor(user.id, body.enabled);
      return json({ ok: true, two_factor_enabled: twoFactor });
    }
    if (action === 'delete-account') {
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
    }
    return fail('This action is no longer available.', 410);
  } catch (err) {
    console.error('account action failed', action, err?.message || err);
    return fail((err && err.message) || 'Something went wrong. Try again.', 500);
  }
});
