/* Supabase Auth over REST. No external library; all requests use JSON and the public key. */

export const APP_URL = 'https://planner-omega-five.vercel.app/';
export const SUPABASE_URL = 'https://pmnhsancjmkmtdotdejt.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_5_KzQu__kXI8TmzsVoxXpw_5cXpUKaZ';
const SESSION_KEY = 'tempo.auth.session.v1';
const PKCE_KEY = 'tempo.auth.pkce.v1';

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const NAME_RE = /^[\p{L}\p{M} .'-]+$/u;

const listeners = new Set();
let session = loadSession();
let refreshPromise = null;
let settingsPromise = null;
let pendingLogin = null;

/* A trusted device keeps a secret token. The server stores only its hash. */
const DEVICE_KEY = 'tempo.device.v1';
const TRUST_KEY = 'tempo.device.trust.v1';

function randomDeviceId() {
  try {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
  } catch {
    /* fall back to random bytes below */
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function describeThisDevice() {
  const ua = navigator.userAgent || '';
  const os = /iPhone/i.test(ua) ? 'iPhone'
    : /iPad/i.test(ua) ? 'iPad'
      : /Android/i.test(ua) ? 'Android'
        : /Mac/i.test(ua) ? 'Mac'
          : /Windows/i.test(ua) ? 'Windows'
            : /Linux/i.test(ua) ? 'Linux' : '';
  const browser = /Edg\//i.test(ua) ? 'Edge'
    : /OPR\//i.test(ua) ? 'Opera'
      : /Firefox\//i.test(ua) ? 'Firefox'
        : /Chrome\//i.test(ua) && !/Chromium/i.test(ua) ? 'Chrome'
          : /Safari\//i.test(ua) ? 'Safari' : 'Browser';
  return [browser, os].filter(Boolean).join(' on ') || 'This device';
}

function loadDeviceInfo() {
  try {
    const raw = localStorage.getItem(DEVICE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.device_id) {
        return { device_id: String(parsed.device_id), label: String(parsed.label || '') || describeThisDevice() };
      }
    }
  } catch {
    /* ignore broken storage */
  }
  const info = { device_id: randomDeviceId(), label: describeThisDevice() };
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(info));
  } catch {
    /* storage may be blocked; the id stays in memory */
  }
  return info;
}

function loadDeviceTrust() {
  try {
    const raw = localStorage.getItem(TRUST_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.device_id && parsed.device_token) return parsed;
    }
  } catch {
    /* ignore broken storage */
  }
  return null;
}

const deviceInfo = loadDeviceInfo();
let deviceTrust = loadDeviceTrust();

function saveDeviceTrust(next) {
  deviceTrust = next;
  try {
    if (next) localStorage.setItem(TRUST_KEY, JSON.stringify(next));
    else localStorage.removeItem(TRUST_KEY);
  } catch {
    /* storage may be blocked; trust stays in memory */
  }
}

function clearDeviceTrust() {
  saveDeviceTrust(null);
}

/** Info about this browser, used to name the device in the account device list. */
export function getDeviceInfo() {
  return { ...deviceInfo };
}

/** Forget trust on this browser, so the next login asks for a 2FA code again. */
export function forgetTrustedDevice() {
  clearDeviceTrust();
}

function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.access_token || !parsed.user || !parsed.user.id) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveSession(next) {
  session = next;
  try {
    if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage may be blocked; the session stays in memory */
  }
}

function emit(reason = 'session') {
  for (const fn of listeners) {
    try {
      fn(session, reason);
    } catch (err) {
      console.error('Auth listener failed', err);
    }
  }
}

function parseUser(raw) {
  if (!raw || !raw.id) return null;
  const md = raw.user_metadata || raw.raw_user_meta_data || {};
  const email = String(raw.email || '').trim();
  let name = md.display_name || md.full_name || md.name || (email ? email.split('@')[0] : '');
  name = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 60) || 'Tempo user';
  return {
    id: String(raw.id),
    email,
    display_name: name,
    avatar_url: String(md.avatar_url || md.picture || ''),
  };
}

