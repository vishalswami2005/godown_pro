// Require the email/password and OTP flow on every fresh page load.
// This removes only the saved session marker; inventory data stays in IndexedDB and Firestore.
try { localStorage.removeItem('godown:session'); } catch { /* storage can be unavailable in some preview contexts */ }
