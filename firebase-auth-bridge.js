// Cross-device Firebase auth with a required email OTP at every password sign-in.
// Password reset also requires a one-time code. Load after the main app's inline module.
import { firebaseConfig } from './firebase-config.js';

const FIREBASE_VERSION = '11.6.1';
const FIREBASE_BASE = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/`;
const LOCAL_ACCOUNTS_KEY = 'godown:accounts';
const AUTH_APP_NAME = 'godown-auth-bridge';

let firebaseServicesPromise = null;
let lastConfigKey = '';
let submitBusy = false;
let pendingAuth = null;
let pendingResetEmail = null;
let resendCooldownTimer = null;
let resendCooldownUntil = 0;

function byId(id) {
  return document.getElementById(id);
}

function showError(message) {
  const box = byId('authErrorBox');
  if (!box) return;
  box.textContent = message;
  box.classList.remove('hidden');
}

function clearError() {
  const box = byId('authErrorBox');
  if (box) box.classList.add('hidden');
}

function setStatus(message) {
  const status = byId('authFlowStatus');
  if (!status) return;
  status.textContent = message;
  status.classList.toggle('hidden', !message);
}

function readAccounts() {
  try {
    const accounts = JSON.parse(localStorage.getItem(LOCAL_ACCOUNTS_KEY) || '{}');
    return accounts && typeof accounts === 'object' ? accounts : {};
  } catch {
    return {};
  }
}

function localAccount(email) {
  return readAccounts()[email] || null;
}

function removeLocalMirror(email) {
  const accounts = readAccounts();
  if (Object.prototype.hasOwnProperty.call(accounts, email)) {
    delete accounts[email];
    try { localStorage.setItem(LOCAL_ACCOUNTS_KEY, JSON.stringify(accounts)); } catch { /* ignore */ }
  }
}

function fnvHash(password, salt) {
  let hash = 2166136261;
  const value = salt + password;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return 'fnv$' + hash.toString(16);
}

async function pbkdf2Hash(password, salt) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: encoder.encode(salt), iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return 'pbkdf2$' + Array.from(new Uint8Array(bits), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function verifyLocalPassword(password, account) {
  if (!account || !account.hash || typeof account.salt !== 'string') return false;
  if (account.hash.startsWith('fnv$')) return fnvHash(password, account.salt) === account.hash;
  if (!account.hash.startsWith('pbkdf2$')) return false;
  try {
    const hash = await pbkdf2Hash(password, account.salt);
    return hash === account.hash;
  } catch {
    return false;
  }
}

async function saveLocalMirror(email, password, name) {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = Array.from(saltBytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const hash = await pbkdf2Hash(password, salt);
  const accounts = readAccounts();
  accounts[email] = { name: name || email.split('@')[0], salt, hash };
  localStorage.setItem(LOCAL_ACCOUNTS_KEY, JSON.stringify(accounts));
}

function saveCloudConfigForAccount(email, config) {
  localStorage.setItem('godown:cloudConfig:' + email, JSON.stringify(config));
}

function configIsReady(config) {
  return !!(
    config &&
    typeof config.apiKey === 'string' && !config.apiKey.startsWith('YOUR_') &&
    typeof config.authDomain === 'string' && !config.authDomain.startsWith('YOUR_') &&
    typeof config.projectId === 'string' && !config.projectId.startsWith('YOUR_') &&
    typeof config.appId === 'string' && !config.appId.startsWith('YOUR_')
  );
}

async function getFirebaseServices(config) {
  const cfgKey = `${config.projectId || ''}|${config.appId || ''}`;
  if (!firebaseServicesPromise || lastConfigKey !== cfgKey) {
    lastConfigKey = cfgKey;
    firebaseServicesPromise = Promise.all([
      import(FIREBASE_BASE + 'firebase-app.js'),
      import(FIREBASE_BASE + 'firebase-auth.js')
    ]).then(async ([appModule, authModule]) => {
      const existing = appModule.getApps().find((app) => app.name === AUTH_APP_NAME);
      const app = existing || appModule.initializeApp(config, AUTH_APP_NAME);
      const auth = authModule.getAuth(app);
      if (authModule.setPersistence && authModule.browserSessionPersistence) {
        try { await authModule.setPersistence(auth, authModule.browserSessionPersistence); } catch { /* ignore */ }
      }
      return { app, auth, authModule };
    }).catch((error) => {
      firebaseServicesPromise = null;
      lastConfigKey = '';
      throw error;
    });
  }
  return firebaseServicesPromise;
}

function authErrorMessage(error) {
  const code = error && error.code ? error.code : '';
  if (code === 'auth/email-already-in-use') return 'An account already exists for this email. Choose Sign in and use its password.';
  if (code === 'auth/invalid-email') return 'Enter a valid email address.';
  if (code === 'auth/weak-password') return 'Choose a stronger password (at least 6 characters).';
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') return 'Email or password is incorrect.';
  if (code === 'auth/too-many-requests') return 'Too many attempts. Wait a little and try again.';
  if (code === 'auth/network-request-failed') return 'Could not reach Firebase. Check your internet connection.';
  if (code === 'auth/operation-not-allowed') return 'Enable Email/Password sign-in in Firebase Authentication.';
  return error && error.message ? error.message : 'Authentication failed.';
}

function apiErrorMessage(error) {
  if (error && error.message) return error.message;
  return 'The request failed. Check the internet connection and server settings.';
}

async function postApi(path, payload) {
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  let result = {};
  try { result = await response.json(); } catch { /* handled below */ }
  if (!response.ok) {
    const error = new Error(result.error || `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return result;
}