function sessionFrom(json, fallbackUser = null) {
  if (!json || !json.access_token) return null;
  const user = parseUser(json.user) || (fallbackUser && fallbackUser.id ? fallbackUser : null);
  if (!user) return null;
  const expiresAt = Number(json.expires_at)
    || (Math.floor(Date.now() / 1000) + (Number(json.expires_in) || 3600));
  return {
    access_token: String(json.access_token),
    refresh_token: String(json.refresh_token || ''),
    expires_at: expiresAt,
    user,
  };
}

function mapServerError(message, status) {
  const m = message.toLowerCase();
  if (m.includes('invalid login credentials')) return 'Email or password is not correct.';
  if (m.includes('email not confirmed')) return 'Check your email and confirm your account before you log in.';
  if (m.includes('user already registered') || m.includes('already been registered')) {
    return 'An account with this email already exists. Try logging in.';
  }
  if (m.includes('provider is not enabled') || m.includes('unsupported provider')) {
    return 'Google sign-in is not set up yet. Use email and password for now.';
  }
  if (m.includes('password should be') || m.includes('password is too short')) {
    return 'Password must have at least 8 characters, with a letter and a number.';
  }
  if (m.includes('unable to validate email') || m.includes('invalid email')) {
    return 'Enter a valid email address.';
  }
  if (m.includes('link is invalid') || m.includes('link has expired') || m.includes('expired link')) {
    return 'This reset link is not valid or has expired. Request a new one.';
  }
  if (m.includes('token has expired') || m.includes('invalid token') || m.includes('invalid otp') || m.includes('otp expired')) {
    return 'Code is not correct or has expired.';
  }
  if (m.includes('email rate limit') || (status === 429 && m.includes('email'))) {
    return 'Too many email requests. Wait a while and try again.';
  }
  if (status === 429 || m.includes('rate limit') || m.includes('too many')) {
    return 'Too many tries. Wait a moment and try again.';
  }
  if (m.includes('signups not allowed') || m.includes('signup is disabled')) {
    return 'New signups are turned off for now.';
  }
  return message || 'Something went wrong. Try again.';
}

