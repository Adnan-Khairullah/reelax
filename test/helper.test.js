const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { parseProjects } = require('../helper/plan');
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
const give = job => ({ body: { job } });
const reel = give({ type: 'reel', id: 7, code: 'AAAAA11111' });
const step = give({ type: 'step', id: 3, title: 'Tool', action: 'install it', source: '' });

test('waits when there is no job', async () => {
  answers = [give(null)];
  await helper()();
  assert.deepEqual([calls.length, calls[0].path, calls[0].key, waits], [1, '/api/helper/next', 'Bearer k', [10_000]]);
});

test('plans a reel and sends the plan', async () => {
  answers = [reel];
  const plan = { title: 'T', summary: 'S', steps: [], warnings: [], project: '', project_why: '' };
  await helper({
    planReel: async link => {
      assert.equal(link, 'https://www.instagram.com/reel/AAAAA11111/');
      return { reel: { author: 'someone', spoken: 'Hello', caption: 'c' }, plan };
    },
  })();
  assert.equal(calls[1].path, '/api/helper/reels/7');
  assert.deepEqual(calls[1].body, { plan: { ...plan, author: 'someone', spoken: 'Hello' } });
  assert.deepEqual([lines.length, waits], [1, []]);
});

test('reports why a reel failed, without technical text', async () => {
  answers = [reel, {}, reel];
  await helper({ planReel: async () => { throw new Error('This reel was removed or the link is wrong.'); } })();
  await helper({ planReel: async () => { throw Object.assign(new Error('Command failed: chrome.exe --x'), { cmd: 'chrome.exe' }); } })();
  assert.deepEqual(calls[1].body, { error: 'This reel was removed or the link is wrong.' });
  assert.match(calls[3].body.error, /^Your PC had a problem/);
});

test('repeats a report until it arrives, and asks for nothing meanwhile', async () => {
  answers = [step, 'drop', { status: 500 }, { status: 401 }, { status: 429 }, { status: 503 }, { status: 503 }, {}];
  let runs = 0;
  await helper({ doStep: async job => { runs++; return { ok: true, result: job.action }; } })();
  assert.equal(runs, 1);
  assert.deepEqual(calls.slice(1).map(call => call.path), Array(7).fill('/api/helper/steps/3'));
  assert.deepEqual(calls.at(-1).body, { ok: true, result: 'install it' });
  assert.deepEqual(waits, [2000, 4000, 8000, 16_000, 32_000, 60_000]);
});

test('gives up on a refused report, but a refused plan still ends the reel', async () => {
  answers = [step, { status: 404 }, reel, { status: 413 }];
  await helper({ doStep: async () => ({ ok: false, result: '' }) })();
  assert.equal(calls.length, 2);
  await helper({ planReel: async () => ({ reel: {}, plan: { steps: [] } }) })();
  assert.match(calls.at(-1).body.error, /didn't accept/);
  assert.deepEqual([calls.length, waits], [5, []]);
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

test('reads only the projects from the map', () => {
  const map = '# Map\r\n\r\n- Notes: here\r\n\r\n## Projects\r\n\r\n- cash-flow: Bills: checked\r\n- ipd: Fraud\r\n\r\n## Lessons\r\n\r\n- other: no\r\n';
  assert.deepEqual(parseProjects(map), [{ name: 'cash-flow', summary: 'Bills: checked' }, { name: 'ipd', summary: 'Fraud' }]);
  assert.deepEqual(parseProjects('nothing here'), []);
});

test('lists installed skills, and nothing when there are none', () => {
  const { installedSkills } = require('../helper/plan');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-'));
  try {
    fs.mkdirSync(path.join(dir, 'security-audit'));
    fs.writeFileSync(path.join(dir, 'security-audit', 'SKILL.md'), '');
    fs.mkdirSync(path.join(dir, 'not-a-skill'));
    assert.deepEqual(installedSkills(dir), ['security-audit']);
    assert.deepEqual(installedSkills(path.join(dir, 'missing')), []);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