function syntheticSubmitEvent() {
  return { preventDefault() {} };
}

async function runOriginalSubmit(mode, email, password, name, confirmPassword = password) {
  if (typeof window.__godownLocalAuthSubmit !== 'function') {
    throw new Error('The existing Godown Pro login code did not load. Reload the page and try again.');
  }
  if (typeof window.setAuthTab === 'function') window.setAuthTab(mode);
  byId('authEmail').value = email;
  byId('authPassword').value = password;
  if (byId('authName')) byId('authName').value = name || '';
  if (byId('authPassword2')) byId('authPassword2').value = mode === 'signup' ? confirmPassword : '';
  return window.__godownLocalAuthSubmit(syntheticSubmitEvent());
}

function showOtpPanel(kind, email, message) {
  const panel = byId('authOtpPanel');
  const tabs = byId('authTabs');
  const code = byId('authOtpCode');
  const resetFields = byId('authResetPasswordFields');
  const emailField = byId('authEmail');
  const passwordField = byId('authPassword')?.closest('.field');
  const confirmField = byId('signupConfirmGroup');
  const nameField = byId('signupNameGroup');
  const signupHint = byId('signupHint');

  if (!panel || !code) return;
  panel.classList.remove('hidden');
  tabs?.classList.add('hidden');
  byId('authForgotPassword')?.classList.add('hidden');
  byId('authOtpEmailLabel').textContent = email;
  byId('authOtpMessage').textContent = message;
  byId('authSubmitBtn').textContent = kind === 'reset' ? 'Reset password' : 'Verify email code';
  code.required = true;
  code.value = '';
  if (emailField) emailField.readOnly = true;
  // Hide credential fields during both login and reset OTP steps so inputs cannot drift mid-flow
  passwordField?.classList.add('hidden');
  if (byId('authPassword')) byId('authPassword').required = false;
  confirmField?.classList.add('hidden');
  if (byId('authPassword2')) byId('authPassword2').required = false;
  nameField?.classList.add('hidden');
  signupHint?.classList.add('hidden');
  byId('pwMeter')?.classList.add('hidden');
  if (resetFields) {
    resetFields.classList.toggle('hidden', kind !== 'reset');
    for (const id of ['authResetNewPassword', 'authResetConfirmPassword']) {
      const input = byId(id);
      if (input) input.required = kind === 'reset';
    }
  }
  setStatus('');
  clearError();
}

function stopResendCooldown() {
  if (resendCooldownTimer) {
    clearInterval(resendCooldownTimer);
    resendCooldownTimer = null;
  }
  resendCooldownUntil = 0;
  const btn = byId('authOtpResend');
  if (btn) {
    btn.disabled = false;
    btn.textContent = 'Resend code';
  }
}

function startResendCooldown(seconds = 30) {
  stopResendCooldown();
  resendCooldownUntil = Date.now() + seconds * 1000;
  const btn = byId('authOtpResend');
  if (!btn) return;
  const tick = () => {
    const left = Math.ceil((resendCooldownUntil - Date.now()) / 1000);
    if (left <= 0) {
      stopResendCooldown();
      return;
    }
    btn.disabled = true;
    btn.textContent = `Resend in ${left}s`;
  };
  tick();
  resendCooldownTimer = setInterval(tick, 1000);
}

