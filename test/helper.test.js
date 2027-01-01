const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createHelper, holdLock, readSettings } = require('../helper/run');

let server, site, calls, answers, waits, lines;

before(async () => {
  server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    calls.push({ path: req.url, key: req.headers.authorization, body: JSON.parse(text) });
    const answer = answers.shift() ?? {};
    if (answer === 'drop') return req.socket.destroy();
    res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer.body ?? { success: true }));
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  site = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { calls = []; answers = []; waits = []; lines = []; });

const unexpected = () => assert.fail('wrong kind of work');
const helper = work => createHelper({
  site, key: 'k', planReel: unexpected, doStep: unexpected,
  wait: async ms => { waits.push(ms); }, log: line => lines.push(line), ...work,
});
const finish = async turn => (await turn()).finished; // one job, until it is reported
const give = job => ({ body: { job } });
const reel = give({ type: 'reel', id: 7, code: 'AAAAA11111' });
const step = give({ type: 'step', id: 3, title: 'Tool', action: 'install it', source: '' });

test('waits when there is no job', async () => {
  answers = [give(null)];
  await finish(helper());
  assert.deepEqual([calls.length, calls[0].path, calls[0].key, waits], [1, '/api/helper/jobs', 'Bearer k', [5000]]);
});

test('plans a reel and sends the plan', async () => {
  answers = [reel];
  const plan = { title: 'T', summary: 'S', steps: [], warnings: [] };
  await finish(helper({
    planReel: async link => {
      assert.equal(link, 'https://www.instagram.com/reel/AAAAA11111/');
      return { reel: { author: 'someone', spoken: 'Hello', caption: 'c' }, plan };
    },
  }));
  assert.equal(calls[1].path, '/api/helper/reels/7');
  assert.deepEqual(calls[1].body, { plan: { ...plan, author: 'someone', spoken: 'Hello' } });
  assert.deepEqual([lines.length, waits], [1, []]);
});

test('reports why a reel failed, without technical text', async () => {
  answers = [reel, {}, reel, {}, reel, {}, reel];
  await finish(helper({ planReel: async () => { throw new Error('This reel was removed or the link is wrong.'); } }));
  for (const err of [
    Object.assign(new Error('Command failed: C:\\Program Files\\chrome.exe --x'), { cmd: 'C:\\Program Files\\chrome.exe --x', killed: true }),
    Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }),
    new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
  ]) await finish(helper({ planReel: async () => { throw err; } }));
  assert.deepEqual(calls[1].body, { error: 'This reel was removed or the link is wrong.' });
  assert.match(calls[3].body.error, /\(chrome\) took too long.*helper\.log/);
  for (const call of [calls[5], calls[7]]) assert.match(call.body.error, /^Your PC lost the connection/);
  for (const call of [calls[3], calls[5], calls[7]]) assert.doesNotMatch(call.body.error, /Command failed|--x|fetch|aborted/);
});

test('repeats a report until it arrives', async () => {
  answers = [step, 'drop', { status: 500 }, { status: 401 }, { status: 429 }, { status: 503 }, { status: 503 }, {}];
  let runs = 0;
  await finish(helper({ doStep: async job => { runs++; return { ok: true, result: job.action }; } }));
  assert.equal(runs, 1);
  assert.deepEqual(calls.slice(1).map(call => call.path), Array(7).fill('/api/helper/steps/3'));
  assert.deepEqual(calls.at(-1).body, { ok: true, result: 'install it' });
  assert.deepEqual(waits, [2000, 4000, 8000, 16_000, 32_000, 60_000]);
});

