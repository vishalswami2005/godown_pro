const crypto = require('crypto');
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');

const OTP_COLLECTION = '_server_otps';
const OTP_TTL_MS = 10 * 60 * 1000;      // 10 minutes
const RESEND_COOLDOWN_MS = 60 * 1000;   // 1 minute
const MAX_ATTEMPTS = 5;

function initAdmin() {
  if (admin.apps.length) return admin;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT is not set in Vercel Environment Variables.');
  }
  const serviceAccount = JSON.parse(raw);
  if (serviceAccount.private_key) {
    serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
  }
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
  return admin;
}

function getDb() {
  return initAdmin().firestore();
}

function getAuth() {
  return initAdmin().auth();
}

function parseBody(req) {
  if (!req || !req.body) return {};
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return req.body;
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^\S+@\S+\.\S+$/.test(email);
}

function hashOtp(email, purpose, otp) {
  const secret = process.env.OTP_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error('OTP_SECRET is not set or too short in Vercel Environment Variables.');
  }
  return crypto
    .createHmac('sha256', secret)
    .update(`${email}:${purpose}:${otp}`)
    .digest('hex');
}

function generateCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function docId(email, purpose) {
  return crypto.createHash('sha256').update(`${email}:${purpose}`).digest('hex');
}

function getTransporter() {
  const port = Number(process.env.SMTP_PORT || 465);
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port,
    secure: port === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
}

async function sendOtpEmail(email, purpose, code) {
  const transporter = getTransporter();
  const isReset = purpose === 'reset';
  const subject = isReset
    ? 'Godown Pro - Password Reset Code'
    : 'Godown Pro - Your Sign-In OTP Code';
  const text = isReset
    ? `Your Godown Pro password reset code is: ${code}\n\nThis code expires in 10 minutes. If you did not request this, ignore this email.`
    : `Your Godown Pro sign-in verification code is: ${code}\n\nThis code expires in 10 minutes.`;

  await transporter.sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to: email,
    subject,
    text
  });
}

async function createAndSendOtp(email, purpose) {
  const db = getDb();
  const ref = db.collection(OTP_COLLECTION).doc(docId(email, purpose));
  const snap = await ref.get();
  const now = Date.now();

  if (snap.exists) {
    const data = snap.data();
    if (data.lastSentAt && now - data.lastSentAt < RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil((RESEND_COOLDOWN_MS - (now - data.lastSentAt)) / 1000);
      const err = new Error(`Please wait ${waitSec} seconds before requesting a new code.`);
      err.status = 429;
      throw err;
    }
  }

  const code = generateCode();
  await ref.set({
    email,
    purpose,
    hash: hashOtp(email, purpose, code),
    attempts: 0,
    lastSentAt: now,
    expiresAt: now + OTP_TTL_MS
  });

  await sendOtpEmail(email, purpose, code);
}

async function verifyOtp(email, purpose, otp) {
  const cleanOtp = String(otp || '').trim();
  if (!/^\d{6}$/.test(cleanOtp)) {
    const err = new Error('Enter the 6-digit code sent to your email.');
    err.status = 400;
    throw err;
  }

  const db = getDb();
  const ref = db.collection(OTP_COLLECTION).doc(docId(email, purpose));
  const snap = await ref.get();

  if (!snap.exists) {
    const err = new Error('No active code found. Request a new code.');
    err.status = 400;
    throw err;
  }

  const data = snap.data();
  if (Date.now() > data.expiresAt) {
    await ref.delete();
    const err = new Error('This code has expired. Request a new code.');
    err.status = 400;
    throw err;
  }

  if ((data.attempts || 0) >= MAX_ATTEMPTS) {
    await ref.delete();
    const err = new Error('Too many wrong attempts. Request a new code.');
    err.status = 429;
    throw err;
  }

  const expected = hashOtp(email, purpose, cleanOtp);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const storedBuf = Buffer.from(String(data.hash || ''), 'utf8');
  const match = expectedBuf.length === storedBuf.length && crypto.timingSafeEqual(expectedBuf, storedBuf);

  if (!match) {
    await ref.update({ attempts: (data.attempts || 0) + 1 });
    const err = new Error('Incorrect code. Check your email and try again.');
    err.status = 400;
    throw err;
  }

  await ref.delete();
  return true;
}

module.exports = {
  getAuth,
  parseBody,
  normalizeEmail,
  isValidEmail,
  createAndSendOtp,
  verifyOtp
};