function restoreAuthForm(mode = 'login') {
  pendingAuth = null;
  pendingResetEmail = null;
  stopResendCooldown();
  byId('authOtpPanel')?.classList.add('hidden');
  byId('authTabs')?.classList.remove('hidden');
  byId('authForgotPassword')?.classList.toggle('hidden', mode !== 'login');
  const code = byId('authOtpCode');
  if (code) { code.value = ''; code.required = false; }
  const emailField = byId('authEmail');
  if (emailField) emailField.readOnly = false;
  for (const id of ['authResetNewPassword', 'authResetConfirmPassword']) {
    const input = byId(id);
    if (input) { input.value = ''; input.required = false; }
  }
  const passwordField = byId('authPassword')?.closest('.field');
  passwordField?.classList.remove('hidden');
  if (byId('authPassword')) byId('authPassword').required = true;
  if (typeof window.setAuthTab === 'function') window.setAuthTab(mode);
  setStatus('');
}

async function signOutPending(auth, authModule) {
  try { await authModule.signOut(auth); } catch { /* ignore */ }
}

async function beginPasswordAuth(event) {
  const email = (byId('authEmail')?.value || '').trim().toLowerCase();
  const password = byId('authPassword')?.value || '';
  const name = (byId('authName')?.value || '').trim();
  const confirmation = byId('authPassword2')?.value || '';
  const isSignup = !!byId('tabSignup')?.classList.contains('is-active');

  if (byId('authWebsite')?.value) return showError('Submission blocked.');
  if (!/^\S+@\S+\.\S+$/.test(email)) return showError('Enter a valid email address.');
  if (password.length < 6) return showError('Password must be at least 6 characters.');
  if (isSignup && password !== confirmation) return showError('The two passwords do not match.');
  if (!configIsReady(firebaseConfig)) return showError('Add your Firebase web config to firebase-config.js, then reload this page.');
  if (!navigator.onLine) return showError('Connect to the internet to receive the required email code.');

  const button = byId('authSubmitBtn');
  if (button) button.disabled = true;
  submitBusy = true;
  clearError();
  setStatus('');

  let app;
  let auth;
  let authModule;
  let mustSignOutOnFailure = false;
  let needsRemoteUser = false;
  try {
    saveCloudConfigForAccount(email, firebaseConfig);
    ({ app, auth, authModule } = await getFirebaseServices(firebaseConfig));
    const existingLocal = localAccount(email);
    let continuation;

    if (isSignup && !existingLocal) {
      let credential;
      try {
        credential = await authModule.createUserWithEmailAndPassword(auth, email, password);
        mustSignOutOnFailure = true;
        await authModule.updateProfile(credential.user, { displayName: name || email.split('@')[0] });
        continuation = () => runOriginalSubmit('signup', email, password, name, confirmation);
      } catch (error) {
        if (!error || error.code !== 'auth/email-already-in-use') throw error;
        credential = await authModule.signInWithEmailAndPassword(auth, email, password);
        mustSignOutOnFailure = true;
        continuation = async () => {
          await saveLocalMirror(email, password, credential.user.displayName || name || email.split('@')[0]);
          return runOriginalSubmit('login', email, password, name);
        };
      }
    } else {
      try {
        const credential = await authModule.signInWithEmailAndPassword(auth, email, password);
        mustSignOutOnFailure = true;
        continuation = async () => {
          await saveLocalMirror(email, password, credential.user.displayName || existingLocal?.name || name || email.split('@')[0]);
          return runOriginalSubmit('login', email, password, name);
        };
      } catch (error) {
        // Only migrate legacy local-only accounts when Firebase reports user-not-found (never bypass wrong-password / user-disabled / rate-limit)
        const allowLegacyLocalFallback = error && error.code === 'auth/user-not-found';
        if (!allowLegacyLocalFallback || !existingLocal || !(await verifyLocalPassword(password, existingLocal))) throw error;
        needsRemoteUser = true;
        continuation = () => runOriginalSubmit('login', email, password, name);
      }
    }

    window.GODOWN_OTP_VERIFIED_EMAIL = null;
    window.GODOWN_FIREBASE_AUTH = null;
    try { sessionStorage.removeItem('godown:tabVerified'); } catch { /* ignore */ }
    await postApi('/api/otp/send', { email, purpose: 'login' });
    pendingAuth = { email, password, name, continuation, app, auth, authModule, mustSignOutOnFailure, needsRemoteUser };
    showOtpPanel('login', email, 'Enter the six-digit sign-in code sent to this email address.');
    startResendCooldown(30);
    byId('authOtpCode')?.focus();
  } catch (error) {
    if (mustSignOutOnFailure && auth && authModule) await signOutPending(auth, authModule);
    showError(error.status ? apiErrorMessage(error) : authErrorMessage(error));
  } finally {
    submitBusy = false;
    if (button) button.disabled = false;
  }
}

