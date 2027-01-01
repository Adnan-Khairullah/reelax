const express = require('express');
const path = require('path');
const bcrypt = require('bcryptjs');
const config = require('./config');
const { call } = require('./db');
const { findCodes } = require('./link');
const { createSession, clearSession, requireLogin, requireKey } = require('./session');

const app = express();
const MAX_LINKS = 50;

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    // Reel text comes from strangers, so the page may only run its own files
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  next();
});
app.use(express.json({ limit: '300kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// Express 4 does not catch errors from async handlers by itself.
const route = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);

function readId(req) {
  if (!/^\d{1,15}$/.test(req.params.id)) throw Object.assign(new Error('Not found'), { status: 404 });
  return Number(req.params.id);
}

async function addLinks(text, res) {
  const { codes, rejected } = findCodes(text);
  if (!codes.length) return res.status(400).json({ error: 'No Instagram reel or post link found' });
  if (codes.length > MAX_LINKS) return res.status(400).json({ error: `Send up to ${MAX_LINKS} links at a time` });
  const added = await call('add_reels', { p_codes: codes });
  res.json({ added, repeated: codes.length - added, wrong: rejected.length, rejected });
}

// ─── Signing in ──────────────────────────────────────────────────────────────

app.post('/api/login', route(async (req, res) => {
  const { password } = req.body;
  if (typeof password !== 'string' || !password) return res.status(400).json({ error: 'Enter your password' });
  // Vercel sets x-real-ip itself; visitors can't fake it there
  const address = (process.env.VERCEL && req.headers['x-real-ip']) || req.socket.remoteAddress;
  if (!await call('count_login_attempt', { p_username: address })) {
    return res.status(429).json({ error: 'Too many wrong passwords. Wait 15 minutes.' });
  }
  if (!await bcrypt.compare(password, config.passwordHash)) return res.status(401).json({ error: 'Wrong password' });
  await call('clear_login_attempts', { p_username: address });
  createSession(res);
  res.json({ success: true });
}));

app.post('/api/logout', (req, res) => {
  clearSession(res);
  res.json({ success: true });
});

// ─── The website ─────────────────────────────────────────────────────────────

app.get('/api/state', requireLogin, route(async (req, res) => {
  // The clock goes in a header, so an unchanged state gets an empty 304 answer instead of all the plans again
  const { now, ...state } = await call('site_state');
  res.set('X-Now', now).json(state);
}));

app.post('/api/links', requireLogin, route((req, res) => addLinks(req.body.text, res)));

app.post('/api/steps/:id/approval', requireLogin, route(async (req, res) => {
  if (typeof req.body.approved !== 'boolean') return res.status(400).json({ error: 'Say whether the step is approved' });
  await call('set_step_approval', { p_id: readId(req), p_approved: req.body.approved });
  res.json({ success: true });
}));

app.post('/api/reels/:id/retry', requireLogin, route(async (req, res) => {
  await call('retry_reel', { p_id: readId(req) });
  res.json({ success: true });
}));

app.delete('/api/reels/:id', requireLogin, route(async (req, res) => {
  await call('remove_reel', { p_id: readId(req) });
  res.json({ success: true });
}));

// ─── The iPhone Shortcut: can add links and nothing else ─────────────────────

app.post('/api/share', requireKey(config.shareKey), route((req, res) => addLinks(req.body.link, res)));

// ─── The helper on the PC: takes jobs and reports back, but can't approve ────

const helper = express.Router();
app.use('/api/helper', requireKey(config.helperKey), helper);

// Helpers that do one job at a time ask /next. Newer ones ask /jobs, so they never mistake an older website for this one.
helper.post(['/next', '/jobs'], route(async (req, res) => {
  const ids = list => (Array.isArray(list) ? list.filter(Number.isSafeInteger) : []);
  res.json({ job: await call('next_job', { p_steps: ids(req.body.steps), p_reels: ids(req.body.reels) }) });
}));

helper.post('/off', route(async (req, res) => {
  await call('helper_off');
  res.json({ success: true });
}));

// Invisible characters go, so the owner sees everything a step says before approving it.
// toWellFormed: a cut can split an emoji, and the database refuses half of one
const clip = (value, max = 4000) => (typeof value === 'string' ? value.replace(/(?![\n\t])[\p{Cc}\p{DI}]/gu, '').slice(0, max).toWellFormed() : '');

helper.post('/reels/:id', route(async (req, res) => {
  const { plan, error } = req.body;
  if (error) {
    await call('fail_reel', { p_id: readId(req), p_error: clip(error, 500) });
    return res.json({ success: true });
  }
  if (!Array.isArray(plan?.steps) || !Array.isArray(plan.warnings)) return res.status(400).json({ error: 'Bad plan' });
  await call('finish_reel', {
    p_id: readId(req),
    p_plan: {
      author: clip(plan.author, 100), title: clip(plan.title, 200), summary: clip(plan.summary),
      spoken: clip(plan.spoken, 20_000),
      warnings: plan.warnings.slice(0, 20).map(warning => clip(warning)),
      steps: plan.steps.slice(0, 20).map(step => ({
        title: clip(step.title, 200), why: clip(step.why), action: clip(step.action, 12_000),
        // Goes to the AI that runs commands, so nothing may hide behind the link
        source: /^https:\/\/[^\s\p{C}]+$/u.test(step.source) ? clip(step.source, 500) : '',
        source_ok: typeof step.source_ok === 'boolean' ? step.source_ok : null,
        already_have: step.already_have === true,
      })),
    },
  });
  res.json({ success: true });
}));

helper.post('/steps/:id', route(async (req, res) => {
  await call('finish_step', { p_id: readId(req), p_ok: req.body.ok === true, p_result: clip(req.body.result) });
  res.json({ success: true });
}));

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err, req, res, next) => {
  if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

// Vercel imports the app; `npm start` runs it directly.
if (require.main === module) {
  app.listen(config.port, () => console.log(`Reelax running at http://localhost:${config.port}`));
}

module.exports = app;
