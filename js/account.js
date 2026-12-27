/* Topbar account button, signup/login modal, and account panel. */

import {
  getSession, onAuthChange, initAuth, signUp, signIn, signOut, signInWithGoogle,
  redirectToApp, requestPasswordReset, confirmPasswordReset, passwordError,
  verifyLoginCode, resendLoginCode, cancelPendingLogin,
} from './auth.js?v=10';
import { getSyncInfoState, onSyncChange, syncNow, waitForInitialSync } from './sync.js?v=10';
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
      <p>Your password is handled by Supabase Auth. Tempo does not see or store your password in readable form. Password reset links are sent by email through EmailJS. Password change alerts are sent by Supabase. When two-factor authentication is on, our server makes a 6-digit login code and sends it with EmailJS. The code is not shown in your browser. After you pass two-factor login, this device is saved as a trusted device so you do not need a code again. You can remove it in Settings under My devices. Trusted devices are removed after suspicious activity, such as a password reset or too many wrong codes. You can turn two-factor authentication on or off in Settings.</p>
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
          <input type="checkbox" id="signup-terms" name="terms" required aria-required="true">
          <span><label for="signup-terms">I accept the Terms of Service.</label> <button type="button" class="link-btn" data-policy="terms">Read</button></span>
        </div>
        <div class="auth-check">
          <input type="checkbox" id="signup-privacy" name="privacy" required aria-required="true">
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

export function openForgotPasswordModal(prefillEmail = '') {
  let email = cleanText(prefillEmail).toLowerCase();
  const modal = openModal({
    title: 'Reset your password',
    subtitle: 'We will email you a link to set a new password',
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
          <button type="submit" class="btn btn-primary btn-block">Send reset link</button>
        </form>
        <p class="auth-fine">Open the link in the email to choose a new password. The link works for 10 minutes. Check your spam folder if you do not see it.</p>
      </div>
      <div class="forgot-step" data-step="2" hidden>
        <p class="form-row-note">If an account exists for <strong data-forgot-email>${esc(email)}</strong>, a reset link is on its way. Open the link to choose a new password. The link works for 10 minutes.</p>
        <div class="forgot-links">
          <button type="button" class="link-btn" data-forgot-resend>Resend link</button>
          <button type="button" class="link-btn" data-forgot-back>Use another email</button>
        </div>
      </div>`,
  });
  const el = modal.el;
  const steps = Array.from(el.querySelectorAll('[data-step]'));
  const requestForm = el.querySelector('#forgot-request-form');
  const requestBtn = requestForm.querySelector('button[type="submit"]');
  const resendBtn = el.querySelector('[data-forgot-resend]');
  const emailLabel = el.querySelector('[data-forgot-email]');

  function showStep(n) {
    steps.forEach((s) => {
      s.hidden = s.dataset.step !== String(n);
    });
    const first = el.querySelector(`[data-step="${n}"] input`);
    if (first) setTimeout(() => first.focus(), 40);
  }

  requestForm.elements.email.addEventListener('input', () => {
    requestForm.elements.email.removeAttribute('aria-invalid');
    showFormError(requestForm, null);
  });

  requestForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    showFormError(requestForm, null);
    const value = cleanText(requestForm.elements.email.value).toLowerCase();
    if (!value || value.length > 254 || !EMAIL_RE.test(value)) {
      showFormError(requestForm, { field: 'email', message: 'Enter a valid email address.' });
      return;
    }
    setButtonBusy(requestBtn, true, 'Sending link…');
    try {
      await requestPasswordReset(value);
      email = value;
      if (emailLabel) emailLabel.textContent = email;
      showStep(2);
    } catch (err) {
      showFormError(requestForm, { field: '', message: (err && err.message) || 'Could not send the email. Try again.' });
    } finally {
      setButtonBusy(requestBtn, false);
    }
  });

  resendBtn?.addEventListener('click', async () => {
    if (resendBtn.disabled) return;
    resendBtn.disabled = true;
    const oldText = resendBtn.textContent;
    resendBtn.textContent = 'Sending…';
    try {
      await requestPasswordReset(email);
      toast('If that email has an account, a new link was sent', { type: 'info' });
    } catch (err) {
      toast((err && err.message) || 'Could not send the email. Try again.', { type: 'warn' });
    } finally {
      resendBtn.disabled = false;
      resendBtn.textContent = oldText;
    }
  });

  el.querySelector('[data-forgot-back]')?.addEventListener('click', () => {
    requestForm.elements.email.value = email;
    showFormError(requestForm, null);
    showStep(1);
  });
}

function openRecoveryModal(reset) {
  const email = (reset && reset.email) || '';
  const token = (reset && reset.token) || '';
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
      await confirmPasswordReset(email, token, password);
      await signOut();
      modal.close();
      toast('Password changed. Log in with your new password.', { type: 'success', duration: 5000 });
      openAuthModal('login', email, 'Password changed. Log in again with your new password.');
    } catch (err) {
      showFormError(form, { field: '', message: (err && err.message) || 'Could not change the password. Try again.' });
      setButtonBusy(btn, false);
    }
  });
}

function openLoginCodeModal(pending, options = {}) {
  const email = cleanText(pending && pending.email).toLowerCase();
  const modal = openModal({
    title: 'Enter your login code',
    subtitle: `We sent a 6-digit code to ${email || 'your email'}`,
    size: 'md',
    className: 'modal-auth modal-login-code',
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
      </div>
      <p class="form-row-note login-code-note">Our server checks the code. The code is not shown in this browser. If you did not get the email, check your spam folder, then press Resend code.</p>`,
    onClose: () => {
      clearInterval(resendTimer);
      cancelPendingLogin();
    },
  });
  const el = modal.el;
  const form = el.querySelector('#login-code-form');
  const btn = form.querySelector('button[type="submit"]');
  const input = form.elements.code;
  const resendBtn = el.querySelector('[data-login-resend]');
  let resendReadyAt = Date.now() + 30000;
  const updateResend = () => {
    if (!resendBtn) return;
    const waitMs = resendReadyAt - Date.now();
    if (waitMs > 0) {
      resendBtn.disabled = true;
      resendBtn.textContent = `Resend code (${Math.ceil(waitMs / 1000)}s)`;
    } else {
      resendBtn.disabled = false;
      resendBtn.textContent = 'Resend code';
    }
  };
  updateResend();
  const resendTimer = setInterval(updateResend, 250);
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
      const session = await verifyLoginCode(code);
      modal.close();
      toast(`Welcome back, ${session.user.display_name}`, { type: 'success' });
      await waitForInitialSync();
      if (typeof options.onSuccess === 'function') await options.onSuccess(session);
      else redirectToApp();
    } catch (err) {
      showFormError(form, { field: '', message: (err && err.message) || 'Code is not correct or has expired.' });
      setButtonBusy(btn, false);
    }
  });
  resendBtn?.addEventListener('click', async () => {
    if (resendBtn.disabled) return;
    resendBtn.disabled = true;
    resendBtn.textContent = 'Sending…';
    try {
      await resendLoginCode();
      resendReadyAt = Date.now() + 30000;
      toast('A new login code is on its way', { type: 'info' });
    } catch (err) {
      const message = (err && err.message) || 'Could not send a new code. Try again.';
      const wait = /Wait (\d+) seconds/.exec(message);
      if (wait) resendReadyAt = Date.now() + Number(wait[1]) * 1000;
      toast(message, { type: 'warn' });
    } finally {
      updateResend();
    }
  });
  el.querySelector('[data-login-back]')?.addEventListener('click', () => {
    cancelPendingLogin();
    modal.close();
    openAuthModal('login', email);
  });
}

