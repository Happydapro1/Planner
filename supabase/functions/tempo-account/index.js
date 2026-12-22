// Tempo account service: Mailtrap email delivery, 2FA login codes, password reset and account deletion.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') || 'https://pmnhsancjmkmtdotdejt.supabase.co').replace(/\/$/, '');
const SERVICE_KEY = Deno.env.get('TEMPO_SERVICE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '';
const PUBLIC_KEY = Deno.env.get('SUPABASE_ANON_KEY') || 'sb_publishable_5_KzQu__kXI8TmzsVoxXpw_5cXpUKaZ';
const MAILTRAP_TOKEN = Deno.env.get('MAILTRAP_API_TOKEN') || '';
const MAILTRAP_FROM_EMAIL = Deno.env.get('MAILTRAP_FROM_EMAIL') || 'hello@demomailtrap.co';
const MAILTRAP_FROM_NAME = Deno.env.get('MAILTRAP_FROM_NAME') || 'Tempo';
const APP_URL = Deno.env.get('TEMPO_APP_URL') || 'https://planner-omega-five.vercel.app/';
const MAILTRAP_SANDBOX_INBOX_ID = Deno.env.get('MAILTRAP_SANDBOX_INBOX_ID') || '';
const MAILTRAP_SEND_URL = MAILTRAP_SANDBOX_INBOX_ID
  ? `https://sandbox.api.mailtrap.io/api/send/${MAILTRAP_SANDBOX_INBOX_ID}`
  : 'https://send.api.mailtrap.io/api/send';
const PEPPER = SERVICE_KEY;
const CODE_TTL_MIN = 15;
const CODE_TTL_MS = CODE_TTL_MIN * 60 * 1000;
const LOGIN_CODE_TTL_MIN = 10;
const LOGIN_CODE_TTL_MS = LOGIN_CODE_TTL_MIN * 60 * 1000;
const LINK_TTL_MIN = 30;
const LINK_TTL_MS = LINK_TTL_MIN * 60 * 1000;
const MAX_ATTEMPTS = 5;
const COOLDOWN_MS = 60 * 1000;
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}
function fail(error, status = 400) {
  return json({ error }, status);
}
function cleanEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}
function passwordProblem(password) {
  const p = String(password ?? '');
  if (p.length < 8) return 'Password must have at least 8 characters.';
  if (p.length > 128) return 'Password must be 128 characters or fewer.';
  if (/[\u0000-\u001f\u007f]/.test(p)) return 'Password cannot contain control characters.';
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) return 'Password must include a letter and a number.';
  return '';
}
function randomCode() {
  return String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
}
function escHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
async function sha256(value) {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
function b64url(bytes) {
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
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

/* ------------------------------ Mailtrap email ------------------------------ */

function emailShell(title, contentHtml) {
  return `<div style="margin:0;padding:24px;background:#f4f6fb;font-family:Arial,Helvetica,sans-serif;"><div style="max-width:520px;margin:0 auto;padding:24px;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;"><h1 style="margin:0 0 14px;font-size:20px;line-height:1.3;color:#111827;">${escHtml(title)}</h1>${contentHtml}<p style="margin:20px 0 0;font-size:12px;color:#6b7280;">Tempo · Timetable Planner</p></div></div>`;
}
function codeBlock(code) {
  return `<p style="margin:18px 0;text-align:center;font-size:32px;font-weight:700;letter-spacing:8px;color:#4f46e5;">${escHtml(code)}</p>`;
}
function paragraph(html) {
  return `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#374151;">${html}</p>`;
}
function muted(html) {
  return `<p style="margin:0;font-size:13px;line-height:1.6;color:#6b7280;">${html}</p>`;
}
function resetLink(email, token) {
  const url = new URL(APP_URL);
  url.searchParams.set('reset_token', token);
  url.searchParams.set('reset_email', email);
  return url.toString();
}
async function sendMail({ to, subject, text, html, category = 'Tempo account' }) {
  if (!MAILTRAP_TOKEN) throw new Error('MAILTRAP_API_TOKEN is not set');
  let res = null;
  let data = {};
  for (let attempt = 0; attempt < 3; attempt += 1) {
    res = await fetch(MAILTRAP_SEND_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${MAILTRAP_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: { email: MAILTRAP_FROM_EMAIL, name: MAILTRAP_FROM_NAME },
        to: [{ email: to }],
        subject,
        text,
        html,
        category,
        custom_variables: { app: 'tempo' },
      }),
    });
    data = await res.json().catch(() => ({}));
    if (res.ok) break;
    if (res.status === 429 && attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 1200 * (attempt + 1)));
      continue;
    }
    break;
  }
  if (!res.ok) {
    const reason = Array.isArray(data.errors)
      ? data.errors.join('; ')
      : (data.message || `Mailtrap send failed (${res.status})`);
    const err = new Error(reason);
    err.status = res.status;
    err.mail = true;
    throw err;
  }
  console.log('mailtrap sent', category, data.message_ids?.[0] || '');
  return data;
}
function emailFailure(err) {
  console.error('email send failed', err?.status || '', err?.message || err);
  if (err && err.status === 403 && /demo domains/i.test(String(err.message))) {
    return fail('Email delivery is not set up yet. Mailtrap needs a verified sending domain.', 502);
  }
  return fail('Could not send the email. Try again in a moment.', 502);
}
async function sendResetLinkEmail(email, link) {
  const text = `We received a request to reset your Tempo password.\n\nOpen this link to choose a new password:\n${link}\n\nThe link works for ${LINK_TTL_MIN} minutes and can be used once. If you did not ask for this, ignore this email.`;
  const html = emailShell('Reset your Tempo password', `${paragraph('We received a request to reset your Tempo password.')}<p style="margin:0 0 18px;"><a href="${escHtml(link)}" style="display:inline-block;padding:11px 18px;background:#4f46e5;color:#ffffff;text-decoration:none;border-radius:8px;font-size:14px;font-weight:600;">Choose a new password</a></p>${muted(`The link works for ${LINK_TTL_MIN} minutes and can be used once. If you did not ask for this, ignore this email.`)}`);
  return sendMail({ to: email, subject: 'Reset your Tempo password', text, html, category: 'Password reset' });
}
async function sendResetCodeEmail(email, code) {
  const text = `Your Tempo password reset code is ${code}.\n\nIt works for ${CODE_TTL_MIN} minutes. If you did not ask for a password reset, ignore this email.`;
  const html = emailShell('Your Tempo password reset code', `${paragraph('Use this 6-digit code to reset your Tempo password.')}${codeBlock(code)}${muted(`The code works for ${CODE_TTL_MIN} minutes. If you did not ask for a password reset, ignore this email.`)}`);
  return sendMail({ to: email, subject: 'Your Tempo password reset code', text, html, category: 'Password reset' });
}
async function sendLoginCodeEmail(email, code) {
  const text = `Your Tempo login code is ${code}.\n\nIt works for ${LOGIN_CODE_TTL_MIN} minutes. If you did not try to log in, change your password.`;
  const html = emailShell('Your Tempo login code', `${paragraph('Use this 6-digit code to finish logging in to Tempo.')}${codeBlock(code)}${muted(`The code works for ${LOGIN_CODE_TTL_MIN} minutes. If you did not try to log in, change your password.`)}`);
  return sendMail({ to: email, subject: 'Your Tempo login code', text, html, category: 'Login code' });
}
async function sendPasswordChangedEmail(email) {
  const when = new Date().toUTCString();
  const link = new URL(APP_URL).toString();
  const text = `Your Tempo password was changed on ${when}.\n\nIf you did not do this, reset your password now:\n${link}\n\nIf you did this, you can ignore this email.`;
  const html = emailShell('Your Tempo password was changed', `${paragraph(`Your Tempo password was changed on <strong>${escHtml(when)}</strong>.`)}${paragraph(`If you did not do this, <a href="${escHtml(link)}" style="color:#4f46e5;">reset your password now</a>.`)}${muted('If you did this, you can ignore this email.')}`);
  return sendMail({ to: email, subject: 'Your Tempo password was changed', text, html, category: 'Security alert' });
}

