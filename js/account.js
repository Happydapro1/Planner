/* Topbar account button, signup/login modal, and account panel. */

import {
  getSession, onAuthChange, initAuth, signUp, signIn, signOut, signInWithGoogle,
  redirectToApp, requestPasswordReset, verifyPasswordResetCode, confirmPasswordReset, passwordError,
  verifyLoginCode, resendLoginCode,
} from './auth.js?v=6';
import { getSyncInfoState, onSyncChange, syncNow, waitForInitialSync } from './sync.js?v=6';
import { openModal, toast, confirmDialog } from './ui.js';
import { esc } from './util.js';

const USER_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0114 0"/></svg>`;

const GOOGLE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.45a5.52 5.52 0 01-2.39 3.62v3.01h3.87c2.26-2.08 3.57-5.15 3.57-8.82z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3.01c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.94H1.29v3.1A12 12 0 0012 24z"/><path fill="#FBBC05" d="M5.29 14.29A7.2 7.2 0 014.9 12c0-.79.14-1.56.38-2.29V6.61H1.29A12 12 0 000 12c0 1.94.46 3.77 1.29 5.39l4-3.1z"/><path fill="#EA4335" d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.43-3.43C17.95 1.19 15.24 0 12 0A12 12 0 001.29 6.61l4 3.1C6.23 6.88 8.88 4.77 12 4.77z"/></svg>`;

const POLICIES = {
  terms: {
    title: 'Terms of Service',
    body: `<p>Tempo is a personal timetable planner. Use it in a lawful way and keep your login details safe.</p>
      <p>You are responsible for the events, tasks, notes and other data you add. The service is provided as it is, and it may be unavailable at times.</p>
      <p>You can stop using Tempo at any time. You can export or delete your planner data from Settings.</p>`,
  },
  privacy: {
    title: 'Privacy Policy',
    body: `<p>Your planner data is saved in this browser. If you create an account, your email, display name and planner data are stored in Supabase so you can sync across devices. You can delete your account and cloud data from Settings > Danger zone.</p>
      <p>Your password is handled by Supabase Auth. Tempo does not see or store your password in readable form. Account emails, such as password reset links, login codes and password change alerts, are sent using Mailtrap. You can turn two-factor authentication on or off in Settings.</p>
      <p>Tempo uses Google Analytics to count visits and see how pages are used. Google Analytics sets cookies and collects usage data. It does not collect your planner data, notes or tasks.</p>
      <p>Your data is only visible to your own account. We do not sell your data or use it for ads.</p>`,
  },
};

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const NAME_RE = /^[\p{L}\p{M} .'-]+$/u;

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function validateSignup(raw) {
  const name = cleanText(raw.name);
  const email = cleanText(raw.email).toLowerCase();
  const password = String(raw.password ?? '');
  const confirm = String(raw.confirm ?? '');
  if (name.length < 2) return { error: { field: 'name', message: 'Enter your name (at least 2 characters).' } };
  if (name.length > 50) return { error: { field: 'name', message: 'Name must be 50 characters or fewer.' } };
  if (!NAME_RE.test(name)) return { error: { field: 'name', message: 'Name can use letters, spaces, hyphens, apostrophes and periods only.' } };
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return { error: { field: 'email', message: 'Enter a valid email address.' } };
  if (password.length < 8) return { error: { field: 'password', message: 'Password must have at least 8 characters.' } };
  if (password.length > 128) return { error: { field: 'password', message: 'Password must be 128 characters or fewer.' } };
  if (/[\u0000-\u001f\u007f]/.test(password)) return { error: { field: 'password', message: 'Password cannot contain control characters.' } };
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return { error: { field: 'password', message: 'Password must include a letter and a number.' } };
  if (confirm !== password) return { error: { field: 'confirm', message: 'Passwords do not match.' } };
  if (!raw.terms) return { error: { field: 'terms', message: 'You must agree to the Terms of Service.' } };
  if (!raw.privacy) return { error: { field: 'privacy', message: 'You must agree to the Privacy Policy to create an account.' } };
  return {
    error: null,
    values: { name, email, password, termsAccepted: true, privacyAccepted: true },
  };
}

function validateLogin(raw) {
  const email = cleanText(raw.email).toLowerCase();
  const password = String(raw.password ?? '');
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return { error: { field: 'email', message: 'Enter a valid email address.' } };
  if (!password) return { error: { field: 'password', message: 'Enter your password.' } };
  return { error: null, values: { email, password } };
}

function showFormError(form, error) {
  if (!form) return;
  const box = form.querySelector('[data-form-error]');
  form.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute('aria-invalid'));
  if (!box) return;
  if (!error) {
    box.hidden = true;
    box.textContent = '';
    return;
  }
  box.hidden = false;
  box.textContent = error.message;
  if (error.field) {
    const input = form.querySelector(`[name="${error.field}"]`);
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      input.focus();
    }
  }
}