async function api(path, { method = 'GET', body, token, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}${path}`, {
      method,
      headers: {
        apikey: SUPABASE_KEY,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    const err = new Error('Could not reach the server. Check your connection and try again.');
    err.network = true;
    throw err;
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const raw = data?.msg || data?.message || data?.error_description || data?.error || data?.hint
      || `Request failed (${res.status})`;
    const err = new Error(mapServerError(String(raw), res.status));
    err.status = res.status;
    err.code = data?.error_code || data?.code || '';
    err.raw = data;
    throw err;
  }
  return data;
}

function isCanonicalApp() {
  try {
    const current = new URL(window.location.href);
    const app = new URL(APP_URL);
    return current.origin === app.origin && current.pathname === app.pathname;
  } catch {
    return false;
  }
}

/** Send the browser to the live app URL after a successful login or signup. */
export function redirectToApp() {
  if (isCanonicalApp()) return false;
  window.location.assign(APP_URL);
  return true;
}

export function onAuthChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getSession() {
  return session;
}

export function normalizeDisplayName(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function displayNameError(value) {
  const name = normalizeDisplayName(value);
  if (name.length < 2) return 'Enter your name (at least 2 characters).';
  if (name.length > 50) return 'Name must be 50 characters or fewer.';
  if (!NAME_RE.test(name)) return 'Name can use letters, spaces, hyphens, apostrophes and periods only.';
  return '';
}

export function passwordError(password) {
  const p = String(password ?? '');
  if (p.length < 8) return 'Password must have at least 8 characters.';
  if (p.length > 128) return 'Password must be 128 characters or fewer.';
  if (/[\u0000-\u001f\u007f]/.test(p)) return 'Password cannot contain control characters.';
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) return 'Password must include a letter and a number.';
  return '';
}

export function isSignedIn() {
  return !!session;
}

async function upsertProfile(active) {
  await api('/rest/v1/profiles?on_conflict=id', {
    method: 'POST',
    token: active.access_token,
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: {
      id: active.user.id,
      display_name: active.user.display_name,
      avatar_url: active.user.avatar_url || '',
      updated_at: new Date().toISOString(),
    },
  });
}

export async function signUp({ email, password, displayName, termsAccepted, privacyAccepted }) {
  if (!termsAccepted) throw new Error('You must agree to the Terms of Service.');
  if (!privacyAccepted) throw new Error('You must agree to the Privacy Policy to create an account.');
  const json = await api('/auth/v1/signup', {
    method: 'POST',
    body: {
      email,
      password,
      data: {
        display_name: displayName,
        terms_accepted: !!termsAccepted,
        privacy_accepted: !!privacyAccepted,
      },
    },
  });
  const next = sessionFrom(json);
  if (!next) return { needsConfirmation: true };
  saveSession(next);
  await upsertProfile(next).catch(() => {});
  emit('signup');
  return { session: next, needsConfirmation: false };
}

export async function signIn({ email, password }) {
  const json = await api('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  const next = sessionFrom(json);
  if (!next) throw new Error('Could not start your session. Try again.');
  const proof = deviceTrust && deviceTrust.device_id === deviceInfo.device_id ? deviceTrust.device_token : '';
  const security = await accountFunction({
    action: 'security-status',
    device_id: deviceInfo.device_id,
    device_token: proof || '',
  }, { token: next.access_token });
  if (security && !security.two_factor_enabled) clearDeviceTrust();
  if (security && security.two_factor_enabled && !security.trusted_device) {
    pendingLogin = next;
    try {
      await accountFunction({ action: 'login-code-request' }, { token: next.access_token });
    } catch (err) {
      pendingLogin = null;
      throw err;
    }
    return { requires2FA: true, email: next.user.email };
  }
  if (security && security.two_factor_enabled && security.trusted_device) {
    // This device already passed two-factor login. Skip the email code.
    saveDeviceTrust({ ...(deviceTrust || {}), device_id: deviceInfo.device_id, last_used_at: new Date().toISOString() });
  }
  saveSession(next);
  await upsertProfile(next).catch(() => {});
  emit('signin');
  return { session: next };
}

/** Finish a login that needs a 6-digit email code. The code is checked on the server. */
export async function verifyLoginCode(code) {
  const pending = pendingLogin;
  if (!pending) throw new Error('Log in again to get a new code.');
  const clean = String(code ?? '').trim();
  if (!/^\d{6}$/.test(clean)) throw new Error('Enter the 6-digit code from your email.');
  const result = await accountFunction({
    action: 'login-code-verify',
    code: clean,
    device_id: deviceInfo.device_id,
    device_label: deviceInfo.label,
  }, { token: pending.access_token });
  if (pendingLogin !== pending) throw new Error('Log in again to get a new code.');
  pendingLogin = null;
  const trusted = result && result.trusted_device;
  if (trusted && trusted.device_token) {
    saveDeviceTrust({
      device_id: trusted.device_id || deviceInfo.device_id,
      device_token: trusted.device_token,
      device_label: trusted.device_label || deviceInfo.label,
      created_at: trusted.created_at || new Date().toISOString(),
    });
  }
  saveSession(pending);
  await upsertProfile(pending).catch(() => {});
  emit('signin');
  return pending;
}

/** Send a new 6-digit login code for the waiting login. */
export async function resendLoginCode() {
  if (!pendingLogin) throw new Error('Log in again to get a new code.');
  await accountFunction({ action: 'login-code-resend' }, { token: pendingLogin.access_token });
  return true;
}

/** Drop the waiting login when the user goes back to the login form. */
export function cancelPendingLogin() {
  const pending = pendingLogin;
  pendingLogin = null;
  if (pending && pending.access_token) {
    accountFunction({ action: 'login-code-cancel' }, { token: pending.access_token }).catch(() => {});
  }
}

/** Change the display name of the signed-in account. */
export async function updateDisplayName(value) {
  const name = normalizeDisplayName(value);
  const problem = displayNameError(name);
  if (problem) throw new Error(problem);
  const active = await ensureFreshSession();
  if (!active) throw new Error('Log in again to change your name.');
  let meta = {};
  try {
    const me = await api('/auth/v1/user', { token: active.access_token });
    if (me && me.user_metadata && typeof me.user_metadata === 'object') meta = me.user_metadata;
  } catch {
    /* keep the update going with only the display name */
  }
  const json = await api('/auth/v1/user', {
    method: 'PUT',
    token: active.access_token,
    body: { data: { ...meta, display_name: name } },
  });
  const parsed = parseUser(json) || active.user;
  const next = {
    ...active,
    user: {
      ...active.user,
      display_name: name,
      avatar_url: parsed.avatar_url || active.user.avatar_url,
    },
  };
  saveSession(next);
  await upsertProfile(next).catch(() => {});
  emit('profile');
  return next.user;
}

/** Save a profile picture (a small resized image data URL or an https image URL). */
export async function updateAvatar(value) {
  const avatar = String(value ?? '').trim();
  if (avatar && avatar.length > 700000) throw new Error('That image is too large. Choose a smaller picture.');
  if (avatar && !/^(https?:\/\/|data:image\/)/i.test(avatar)) throw new Error('Choose a valid image file.');
  const active = await ensureFreshSession();
  if (!active) throw new Error('Log in again to change your profile picture.');
  let meta = {};
  try {
    const me = await api('/auth/v1/user', { token: active.access_token });
    if (me && me.user_metadata && typeof me.user_metadata === 'object') meta = me.user_metadata;
  } catch {
    /* keep the update going with only the avatar */
  }
  await api('/auth/v1/user', {
    method: 'PUT',
    token: active.access_token,
    body: { data: { ...meta, avatar_url: avatar } },
  });
  const next = {
    ...active,
    user: {
      ...active.user,
      avatar_url: avatar,
    },
  };
  saveSession(next);
  await upsertProfile(next).catch(() => {});
  emit('profile');
  return next.user;
}

function refreshEndedError() {
  const err = new Error('Your session ended. Log in again.');
  err.ended = true;
  return err;
}

function refreshDenied(err) {
  if (!err) return false;
  if (err.ended) return true;
  if (err.network) return false;
  const status = Number(err.status) || 0;
  if (status === 429 || status >= 500) return false;
  if (status !== 400 && status !== 401 && status !== 403) return false;
  const raw = err.raw && typeof err.raw === 'object' ? err.raw : {};
  const code = String(err.code || raw.error_code || '').toLowerCase();
  const msg = `${err.message || ''} ${raw.msg || ''} ${raw.error_description || ''} ${raw.error || ''}`.toLowerCase();
  return code.includes('refresh_token')
    || code.includes('session_expired')
    || code.includes('session_not_found')
    || code.includes('invalid_grant')
    || msg.includes('refresh token')
    || msg.includes('session expired')
    || msg.includes('invalid_grant')
    || msg.includes('invalid grant');
}

function isFresh(s) {
  return !!(s && s.expires_at && Number(s.expires_at) * 1000 > Date.now() + 60000);
}

/** Take the newest saved session, for example after another tab refreshed it. */
function adoptStoredSession() {
  let stored = null;
  try {
    stored = loadSession();
  } catch {
    stored = null;
  }
  if (!stored) return null;
  if (!session || stored.access_token !== session.access_token || stored.refresh_token !== session.refresh_token) {
    session = stored;
  }
  return stored;
}

async function doRefresh() {
  const stored = adoptStoredSession();
  const base = stored && stored.refresh_token ? stored : session;
  if (!base || !base.refresh_token) throw refreshEndedError();
  if (isFresh(base)) return base;
  const json = await api('/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    body: { refresh_token: base.refresh_token },
  });
  const next = sessionFrom(json, base.user);
  if (!next) throw refreshEndedError();
  if (!next.refresh_token) next.refresh_token = base.refresh_token;
  // Keep the same listener state; a token refresh does not change the user.
  saveSession(next);
  return next;
}

function withRefreshLock(task) {
  try {
    if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
      return navigator.locks.request('tempo.auth.refresh', task);
    }
  } catch {
    /* Locks are optional; the saved-session check still handles most races. */
  }
  return task();
}

function refreshOnce() {
  if (!refreshPromise) {
    refreshPromise = withRefreshLock(doRefresh)
      .catch((err) => {
        // Another tab may have renewed the session while this request failed.
        const stored = adoptStoredSession();
        if (isFresh(stored)) return stored;
        // Only log out when the server rejects the refresh token. Keep the
        // session through network errors, rate limits and server errors.
        if (refreshDenied(err)) {
          saveSession(null);
          emit('expired');
        }
        throw err;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

export async function ensureFreshSession() {
  if (!session) return null;
  const stored = adoptStoredSession();
  const active = isFresh(stored) ? stored : session;
  if (!active) return null;
  if (isFresh(active)) return active;
  if (!active.refresh_token) return active;
  return refreshOnce();
}

function refreshIfNeeded() {
  if (!session || !session.refresh_token) return;
  if (isFresh(session)) return;
  refreshOnce().catch(() => {});
}

if (typeof window !== 'undefined') {
  // Keep tabs in step when one tab logs in, logs out or renews the session.
  window.addEventListener('storage', (e) => {
    if (e.key !== SESSION_KEY) return;
    const next = loadSession();
    if (next) {
      const beforeId = session && session.user ? session.user.id : '';
      const changed = !session
        || next.access_token !== session.access_token
        || next.refresh_token !== session.refresh_token
        || (next.user && next.user.id ? next.user.id : '') !== beforeId;
      session = next;
      if (changed) emit('session');
    } else if (session) {
      session = null;
      emit('signout');
    }
  });
  // Renew after a long break before the user makes a request.
  window.addEventListener('focus', refreshIfNeeded);
  window.addEventListener('online', refreshIfNeeded);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshIfNeeded();
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') refreshIfNeeded();
  }, 60000);
}

/** Authenticated request to Supabase REST. Retries once after a token refresh. */
export async function authFetch(path, { method = 'GET', body, headers = {}, retry = true } = {}) {
  const active = await ensureFreshSession();
  if (!active) {
    const err = new Error('Not signed in');
    err.status = 401;
    throw err;
  }
  try {
    return await api(path, { method, body, token: active.access_token, headers });
  } catch (err) {
    if (retry && err.status === 401 && session && session.refresh_token) {
      const next = await refreshOnce();
      return api(path, { method, body, token: next.access_token, headers });
    }
    throw err;
  }
}

export async function signOut() {
  const active = session;
  saveSession(null);
  if (active && active.access_token) {
    try {
      await api('/auth/v1/logout', { method: 'POST', token: active.access_token });
    } catch {
      /* the local session is already cleared */
    }
  }
  emit('signout');
}

/* Login codes, password reset links, two-factor settings and account deletion are made and checked by the tempo-account Edge Function. Login codes and reset links are sent with EmailJS from that server function. The browser never gets the login code. */

async function accountFunction(payload, { token } = {}) {
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/tempo-account`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const raw = data?.error || data?.message || `Request failed (${res.status})`;
    const err = new Error(String(raw));
    err.status = res.status;
    throw err;
  }
  return data || {};
}

