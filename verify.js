const { normalizeEmail, validEmail, readJsonBody, consumeOtp, methodNotAllowed, sendError } = require('../../lib/otp');

module.exports = async function handler(req, res) {
  if (methodNotAllowed(req, res)) return;
  const body = readJsonBody(req);
  const email = normalizeEmail(body.email);
  const code = String(body.otp || '').trim();
  if (!validEmail(email)) return res.status(400).json({ error: 'A valid email is required.' });

  try {
    await consumeOtp(email, 'login', code);
    return res.status(200).json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
};