test('gives up on a refused report, but a refused plan still ends the reel', async () => {
  answers = [step, { status: 404 }, reel, { status: 413 }];
  await finish(helper({ doStep: async () => ({ ok: false, result: '' }) }));
  assert.equal(calls.length, 2);
  await finish(helper({ planReel: async () => ({ reel: {}, plan: { steps: [] } }) }));
  assert.match(calls.at(-1).body.error, /didn't accept/);
  assert.deepEqual([calls.length, waits], [5, []]);
});

test('reads other reels while a step runs, and says what it is working on', async () => {
  answers = [step, reel, give({ type: 'reel', id: 8, code: 'BBBBB22222' }), give(null)];
  const jobs = {};
  const hold = name => new Promise(resolve => { jobs[name] = resolve; });
  const turn = helper({
    doStep: () => hold('step'), planReel: link => hold(link.includes('AAAAA') ? 'a' : 'b'),
    wait: () => new Promise(() => {}), // only a finished job can end the wait
  });
  const [first, second, third] = [await turn(), await turn(), await turn()];
  const waiting = turn();
  while (calls.length < 4) await new Promise(setImmediate);
  assert.deepEqual(calls.map(call => call.body), [
    { steps: [], reels: [] }, { steps: [3], reels: [] }, { steps: [3], reels: [7] }, { steps: [3], reels: [7, 8] }]);

  await new Promise(resolve => setTimeout(resolve, 50));
  jobs.a({ reel: {}, plan: { steps: [] } });
  await second.finished;
  await waiting;
  const last = turn();
  while (calls.length < 6) await new Promise(setImmediate);
  assert.deepEqual(calls[5].body, { steps: [3], reels: [8] });
  jobs.step({ ok: true, result: '' });
  jobs.b({ reel: {}, plan: { steps: [] } });
  await Promise.all([first.finished, third.finished, last]);
});

test('mentions an outage once', async () => {
  answers = ['drop', { status: 500 }, 'drop', give(null), 'drop'];
  const turn = helper();
  for (let i = 0; i < 5; i++) await turn();
  assert.deepEqual(lines.map(line => line.slice(0, 9)), ["Can't get", 'Connected', "Can't get"]);
  assert.equal(waits.length, 5);
});

test('refuses a second helper', async () => {
  const lock = await holdLock(0);
  await assert.rejects(holdLock(lock.address().port), /already running/);
  lock.close();
});

test('sends the key only over https, or to this PC', () => {
  const settings = SITE_URL => readSettings({ SITE_URL, HELPER_KEY: 'k' });
  assert.deepEqual(settings('https://a.vercel.app/'), { site: 'https://a.vercel.app', key: 'k' });
  assert.equal(settings('http://localhost:3000').site, 'http://localhost:3000');
  for (const url of ['http://a.vercel.app', 'http://localhost.evil.test', 'ftp://localhost', 'nonsense']) {
    assert.throws(() => settings(url), /https/, url);
  }
  assert.throws(() => readSettings(undefined), /SITE_URL and HELPER_KEY/);
});

test('lists installed skills, and nothing when there are none', () => {
  const { installedSkills } = require('../helper/plan');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-'));
  try {
    fs.mkdirSync(path.join(dir, 'security-audit'));
    fs.writeFileSync(path.join(dir, 'security-audit', 'SKILL.md'), '---\nname: x\ndescription: >\n  Finds holes:\n  in code\nother: y\n---\n');
    fs.mkdirSync(path.join(dir, 'not-a-skill'));
    assert.deepEqual(installedSkills(dir), ['security-audit: Finds holes: in code']);
    assert.deepEqual(installedSkills(path.join(dir, 'missing')), []);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('removes only new skills that repeat others, and asks nothing when none are new', async () => {
  const { checkOverlaps } = require('../helper/overlaps');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlaps-'));
  const file = path.join(dir, 'last.json'), removed = [];
  let asked = 0, overlaps = [];
  const check = (skills, plugins = []) => checkOverlaps({ skills, plugins, file,
    askAgent: async () => { asked++; return { overlaps }; }, removeOne: async (...args) => { removed.push(args); } });
  const pair = (drop, keep) => ({ drop, keep, why: 'Same job.' });
  try {
    assert.equal(await check(['old: x', 'mine: x']), '');
    assert.equal(await check(['old: changed text', 'mine: x']), '');
    assert.equal(asked, 0, 'the first check and changed texts are not new skills');

    overlaps = [pair('mine', 'new'), pair('..', 'old'), pair('new', 'missing'), pair('new', 'old'), pair('old', 'new'), pair('p@q', 'new'), pair('p@q', 'mine')];
    assert.equal(await check(['old: x', 'mine: x', 'new: x'], ['p@q\n  tool: x']), '- new: old already covers it. Same job.\n- p@q: mine already covers it. Same job.');
    assert.deepEqual(removed, [['new', false], ['p@q', true]]);

    assert.equal(await check(['old: x', 'mine: x']), '');
    assert.equal(asked, 1);
    await assert.rejects(checkOverlaps({ skills: ['old: x', 'late: x'], plugins: [], file, askAgent: async () => { throw new Error('offline'); } }));
    overlaps = [];
    await check(['old: x', 'late: x']);
    assert.equal(asked, 2, 'a failed check is done again');
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('saves info from a reel in the right list, once, and leaves other steps alone', () => {
  const { toSaveStep, saveNote } = require('../helper/save');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saved-'));
  const folder = path.join(dir, 'new');
  const info = (save, title) => toSaveStep({ title, why: 'w', action: 'Deadline: 14 Feb 2027\r\n- Free', source: 'https://a.test/', save }, 'https://reel.test/');
  try {
    const first = info('opportunities', 'Summer\n## internship');
    assert.equal(first.save, undefined);
    assert.equal(first.action, 'Save to opportunities.md:\n\nDeadline: 14 Feb 2027\n- Free\n\nReel: https://reel.test/');
    assert.match(saveNote(first, folder).result, /^Saved in .*opportunities\.md\.$/);
    assert.match(saveNote(first, folder).result, /already/);
    assert.equal(saveNote(info('opportunities', 'Second'), folder).ok, true);
    const body = 'Deadline: 14 Feb 2027\n- Free\n\nReel: https://reel.test/\nSource: https://a.test/\n\n';
    assert.equal(fs.readFileSync(path.join(folder, 'opportunities.md'), 'utf8'), `## Summer ## internship\n\n${body}## Second\n\n${body}`);

    for (const action of [info('', 'x').action, 'Save to ../evil.md:\n\nx', 'Save to other.md:\n\nx']) assert.equal(saveNote({ title: 'x', action, source: '' }, folder), null);
    assert.deepEqual(fs.readdirSync(folder), ['opportunities.md']);

    fs.mkdirSync(path.join(folder, 'study.md')); // can't be written to
    assert.deepEqual([saveNote(info('study', 'x'), folder).ok], [false]);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