function setButtonBusy(btn, busy, busyText) {
  if (!btn) return;
  if (busy) {
    if (!btn.dataset.label) btn.dataset.label = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = busyText;
  } else {
    btn.disabled = false;
    if (btn.dataset.label) {
      btn.innerHTML = btn.dataset.label;
      delete btn.dataset.label;
    }
  }
}

function authMarkup() {
  return `
    <div class="segmented auth-tabs" role="tablist" aria-label="Account action">
      <button type="button" role="tab" data-auth-tab="login" class="is-active" aria-selected="true">Log in</button>
      <button type="button" role="tab" data-auth-tab="signup" aria-selected="false">Sign up</button>
    </div>

    <div class="auth-pane" data-pane="login">
      <form class="form auth-form" id="login-form" novalidate>
        <label class="field">
          <span class="field-label">Email</span>
          <input class="input" type="email" name="email" maxlength="254" placeholder="you@example.com" autocomplete="email" inputmode="email" required>
        </label>
        <label class="field">
          <span class="field-label">Password</span>
          <input class="input" type="password" name="password" maxlength="128" placeholder="Your password" autocomplete="current-password" required>
        </label>
        <div class="auth-forgot-row">
          <button type="button" class="link-btn" data-forgot>Forgot password?</button>
        </div>
        <p class="form-error" data-form-error hidden></p>
        <button type="submit" class="btn btn-primary btn-block">Log in</button>
      </form>
      <div class="auth-divider"><span>or</span></div>
      <button type="button" class="btn btn-google btn-block" data-google>${GOOGLE_ICON}<span>Continue with Google</span></button>
      <p class="auth-fine">By continuing with Google, you agree to the <button type="button" class="link-btn" data-policy="terms">Terms of Service</button> and <button type="button" class="link-btn" data-policy="privacy">Privacy Policy</button>.</p>
    </div>

    <div class="auth-pane" data-pane="signup" hidden>
      <form class="form auth-form" id="signup-form" novalidate>
        <label class="field">
          <span class="field-label">Display name</span>
          <input class="input" type="text" name="name" maxlength="50" placeholder="How your name appears" autocomplete="name" required>
        </label>
        <label class="field">
          <span class="field-label">Email</span>
          <input class="input" type="email" name="email" maxlength="254" placeholder="you@example.com" autocomplete="email" inputmode="email" required>
        </label>
        <label class="field">
          <span class="field-label">Password</span>
          <input class="input" type="password" name="password" maxlength="128" placeholder="Create a password" autocomplete="new-password" required>
          <span class="form-row-note">At least 8 characters, with a letter and a number.</span>
        </label>
        <label class="field">
          <span class="field-label">Confirm password</span>
          <input class="input" type="password" name="confirm" maxlength="128" placeholder="Type the password again" autocomplete="new-password" required>
        </label>
        <div class="auth-check">
          <input type="checkbox" id="signup-terms" name="terms">
          <span><label for="signup-terms">I agree to the Terms of Service.</label> <button type="button" class="link-btn" data-policy="terms">Read</button></span>
        </div>
        <div class="auth-check">
          <input type="checkbox" id="signup-privacy" name="privacy">
          <span><label for="signup-privacy">I have read the Privacy Policy and agree to store my planner data in the cloud for sync.</label> <button type="button" class="link-btn" data-policy="privacy">Read</button></span>
        </div>
        <p class="form-error" data-form-error hidden></p>
        <p class="form-success" data-form-success hidden></p>
        <button type="submit" class="btn btn-primary btn-block">Create account</button>
      </form>
      <div class="auth-divider"><span>or</span></div>
      <button type="button" class="btn btn-google btn-block" data-google>${GOOGLE_ICON}<span>Sign up with Google</span></button>
      <p class="auth-fine">By continuing with Google, you agree to the <button type="button" class="link-btn" data-policy="terms">Terms of Service</button> and <button type="button" class="link-btn" data-policy="privacy">Privacy Policy</button>.</p>
    </div>

    <div class="auth-policy-panel" id="auth-policy-panel" hidden></div>`;
}

