/**
 * Signed login cookie. Nothing is kept in server memory, because Vercel may
 * handle each request on a different machine. Changing SESSION_SECRET signs
 * every device out.
 */
const crypto = require('crypto');
const config = require('./config');

const COOKIE = 'reel_session';
const DAY_MS = 24 * 60 * 60 * 1000;
// The longest browsers allow, counted from the last visit: sign in once per device
const MAX_AGE_MS = 400 * DAY_MS;
const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: config.secureCookies, path: '/' };

// Compares hashes, so neither the length nor the content leaks through timing
function sameText(a, b) {
  const hash = value => crypto.createHash('sha256').update(String(value)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

function sign(payload) {
  return crypto.createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
}

function createSession(res) {
  const expires = String(Date.now() + MAX_AGE_MS);
  res.cookie(COOKIE, `${expires}.${sign(expires)}`, { ...cookieOptions, maxAge: MAX_AGE_MS });
}

function clearSession(res) {
  res.clearCookie(COOKIE, cookieOptions);
}

function requireLogin(req, res, next) {
  const cookie = (req.headers.cookie || '').split(';').map(c => c.trim()).find(c => c.startsWith(`${COOKIE}=`));
  const [expires, signature] = cookie ? cookie.slice(COOKIE.length + 1).split('.') : [];
  if (!signature || !sameText(signature, sign(expires)) || Number(expires) < Date.now()) {
    return res.status(401).json({ error: 'Not signed in' });
  }
  // Once a day, so not every request sends a new cookie
  if (Number(expires) - Date.now() < MAX_AGE_MS - DAY_MS) createSession(res);
  next();
}

// For the PC helper and the iPhone Shortcut, which send a key instead of a cookie
function requireKey(key) {
  return (req, res, next) => {
    if (!sameText(req.headers.authorization || '', `Bearer ${key}`)) return res.status(401).json({ error: 'Wrong key' });
    next();
  };
}

module.exports = { createSession, clearSession, requireLogin, requireKey };
