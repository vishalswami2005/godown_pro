const { getAuth, parseBody, normalizeEmail, isValidEmail, verifyOtp } = require('../../lib/otp');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = parseBody(req);
    const email = normalizeEmail(body.email);
    const otp = body.otp;
    const password = String(body.password || '');

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Enter a valid email address.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    await verifyOtp(email, 'reset', otp);
    const auth = getAuth();
    const user = await auth.getUserByEmail(email);
    await auth.updateUser(user.uid, { password });

    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error('Password reset error:', error);
    return res.status(error.status || 500).json({
      error: error.message || 'Could not reset password.'
    });
  }
};