function showPolicy(panel, key) {
  const policy = POLICIES[key];
  if (!panel || !policy) return;
  panel.innerHTML = `<h3>${esc(policy.title)}</h3>${policy.body}
    <div><button type="button" class="btn btn-sm btn-ghost auth-policy-close">Close</button></div>`;
  panel.hidden = false;
  panel.querySelector('.auth-policy-close')?.addEventListener('click', () => {
    panel.hidden = true;
  });
  panel.scrollIntoView({ block: 'nearest' });
}

function openForgotPasswordModal(prefillEmail = '') {
  let email = cleanText(prefillEmail).toLowerCase();
  let currentStep = '1';
  const modal = openModal({
    title: 'Reset your password',
    subtitle: 'We will email you a reset link or a 6-digit code',
    size: 'md',
    className: 'modal-auth modal-forgot',
    body: `
      <div class="forgot-step" data-step="1">
        <form class="form auth-form" id="forgot-request-form" novalidate>
          <label class="field">
            <span class="field-label">Email</span>
            <input class="input" type="email" name="email" maxlength="254" placeholder="you@example.com" autocomplete="email" inputmode="email" value="${esc(email)}" required>
          </label>
          <p class="form-error" data-form-error hidden></p>
          <button type="submit" class="btn btn-primary btn-block">Send reset email</button>
        </form>
        <p class="auth-fine">If two-factor authentication is on, we will email a 6-digit code. Otherwise, you will get a reset link. Check your spam folder if you do not see it.</p>
      </div>
      <div class="forgot-step" data-step="code" hidden>
        <form class="form auth-form" id="forgot-code-form" novalidate>
          <p class="form-row-note">Enter the 6-digit code we sent to <strong data-forgot-email-code>${esc(email)}</strong>. It works for 15 minutes.</p>
          <label class="field">
            <span class="field-label">6-digit code</span>
            <input class="input input-code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" placeholder="000000" required>
          </label>
          <p class="form-error" data-form-error hidden></p>
          <button type="submit" class="btn btn-primary btn-block">Verify code</button>
        </form>
        <div class="forgot-links">
          <button type="button" class="link-btn" data-forgot-resend-code>Resend code</button>
          <button type="button" class="link-btn" data-forgot-back-code>Use another email</button>
        </div>
      </div>
      <div class="forgot-step" data-step="link" hidden>
        <p class="form-row-note">If an account exists for <strong data-forgot-email-link>${esc(email)}</strong>, a reset link is on its way. Open the link to choose a new password. The link works for 30 minutes.</p>
        <div class="forgot-links">
          <button type="button" class="link-btn" data-forgot-resend-link>Resend link</button>
          <button type="button" class="link-btn" data-forgot-back-link>Use another email</button>
        </div>
      </div>`,
  });
  const el = modal.el;
  const steps = Array.from(el.querySelectorAll('[data-step]'));
  const requestForm = el.querySelector('#forgot-request-form');
  const requestBtn = requestForm.querySelector('button[type="submit"]');
  const codeForm = el.querySelector('#forgot-code-form');
  const codeBtn = codeForm.querySelector('button[type="submit"]');
  const codeInput = codeForm.elements.code;
  const emailCodeLabel = el.querySelector('[data-forgot-email-code]');
  const emailLinkLabel = el.querySelector('[data-forgot-email-link]');
  const resendCodeBtn = el.querySelector('[data-forgot-resend-code]');
  const resendLinkBtn = el.querySelector('[data-forgot-resend-link]');

  function showStep(n) {
    currentStep = String(n);
    steps.forEach((s) => {
      s.hidden = s.dataset.step !== currentStep;
    });
    const first = el.querySelector(`[data-step="${currentStep}"] input`);
    if (first) setTimeout(() => first.focus(), 40);
  }
  function syncEmailLabels() {
    if (emailCodeLabel) emailCodeLabel.textContent = email;
    if (emailLinkLabel) emailLinkLabel.textContent = email;
  }

  requestForm.elements.email.addEventListener('input', () => {
    requestForm.elements.email.removeAttribute('aria-invalid');
    showFormError(requestForm, null);
  });
  codeInput.addEventListener('input', () => {
    const digits = codeInput.value.replace(/\D+/g, '').slice(0, 6);
    if (codeInput.value !== digits) codeInput.value = digits;
    codeInput.removeAttribute('aria-invalid');
    showFormError(codeForm, null);
  });

  requestForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    showFormError(requestForm, null);
    const value = cleanText(requestForm.elements.email.value).toLowerCase();
    if (!value || value.length > 254 || !EMAIL_RE.test(value)) {
      showFormError(requestForm, { field: 'email', message: 'Enter a valid email address.' });
      return;
    }
    setButtonBusy(requestBtn, true, 'Sending…');
    try {
      const result = await requestPasswordReset(value);
      email = value;
      syncEmailLabels();
      showStep(result.mode === 'code' ? 'code' : 'link');
    } catch (err) {
      showFormError(requestForm, { field: '', message: (err && err.message) || 'Could not send the email. Try again.' });
    } finally {
      setButtonBusy(requestBtn, false);
    }
  });

  codeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    showFormError(codeForm, null);
    const code = codeInput.value.trim();
    if (!/^\d{6}$/.test(code)) {
      showFormError(codeForm, { field: 'code', message: 'Enter the 6-digit code from your email.' });
      return;
    }
    setButtonBusy(codeBtn, true, 'Checking code…');
    try {
      const result = await verifyPasswordResetCode(email, code);
      modal.close();
      openRecoveryModal({ email, resetToken: result.resetToken });
    } catch (err) {
      showFormError(codeForm, { field: '', message: (err && err.message) || 'Code is not correct or has expired.' });
      setButtonBusy(codeBtn, false);
    }
  });

  async function resend(btn, doneText) {
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = 'Sending…';
    try {
      const result = await requestPasswordReset(email);
      toast(doneText, { type: 'info' });
      if (result.mode === 'code' && currentStep === 'link') showStep('code');
      if (result.mode === 'link' && currentStep === 'code') showStep('link');
    } catch (err) {
      toast((err && err.message) || 'Could not send the email. Try again.', { type: 'warn' });
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }
  resendCodeBtn?.addEventListener('click', () => resend(resendCodeBtn, 'If that account has 2FA on, a new code was sent'));
  resendLinkBtn?.addEventListener('click', () => resend(resendLinkBtn, 'If that email has an account, a new link was sent'));

  function backToEmail() {
    requestForm.elements.email.value = email;
    codeInput.value = '';
    showFormError(requestForm, null);
    showFormError(codeForm, null);
    showStep('1');
  }
  el.querySelector('[data-forgot-back-code]')?.addEventListener('click', backToEmail);
  el.querySelector('[data-forgot-back-link]')?.addEventListener('click', backToEmail);
}