export function openAuthModal(initialTab = 'login', prefillEmail = '', notice = '', options = {}) {
  const modal = openModal({
    title: 'Welcome to Tempo',
    subtitle: notice || 'Log in or create an account to sync your planner across devices',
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
  const termBox = signupForm.elements.terms;
  const privacyBox = signupForm.elements.privacy;
  const googleSignupBtn = el.querySelector('[data-pane="signup"] [data-google]');
  const signupConsentOk = () => !!(termBox && termBox.checked && privacyBox && privacyBox.checked);
  const syncSignupConsent = () => {
    const blocked = !signupConsentOk();
    if (signupBtn) signupBtn.disabled = blocked || !!signupBtn.dataset.label;
    if (googleSignupBtn) googleSignupBtn.disabled = blocked || !!googleSignupBtn.dataset.label;
  };
  termBox?.addEventListener('change', syncSignupConsent);
  privacyBox?.addEventListener('change', syncSignupConsent);
  syncSignupConsent();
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
        openLoginCodeModal({ email: result.email }, options);
        return;
      }
      const session = result.session;
      modal.close();
      toast(`Welcome back, ${session.user.display_name}`, { type: 'success' });
      await waitForInitialSync();
      if (typeof options.onSuccess === 'function') await options.onSuccess(session);
      else redirectToApp();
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
      syncSignupConsent();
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
        syncSignupConsent();
        if (successBox) {
          successBox.hidden = false;
          successBox.textContent = 'Account created. Check your email to confirm it, then log in.';
        }
        return;
      }
      modal.close();
      toast(`Welcome, ${result.session.user.display_name}`, { type: 'success' });
      await waitForInitialSync();
      if (typeof options.onSuccess === 'function') await options.onSuccess(result.session);
      else redirectToApp();
    } catch (err) {
      showFormError(signupForm, { field: '', message: (err && err.message) || 'Could not create the account. Try again.' });
      setButtonBusy(signupBtn, false);
      syncSignupConsent();
    }
  });

  el.querySelectorAll('[data-google]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const pane = btn.closest('[data-pane]');
      const form = pane?.querySelector('form');
      showFormError(form, null);
      if (pane && pane.dataset.pane === 'signup') {
        if (!termBox?.checked) {
          showFormError(signupForm, { field: 'terms', message: 'You must agree to the Terms of Service.' });
          return;
        }
        if (!privacyBox?.checked) {
          showFormError(signupForm, { field: 'privacy', message: 'You must agree to the Privacy Policy to create an account.' });
          return;
        }
      }
      setButtonBusy(btn, true, 'Opening Google…');
      try {
        await signInWithGoogle();
      } catch (err) {
        setButtonBusy(btn, false);
        syncSignupConsent();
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
  if (/^(https?:\/\/|data:image\/)/i.test(url)) {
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
  const finishAuthInit = async (result) => {
    if (result && result.error) {
      toast(result.error.message, { type: 'warn', duration: 6000 });
    } else if (result && result.session) {
      toast(`Signed in as ${result.session.user.display_name}`, { type: 'success' });
    } else if (result && result.resetToken) {
      await signOut();
      openRecoveryModal(result.resetToken);
    }
    renderAccountButton();
  };
  initAuth().then(finishAuthInit).catch((err) => {
    console.error('Auth init failed', err);
  });
  // A reset link opened in the same tab only changes the hash, so watch for it.
  window.addEventListener('hashchange', () => {
    if (!/[#&]reset_token=/.test(window.location.hash)) return;
    initAuth().then(finishAuthInit).catch((err) => {
      console.error('Auth init failed', err);
    });
  });
}
