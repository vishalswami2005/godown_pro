const { normalizeEmail, validEmail, readJsonBody, getAuth, consumeOtp, methodNotAllowed, sendError, HttpError } = require('../../lib/otp');

module.exports = async function handler(req, res) {
  if (methodNotAllowed(req, res)) return;
  const body = readJsonBody(req);
  const email = normalizeEmail(body.email);
  const code = String(body.otp || '').trim();
  const password = String(body.password || '');
  if (!validEmail(email)) return res.status(400).json({ error: 'A valid email is required.' });
  if (password.length < 6 || password.length > 128) return res.status(400).json({ error: 'Choose a password between 6 and 128 characters.' });

  try {
    let user;
    try {
      user = await getAuth().getUserByEmail(email);
    } catch (error) {
      if (error && error.code === 'auth/user-not-found') throw new HttpError(400, 'The reset code or account is invalid. Request a new code and try again.');
      throw error;
    }
    await consumeOtp(email, 'reset', code);
    await getAuth().updateUser(user.uid, { password });
    return res.status(200).json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
};