function openRecoveryModal(reset) {
  const email = (reset && reset.email) || '';
  const token = (reset && reset.resetToken) || '';
  if (!token) return;
  const modal = openModal({
    title: 'Choose a new password',
    subtitle: email ? `For ${email}` : 'Set a new password for your Tempo account',
    size: 'md',
    className: 'modal-auth',
    body: `
      <form class="form auth-form" id="recovery-form" novalidate>
        <label class="field">
          <span class="field-label">New password</span>
          <input class="input" type="password" name="password" maxlength="128" placeholder="Create a new password" autocomplete="new-password" required>
          <span class="form-row-note">At least 8 characters, with a letter and a number.</span>
        </label>
        <label class="field">
          <span class="field-label">Confirm new password</span>
          <input class="input" type="password" name="confirm" maxlength="128" placeholder="Type the password again" autocomplete="new-password" required>
        </label>
        <p class="form-error" data-form-error hidden></p>
        <button type="submit" class="btn btn-primary btn-block">Change password</button>
      </form>`,
  });
  const el = modal.el;
  const form = el.querySelector('#recovery-form');
  const btn = form.querySelector('button[type="submit"]');
  form.querySelectorAll('input').forEach((input) => {
    input.addEventListener('input', () => {
      input.removeAttribute('aria-invalid');
      showFormError(form, null);
    });
  });
  setTimeout(() => form.elements.password.focus(), 40);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showFormError(form, null);
    const password = String(form.elements.password.value ?? '');
    const confirm = String(form.elements.confirm.value ?? '');
    const problem = passwordError(password);
    if (problem) {
      showFormError(form, { field: 'password', message: problem });
      return;
    }
    if (confirm !== password) {
      showFormError(form, { field: 'confirm', message: 'Passwords do not match.' });
      return;
    }
    setButtonBusy(btn, true, 'Changing password…');
    try {
      const result = await confirmPasswordReset(email, token, password);
      modal.close();
      toast(result.notified
        ? 'Password changed. Check your email for a confirmation.'
        : 'Password changed. Log in with your new password.', { type: 'success', duration: 6000 });
      openAuthModal('login', email);
    } catch (err) {
      showFormError(form, { field: '', message: (err && err.message) || 'Could not change the password. Try again.' });
      setButtonBusy(btn, false);
    }
  });
}

