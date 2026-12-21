const { normalizeEmail, validEmail, readJsonBody, getAuth, enforceIpLimit, sendOtp, methodNotAllowed, sendError } = require('../../lib/otp');

module.exports = async function handler(req, res) {
  if (methodNotAllowed(req, res)) return;
  const body = readJsonBody(req);
  const email = normalizeEmail(body.email);
  const purpose = body.purpose === 'reset' ? 'reset' : body.purpose === 'login' ? 'login' : '';
  if (!validEmail(email) || !purpose) return res.status(400).json({ error: 'A valid email and purpose (login or reset) are required.' });

  try {
    await enforceIpLimit(req, purpose);
    if (purpose === 'reset') {
      // Avoid disclosing whether an account exists. Return the same response either way.
      try {
        await getAuth().getUserByEmail(email);
      } catch (error) {
        if (error && error.code === 'auth/user-not-found') return res.status(200).json({ ok: true });
        throw error;
      }
    }
    await sendOtp(email, purpose);
    return res.status(200).json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
};