/* ---------------------------------- users ---------------------------------- */

async function findUser(email) {
  const prof = await sb(`/rest/v1/profiles?select=id&email=ilike.${encodeURIComponent(email)}&limit=1`);
  if (prof.ok && Array.isArray(prof.data) && prof.data[0] && prof.data[0].id) return { id: String(prof.data[0].id), email };
  const list = await sb('/auth/v1/admin/users?page=1&per_page=1000');
  const users = list.ok && list.data && Array.isArray(list.data.users) ? list.data.users : [];
  const hit = users.find((u) => String(u.email || '').trim().toLowerCase() === email);
  return hit ? { id: String(hit.id), email: String(hit.email || email).trim().toLowerCase() } : null;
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
  if (!res.ok) return false;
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

/* ------------------------------ password reset ------------------------------ */

async function handleResetRequest(body) {
  const email = cleanEmail(body.email);
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return fail('Enter a valid email address.', 400);
  const recent = await sb(`/rest/v1/password_reset_codes?select=created_at&email=eq.${encodeURIComponent(email)}&order=created_at.desc&limit=1`);
  if (!recent.ok) {
    console.error('reset recent failed', recent.status, JSON.stringify(recent.data));
    return fail('Could not start the reset. Try again.', 500);
  }
  const last = Array.isArray(recent.data) ? recent.data[0] : null;
  const user = await findUser(email);
  if (!user) return json({ ok: true, mode: 'link' });
  const twoFactor = await getTwoFactor(user.id);
  const mode = twoFactor ? 'code' : 'link';
  if (last && Date.now() - new Date(last.created_at).getTime() < COOLDOWN_MS) return json({ ok: true, mode });
  await sb(`/rest/v1/password_reset_codes?user_id=eq.${encodeURIComponent(user.id)}`, { method: 'DELETE' });

  if (mode === 'code') {
    const code = randomCode();
    const codeHash = await sha256(`${PEPPER}:code:${email}:${code}`);
    const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
    const inserted = await sb('/rest/v1/password_reset_codes', {
      method: 'POST',
      prefer: 'return=representation',
      body: { user_id: user.id, email, code_hash: codeHash, expires_at: expiresAt },
    });
    if (!inserted.ok) {
      console.error('reset insert failed', inserted.status, JSON.stringify(inserted.data));
      return fail('Could not start the reset. Try again.', 500);
    }
    const row = Array.isArray(inserted.data) ? inserted.data[0] : null;
    try {
      await sendResetCodeEmail(email, code);
    } catch (err) {
      if (row?.id) await sb(`/rest/v1/password_reset_codes?id=eq.${row.id}`, { method: 'DELETE' });
      return emailFailure(err);
    }
    return json({ ok: true, mode: 'code' });
  }

  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256(`${PEPPER}:reset:${token}`);
  const expiresAt = new Date(Date.now() + LINK_TTL_MS).toISOString();
  const inserted = await sb('/rest/v1/password_reset_codes', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      user_id: user.id,
      email,
      code_hash: null,
      expires_at: expiresAt,
      verified_at: new Date().toISOString(),
      reset_token_hash: tokenHash,
      reset_expires_at: expiresAt,
    },
  });
  if (!inserted.ok) {
    console.error('reset link insert failed', inserted.status, JSON.stringify(inserted.data));
    return fail('Could not start the reset. Try again.', 500);
  }
  const row = Array.isArray(inserted.data) ? inserted.data[0] : null;
  try {
    await sendResetLinkEmail(email, resetLink(email, token));
  } catch (err) {
    if (row?.id) await sb(`/rest/v1/password_reset_codes?id=eq.${row.id}`, { method: 'DELETE' });
    return emailFailure(err);
  }
  return json({ ok: true, mode: 'link' });
}
async function findResetSession(email, token) {
  const tokenHash = await sha256(`${PEPPER}:reset:${token}`);
  const nowIso = encodeURIComponent(new Date().toISOString());
  const res = await sb(`/rest/v1/password_reset_codes?select=*&email=eq.${encodeURIComponent(email)}&reset_token_hash=eq.${encodeURIComponent(tokenHash)}&verified_at=not.is.null&reset_expires_at=gt.${nowIso}&order=created_at.desc&limit=1`);
  return res.ok && Array.isArray(res.data) ? (res.data[0] || null) : null;
}
async function handleResetCheck(body) {
  const email = cleanEmail(body.email);
  const token = String(body.reset_token ?? '');
  if (!EMAIL_RE.test(email) || !token) return fail('This reset link is not valid or has expired. Request a new one.', 400);
  try {
    const row = await findResetSession(email, token);
    if (!row) return fail('This reset link is not valid or has expired. Request a new one.', 400);
    return json({ ok: true });
  } catch (err) {
    console.error('reset check failed', err?.message || err);
    return fail('Could not check the reset link. Try again.', 500);
  }
}
async function handleResetVerify(body) {
  const email = cleanEmail(body.email);
  const code = String(body.code ?? '').trim();
  if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(code)) return fail('Code is not correct or has expired.', 400);
  const rows = await sb(`/rest/v1/password_reset_codes?select=*&email=eq.${encodeURIComponent(email)}&verified_at=is.null&code_hash=not.is.null&order=created_at.desc&limit=1`);
  const row = Array.isArray(rows.data) ? rows.data[0] : null;
  if (!row) return fail('Code is not correct or has expired.', 400);
  if (new Date(row.expires_at).getTime() < Date.now()) return fail('Code has expired. Request a new code.', 400);
  if (Number(row.attempts) >= MAX_ATTEMPTS) return fail('Too many tries. Request a new code.', 429);
  const hash = await sha256(`${PEPPER}:code:${email}:${code}`);
  if (hash !== row.code_hash) {
    await sb(`/rest/v1/password_reset_codes?id=eq.${row.id}`, { method: 'PATCH', body: { attempts: Number(row.attempts) + 1 } });
    return fail('Code is not correct or has expired.', 400);
  }
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256(`${PEPPER}:reset:${token}`);
  const updated = await sb(`/rest/v1/password_reset_codes?id=eq.${row.id}`, {
    method: 'PATCH',
    body: {
      verified_at: new Date().toISOString(),
      reset_token_hash: tokenHash,
      reset_expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
      attempts: 0,
    },
  });
  if (!updated.ok) return fail('Could not verify the code. Try again.', 500);
  return json({ ok: true, reset_token: token });
}
async function handleResetConfirm(body) {
  const email = cleanEmail(body.email);
  const token = String(body.reset_token ?? '');
  const password = String(body.password ?? '');
  if (!EMAIL_RE.test(email)) return fail('Enter a valid email address.', 400);
  const problem = passwordProblem(password);
  if (problem) return fail(problem, 400);
  if (!token) return fail('Reset session expired. Start again.', 400);
  let row;
  try {
    row = await findResetSession(email, token);
  } catch (err) {
    console.error('reset confirm lookup failed', err?.message || err);
    return fail('Could not change the password. Try again.', 500);
  }
  if (!row) return fail('Reset session expired. Start again.', 400);
  const updated = await sb(`/auth/v1/admin/users/${row.user_id}`, { method: 'PUT', body: { password } });
  if (!updated.ok) {
    const msg = updated.data?.msg || updated.data?.message || 'Could not change the password. Try again.';
    return fail(msg, 400);
  }
  await sb(`/rest/v1/password_reset_codes?user_id=eq.${encodeURIComponent(row.user_id)}`, { method: 'DELETE' });
  let notified = false;
  try {
    await sendPasswordChangedEmail(String(row.email || email));
    notified = true;
  } catch (err) {
    console.error('password changed notice failed', err?.status || '', err?.message || err);
  }
  return json({ ok: true, notified });
}