async function verifyLoginOtp() {
  if (!pendingAuth || submitBusy) return;
  const otp = (byId('authOtpCode')?.value || '').trim();
  if (!/^\d{6}$/.test(otp)) return showError('Enter the 6-digit numeric code sent to your email.');
  const button = byId('authSubmitBtn');
  submitBusy = true;
  if (button) button.disabled = true;
  clearError();
  try {
    await postApi('/api/otp/verify', { email: pendingAuth.email, otp });
    const flow = pendingAuth;
    if (flow.needsRemoteUser && !flow.auth.currentUser) {
      try {
        await flow.authModule.signInWithEmailAndPassword(flow.auth, flow.email, flow.password);
      } catch (error) {
        if (!error || error.code !== 'auth/user-not-found') throw error;
        const created = await flow.authModule.createUserWithEmailAndPassword(flow.auth, flow.email, flow.password);
        if (flow.name) await flow.authModule.updateProfile(created.user, { displayName: flow.name });
      }
    }
    if (!flow.auth.currentUser) throw new Error('Could not establish the Firebase account after OTP verification.');
    pendingAuth = null;
    window.GODOWN_OTP_VERIFIED_EMAIL = flow.email;
    window.GODOWN_FIREBASE_AUTH = { app: flow.app, auth: flow.auth, authModule: flow.authModule, email: flow.email };
    try { sessionStorage.setItem('godown:tabVerified', flow.email); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('godown:otp-verified', { detail: { email: flow.email } }));
    restoreAuthForm('login');
    await flow.continuation();
  } catch (error) {
    showError(error.status ? apiErrorMessage(error) : authErrorMessage(error));
  } finally {
    submitBusy = false;
    if (button) button.disabled = false;
  }
}

async function resendOtp() {
  if (submitBusy || Date.now() < resendCooldownUntil) return;
  const email = pendingResetEmail || (pendingAuth && pendingAuth.email);
  const purpose = pendingResetEmail ? 'reset' : 'login';
  if (!email) return;
  const button = byId('authOtpResend');
  if (button) button.disabled = true;
  clearError();
  try {
    await postApi('/api/otp/send', { email, purpose });
    byId('authOtpMessage').textContent = 'A new code was requested. Check your inbox and spam folder.';
    startResendCooldown(30);
  } catch (error) {
    showError(apiErrorMessage(error));
    if (button) button.disabled = false;
  }
}

async function requestPasswordReset() {
  const email = (byId('authEmail')?.value || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) return showError('Enter your account email first.');
  if (!configIsReady(firebaseConfig)) return showError('Add your Firebase web config to firebase-config.js, then reload this page.');
  if (!navigator.onLine) return showError('Connect to the internet to request a password reset.');

  const button = byId('authForgotPassword');
  if (button) button.disabled = true;
  clearError();
  setStatus('');
  try {
    await postApi('/api/otp/send', { email, purpose: 'reset' });
    pendingResetEmail = email;
    showOtpPanel('reset', email, 'Enter the password reset code sent to this email, then choose a new password.');
    startResendCooldown(30);
    byId('authResetNewPassword')?.focus();
  } catch (error) {
    showError(apiErrorMessage(error));
  } finally {
    if (button) button.disabled = false;
  }
}

async function completePasswordReset() {
  if (!pendingResetEmail || submitBusy) return;
  const otp = (byId('authOtpCode')?.value || '').trim();
  const password = byId('authResetNewPassword')?.value || '';
  const confirmation = byId('authResetConfirmPassword')?.value || '';
  if (!/^\d{6}$/.test(otp)) return showError('Enter the 6-digit numeric reset code.');
  if (password.length < 6) return showError('Choose a new password with at least 6 characters.');
  if (password !== confirmation) return showError('The new passwords do not match.');

  const email = pendingResetEmail;
  const button = byId('authSubmitBtn');
  submitBusy = true;
  if (button) button.disabled = true;
  clearError();
  try {
    await postApi('/api/auth/password-reset', { email, otp, password });
    // Drop any stale local mirror hash so the old password cannot remain cached on this device
    removeLocalMirror(email);
    restoreAuthForm('login');
    if (byId('authEmail')) byId('authEmail').value = email;
    if (byId('authPassword')) byId('authPassword').value = '';
    setStatus('Password reset complete. Sign in with your new password.');
  } catch (error) {
    showError(apiErrorMessage(error));
  } finally {
    submitBusy = false;
    if (button) button.disabled = false;
  }
}