function openLoginCodeModal(pending) {
  const email = cleanText(pending && pending.email).toLowerCase();
  const challengeId = pending && pending.challengeId;
  if (!challengeId) return;
  const modal = openModal({
    title: 'Enter your login code',
    subtitle: `We sent a 6-digit code to ${email || 'your email'}`,
    size: 'md',
    className: 'modal-auth',
    body: `
      <form class="form auth-form" id="login-code-form" novalidate>
        <label class="field">
          <span class="field-label">6-digit code</span>
          <input class="input input-code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" placeholder="000000" required>
          <span class="form-row-note">The code works for 10 minutes.</span>
        </label>
        <p class="form-error" data-form-error hidden></p>
        <button type="submit" class="btn btn-primary btn-block">Verify code</button>
      </form>
      <div class="forgot-links">
        <button type="button" class="link-btn" data-login-resend>Resend code</button>
        <button type="button" class="link-btn" data-login-back>Back to login</button>
      </div>`,
  });
  const el = modal.el;
  const form = el.querySelector('#login-code-form');
  const btn = form.querySelector('button[type="submit"]');
  const input = form.elements.code;
  const resendBtn = el.querySelector('[data-login-resend]');
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D+/g, '').slice(0, 6);
    if (input.value !== digits) input.value = digits;
    input.removeAttribute('aria-invalid');
    showFormError(form, null);
  });
  setTimeout(() => input.focus(), 40);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showFormError(form, null);
    const code = input.value.trim();
    if (!/^\d{6}$/.test(code)) {
      showFormError(form, { field: 'code', message: 'Enter the 6-digit code from your email.' });
      return;
    }
    setButtonBusy(btn, true, 'Checking code…');
    try {
      const session = await verifyLoginCode(challengeId, code);
      modal.close();
      toast(`Welcome back, ${session.user.display_name}`, { type: 'success' });
      await waitForInitialSync();
      redirectToApp();
    } catch (err) {
      showFormError(form, { field: '', message: (err && err.message) || 'Code is not correct or has expired.' });
      setButtonBusy(btn, false);
    }
  });
  resendBtn?.addEventListener('click', async () => {
    if (resendBtn.disabled) return;
    resendBtn.disabled = true;
    const oldText = resendBtn.textContent;
    resendBtn.textContent = 'Sending…';
    try {
      await resendLoginCode(challengeId);
      toast('A new login code is on its way', { type: 'info' });
    } catch (err) {
      toast((err && err.message) || 'Could not send a new code. Try again.', { type: 'warn' });
    } finally {
      resendBtn.disabled = false;
      resendBtn.textContent = oldText;
    }
  });
  el.querySelector('[data-login-back]')?.addEventListener('click', () => {
    modal.close();
    openAuthModal('login', email);
  });
}