/* ----------------------------- login with 2FA ----------------------------- */

function loginErrorMessage(raw, status) {
  const text = String(raw || '');
  const m = text.toLowerCase();
  if (m.includes('invalid login credentials')) return 'Email or password is not correct.';
  if (m.includes('email not confirmed')) return 'Check your email and confirm your account before you log in.';
  if (m.includes('too many') || m.includes('rate limit') || status === 429) return 'Too many tries. Wait a moment and try again.';
  return text || 'Could not log in. Try again.';
}
async function createLoginChallenge(user, tokenData, email) {
  const userId = String(user.id);
  const challengeEmail = cleanEmail(email || user.email);
  if (!EMAIL_RE.test(challengeEmail)) throw new Error('This account has no usable email address.');
  await sb(`/rest/v1/login_challenges?user_id=eq.${encodeURIComponent(userId)}`, { method: 'DELETE' });
  const code = randomCode();
  const codeHash = await sha256(`${PEPPER}:login:${challengeEmail}:${code}`);
  const now = Date.now();
  const expiresAt = new Date(now + LOGIN_CODE_TTL_MS).toISOString();
  const resendAt = new Date(now + COOLDOWN_MS).toISOString();
  const sessionExpiresAt = Number(tokenData.expires_at) || (Math.floor(now / 1000) + (Number(tokenData.expires_in) || 3600));
  const inserted = await sb('/rest/v1/login_challenges', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      user_id: userId,
      email: challengeEmail,
      code_hash: codeHash,
      expires_at: expiresAt,
      resend_available_at: resendAt,
      access_token: String(tokenData.access_token),
      refresh_token: String(tokenData.refresh_token || ''),
      session_expires_at: sessionExpiresAt,
      user_data: tokenData.user || user,
    },
  });
  if (!inserted.ok) {
    console.error('login challenge insert failed', inserted.status, JSON.stringify(inserted.data));
    throw new Error('Could not start two-factor login. Try again.');
  }
  const row = Array.isArray(inserted.data) ? inserted.data[0] : null;
  if (!row?.id) throw new Error('Could not start two-factor login. Try again.');
  try {
    await sendLoginCodeEmail(challengeEmail, code);
  } catch (err) {
    await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
    throw err;
  }
  return { challengeId: row.id, email: challengeEmail };
}
async function handleLoginStart(body) {
  const email = cleanEmail(body.email);
  const password = String(body.password ?? '');
  if (!email || email.length > 254 || !EMAIL_RE.test(email) || !password) return fail('Enter your email and password.', 400);
  let tokenRes;
  try {
    tokenRes = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: PUBLIC_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    return fail('Could not reach the server. Check your connection and try again.', 503);
  }
  const data = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok) return fail(loginErrorMessage(data.error_description || data.msg || data.message || data.error, tokenRes.status), tokenRes.status === 429 ? 429 : 400);
  if (!data?.access_token || !data?.user?.id) return fail('Could not log in. Try again.', 500);
  const twoFactor = await getTwoFactor(data.user.id);
  if (!twoFactor) return json({ ok: true, requires_2fa: false, session: data });
  try {
    const created = await createLoginChallenge(data.user, data, data.user.email || email);
    return json({ ok: true, requires_2fa: true, challenge_id: created.challengeId, email: created.email });
  } catch (err) {
    if (err.mail) return emailFailure(err);
    console.error('login start 2fa failed', err?.message || err);
    return fail('Could not start two-factor login. Try again.', 500);
  }
}
async function handleGoogleStart(req, body) {
  const authHeader = req.headers.get('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  const user = await requireUser(req);
  if (!user || !token) return fail('Your session ended. Log in again.', 401);
  const twoFactor = await getTwoFactor(user.id);
  if (!twoFactor) return json({ ok: true, requires_2fa: false });
  const tokenData = {
    access_token: token,
    refresh_token: String(body.refresh_token || ''),
    expires_at: Number(body.expires_at) || (Math.floor(Date.now() / 1000) + 3600),
    user,
  };
  try {
    const created = await createLoginChallenge(user, tokenData, user.email);
    return json({ ok: true, requires_2fa: true, challenge_id: created.challengeId, email: created.email });
  } catch (err) {
    if (err.mail) return emailFailure(err);
    console.error('google start 2fa failed', err?.message || err);
    return fail('Could not start two-factor login. Try again.', 500);
  }
}
async function getLoginChallenge(id) {
  if (!UUID_RE.test(String(id || ''))) return null;
  const res = await sb(`/rest/v1/login_challenges?select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
  return res.ok && Array.isArray(res.data) ? (res.data[0] || null) : null;
}
async function handleLoginVerify(body) {
  const id = String(body.challenge_id ?? '');
  const code = String(body.code ?? '').trim();
  if (!UUID_RE.test(id) || !/^\d{6}$/.test(code)) return fail('Code is not correct or has expired.', 400);
  const row = await getLoginChallenge(id);
  if (!row) return fail('Code is not correct or has expired.', 400);
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
    return fail('Code has expired. Log in again.', 400);
  }
  if (Number(row.attempts) >= MAX_ATTEMPTS) {
    await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
    return fail('Too many tries. Log in again.', 429);
  }
  const hash = await sha256(`${PEPPER}:login:${row.email}:${code}`);
  if (hash !== row.code_hash) {
    await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, { method: 'PATCH', body: { attempts: Number(row.attempts) + 1 } });
    return fail('Code is not correct or has expired.', 400);
  }
  await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
  return json({
    ok: true,
    session: {
      access_token: row.access_token,
      refresh_token: row.refresh_token,
      expires_at: Number(row.session_expires_at) || (Math.floor(Date.now() / 1000) + 3600),
      user: row.user_data,
    },
  });
}
async function handleLoginResend(body) {
  const id = String(body.challenge_id ?? '');
  if (!UUID_RE.test(id)) return fail('Code has expired. Log in again.', 400);
  const row = await getLoginChallenge(id);
  if (!row) return fail('Code has expired. Log in again.', 400);
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
    return fail('Code has expired. Log in again.', 400);
  }
  if (Date.now() < new Date(row.resend_available_at).getTime()) return fail('Wait a minute before asking for a new code.', 429);
  const code = randomCode();
  const codeHash = await sha256(`${PEPPER}:login:${row.email}:${code}`);
  const expiresAt = new Date(Date.now() + LOGIN_CODE_TTL_MS).toISOString();
  const resendAt = new Date(Date.now() + COOLDOWN_MS).toISOString();
  const updated = await sb(`/rest/v1/login_challenges?id=eq.${encodeURIComponent(row.id)}`, {
    method: 'PATCH',
    body: { code_hash: codeHash, expires_at: expiresAt, resend_available_at: resendAt, attempts: 0 },
  });
  if (!updated.ok) return fail('Could not send a new code. Try again.', 500);
  try {
    await sendLoginCodeEmail(row.email, code);
  } catch (err) {
    return emailFailure(err);
  }
  return json({ ok: true });
}

/* ------------------------- security settings / delete ------------------------- */

async function handleSecurityStatus(req) {
  const user = await requireUser(req);
  if (!user) return fail('Log in again to continue.', 401);
  const twoFactor = await getTwoFactor(user.id);
  return json({ ok: true, two_factor_enabled: twoFactor });
}
async function handleTwoFactorSet(req, body) {
  const user = await requireUser(req);
  if (!user) return fail('Log in again to continue.', 401);
  if (typeof body.enabled !== 'boolean') return fail('Could not update the two-factor setting.', 400);
  try {
    const twoFactor = await setTwoFactor(user.id, body.enabled);
    return json({ ok: true, two_factor_enabled: twoFactor });
  } catch (err) {
    console.error('set two factor failed', err?.message || err);
    return fail((err && err.message) || 'Could not update the two-factor setting. Try again.', 500);
  }
}
async function handleDeleteAccount(req) {
  const user = await requireUser(req);
  if (!user) return fail('Log in again to delete your account.', 401);
  await sb(`/rest/v1/login_challenges?user_id=eq.${encodeURIComponent(user.id)}`, { method: 'DELETE' });
  await sb(`/rest/v1/password_reset_codes?user_id=eq.${encodeURIComponent(user.id)}`, { method: 'DELETE' });
  await sb(`/rest/v1/user_security?user_id=eq.${encodeURIComponent(user.id)}`, { method: 'DELETE' });
  const deleted = await sb(`/auth/v1/admin/users/${user.id}`, { method: 'DELETE' });
  if (!deleted.ok) {
    console.error('account delete failed', deleted.status, JSON.stringify(deleted.data));
    return fail('Could not delete the account. Try again.', 500);
  }
  return json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return fail('Method not allowed.', 405);
  let body = {};
  try { body = await req.json(); } catch { body = {}; }
  const action = String(body?.action || '');
  try {
    if (action === 'reset-request') return await handleResetRequest(body);
    if (action === 'reset-check') return await handleResetCheck(body);
    if (action === 'reset-verify') return await handleResetVerify(body);
    if (action === 'reset-confirm') return await handleResetConfirm(body);
    if (action === 'login-start') return await handleLoginStart(body);
    if (action === 'google-start') return await handleGoogleStart(req, body);
    if (action === 'login-verify') return await handleLoginVerify(body);
    if (action === 'login-resend') return await handleLoginResend(body);
    if (action === 'security-status') return await handleSecurityStatus(req);
    if (action === 'two-factor-set') return await handleTwoFactorSet(req, body);
    if (action === 'delete-account') return await handleDeleteAccount(req);
    return fail('Unknown action.', 400);
  } catch (err) {
    console.error('tempo-account error', err?.message || err);
    return fail('Something went wrong. Try again.', 500);
  }
});
