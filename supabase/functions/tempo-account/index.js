// Tempo account service: two-factor setting, account deletion and password reset links.
// Password reset links and 6-digit login codes are sent with EmailJS.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') || 'https://pmnhsancjmkmtdotdejt.supabase.co').replace(/\/$/, '');
const SERVICE_KEY = Deno.env.get('TEMPO_SERVICE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '';

const EMAILJS_SERVICE_ID = Deno.env.get('EMAILJS_SERVICE_ID') || 'service_ftwjalv';
const EMAILJS_RESET_TEMPLATE_ID = Deno.env.get('EMAILJS_RESET_TEMPLATE_ID') || 'template_lg06u4k';
const EMAILJS_OTP_TEMPLATE_ID = Deno.env.get('EMAILJS_OTP_TEMPLATE_ID') || 'template_47c6gzp';
const EMAILJS_PUBLIC_KEY = Deno.env.get('EMAILJS_PUBLIC_KEY') || 'jk-3NquOuq_r51-W4';
const EMAILJS_PRIVATE_KEY = Deno.env.get('EMAILJS_PRIVATE_KEY') || '';
const APP_URL = Deno.env.get('TEMPO_APP_URL') || 'https://planner-omega-five.vercel.app/';
const APP_ORIGIN = (() => {
  try { return new URL(APP_URL).origin; } catch { return 'https://planner-omega-five.vercel.app'; }
})();

const RESET_TTL_MIN = 10;
const RESET_TTL_MS = RESET_TTL_MIN * 60 * 1000;
const RESET_RATE_WINDOW_MS = 15 * 60 * 1000;
const RESET_MAX_PER_EMAIL = 3;
const RESET_MAX_PER_IP = 8;
const OTP_TTL_MIN = 10;
const OTP_TTL_MS = OTP_TTL_MIN * 60 * 1000;
const OTP_RESEND_MS = 30 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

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

/* --------------------------------------------------------- password reset */

function passwordProblem(password) {
  const p = typeof password === 'string' ? password : '';
  if (p.length < 8) return 'Password must have at least 8 characters.';
  if (p.length > 128) return 'Password must be 128 characters or fewer.';
  if (/[\u0000-\u001f\u007f]/.test(p)) return 'Password cannot contain control characters.';
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) return 'Password must include a letter and a number.';
  return '';
}

function base64Url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function newResetToken() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function cleanIp(value) {
  let ip = String(value || '').trim();
  if (ip.toLowerCase().startsWith('::ffff:')) ip = ip.slice(7);
  return /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : '';
}