function openAuthModal(initialTab = 'login', prefillEmail = '') {
  const modal = openModal({
    title: 'Welcome to Tempo',
    subtitle: 'Log in or create an account to sync your planner across devices',
    size: 'md',
    className: 'modal-auth',
    body: authMarkup(),
  });
  const el = modal.el;
  const tabs = Array.from(el.querySelectorAll('[data-auth-tab]'));
  const panes = Array.from(el.querySelectorAll('[data-pane]'));
  const policyPanel = el.querySelector('#auth-policy-panel');

  function setTab(name) {
    tabs.forEach((btn) => {
      const on = btn.dataset.authTab === name;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    panes.forEach((pane) => {
      pane.hidden = pane.dataset.pane !== name;
    });
    if (policyPanel) policyPanel.hidden = true;
    const first = el.querySelector(`[data-pane="${name}"] input`);
    if (first) setTimeout(() => first.focus(), 40);
  }

  tabs.forEach((btn) => btn.addEventListener('click', () => setTab(btn.dataset.authTab)));
  setTab(initialTab);

  const loginForm = el.querySelector('#login-form');
  const signupForm = el.querySelector('#signup-form');
  const loginBtn = loginForm.querySelector('button[type="submit"]');
  const signupBtn = signupForm.querySelector('button[type="submit"]');
  if (prefillEmail) loginForm.elements.email.value = prefillEmail;

  el.querySelector('[data-forgot]')?.addEventListener('click', () => {
    const email = loginForm.elements.email.value.trim();
    modal.close();
    openForgotPasswordModal(email);
  });

  el.querySelectorAll('form input').forEach((input) => {
    input.addEventListener('input', () => {
      const form = input.closest('form');
      if (!form) return;
      input.removeAttribute('aria-invalid');
      const box = form.querySelector('[data-form-error]');
      if (box) {
        box.hidden = true;
        box.textContent = '';
      }
    });
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    showFormError(loginForm, null);
    const check = validateLogin({
      email: loginForm.elements.email.value,
      password: loginForm.elements.password.value,
    });
    if (check.error) {
      showFormError(loginForm, check.error);
      return;
    }
    setButtonBusy(loginBtn, true, 'Logging in…');
    try {
      const result = await signIn(check.values);
      if (result && result.requires2FA) {
        setButtonBusy(loginBtn, false);
        modal.close();
        openLoginCodeModal({ challengeId: result.challengeId, email: result.email });
        return;
      }
      const session = result.session;
      modal.close();
      toast(`Welcome back, ${session.user.display_name}`, { type: 'success' });
      await waitForInitialSync();
      redirectToApp();
    } catch (err) {
      showFormError(loginForm, { field: '', message: (err && err.message) || 'Could not log in. Try again.' });
      setButtonBusy(loginBtn, false);
    }
  });

  signupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    showFormError(signupForm, null);
    const successBox = signupForm.querySelector('[data-form-success]');
    if (successBox) successBox.hidden = true;
    const check = validateSignup({
      name: signupForm.elements.name.value,
      email: signupForm.elements.email.value,
      password: signupForm.elements.password.value,
      confirm: signupForm.elements.confirm.value,
      terms: signupForm.elements.terms.checked,
      privacy: signupForm.elements.privacy.checked,
    });
    if (check.error) {
      showFormError(signupForm, check.error);
      return;
    }
    setButtonBusy(signupBtn, true, 'Creating account…');
    try {
      const result = await signUp({
        email: check.values.email,
        password: check.values.password,
        displayName: check.values.name,
        termsAccepted: check.values.termsAccepted,
        privacyAccepted: check.values.privacyAccepted,
      });
      if (result.needsConfirmation) {
        setButtonBusy(signupBtn, false);
        if (successBox) {
          successBox.hidden = false;
          successBox.textContent = 'Account created. Check your email to confirm it, then log in.';
        }
        return;
      }
      modal.close();
      toast(`Welcome, ${result.session.user.display_name}`, { type: 'success' });
      await waitForInitialSync();
      redirectToApp();
    } catch (err) {
      showFormError(signupForm, { field: '', message: (err && err.message) || 'Could not create the account. Try again.' });
      setButtonBusy(signupBtn, false);
    }
  });

  el.querySelectorAll('[data-google]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const form = btn.closest('[data-pane]')?.querySelector('form');
      showFormError(form, null);
      setButtonBusy(btn, true, 'Opening Google…');
      try {
        await signInWithGoogle();
      } catch (err) {
        setButtonBusy(btn, false);
        const message = (err && err.message) || 'Could not start Google sign-in.';
        if (form) showFormError(form, { field: '', message });
        else toast(message, { type: 'warn' });
      }
    });
  });

  el.querySelectorAll('[data-policy]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      showPolicy(policyPanel, btn.dataset.policy);
    });
  });
}

