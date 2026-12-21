const crypto = require('crypto');
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');

const OTP_TTL_MS = 10 * 60 * 1000;
const RESEND_MS = 60 * 1000;
const MAX_TRIES = 5;
const COLLECTION = '_godownEmailOtp';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function validEmail(email) {
  return email.length < 255 && /^\S+@\S+\.\S+$/.test(email);
}

function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
}

function getAdminApp() {
  if (admin.apps.length) return admin.app();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new HttpError(500, 'Server Firebase credentials are not configured.');
  let serviceAccount;
  try {
    serviceAccount = JSON.parse(raw);
  } catch {
    throw new HttpError(500, 'FIREBASE_SERVICE_ACCOUNT must contain valid JSON.');
  }
  if (serviceAccount.private_key) serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
  return admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}

function getDb() {
  return getAdminApp() && admin.firestore();
}

function getAuth() {
  return getAdminApp() && admin.auth();
}

function getOtpSecret() {
  const secret = process.env.OTP_SECRET;
  if (!secret || secret.length < 32) throw new HttpError(500, 'OTP_SECRET must be set to at least 32 characters.');
  return secret;
}

function otpDocId(email, purpose) {
  return crypto.createHash('sha256').update(purpose + ':' + email).digest('hex');
}

function otpDigest(email, purpose, code, expiresAt) {
  return crypto.createHmac('sha256', getOtpSecret())
    .update(email + '|' + purpose + '|' + code + '|' + expiresAt)
    .digest('hex');
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function getMailer() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !Number.isFinite(port) || !user || !pass) {
    throw new HttpError(500, 'SMTP_HOST, SMTP_PORT, SMTP_USER, and SMTP_PASS must be configured.');
  }
  return nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } });
}

async function enforceIpLimit(req, purpose) {
  const db = getDb();
  const forwarded = req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip']);
  const ip = String(forwarded || (req.socket && req.socket.remoteAddress) || 'unknown').split(',')[0].trim();
  const key = crypto.createHash('sha256').update(ip).digest('hex');
  const ref = db.collection('_godownOtpIpRate').doc(key);
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const limit = purpose === 'reset' ? 8 : 20;

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const old = snapshot.exists ? snapshot.data() : null;
    const windowStart = Number(old && old.windowStart || 0);
    const count = old && now - windowStart < windowMs ? Number(old.count || 0) : 0;
    if (count >= limit) throw new HttpError(429, 'Too many code requests from this connection. Wait 15 minutes and try again.');
    transaction.set(ref, { windowStart: count ? windowStart : now, count: count + 1, purpose, updatedAt: now });
  });
}

async function sendOtp(email, purpose) {
  const db = getDb();
  const ref = db.collection(COLLECTION).doc(otpDocId(email, purpose));
  const now = Date.now();
  const expiresAt = now + OTP_TTL_MS;
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const digest = otpDigest(email, purpose, code, expiresAt);

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const old = snapshot.exists ? snapshot.data() : null;
    if (old && now - Number(old.sentAt || 0) < RESEND_MS) {
      throw new HttpError(429, 'Wait 60 seconds before requesting another code.');
    }
    transaction.set(ref, { purpose, digest, expiresAt, sentAt: now, tries: 0 });
  });

  const subject = purpose === 'reset' ? 'Reset your Godown Pro password' : 'Your Godown Pro sign-in code';
  const text = `Your Godown Pro ${purpose === 'reset' ? 'password reset' : 'sign-in'} code is ${code}. It expires in 10 minutes. If you did not request it, ignore this email.`;
  const html = `<p>Your Godown Pro ${purpose === 'reset' ? 'password reset' : 'sign-in'} code is:</p><h2 style="letter-spacing:6px">${code}</h2><p>It expires in 10 minutes. If you did not request it, ignore this email.</p>`;
  try {
    await getMailer().sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to: email, subject, text, html });
  } catch (error) {
    await ref.delete().catch(() => {});
    console.error('OTP email delivery failed:', error && error.message ? error.message : error);
    throw new HttpError(502, 'Could not send the email. Check the SMTP settings and try again.');
  }
}

async function consumeOtp(email, purpose, code) {
  if (!/^\d{6}$/.test(String(code || ''))) throw new HttpError(401, 'Enter the six-digit code from the email.');
  const db = getDb();
  const ref = db.collection(COLLECTION).doc(otpDocId(email, purpose));
  const now = Date.now();
  let result;

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) {
      result = { status: 400, message: 'Code expired or not found. Request a new code.' };
      return;
    }
    const record = snapshot.data();
    if (Number(record.expiresAt || 0) < now) {
      transaction.delete(ref);
      result = { status: 400, message: 'Code expired. Request a new code.' };
      return;
    }
    if (Number(record.tries || 0) >= MAX_TRIES) {
      transaction.delete(ref);
      result = { status: 429, message: 'Too many incorrect codes. Request a new code.' };
      return;
    }
    const expected = otpDigest(email, purpose, String(code), Number(record.expiresAt));
    if (!safeEqualHex(record.digest, expected)) {
      transaction.update(ref, { tries: Number(record.tries || 0) + 1 });
      result = { status: 401, message: `Incorrect code. ${MAX_TRIES - Number(record.tries || 0) - 1} tries left.` };
      return;
    }
    transaction.delete(ref);
    result = { ok: true };
  });

  if (!result || !result.ok) throw new HttpError(result ? result.status : 500, result ? result.message : 'Code verification failed.');
}

function methodNotAllowed(req, res) {
  if (req.method === 'POST') return false;
  res.setHeader('Allow', 'POST');
  res.status(405).json({ error: 'Method not allowed.' });
  return true;
}

function sendError(res, error) {
  const status = error instanceof HttpError ? error.status : 500;
  if (!(error instanceof HttpError)) console.error('OTP API error:', error && error.message ? error.message : error);
  res.status(status).json({ error: error instanceof HttpError ? error.message : 'Request failed. Check server configuration.' });
}

module.exports = { HttpError, normalizeEmail, validEmail, readJsonBody, getAuth, getDb, enforceIpLimit, sendOtp, consumeOtp, methodNotAllowed, sendError };