function clientIp(req) {
  // Use the last X-Forwarded-For entry: proxies append the address they saw,
  // so a fake address placed at the start of the header is ignored.
  const forwarded = (req.headers.get('x-forwarded-for') || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const raw = (forwarded[forwarded.length - 1] || req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || '').trim();
  return cleanIp(raw);
}

async function clientIpHash(req) {
  const ip = clientIp(req);
  if (!ip) return '';
  return sha256Hex(`tempo-reset-ip:${ip.slice(0, 100)}`);
}

function resetLink(token) {
  const url = new URL(APP_URL);
  url.searchParams.delete('reset_token');
  url.hash = `reset_token=${encodeURIComponent(token)}`;
  return url.toString();
}

function resetEmailParams({ email, name, token }) {
  const to = String(email || '').trim().toLowerCase();
  const link = resetLink(token);
  const minutes = RESET_TTL_MIN;
  const message = `We received a request to reset the password for your Tempo Planner account.\n\nOpen this link to choose a new password:\n${link}\n\nThis link works for ${minutes} minutes and can be used one time. If you did not ask for a password reset, you can ignore this email.`;
  return {
    to_email: to,
    email: to,
    user_email: to,
    reply_to: to,
    to_name: name || 'Tempo Planner user',
    name: 'Tempo Planner',
    from_name: 'Tempo Planner',
    app_name: 'Tempo Planner',
    subject: 'Reset your Tempo Planner password',
    title: 'Reset your Tempo Planner password',
    reset_link: link,
    reset_url: link,
    reset_password_link: link,
    reset_password_url: link,
    password_reset_link: link,
    confirmation_link: link,
    action_link: link,
    link,
    url: link,
    token,
    reset_token: token,
    expires: `${minutes} minutes`,
    time: new Date().toLocaleString(),
    message,
  };
}

async function sendEmailJs(templateId, templateParams) {
  const payload = {
    service_id: EMAILJS_SERVICE_ID,
    template_id: templateId,
    user_id: EMAILJS_PUBLIC_KEY,
    template_params: templateParams,
  };
  if (EMAILJS_PRIVATE_KEY) payload.accessToken = EMAILJS_PRIVATE_KEY;
  try {
    const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(EMAILJS_PRIVATE_KEY ? {} : { Origin: APP_ORIGIN }),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    const text = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    return { ok: false, status: 0, text: (err && err.message) || 'network error' };
  }
}

async function lookupUser(email) {
  const res = await sb('/rest/v1/rpc/tempo_lookup_user_by_email', {
    method: 'POST',
    body: { p_email: email },
  });
  if (!res.ok) {
    console.error('lookup user failed', res.status, JSON.stringify(res.data));
    return null;
  }
  const row = Array.isArray(res.data) ? res.data[0] : res.data;
  return row && row.id ? row : null;
}

async function activeResetRow(token, nowIso) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  const hash = await sha256Hex(token);
  const res = await sb(`/rest/v1/password_reset_tokens?select=id,user_id,email,expires_at&token_hash=eq.${hash}&used_at=is.null&revoked_at=is.null&expires_at=gt.${encodeURIComponent(nowIso)}&limit=1`);
  if (!res.ok) {
    console.error('reset lookup failed', res.status, JSON.stringify(res.data));
    return null;
  }
  return Array.isArray(res.data) ? res.data[0] || null : null;
}

async function requestPasswordReset(req, body) {
  const email = String(body?.email || '').trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    return fail('Enter a valid email address.', 400);
  }
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const windowStart = encodeURIComponent(new Date(now - RESET_RATE_WINDOW_MS).toISOString());
  const ipHash = await clientIpHash(req).catch(() => '');

  if (ipHash) {
    const ipRows = await sb(`/rest/v1/password_reset_tokens?select=id&ip_hash=eq.${ipHash}&created_at=gt.${windowStart}&limit=${RESET_MAX_PER_IP + 1}`);
    if (ipRows.ok && Array.isArray(ipRows.data) && ipRows.data.length > RESET_MAX_PER_IP) {
      return fail('Too many requests. Wait a few minutes and try again.', 429);
    }
  }

  deleteRows(`/rest/v1/password_reset_tokens?created_at=lt.${encodeURIComponent(new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString())}`);

  const token = newResetToken();
  const tokenHash = await sha256Hex(token);
  const user = await lookupUser(email);
  if (!user) {
    // Small delay keeps the answer time similar for missing and existing accounts.
    await new Promise((resolve) => setTimeout(resolve, 250));
    return json({ ok: true });
  }

  const emailRows = await sb(`/rest/v1/password_reset_tokens?select=id&user_id=eq.${encodeURIComponent(user.id)}&created_at=gt.${windowStart}&limit=${RESET_MAX_PER_EMAIL + 1}`);
  if (emailRows.ok && Array.isArray(emailRows.data) && emailRows.data.length >= RESET_MAX_PER_EMAIL) {
    return json({ ok: true });
  }

  await sb(`/rest/v1/password_reset_tokens?user_id=eq.${encodeURIComponent(user.id)}&used_at=is.null&revoked_at=is.null`, {
    method: 'PATCH',
    body: { revoked_at: nowIso },
  });

  const inserted = await sb('/rest/v1/password_reset_tokens', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      user_id: user.id,
      email,
      token_hash: tokenHash,
      expires_at: new Date(now + RESET_TTL_MS).toISOString(),
      ip_hash: ipHash || null,
      created_at: nowIso,
    },
  });
  if (!inserted.ok) {
    console.error('reset token insert failed', inserted.status, JSON.stringify(inserted.data));
    return json({ ok: true });
  }
  const row = Array.isArray(inserted.data) ? inserted.data[0] : inserted.data;

  const sent = await sendEmailJs(EMAILJS_RESET_TEMPLATE_ID, resetEmailParams({ email: user.email || email, name: user.display_name, token }));
  if (!sent.ok) {
    console.error('EmailJS reset send failed', sent.status, String(sent.text || '').slice(0, 300));
    if (row && row.id) {
      await sb(`/rest/v1/password_reset_tokens?id=eq.${encodeURIComponent(row.id)}`, {
        method: 'PATCH',
        body: { revoked_at: new Date().toISOString() },
      });
    }
  }
  return json({ ok: true });
}