function timeAgo(ts) {
  const seconds = Math.max(0, Math.round((Date.now() - Number(ts || 0)) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function syncShortLabel(info) {
  if (info.status === 'syncing') return 'Syncing…';
  if (info.status === 'saving') return 'Saving changes…';
  if (info.status === 'paused') return 'Sync paused';
  if (info.status === 'error') return 'Sync error';
  if (info.status === 'synced') return info.lastSyncedAt ? `Synced ${timeAgo(info.lastSyncedAt)}` : 'Synced';
  return 'Not signed in';
}

function syncLongLabel(info) {
  if (info.status === 'syncing') return 'Syncing your planner…';
  if (info.status === 'saving') return 'Saving changes…';
  if (info.status === 'paused') return 'Sync paused. Press Sync now to choose which data to keep.';
  if (info.status === 'error') return `Sync failed${info.error ? `: ${info.error}` : ''}. Press Sync now to retry.`;
  if (info.status === 'synced') return info.lastSyncedAt ? `Synced ${timeAgo(info.lastSyncedAt)}` : 'Synced';
  return 'Not signed in';
}

function avatarMarkup(user, extraClass = '') {
  const cls = extraClass ? `account-avatar ${extraClass}` : 'account-avatar';
  const url = String((user && user.avatar_url) || '').trim();
  if (/^https?:\/\//i.test(url)) {
    return `<span class="${cls}"><img src="${esc(url)}" alt="" referrerpolicy="no-referrer" loading="lazy"></span>`;
  }
  return `<span class="${cls}">${USER_ICON}</span>`;
}

function renderAccountButton() {
  const btn = document.getElementById('accountBtn');
  if (!btn) return;
  const session = getSession();
  const info = getSyncInfoState();
  if (!session || !session.user) {
    btn.classList.remove('is-signed-in');
    btn.innerHTML = `${avatarMarkup(null)}<span class="account-label">Sign in</span>`;
    btn.title = 'Sign in or sign up to sync across devices';
    btn.setAttribute('aria-label', 'Sign in or sign up');
    return;
  }
  const name = session.user.display_name || session.user.email || 'Account';
  const label = syncShortLabel(info);
  btn.classList.add('is-signed-in');
  btn.innerHTML = `${avatarMarkup(session.user)}<span class="account-label">${esc(name)}</span><span class="sync-dot is-${esc(info.status)}" title="${esc(label)}"></span>`;
  btn.title = `${name} · ${session.user.email} · ${label}`;
  btn.setAttribute('aria-label', `Account menu for ${name}`);
}

function openAccountModal() {
  const session = getSession();
  if (!session || !session.user) return;
  const info = getSyncInfoState();
  const name = session.user.display_name || 'Tempo user';
  let stop = () => {};
  const modal = openModal({
    title: 'Account',
    subtitle: 'Your planner syncs across your devices',
    size: 'sm',
    className: 'modal-account',
    body: `
      <div class="account-card">
        ${avatarMarkup(session.user, 'account-avatar-lg')}
        <div class="account-info">
          <strong>${esc(name)}</strong>
          <span>${esc(session.user.email)}</span>
        </div>
      </div>
      <div class="account-sync-row">
        <span class="sync-dot is-${esc(info.status)}" data-account-dot></span>
        <span data-account-sync>${esc(syncLongLabel(info))}</span>
      </div>
      <p class="form-row-note account-note">Changes save to the cloud automatically. Up to 7 daily backups are kept on this device and in your account.</p>`,
    footer: `<button type="button" class="btn btn-ghost" data-logout>Log out</button>
             <button type="button" class="btn btn-primary" data-sync-now>Sync now</button>`,
    onClose: () => stop(),
  });
  stop = onSyncChange((next) => {
    if (!modal.el.isConnected) {
      stop();
      return;
    }
    const dot = modal.el.querySelector('[data-account-dot]');
    const label = modal.el.querySelector('[data-account-sync]');
    if (dot) dot.className = `sync-dot is-${next.status}`;
    if (label) label.textContent = syncLongLabel(next);
  });
  const syncBtn = modal.el.querySelector('[data-sync-now]');
  syncBtn.addEventListener('click', async () => {
    if (syncBtn.disabled) return;
    setButtonBusy(syncBtn, true, 'Syncing…');
    try {
      await syncNow();
    } finally {
      setButtonBusy(syncBtn, false);
    }
  });
  modal.el.querySelector('[data-logout]').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Log out?',
      message: 'Your planner stays on this device. Log in again to sync new changes.',
      confirmText: 'Log out',
    });
    if (!ok) return;
    await signOut();
    toast('Logged out', { type: 'info' });
  });
}

export function initAccount() {
  const btn = document.getElementById('accountBtn');
  if (btn) {
    btn.addEventListener('click', () => {
      if (getSession()) openAccountModal();
      else openAuthModal('login');
    });
  }
  onAuthChange(renderAccountButton);
  onSyncChange(renderAccountButton);
  renderAccountButton();
  initAuth().then((result) => {
    if (result && result.error) {
      toast(result.error.message, { type: 'warn', duration: 6000 });
    } else if (result && result.session) {
      toast(`Signed in as ${result.session.user.display_name}`, { type: 'success' });
    } else if (result && result.reset) {
      openRecoveryModal(result.reset);
    } else if (result && result.login2fa) {
      openLoginCodeModal(result.login2fa);
    }
    renderAccountButton();
  }).catch((err) => {
    console.error('Auth init failed', err);
  });
}
