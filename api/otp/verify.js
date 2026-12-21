const { parseBody, normalizeEmail, isValidEmail, verifyOtp } = require('../../lib/otp');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = parseBody(req);
    const email = normalizeEmail(body.email);
    const otp = body.otp;

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Enter a valid email address.' });
    }

    await verifyOtp(email, 'login', otp);
    return res.status(200).json({ ok: true });
  } catch (error) {
    return res.status(error.status || 500).json({
      error: error.message || 'Could not verify code.'
    });
  }
};