function cancelPendingFlow() {
  const flow = pendingAuth;
  restoreAuthForm('login');
  if (flow && flow.auth && flow.authModule) signOutPending(flow.auth, flow.authModule);
}

function installAuthFlowUi() {
  const submitButton = byId('authSubmitBtn');
  if (!submitButton || byId('authOtpPanel')) return;

  let forgot = byId('authForgotPassword');
  if (!forgot) {
    forgot = document.createElement('button');
    forgot.type = 'button';
    forgot.id = 'authForgotPassword';
    forgot.className = 'w-full text-right text-xs font-semibold text-emerald-700 hover:text-emerald-800 py-1';
    forgot.textContent = 'Forgot password?';
    submitButton.parentNode.insertBefore(forgot, submitButton);
  }
  forgot.addEventListener('click', requestPasswordReset);

  const panel = document.createElement('div');
  panel.id = 'authOtpPanel';
  panel.className = 'hidden space-y-3 mb-3';
  panel.innerHTML = `
    <p class="text-xs text-slate-600">Code sent to <strong id="authOtpEmailLabel"></strong></p>
    <div>
      <label for="authOtpCode" class="block text-xs font-semibold text-slate-600 mb-1">Six-digit email code</label>
      <input id="authOtpCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" placeholder="000000" class="w-full px-3.5 py-2.5 text-base tracking-[0.3em] text-center border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none" />
    </div>
    <div id="authResetPasswordFields" class="hidden space-y-3">
      <div>
        <label for="authResetNewPassword" class="block text-xs font-semibold text-slate-600 mb-1">New password</label>
        <input id="authResetNewPassword" type="password" minlength="6" autocomplete="new-password" placeholder="At least 6 characters" class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none" />
      </div>
      <div>
        <label for="authResetConfirmPassword" class="block text-xs font-semibold text-slate-600 mb-1">Confirm new password</label>
        <input id="authResetConfirmPassword" type="password" minlength="6" autocomplete="new-password" placeholder="Type the new password again" class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none" />
      </div>
    </div>
    <p id="authOtpMessage" class="text-xs text-slate-600" role="status"></p>
    <div class="flex items-center justify-between gap-3">
      <button type="button" id="authOtpResend" class="text-xs font-semibold text-indigo-700 hover:underline">Resend code</button>
      <button type="button" id="authOtpCancel" class="text-xs font-semibold text-slate-600 hover:underline">Cancel</button>
    </div>`;

  const status = document.createElement('p');
  status.id = 'authFlowStatus';
  status.className = 'auth-hint hidden';
  status.setAttribute('role', 'status');

  submitButton.parentNode.insertBefore(panel, submitButton);
  submitButton.parentNode.insertBefore(status, submitButton);

  byId('authOtpResend').addEventListener('click', resendOtp);
  byId('authOtpCancel').addEventListener('click', cancelPendingFlow);
  byId('authEmail')?.addEventListener('input', () => setStatus(''));

  const syncForgotVisibility = () => {
    const isLogin = !!byId('tabLogin')?.classList.contains('is-active');
    if (!pendingAuth && !pendingResetEmail) forgot.classList.toggle('hidden', !isLogin);
  };
  byId('tabLogin')?.addEventListener('click', syncForgotVisibility);
  byId('tabSignup')?.addEventListener('click', syncForgotVisibility);
  syncForgotVisibility();
}

async function crossDeviceSubmit(event) {
  event.preventDefault();
  if (submitBusy) return;
  if (pendingResetEmail) return completePasswordReset();
  if (pendingAuth) return verifyLoginOtp();
  return beginPasswordAuth(event);
}

const previousSubmit = window.handleAuthSubmit;
if (typeof previousSubmit === 'function') {
  window.__godownLocalAuthSubmit = previousSubmit;
  window.handleAuthSubmit = crossDeviceSubmit;
  installAuthFlowUi();
} else {
  console.error('Godown Pro local auth handler was not found. Check that this module is loaded after the main app script.');
}

const previousLogout = window.handleLogout;
if (typeof previousLogout === 'function') {
  window.handleLogout = async function (...args) {
    const session = window.GODOWN_FIREBASE_AUTH;
    window.GODOWN_FIREBASE_AUTH = null;
    window.GODOWN_OTP_VERIFIED_EMAIL = null;
    try { sessionStorage.removeItem('godown:tabVerified'); } catch { /* ignore */ }
    window.dispatchEvent(new Event('godown:logout'));
    if (session && session.auth && session.authModule) await signOutPending(session.auth, session.authModule);
    return previousLogout.apply(this, args);
  };
}
