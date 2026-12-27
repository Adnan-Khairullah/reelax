/**
 * The loop that runs on the PC: asks the website for jobs, does them, reports back.
 * It reads several reels at once, but does one step at a time (next_job in schema.sql decides).
 */
const net = require('node:net');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const dotenv = require('dotenv');
const { planReel } = require('./plan');
const { doStep } = require('./do');

const ENV_FILE = path.join(__dirname, '..', '.env');
const LOCK_PORT = 47613;
const IDLE_WAIT = 5000;
const MAX_WAIT = 60_000;

const say = line => console.log(`${new Date().toLocaleTimeString('en-GB')} ${line}`);

function readSettings({ SITE_URL, HELPER_KEY } = {}) {
  if (!SITE_URL || !HELPER_KEY) throw new Error(`Put SITE_URL and HELPER_KEY in ${ENV_FILE} first.`);
  const url = URL.parse(SITE_URL);
  const local = ['localhost', '127.0.0.1'].includes(url?.hostname);
  if (url?.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('SITE_URL must start with https://, because the helper key is sent to it.');
  }
  return { site: url.origin, key: HELPER_KEY };
}

// Two helpers would make the website think jobs were cut off. Windows frees the port however this one ends.
function holdLock(port) {
  return new Promise((resolve, reject) => {
    const lock = net.createServer(socket => socket.destroy());
    lock.once('error', err => reject(err.code === 'EADDRINUSE' ? new Error('The helper is already running on this PC.') : err));
    lock.listen(port, '127.0.0.1', () => resolve(lock));
  });
}

function connect({ site, key }) {
  return async function post(route, body) {
    const res = await fetch(`${site}/api/helper${route}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      const problem = res.status === 401 ? 'it refused HELPER_KEY' : `it answered ${res.status}`;
      throw Object.assign(new Error(problem), { status: res.status });
    }
    return res.json();
  };
}

// Failed commands and connections have technical messages; the rest are written for the user
function whyUnread(err) {
  const next = "Nothing was changed on your PC. Try it again later. If it keeps happening, helper.log in Reelax's folder has the details.";
  if (err.cmd) {
    const program = /([\w-]+)\.exe/i.exec(err.cmd)?.[1] ?? err.cmd.split(' ')[0];
    return `A program your PC uses to read reels (${program}) ${err.killed ? 'took too long and was stopped' : 'stopped with an error'}. ${next}`;
  }
  if (err.cause || err.name === 'TimeoutError') {
    return `Your PC lost the connection while reading this post, or it was too slow. Check that the PC is online. ${next}`;
  }
  return err.message;
}

// Returns a function that asks for one job and starts it, or waits a little when there is none
function createHelper({ site, key, planReel, doStep, wait = sleep, log = say }) {
  const post = connect({ site, key });
  const working = { step: new Set(), reel: new Set() };
  let offline = false;
  let wake = () => {}; // ends the wait early when a job finishes and makes room

  // Returns false if the website will never accept this report
  async function report(route, body) {
    for (let delay = 2000; ; delay = Math.min(delay * 2, MAX_WAIT)) {
      try {
        await post(route, body);
        return true;
      } catch (err) {
        if (err.status >= 400 && err.status < 500 && ![401, 429].includes(err.status)) {
          log(`The website didn't accept the report for ${route}: ${err.message}`);
          return false;
        }
        if (delay === 2000) log(`Couldn't deliver the report for ${route}: ${err.cause?.code ?? err.message}. Trying until it arrives.`);
        await wait(delay);
      }
    }
  }

  async function doReel({ id, code }) {
    let body, outcome;
    try {
      const { reel, plan } = await planReel(`https://www.instagram.com/reel/${code}/`);
      body = { plan: { ...plan, author: reel.author, spoken: reel.spoken } };
      outcome = `plan ready, steps: ${plan.steps.length}`;
    } catch (err) {
      body = { error: whyUnread(err) };
      outcome = `failed: ${err.message}`;
    }
    // Without any report the website would hand out this reel again and again
    if (!await report(`/reels/${id}`, body) && body.plan) {
      await report(`/reels/${id}`, { error: "The website didn't accept the plan for this post." });
    }
    return `Reel ${code}: ${outcome}`;
  }

  async function runStep(job) {
    const { ok, result } = await doStep(job);
    await report(`/steps/${job.id}`, { ok, result });
    return `Step ${JSON.stringify(job.title)}: ${ok ? 'done' : 'not done'}`;
  }

  return async function turn() {
    let job;
    try {
      ({ job } = await post('/jobs', { steps: [...working.step], reels: [...working.reel] }));
      if (offline) log('Connected to the website again.');
      offline = false;
    } catch (err) {
      if (!offline) log(`Can't get jobs from the website: ${err.cause?.code ?? err.message}. Still trying.`);
      offline = true;
    }
    const work = { reel: doReel, step: runStep }[job?.type];
    if (!work) {
      await Promise.race([wait(IDLE_WAIT), new Promise(resolve => { wake = resolve; })]);
      return {};
    }
    const started = Date.now();
    const mine = working[job.type];
    mine.add(job.id);
    const finished = work(job)
      .then(line => log(`${line} (${Math.round((Date.now() - started) / 1000)} s)`))
      .finally(() => { mine.delete(job.id); wake(); });
    return { finished };
  };
}

async function main() {
  // Kept out of process.env, so the AI that carries out steps never sees the key
  const settings = readSettings(dotenv.config({ path: ENV_FILE, processEnv: {}, quiet: true }).parsed);
  // The off shortcut stops the helper from outside, then runs this to tell the website
  if (process.argv[2] === 'off') return connect(settings)('/off', {});
  await holdLock(LOCK_PORT);
  // Exiting this way also stops an AI that is still working
  for (const signal of ['SIGINT', 'SIGBREAK', 'SIGHUP']) process.on(signal, () => process.exit());
  say(`Helper is on, waiting for jobs from ${settings.site}`);
  const turn = createHelper({ ...settings, planReel, doStep });
  for (;;) await turn();
}

module.exports = { createHelper, holdLock, readSettings };

if (require.main === module) {
  main().catch(err => { console.error(err.message); process.exit(1); });
}