async function validatePasswordReset(body) {
  const token = String(body?.token || '').trim();
  if (!TOKEN_RE.test(token)) return fail('This reset link is not valid or has expired. Request a new one.', 400);
  const row = await activeResetRow(token, new Date().toISOString());
  if (!row) return fail('This reset link is not valid or has expired. Request a new one.', 400);
  return json({ ok: true, email: row.email });
}

async function confirmPasswordReset(body) {
  const password = typeof body?.password === 'string' ? body.password : '';
  const problem = passwordProblem(password);
  if (problem) return fail(problem, 400);
  const token = String(body?.token || '').trim();
  if (!TOKEN_RE.test(token)) return fail('This reset link is not valid or has expired. Request a new one.', 400);

  const nowIso = new Date().toISOString();
  const tokenHash = await sha256Hex(token);
  const claim = await sb(`/rest/v1/password_reset_tokens?token_hash=eq.${tokenHash}&used_at=is.null&revoked_at=is.null&expires_at=gt.${encodeURIComponent(nowIso)}`, {
    method: 'PATCH',
    prefer: 'return=representation',
    body: { used_at: nowIso },
  });
  const row = claim.ok && Array.isArray(claim.data) ? claim.data[0] : null;
  if (!row) {
    if (!claim.ok) console.error('reset claim failed', claim.status, JSON.stringify(claim.data));
    return fail('This reset link is not valid or has expired. Request a new one.', 400);
  }

  let updated;
  try {
    updated = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(row.user_id)}`, {
      method: 'PUT',
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ password }),
    });
  } catch (err) {
    console.error('password update network error', err?.message || err);
    await sb(`/rest/v1/password_reset_tokens?id=eq.${encodeURIComponent(row.id)}`, { method: 'PATCH', body: { used_at: null } });
    return fail('Could not change the password. Try again.', 500);
  }
  if (!updated.ok) {
    const detail = await updated.text().catch(() => '');
    console.error('password update failed', updated.status, detail.slice(0, 300));
    await sb(`/rest/v1/password_reset_tokens?id=eq.${encodeURIComponent(row.id)}`, { method: 'PATCH', body: { used_at: null } });
    return fail('Could not change the password. Try again.', 500);
  }

  // End other sessions and use up any other reset links for this account.
  try {
    const revoked = await sb('/rest/v1/rpc/tempo_revoke_user_sessions', {
      method: 'POST',
      body: { p_user_id: row.user_id },
    });
    if (!revoked.ok) console.error('session revoke failed', revoked.status, JSON.stringify(revoked.data));
  } catch (err) {
    console.error('session revoke failed', err?.message || err);
  }
  await sb(`/rest/v1/password_reset_tokens?user_id=eq.${encodeURIComponent(row.user_id)}&used_at=is.null`, {
    method: 'PATCH',
    body: { revoked_at: new Date().toISOString() },
  });
  // A password reset is suspicious activity: trusted devices must pass 2FA again.
  await revokeAllTrustedDevices(row.user_id, 'password_reset');
  return json({ ok: true });
}

/* ------------------------------------------------------- trusted devices */

const DEVICE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function cleanDeviceId(value) {
  const id = String(value || '').trim();
  return /^[A-Za-z0-9_-]{8,80}$/.test(id) ? id : '';
}

function cleanDeviceLabel(value) {
  const label = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return label || 'Unknown device';
}

async function trustedDeviceHash(token) {
  return sha256Hex(`tempo-trusted-device-v1:${token}`);
}

async function findTrustedDevice(userId, deviceId, deviceToken) {
  const id = cleanDeviceId(deviceId);
  const token = String(deviceToken || '');
  if (!id || !DEVICE_TOKEN_RE.test(token)) return null;
  const hash = await trustedDeviceHash(token);
  const res = await sb(`/rest/v1/trusted_devices?select=id,device_id,label,token_hash,created_at&user_id=eq.${encodeURIComponent(userId)}&device_id=eq.${encodeURIComponent(id)}&revoked_at=is.null&limit=1`);
  if (!res.ok) {
    console.error('trusted device lookup failed', res.status, JSON.stringify(res.data));
    return null;
  }
  const row = Array.isArray(res.data) ? res.data[0] : null;
  if (!row || !safeEqualText(row.token_hash || '', hash)) return null;
  return row;
}

async function touchTrustedDevice(req, row) {
  const nowIso = new Date().toISOString();
  const ipHash = await clientIpHash(req).catch(() => '');
  const ip = clientIp(req);
  await sb(`/rest/v1/trusted_devices?id=eq.${encodeURIComponent(row.id)}`, {
    method: 'PATCH',
    body: {
      last_used_at: nowIso,
      ...(ipHash ? { last_ip_hash: ipHash } : {}),
      ...(ip ? { last_ip_address: ip } : {}),
    },
  });
}

async function trustDevice(req, userId, body) {
  const deviceId = cleanDeviceId(body?.device_id);
  if (!deviceId) return null;
  const token = newResetToken();
  const hash = await trustedDeviceHash(token);
  const label = cleanDeviceLabel(body?.device_label);
  const userAgent = cleanDeviceLabel(req.headers.get('user-agent') || '').slice(0, 220);
  const nowIso = new Date().toISOString();
  const ipHash = await clientIpHash(req).catch(() => '');
  const ip = clientIp(req);
  const existing = await sb(`/rest/v1/trusted_devices?select=id&user_id=eq.${encodeURIComponent(userId)}&device_id=eq.${encodeURIComponent(deviceId)}&limit=1`);
  const row = existing.ok && Array.isArray(existing.data) ? existing.data[0] : null;
  const fields = {
    token_hash: hash,
    label,
    user_agent: userAgent,
    ip_hash: ipHash || null,
    ip_address: ip || null,
    last_ip_hash: ipHash || null,
    last_ip_address: ip || null,
    created_at: nowIso,
    last_used_at: nowIso,
    revoked_at: null,
    revoked_reason: null,
  };
  const saved = row
    ? await sb(`/rest/v1/trusted_devices?id=eq.${encodeURIComponent(row.id)}`, { method: 'PATCH', prefer: 'return=representation', body: fields })
    : await sb('/rest/v1/trusted_devices', { method: 'POST', prefer: 'return=representation', body: { user_id: userId, device_id: deviceId, ...fields } });
  if (!saved.ok) {
    console.error('trusted device save failed', saved.status, JSON.stringify(saved.data));
    return null;
  }
  return { device_id: deviceId, device_token: token, device_label: label, created_at: nowIso };
}

async function revokeAllTrustedDevices(userId, reason) {
  if (!userId) return;
  try {
    const res = await sb(`/rest/v1/trusted_devices?user_id=eq.${encodeURIComponent(userId)}&revoked_at=is.null`, {
      method: 'PATCH',
      body: { revoked_at: new Date().toISOString(), revoked_reason: reason },
    });
    if (!res.ok) console.error('trusted device revoke failed', res.status, JSON.stringify(res.data));
  } catch (err) {
    console.error('trusted device revoke failed', err?.message || err);
  }
}

async function listTrustedDevices(userId) {
  const res = await sb(`/rest/v1/trusted_devices?select=id,device_id,label,user_agent,ip_address,last_ip_address,created_at,last_used_at&user_id=eq.${encodeURIComponent(userId)}&revoked_at=is.null&order=last_used_at.desc&limit=50`);
  if (!res.ok) {
    console.error('trusted device list failed', res.status, JSON.stringify(res.data));
    throw new Error('Could not load your devices. Try again.');
  }
  return Array.isArray(res.data) ? res.data : [];
}

/* --------------------------------------------------- two-factor login codes */

function newLoginCode() {
  const max = 10 ** 6;
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  let value = limit;
  while (value >= limit) {
    crypto.getRandomValues(buf);
    value = buf[0];
  }
  return String(value % max).padStart(6, '0');
}

function userName(user) {
  const md = (user && user.user_metadata) || {};
  const email = String((user && user.email) || '').trim();
  let name = md.display_name || md.full_name || md.name || (email ? email.split('@')[0] : '');
  name = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  return name || 'Tempo user';
}

async function otpCodeHash(userId, code) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(`tempo-login-code-v1:${SERVICE_KEY}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${userId}:${code}`));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function safeEqualText(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function otpEmailParams({ email, name, code }) {
  const to = String(email || '').trim().toLowerCase();
  const minutes = OTP_TTL_MIN;
  const message = `Your Tempo Planner login code is ${code}. It works for ${minutes} minutes. If you did not try to log in, change your password.`;
  return {
    to_email: to,
    email: to,
    user_email: to,
    reply_to: to,
    to_name: name || 'Tempo Planner user',
    name: 'Tempo Planner',
    from_name: 'Tempo Planner',
    app_name: 'Tempo Planner',
    subject: 'Your Tempo Planner login code',
    title: 'Your Tempo Planner login code',
    passcode: code,
    otp: code,
    otp_code: code,
    otpCode: code,
    code,
    verification_code: code,
    token: code,
    time: new Date().toLocaleString(),
    expires: `${minutes} minutes`,
    message,
  };
}

async function activeLoginChallenge(userId) {
  const res = await sb(`/rest/v1/login_challenges?select=id,email,code_hash,expires_at,resend_available_at,attempts&user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc&limit=1`);
  if (!res.ok) {
    console.error('login challenge lookup failed', res.status, JSON.stringify(res.data));
    return null;
  }
  return Array.isArray(res.data) ? res.data[0] || null : null;
}

async function sendLoginCodeEmail(user, code) {
  const email = String((user && user.email) || '').trim().toLowerCase();
  const sent = await sendEmailJs(EMAILJS_OTP_TEMPLATE_ID, otpEmailParams({ email, name: userName(user), code }));
  if (!sent.ok) {
    console.error('EmailJS login code send failed', sent.status, String(sent.text || '').slice(0, 200));
  }
  return sent.ok;
}

async function requestLoginCode(req) {
  const user = await requireUser(req);
  if (!user) return fail('Log in again to get a new code.', 401);
  if (!(await getTwoFactor(user.id))) return fail('Two-factor login is not on for this account.', 400);
  const email = String(user.email || '').trim().toLowerCase();
  if (!email || !EMAIL_RE.test(email)) return fail('This account has no email address. Update it and try again.', 400);

  const now = Date.now();
  const existing = await activeLoginChallenge(user.id);
  if (existing && existing.id) {
    const waitUntil = Date.parse(existing.resend_available_at || '');
    if (Number.isFinite(waitUntil) && waitUntil > now) {
      const wait = Math.max(1, Math.ceil((waitUntil - now) / 1000));
      return fail(`Wait ${wait} seconds before asking for a new code.`, 429);
    }
  }

  deleteRows(`/rest/v1/login_challenges?expires_at=lt.${encodeURIComponent(new Date(now - 60 * 60 * 1000).toISOString())}`);
  await sb(`/rest/v1/login_challenges?user_id=eq.${encodeURIComponent(user.id)}`, { method: 'DELETE' });

  const code = newLoginCode();
  const codeHash = await otpCodeHash(user.id, code);
  const expiresIso = new Date(now + OTP_TTL_MS).toISOString();
  const resendIso = new Date(now + OTP_RESEND_MS).toISOString();
  const inserted = await sb('/rest/v1/login_challenges', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      user_id: user.id,
      email,
      code_hash: codeHash,
      expires_at: expiresIso,
      resend_available_at: resendIso,
      attempts: 0,
      access_token: '',
      refresh_token: '',
      user_data: {},
    },
  });
  if (!inserted.ok) {
    console.error('login challenge insert failed', inserted.status, JSON.stringify(inserted.data));
    return fail('Could not start two-factor login. Try again.', 500);
  }

  if (!(await sendLoginCodeEmail(user, code))) {
    const row = Array.isArray(inserted.data) ? inserted.data[0] : inserted.data;
    if (row && row.id) {
      await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
    }
    return fail('Could not send the code email. Try again in a moment.', 502);
  }
  return json({ ok: true, expires_at: expiresIso, resend_available_at: resendIso });
}

async function verifyLoginCode(req, body) {
  const user = await requireUser(req);
  if (!user) return fail('Log in again to get a new code.', 401);
  const code = String(body?.code ?? '').trim();
  if (!/^\d{6}$/.test(code)) return fail('Enter the 6-digit code from your email.', 400);

  const row = await activeLoginChallenge(user.id);
  if (!row) return fail('Code has expired. Log in again.', 400);
  const now = Date.now();
  const expiresAt = Date.parse(row.expires_at || '');
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
    return fail('Code has expired. Log in again.', 400);
  }
  const attempts = Number(row.attempts) || 0;
  if (attempts >= OTP_MAX_ATTEMPTS) {
    await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
    await revokeAllTrustedDevices(user.id, 'failed_2fa_attempts');
    return fail('Too many tries. Log in again.', 400);
  }

  // Count this try first, in one atomic step, so parallel guesses cannot skip the limit.
  const counted = await sb('/rest/v1/rpc/tempo_consume_login_attempt', {
    method: 'POST',
    body: { p_id: row.id, p_max: OTP_MAX_ATTEMPTS },
  });
  if (!counted.ok) {
    console.error('login attempt count failed', counted.status, JSON.stringify(counted.data));
    return fail('Could not check the code. Try again.', 500);
  }
  if (counted.data === null || counted.data === undefined) {
    await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
    await revokeAllTrustedDevices(user.id, 'failed_2fa_attempts');
    return fail('Too many tries. Log in again.', 400);
  }
  const used = Number(Array.isArray(counted.data) ? counted.data[0] : counted.data);

  const submittedHash = await otpCodeHash(user.id, code);
  if (!safeEqualText(submittedHash, row.code_hash || '')) {
    if (Number.isFinite(used) && used >= OTP_MAX_ATTEMPTS) {
      await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
      await revokeAllTrustedDevices(user.id, 'failed_2fa_attempts');
      return fail('Too many tries. Log in again.', 400);
    }
    return fail('Code is not correct or has expired.', 400);
  }

  const claimed = await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, {
    method: 'DELETE',
    prefer: 'return=representation',
  });
  if (!claimed.ok || !Array.isArray(claimed.data) || claimed.data.length === 0) {
    return fail('Code has expired. Log in again.', 400);
  }
  const trusted = await trustDevice(req, user.id, body);
  return json({ ok: true, ...(trusted ? { trusted_device: trusted } : {}) });
}

async function resendLoginCode(req) {
  const user = await requireUser(req);
  if (!user) return fail('Log in again to get a new code.', 401);
  if (!(await getTwoFactor(user.id))) return fail('Two-factor login is not on for this account.', 400);
  const row = await activeLoginChallenge(user.id);
  if (!row) return fail('Code has expired. Log in again.', 400);

  const now = Date.now();
  const resendAt = Date.parse(row.resend_available_at || '');
  if (Number.isFinite(resendAt) && resendAt > now) {
    const wait = Math.max(1, Math.ceil((resendAt - now) / 1000));
    return fail(`Wait ${wait} seconds before asking for a new code.`, 429);
  }

  const code = newLoginCode();
  const codeHash = await otpCodeHash(user.id, code);
  const expiresIso = new Date(now + OTP_TTL_MS).toISOString();
  const resendIso = new Date(now + OTP_RESEND_MS).toISOString();
  const updated = await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, {
    method: 'PATCH',
    prefer: 'return=representation',
    body: {
      code_hash: codeHash,
      expires_at: expiresIso,
      resend_available_at: resendIso,
      attempts: 0,
    },
  });
  if (!updated.ok) {
    console.error('login challenge resend update failed', updated.status, JSON.stringify(updated.data));
    return fail('Could not send a new code. Try again.', 500);
  }

  if (!(await sendLoginCodeEmail(user, code))) {
    await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, {
      method: 'PATCH',
      body: {
        code_hash: row.code_hash,
        expires_at: row.expires_at,
        resend_available_at: row.resend_available_at,
        attempts: row.attempts,
      },
    });
    return fail('Could not send the code email. Try again in a moment.', 502);
  }
  return json({ ok: true, expires_at: expiresIso, resend_available_at: resendIso });
}

async function cancelLoginCode(req) {
  const user = await requireUser(req);
  if (!user) return fail('Log in again to continue.', 401);
  await sb(`/rest/v1/login_challenges?user_id=eq.${encodeURIComponent(user.id)}`, { method: 'DELETE' });
  return json({ ok: true });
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
      const twoFactor = await getTwoFactor(user.id);
      let trusted = false;
      if (twoFactor) {
        const row = await findTrustedDevice(user.id, body?.device_id, body?.device_token);
        if (row) {
          trusted = true;
          await touchTrustedDevice(req, row);
        }
      }
      return json({ ok: true, two_factor_enabled: twoFactor, trusted_device: trusted });
    }
    if (action === 'two-factor-set') {
      const user = await requireUser(req);
      if (!user) return fail('Log in again to continue.', 401);
      if (typeof body.enabled !== 'boolean') return fail('Could not update the two-factor setting.', 400);
      const before = await getTwoFactor(user.id);
      const twoFactor = await setTwoFactor(user.id, body.enabled);
      if (before !== twoFactor) await revokeAllTrustedDevices(user.id, 'two_factor_changed');
      return json({ ok: true, two_factor_enabled: twoFactor });
    }
    if (action === 'devices-list') {
      const user = await requireUser(req);
      if (!user) return fail('Log in again to continue.', 401);
      const twoFactor = await getTwoFactor(user.id);
      if (!twoFactor) return json({ ok: true, two_factor_enabled: false, devices: [] });
      let devices = [];
      try {
        devices = await listTrustedDevices(user.id);
      } catch {
        devices = [];
      }
      return json({ ok: true, two_factor_enabled: true, devices });
    }
    if (action === 'device-remove') {
      const user = await requireUser(req);
      if (!user) return fail('Log in again to continue.', 401);
      const id = String(body?.id || '').trim();
      if (!/^[0-9a-f-]{36}$/i.test(id)) return fail('Device not found.', 404);
      const res = await sb(`/rest/v1/trusted_devices?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(user.id)}&revoked_at=is.null`, {
        method: 'PATCH',
        prefer: 'return=representation',
        body: { revoked_at: new Date().toISOString(), revoked_reason: 'user_removed' },
      });
      if (!res.ok) {
        console.error('device remove failed', res.status, JSON.stringify(res.data));
        return fail('Could not remove the device. Try again.', 500);
      }
      if (!Array.isArray(res.data) || res.data.length === 0) return fail('Device not found.', 404);
      return json({ ok: true });
    }
    if (action === 'login-code-request') {
      return await requestLoginCode(req);
    }
    if (action === 'login-code-verify') {
      return await verifyLoginCode(req, body);
    }
    if (action === 'login-code-resend') {
      return await resendLoginCode(req);
    }
    if (action === 'login-code-cancel') {
      return await cancelLoginCode(req);
    }
    if (action === 'password-reset-request') {
      return await requestPasswordReset(req, body);
    }
    if (action === 'password-reset-validate') {
      return await validatePasswordReset(body);
    }
    if (action === 'password-reset-confirm') {
      return await confirmPasswordReset(body);
    }
    if (action === 'delete-account') {
      const user = await requireUser(req);
      if (!user) return fail('Log in again to delete your account.', 401);
      const id = encodeURIComponent(user.id);
      await deleteRows(`/rest/v1/login_challenges?user_id=eq.${id}`);
      await deleteRows(`/rest/v1/password_reset_codes?user_id=eq.${id}`);
      await deleteRows(`/rest/v1/password_reset_tokens?user_id=eq.${id}`);
      await deleteRows(`/rest/v1/trusted_devices?user_id=eq.${id}`);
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
