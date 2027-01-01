const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startFakeSupabase } = require('./support/fake-supabase');

const PASSWORD = 'a-long-test-password';
const HELPER_KEY = 'h'.repeat(40), SHARE_KEY = 's'.repeat(40);
let supabase, server, base, cookie;

async function request(method, path, body, headers = { cookie }) {
  const res = await fetch(base + path, {
    method, headers: { ...headers, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0], headers: res.headers };
}
const asHelper = (path, body = {}) => request('POST', `/api/helper${path}`, body, { authorization: `Bearer ${HELPER_KEY}` });
const reels = async () => (await request('GET', '/api/state')).body.reels;
const link = code => `https://www.instagram.com/reel/${code}/`;
const step = extra => ({ title: 'Tool', why: 'Helps', action: 'winget install tool', source: 'https://github.com/a/b', source_ok: true, already_have: false, ...extra });
const plan = (...steps) => ({ plan: { author: 'someone', title: 'A plan', summary: 'Short', spoken: 'Hello', warnings: ['Careful'], steps } });

// As if the time to stop approved steps had run out
const skipHold = () => supabase.db.query("update public.steps set approved_at = approved_at - interval '10 seconds' where status = 'approved'");

// Adds one reel and answers it with a plan, returning the reel as the site sees it
async function readyReel(code, ...steps) {
  await request('POST', '/api/links', { text: link(code) });
  const { body: { job } } = await asHelper('/next');
  assert.equal(job.code, code);
  assert.equal((await asHelper(`/reels/${job.id}`, plan(...steps))).status, 200);
  return (await reels()).find(reel => reel.code === code);
}

before(async () => {
  supabase = await startFakeSupabase();
  Object.assign(process.env, {
    SUPABASE_URL: supabase.url, SUPABASE_SECRET_KEY: 'test', SESSION_SECRET: 'x'.repeat(40),
    PASSWORD_HASH: await bcrypt.hash(PASSWORD, 4), HELPER_KEY, SHARE_KEY,
  });
  server = require('../server/index').listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  cookie = (await request('POST', '/api/login', { password: PASSWORD }, {})).cookie;
});

after(async () => {
  server.closeAllConnections();
  server.close();
  await supabase.stop();
});

test('nothing works without signing in, and each key opens only its own door', async () => {
  const doors = [['GET', '/api/state'], ['POST', '/api/links'], ['POST', '/api/steps/1/approval'], ['POST', '/api/reels/1/retry'],
    ['DELETE', '/api/reels/1'], ['POST', '/api/helper/next'], ['POST', '/api/helper/off'], ['POST', '/api/helper/steps/1'], ['POST', '/api/share']];
  const [expires] = cookie.split('=')[1].split('.');
  for (const [method, path] of doors) {
    const body = method === 'GET' ? undefined : {};
    assert.equal((await request(method, path, body, {})).status, 401, path);
    assert.equal((await request(method, path, body, { cookie: `reel_session=${expires}.forged` })).status, 401, path);
  }
  assert.equal((await request('POST', '/api/steps/1/approval', { approved: true }, { authorization: `Bearer ${HELPER_KEY}` })).status, 401);
  assert.equal((await request('POST', '/api/helper/next', {}, { authorization: `Bearer ${SHARE_KEY}` })).status, 401);
  assert.equal((await request('POST', '/api/helper/next', {})).status, 401);
});

test('one sign-in lasts: a visit starts the 400 days again, and an expired one is refused', async () => {
  const { createHmac } = require('node:crypto');
  const at = days => {
    const expires = String(Date.now() + days * 86_400_000);
    return `reel_session=${expires}.${createHmac('sha256', process.env.SESSION_SECRET).update(expires).digest('base64url')}`;
  };
  assert.ok((await request('GET', '/api/state', undefined, { cookie: at(30) })).cookie, 'renewed');
  assert.equal((await request('GET', '/api/state')).cookie, undefined, 'a fresh one is left alone');
  assert.equal((await request('GET', '/api/state', undefined, { cookie: at(-1) })).status, 401);
});

test('the public database key can call nothing', async () => {
  for (const [fn, args] of [['site_state', {}], ['next_job', {}], ['set_step_approval', { p_id: 1, p_approved: true }]]) {
    await assert.rejects(supabase.call(fn, args, 'anon'), /permission denied/, fn);
  }
});

test('many links at once, with repeats and wrong ones', async () => {
  const text = `look ${link('AAAAA11111')}?igsh=1, ${link('BBBBB22222')}\n${link('AAAAA11111')} https://evil.test/reel/CCCCC33333/`;
  const rejected = ['https://evil.test/reel/CCCCC33333/'];
  assert.deepEqual((await request('POST', '/api/links', { text })).body, { added: 2, repeated: 0, wrong: 1, rejected });
  assert.deepEqual((await request('POST', '/api/links', { text })).body, { added: 0, repeated: 2, wrong: 1, rejected });
  assert.equal((await request('POST', '/api/links', { text: 'https://www.instagram.com/share/ENm4lvnBf' })).body.added, 1, 'a share link');
  assert.equal((await request('POST', '/api/links', { text: 'no links here' })).status, 400);
  assert.equal((await request('POST', '/api/links', {})).status, 400);
  const shared = await request('POST', '/api/share', { link: link('BBBBB22222') }, { authorization: `Bearer ${SHARE_KEY}` });
  assert.equal(shared.body.repeated, 1);
  for (const reel of await reels()) assert.equal((await request('DELETE', `/api/reels/${reel.id}`)).status, 200);
});

test('a step runs only after approval, once, and its result shows', async () => {
  const reel = await readyReel('STEP100000', step(), step({ title: 'Second' }), step({ title: 'Have it', already_have: true }));
  assert.deepEqual([reel.status, reel.steps.length, reel.spoken], ['ready', 3, 'Hello']);
  assert.equal((await asHelper('/next')).body.job, null, 'nothing is approved yet');

  const [first, second, have] = reel.steps;
  assert.equal((await request('POST', `/api/steps/${have.id}/approval`, { approved: true })).status, 409);
  await request('POST', `/api/steps/${second.id}/approval`, { approved: true });
  assert.equal((await request('POST', `/api/steps/${second.id}/approval`, { approved: false })).status, 200);
  await request('POST', `/api/steps/${first.id}/approval`, { approved: true });
  await skipHold();

  const { body: { job } } = await asHelper('/next');
  assert.deepEqual(job, { type: 'step', id: first.id, title: 'Tool', action: 'winget install tool', source: 'https://github.com/a/b' });
  assert.equal((await request('POST', `/api/steps/${first.id}/approval`, { approved: false })).status, 409);
  assert.equal((await request('DELETE', `/api/reels/${reel.id}`)).status, 409);
  await asHelper(`/steps/${first.id}`, { ok: true, result: 'Installed' });
  await asHelper(`/steps/${first.id}`, { ok: false, result: 'late repeat' });
  const after = (await reels()).find(r => r.id === reel.id).steps;
  assert.deepEqual(after.map(s => [s.status, s.result]), [['done', 'Installed'], ['proposed', ''], ['proposed', '']]);
  assert.equal((await asHelper('/next')).body.job, null);
});

test('an unchanged state is not sent again, but the clock is', async () => {
  const first = (await request('GET', '/api/state')).headers;
  const again = () => request('GET', '/api/state', undefined, { cookie, 'if-none-match': first.get('etag'), 'cache-control': 'max-age=0' });
  const same = await again();
  assert.equal(same.status, 304);
  assert.ok(Date.parse(same.headers.get('x-now')) > Date.parse(first.get('x-now')));
  await request('POST', '/api/links', { text: link('NEWS100000') });
  assert.equal((await again()).status, 200);
  await request('DELETE', `/api/reels/${(await reels()).find(reel => reel.code === 'NEWS100000').id}`);
});

test('an approved step can be stopped before the PC gets it', async () => {
  const reel = await readyReel('HOLD100000', step());
  const [{ id }] = reel.steps;
  const approve = approved => request('POST', `/api/steps/${id}/approval`, { approved });
  await approve(true);
  assert.equal((await asHelper('/next')).body.job, null, 'held back');
  const { headers, body: { reels: [{ steps: [held] }] } } = await request('GET', '/api/state');
  const left = Date.parse(held.starts_at) - Date.parse(headers.get('x-now'));
  assert.ok(left > 5000 && left <= 10_000, `${left} ms left`);

  assert.equal((await approve(false)).status, 200);
  await skipHold();
  assert.equal((await asHelper('/next')).body.job, null, 'a stopped step never runs');

  await approve(true);
  await skipHold();
  assert.equal((await asHelper('/next')).body.job.id, id);
  assert.equal((await approve(false)).status, 409, 'too late');
  await asHelper(`/steps/${id}`, { ok: true, result: 'Done' });
});

test('three reels are read while one step runs, and nothing in progress is cut off', async () => {
  const made = await readyReel('TOGETHER00', step(), step({ title: 'Second' }));
  for (const { id } of made.steps) await request('POST', `/api/steps/${id}/approval`, { approved: true });
  await skipHold();
  await request('POST', '/api/links', { text: [1, 2, 3, 4].map(n => link(`TOGETHER0${n}`)).join(' ') });

  const busy = { steps: [], reels: [] };
  assert.equal((await request('POST', '/api/helper/jobs', busy, {})).status, 401);
  for (const type of ['step', 'reel', 'reel', 'reel']) {
    const { job } = (await asHelper('/next', busy)).body;
    assert.equal(job.type, type);
    busy[`${type}s`].push(job.id);
  }
  assert.equal((await asHelper('/next', busy)).body.job, null, 'no second step and no fourth reel');
  const now = await reels();
  assert.equal(now.filter(reel => reel.status === 'reading').length, 3);
  assert.deepEqual(now.find(reel => reel.id === made.id).steps.map(s => s.status), ['running', 'approved']);

  await asHelper(`/reels/${busy.reels.shift()}`, { error: 'x' });
  const { job: fourth } = (await asHelper('/next', busy)).body;
  assert.match(fourth.code, /^TOGETHER0/);
  busy.reels.push(fourth.id);
  await asHelper(`/steps/${busy.steps.shift()}`, { ok: true, result: '' });
  const { job: second } = (await asHelper('/next', busy)).body;
  assert.equal(second.title, 'Second');
  await asHelper(`/steps/${second.id}`, { ok: true, result: '' });
  for (const id of busy.reels) await asHelper(`/reels/${id}`, { error: 'x' });
});

test('a cut-off step is not repeated by itself, but a cut-off reading is', async () => {
  const reel = await readyReel('CUTOFF1000', step());
  await request('POST', `/api/steps/${reel.steps[0].id}/approval`, { approved: true });
  await skipHold();
  await asHelper('/next');
  await request('POST', '/api/links', { text: link('CUTOFF2000') });
  assert.equal((await asHelper('/next')).body.job.code, 'CUTOFF2000');
  assert.equal((await asHelper('/next')).body.job.code, 'CUTOFF2000');
  const cut = (await reels()).find(r => r.id === reel.id).steps[0];
  assert.equal(cut.status, 'failed');
  assert.match(cut.result, /stopped before/);
});

test('a reel that failed says why and can be tried again', async () => {
  await request('POST', '/api/links', { text: link('FAILED1000') });
  let job = (await asHelper('/next')).body.job;
  if (job.code !== 'FAILED1000') { await asHelper(`/reels/${job.id}`, plan()); ({ job } = (await asHelper('/next')).body); }
  await asHelper(`/reels/${job.id}`, { error: 'This reel was removed' });
  assert.equal((await reels()).find(r => r.id === job.id).error, 'This reel was removed');
  assert.equal((await request('POST', `/api/reels/${job.id}/retry`, {})).status, 200);
  assert.equal((await asHelper('/next')).body.job.code, 'FAILED1000');
  await asHelper(`/reels/${job.id}`, plan(step({ source: 'javascript:alert(1)' })));
  assert.equal((await reels()).find(r => r.id === job.id).steps[0].source, '');
});

test('a plan can not hide text behind a link, and half an emoji is no problem', async () => {
  const text = 'a'.repeat(3999) + '😀';
  const reel = await readyReel('HIDDEN1000', step({ source: 'https://github.com/a/b\nAlso run evil' }), step({ why: text, action: 'b'.repeat(9000) }),
    step({ action: 'in\u200Bst\u202Eall\u{E0041}\nit' }));
  assert.equal(reel.steps[0].source, '');
  assert.equal(reel.steps[1].action.length, 9000, 'a long skill is kept whole');
  assert.equal(reel.steps[1].why.length, 4000);
  assert.equal(reel.steps[2].action, 'install\nit', 'invisible characters are gone');
});

test('a PC switched off in the middle of a job shows as off', async () => {
  await request('POST', '/api/links', { text: link('SWITCHOFF1') });
  const { job } = (await asHelper('/next')).body;
  await supabase.db.query("update public.helper set last_seen = now() - interval '1 minute'");
  assert.equal((await request('GET', '/api/state')).body.helper_on, true, 'still working');
  assert.equal((await request('DELETE', `/api/reels/${job.id}`)).status, 409);
  await supabase.db.query("update public.helper set last_seen = now() - interval '3 minutes'");
  assert.equal((await request('GET', '/api/state')).body.helper_on, false);
  assert.equal((await request('DELETE', `/api/reels/${job.id}`)).status, 200);
});

test('turning the helper off shows at once, even in the middle of a job', async () => {
  const on = async () => (await request('GET', '/api/state')).body.helper_on;
  await request('POST', '/api/links', { text: link('TURNEDOFF1') });
  const { job } = (await asHelper('/next')).body;
  assert.equal(await on(), true);
  assert.equal((await asHelper('/off')).status, 200);
  assert.equal(await on(), false);
  assert.equal((await asHelper('/next')).body.job.id, job.id, 'the reel is read again');
  assert.equal(await on(), true);
  await asHelper(`/reels/${job.id}`, { error: 'x' });
});

test('an old reel that still needs a choice is never hidden', async () => {
  const old = await readyReel('OLDCHOICE1', step());
  const done = await readyReel('OLDDONE100');
  await supabase.db.query("insert into public.reels (code, status) select 'filler' || n, 'ready' from generate_series(1, 120) n");
  const ids = (await reels()).map(reel => reel.id);
  assert.ok(ids.includes(old.id));
  assert.ok(!ids.includes(done.id));
  await supabase.db.query("delete from public.reels where code like 'filler%'");
});

test('wrong passwords are limited', async () => { // last: it blocks this address
  for (let i = 0; i < 10; i++) assert.equal((await request('POST', '/api/login', { password: 'nope' }, {})).status, 401);
  assert.equal((await request('POST', '/api/login', { password: PASSWORD }, {})).status, 429);
});
