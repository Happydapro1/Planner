/* 6-digit one-time codes for two-factor login, sent with EmailJS. */

export const EMAILJS_SERVICE_ID = 'service_ftwjalv';
export const EMAILJS_TEMPLATE_ID = 'template_47c6gzp';
export const EMAILJS_PUBLIC_KEY = 'jk-3NquOuq_r51-W4';

export const OTP_LENGTH = 6;
export const OTP_TTL_MIN = 10;
const OTP_TTL_MS = OTP_TTL_MIN * 60 * 1000;
const RESEND_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

let challenge = null;

/** Make a random 6-digit code with the browser's secure random generator. */
export function generateOtp(length = OTP_LENGTH) {
  const size = Math.max(1, Math.trunc(Number(length)) || OTP_LENGTH);
  const max = 10 ** size;
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  let value = limit;
  while (value >= limit) {
    crypto.getRandomValues(buf);
    value = buf[0];
  }
  return String(value % max).padStart(size, '0');
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function otpParams({ email, name, code }) {
  const to = String(email || '').trim().toLowerCase();
  const when = new Date().toLocaleString();
  const minutes = OTP_TTL_MIN;
  const message = `Your Tempo login code is ${code}. It works for ${minutes} minutes. If you did not try to log in, change your password.`;
  return {
    to_email: to,
    email: to,
    user_email: to,
    reply_to: to,
    to_name: name || 'Tempo user',
    name: 'Tempo',
    from_name: 'Tempo',
    app_name: 'Tempo',
    subject: 'Your Tempo login code',
    title: 'Your Tempo login code',
    passcode: code,
    otp: code,
    otp_code: code,
    otpCode: code,
    code,
    verification_code: code,
    token: code,
    time: when,
    expires: `${minutes} minutes`,
    message,
  };
}

async function sendWithEmailJs(params) {
  const lib = globalThis.emailjs;
  if (!lib || typeof lib.send !== 'function') {
    throw new Error('Email sending is not ready. Reload the page and try again.');
  }
  try {
    await lib.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, params);
  } catch (err) {
    console.error('EmailJS send failed', err);
    const detail = String((err && (err.text || err.message)) || '');
    let message = 'Could not send the code email. Try again in a moment.';
    if (/origin/i.test(detail)) message = 'Email sending is blocked for this site address. Add it in the EmailJS dashboard.';
    else if (/rate|too many|limit/i.test(detail)) message = 'Too many email requests. Wait a minute and try again.';
    throw new Error(message);
  }
}

/** Generate a code, keep it in memory for this tab, and email it with EmailJS. */
export async function createOtpChallenge(email, name = '') {
  const to = String(email || '').trim().toLowerCase();
  if (!to) throw new Error('This account has no email address.');
  const next = {
    email: to,
    name: String(name || ''),
    code: generateOtp(),
    expiresAt: 0,
    resendAt: 0,
    attempts: 0,
  };
  await sendWithEmailJs(otpParams(next));
  const now = Date.now();
  next.expiresAt = now + OTP_TTL_MS;
  next.resendAt = now + RESEND_MS;
  challenge = next;
  return { email: to, expiresAt: next.expiresAt };
}

/** Check a code the user typed. Uses up the code after it works. */
export function verifyOtpChallenge(input) {
  const value = String(input ?? '').trim();
  if (!/^\d{6}$/.test(value)) throw new Error('Enter the 6-digit code from your email.');
  if (!challenge) throw new Error('Code has expired. Log in again.');
  if (Date.now() > challenge.expiresAt) {
    challenge = null;
    throw new Error('Code has expired. Log in again.');
  }
  if (challenge.attempts >= MAX_ATTEMPTS) {
    challenge = null;
    throw new Error('Too many tries. Log in again.');
  }
  if (!safeEqual(value, challenge.code)) {
    challenge.attempts += 1;
    throw new Error('Code is not correct or has expired.');
  }
  challenge = null;
  return true;
}

/** Send a new code for the waiting login. Waits 60 seconds between sends. */
export async function resendOtpChallenge() {
  if (!challenge) throw new Error('Code has expired. Log in again.');
  if (Date.now() < challenge.resendAt) {
    const wait = Math.max(1, Math.ceil((challenge.resendAt - Date.now()) / 1000));
    throw new Error(`Wait ${wait} seconds before asking for a new code.`);
  }
  const nextCode = generateOtp();
  await sendWithEmailJs(otpParams({ ...challenge, code: nextCode }));
  const now = Date.now();
  challenge = {
    ...challenge,
    code: nextCode,
    expiresAt: now + OTP_TTL_MS,
    resendAt: now + RESEND_MS,
    attempts: 0,
  };
  return { email: challenge.email };
}

export function clearOtpChallenge() {
  challenge = null;
}

export function hasOtpChallenge() {
  return !!challenge;
}
