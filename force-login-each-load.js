// force-login-each-load.js
// Enforces that real (non-demo) accounts cannot auto-restore from localStorage
// in a fresh browser tab/window without completing Password + Email OTP.
// Set window.GODOWN_FORCE_LOGIN_EACH_LOAD = true to also force re-login on F5 refresh.
(function enforceSessionPolicy() {
  try {
    const strictEveryLoad = window.GODOWN_FORCE_LOGIN_EACH_LOAD === true;
    const raw = localStorage.getItem('godown:session');
    if (!raw) return;
    const sess = JSON.parse(raw);
    if (!sess || sess.demo) return;

    const email = String(sess.email || '').trim().toLowerCase();
    const tabVerified = (sessionStorage.getItem('godown:tabVerified') || '').trim().toLowerCase();

    if (strictEveryLoad || !email || tabVerified !== email) {
      localStorage.removeItem('godown:session');
      sessionStorage.removeItem('godown:tabVerified');
    }
  } catch {
    try { localStorage.removeItem('godown:session'); } catch { /* ignore */ }
  }
})();