async function bookingCall(payload, token) {
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/tempo-booking`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const raw = data?.error || data?.message || `Request failed (${res.status})`;
    const err = new Error(String(raw));
    err.status = res.status;
    throw err;
  }
  return data || {};
}

/** Call the booking Edge Function. Set auth: true for host/client actions. */
export async function bookingRequest(payload, { auth = false } = {}) {
  let active = null;
  if (auth) {
    active = await ensureFreshSession();
    if (!active) {
      const err = new Error('Log in to continue.');
      err.status = 401;
      throw err;
    }
  }
  try {
    return await bookingCall(payload, active?.access_token);
  } catch (err) {
    if (auth && err.status === 401 && session && session.refresh_token) {
      active = await refreshOnce();
      return bookingCall(payload, active.access_token);
    }
    throw err;
  }
}

async function accountAuthed(payload) {
  let active = await ensureFreshSession();
  if (!active) throw new Error('Log in again to continue.');
  try {
    return await accountFunction(payload, { token: active.access_token });
  } catch (err) {
    if (err.status === 401 && session && session.refresh_token) {
      active = await refreshOnce();
      return accountFunction(payload, { token: active.access_token });
    }
    throw err;
  }
}

/** Read the signed-in user's two-factor setting. */
export async function getTwoFactorStatus() {
  const result = await accountAuthed({ action: 'security-status' });
  return !!(result && result.two_factor_enabled);
}

/** Turn two-factor authentication on or off for the signed-in user. */
export async function setTwoFactorEnabled(enabled) {
  const result = await accountAuthed({ action: 'two-factor-set', enabled: !!enabled });
  // Changing the setting revokes every trusted device on the server.
  clearDeviceTrust();
  return !!(result && result.two_factor_enabled);
}

/** List devices that passed two-factor login and skip the code on this account. */
export async function listTrustedDevices() {
  const result = await accountAuthed({ action: 'devices-list' });
  return result && Array.isArray(result.devices) ? result.devices : [];
}

/** Remove one trusted device. It must pass two-factor login again next time. */
export async function removeTrustedDevice(id) {
  const result = await accountAuthed({ action: 'device-remove', id: String(id || '') });
  return !!(result && result.ok);
}

const RESET_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Ask the server to email a one-time password reset link. */
export async function requestPasswordReset(email) {
  const clean = String(email ?? '').trim().toLowerCase();
  if (!clean || clean.length > 254 || !EMAIL_RE.test(clean)) throw new Error('Enter a valid email address.');
  await accountFunction({ action: 'password-reset-request', email: clean });
  return { ok: true };
}

/** Check a reset link token before the popup opens. */
export async function validatePasswordResetToken(resetToken) {
  const token = String(resetToken || '').trim();
  if (!RESET_TOKEN_RE.test(token)) {
    throw new Error('This reset link is not valid or has expired. Request a new one.');
  }
  const result = await accountFunction({ action: 'password-reset-validate', token });
  return { email: String((result && result.email) || ''), token };
}

/** Save a new password with a one-time reset link token. */
export async function confirmPasswordReset(email, resetToken, password) {
  const problem = passwordError(password);
  if (problem) throw new Error(problem);
  const token = String(resetToken || '').trim();
  if (!RESET_TOKEN_RE.test(token)) {
    throw new Error('This reset link is not valid or has expired. Request a new one.');
  }
  await accountFunction({ action: 'password-reset-confirm', token, password: String(password) });
  return { ok: true };
}

export async function deleteAccount() {
  let active = await ensureFreshSession();
  if (!active) throw new Error('Log in again to delete your account.');
  try {
    await accountFunction({ action: 'delete-account' }, { token: active.access_token });
  } catch (err) {
    if (err.status === 401 && session && session.refresh_token) {
      active = await refreshOnce();
      await accountFunction({ action: 'delete-account' }, { token: active.access_token });
    } else {
      throw err;
    }
  }
  saveSession(null);
  emit('signout');
  return true;
}

function base64Url(bytes) {
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function isGoogleEnabled() {
  if (!settingsPromise) {
    settingsPromise = api('/auth/v1/settings')
      .then((data) => !!(data && data.external && data.external.google))
      .catch(() => false);
  }
  return settingsPromise;
}

export async function signInWithGoogle() {
  const enabled = await isGoogleEnabled();
  if (!enabled) {
    const err = new Error('Google sign-in is not set up yet. Use email and password for now.');
    err.googleDisabled = true;
    throw err;
  }
  if (!window.crypto || !window.crypto.subtle) {
    throw new Error('This browser cannot start Google sign-in.');
  }
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = base64Url(new Uint8Array(digest));
  try {
    localStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, at: Date.now() }));
  } catch {
    /* storage may be blocked; the redirect will still work for this tab only if stored */
  }
  const target = new URL(APP_URL);
  if (!isCanonicalApp()) target.searchParams.set('auth_verifier', verifier);
  try {
    // Keep a whiteboard share link in the return address after Google sign-in.
    const here = new URL(window.location.href);
    const wb = here.searchParams.get('wb');
    const wbKey = here.searchParams.get('k');
    if (wb) target.searchParams.set('wb', wb);
    if (wbKey) target.searchParams.set('k', wbKey);
  } catch {
    /* ignore URL errors */
  }
  const redirectTo = target.toString();
  const url = `${SUPABASE_URL}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectTo)}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=s256`;
  window.location.assign(url);
}

function cleanAuthUrl() {
  try {
    const url = new URL(window.location.href);
    ['code', 'error', 'error_description', 'error_code', 'state', 'auth_verifier', 'reset_token', 'type'].forEach((k) => url.searchParams.delete(k));
    if (url.hash && (url.hash.includes('access_token=') || url.hash.includes('reset_token=') || url.hash.includes('type=recovery'))) {
      url.hash = '';
    }
    window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
  } catch {
    /* ignore */
  }
}

/** Finish a Google redirect (PKCE code or token hash) and restore the session. */
export async function initAuth() {
  let url;
  try {
    url = new URL(window.location.href);
  } catch {
    return null;
  }
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const errorText = url.searchParams.get('error_description') || hash.get('error_description')
    || url.searchParams.get('error');
  if (errorText) {
    cleanAuthUrl();
    return { error: new Error(mapServerError(errorText, 400)) };
  }
  const resetToken = hash.get('reset_token') || url.searchParams.get('reset_token');
  if (resetToken) {
    cleanAuthUrl();
    try {
      const reset = await validatePasswordResetToken(resetToken);
      return { resetToken: reset };
    } catch (err) {
      return { error: err };
    }
  }
  if (hash.get('type') === 'recovery' || url.searchParams.get('type') === 'recovery') {
    cleanAuthUrl();
    return { error: new Error('This reset link is not valid or has expired. Request a new one.') };
  }
  const code = url.searchParams.get('code');
  const hashAccess = hash.get('access_token');
  if (!code && !hashAccess) return null;
  try {
    if (code) {
      let stored = null;
      try {
        stored = JSON.parse(localStorage.getItem(PKCE_KEY) || 'null');
      } catch {
        stored = null;
      }
      const verifier = url.searchParams.get('auth_verifier') || (stored && stored.verifier) || '';
      if (!verifier) {
        throw new Error('Sign-in session expired. Try Google sign-in again.');
      }
      const json = await api('/auth/v1/token?grant_type=pkce', {
        method: 'POST',
        body: { auth_code: code, code_verifier: verifier },
      });
      const next = sessionFrom(json);
      if (!next) throw new Error('Could not finish sign-in. Try again.');
      saveSession(next);
      try {
        localStorage.removeItem(PKCE_KEY);
      } catch {
        /* ignore */
      }
      await upsertProfile(next).catch(() => {});
      cleanAuthUrl();
      emit('signin');
      return { session: next };
    }
    const userRaw = await api('/auth/v1/user', { token: hashAccess });
    const next = sessionFrom({
      access_token: hashAccess,
      refresh_token: hash.get('refresh_token') || '',
      expires_at: Number(hash.get('expires_at'))
        || (Math.floor(Date.now() / 1000) + (Number(hash.get('expires_in')) || 3600)),
      user: userRaw,
    });
    if (!next) throw new Error('Could not finish sign-in. Try again.');
    saveSession(next);
    await upsertProfile(next).catch(() => {});
    cleanAuthUrl();
    emit('signin');
    return { session: next };
  } catch (err) {
    cleanAuthUrl();
    return { error: err };
  }
}
