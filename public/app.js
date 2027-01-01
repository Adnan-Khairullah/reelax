const $ = selector => document.querySelector(selector);
const root = document.documentElement;
const film = $('#film'), plan = $('#plan');
let state = { reels: [], helper_on: false };
let selected = null; // id of the reel in the gate
let shown = '';      // what the plan was last drawn from
let timer;
let clockGap = 0;    // how far the website's clock is ahead of this device's

// Reel text comes from strangers, so everything goes in as text, never as HTML
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(child => child || child === 0));
  return node;
}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  } catch {
    throw new Error("Can't reach the website. Check your connection.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') showLogin();
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: res.status });
  if (res.headers.has('X-Now')) clockGap = Date.parse(res.headers.get('X-Now')) - Date.now();
  return data;
}

// ─── Signing in ──────────────────────────────────────────────────────────────

function showLogin() {
  clearTimeout(timer);
  $('#login').hidden = false;
  $('#room').hidden = $('#logout').hidden = true;
  $('#pc').textContent = '';
  root.classList.remove('lit', 'working');
}

// Runs a form's work with its button off, and shows the outcome under it
function onSubmit(form, work) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button'), message = form.querySelector('.message');
    button.disabled = true;
    message.textContent = '';
    try { message.textContent = await work() ?? ''; } catch (err) { message.textContent = err.message; }
    button.disabled = false;
  });
}

onSubmit($('#login'), async () => {
  await api('POST', '/api/login', { password: $('#password').value });
  $('#password').value = '';
  await refresh();
});

$('#logout').addEventListener('click', () => api('POST', '/api/logout').then(showLogin, err => alert(err.message)));

// ─── Adding links ────────────────────────────────────────────────────────────

onSubmit($('#add'), async () => {
  const { added, repeated, wrong, rejected } = await api('POST', '/api/links', { text: $('#links').value });
  $('#links').value = rejected.join('\n');
  if (added) selected = null; // the newest reel goes in the gate
  await refresh();
  return [
    added && `${added} added.`,
    repeated && `${repeated} already here.`,
    wrong && `${wrong} ${wrong === 1 ? "link isn't a reel or post" : "links aren't reels or posts"}.`,
  ].filter(Boolean).join(' ');
});

// ─── Film ────────────────────────────────────────────────────────────────────

// [colour state, words] for a reel, by what it needs next
function reelState({ status, steps }) {
  const has = wanted => steps.some(step => step.status === wanted);
  if (status === 'waiting') return ['waiting', state.helper_on ? 'Up next' : 'Waiting for your PC'];
  if (status === 'reading') return ['working', 'Being read'];
  if (status === 'failed') return ['failed', "Couldn't be read"];
  if (has('running')) return ['working', 'Being done'];
  if (has('approved')) return ['waiting', state.helper_on ? 'Up next' : 'Waiting for your PC'];
  if (has('failed')) return ['failed', 'Not finished'];
  if (steps.some(step => step.status === 'proposed')) return ['choose', 'Your choice'];
  return ['done', has('done') ? 'Done' : 'Nothing to do'];
}

function centre(cell, smooth) {
  film.scrollTo({ left: cell.offsetLeft - (film.clientWidth - cell.offsetWidth) / 2,
    behavior: smooth ? 'smooth' : 'instant' });
}

function drawFilm() {
  const focused = film.contains(document.activeElement) && document.activeElement.dataset.id;
  film.replaceChildren(...state.reels.map(reel => {
    const [colour, words] = reelState(reel);
    const cell = el('button', { className: 'cell', type: 'button' },
      el('span', {}, el('b', { textContent: reel.title || (reel.code.startsWith('share_') ? 'Shared reel' : reel.code) }), el('small', { textContent: words })));
    cell.dataset.id = reel.id;
    cell.dataset.state = colour;
    cell.addEventListener('click', () => centre(cell, true));
    return cell;
  }));
  const current = film.querySelector(`[data-id="${selected}"]`);
  if (current) centre(current);
  if (focused) film.querySelector(`[data-id="${focused}"]`)?.focus({ preventScroll: true });
}

// Whichever frame stops in the gate is the one shown
let settle;
film.addEventListener('scroll', () => {
  film.parentElement.classList.add('moving');
  clearTimeout(settle);
  settle = setTimeout(() => {
    film.parentElement.classList.remove('moving');
    const middle = film.scrollLeft + film.clientWidth / 2;
    const distance = cell => Math.abs(cell.offsetLeft + cell.offsetWidth / 2 - middle);
    const nearest = [...film.children].reduce((a, b) => (!a || distance(b) < distance(a) ? b : a), null);
    if (nearest && Number(nearest.dataset.id) !== selected) {
      selected = Number(nearest.dataset.id);
      drawPlan();
    }
  }, 110);
}, { passive: true });
addEventListener('resize', () => {
  const current = film.querySelector(`[data-id="${selected}"]`);
  if (current) centre(current);
});

// ─── Plan ────────────────────────────────────────────────────────────────────

function actionButton(label, className, work) {
  return onClick(el('button', { type: 'button', textContent: label, className }), work);
}

function onClick(button, work) {
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await work(); await refresh(); } catch (err) { alert(err.message); }
    button.disabled = false;
  });
  return button;
}

onClick($('#remove'), async () => {
  if (!confirm('Remove this reel and its plan from the website? Anything already done on your PC stays.')) return;
  await api('DELETE', `/api/reels/${selected}`);
  selected = null;
});

// Waits for all the calls, then reports the first that failed
async function together(calls) {
  const failed = (await Promise.allSettled(calls)).find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
}

const unread = () => state.reels.filter(reel => reel.status === 'failed');
onClick($('#retry-all'), () => together(unread().map(reel => api('POST', `/api/reels/${reel.id}/retry`))));

// Not the ones your PC is working on or is about to
const beingWorkedOn = reel => state.helper_on && reelState(reel)[0] === 'working'; // a job cut off long ago isn't
const removable = () => state.reels.filter(reel => !beingWorkedOn(reel) && reelState(reel)[0] !== 'waiting');

onClick($('#remove-all'), async () => {
  if (!confirm(`Remove all reels and their plans from the website, also the ones you haven't decided on? This can't be undone. Reels waiting for your PC and anything already done on your PC stay.`)) return;
  // Removing some can bring older ones into view, so go on until none are left
  while (removable().length) {
    await together(removable().map(reel => api('DELETE', `/api/reels/${reel.id}`)));
    await refresh();
  }
});

// How long an approved step can still be stopped before your PC may take it
function approvedWords(startsAt) {
  if (!state.helper_on) return 'Approved, waiting for your PC';
  const seconds = Math.ceil((Date.parse(startsAt) - Date.now() - clockGap) / 1000);
  return seconds > 0 ? `Starts in ${seconds} s` : 'Approved, up next';
}
setInterval(() => {
  for (const node of plan.querySelectorAll('[data-starts-at]')) node.textContent = approvedWords(node.dataset.startsAt);
}, 250);

function drawStep(step) {
  const approve = (label, approved, className = '') => actionButton(label, className,
    () => api('POST', `/api/steps/${step.id}/approval`, { approved }));
  const [colour, words, button] = {
    proposed: ['choose', '', approve('Approve this step', true)],
    approved: ['waiting', approvedWords(step.starts_at), approve('Stop', false)],
    running: ['working', 'Your PC is doing this now'],
    done: ['done', 'Done'],
    failed: ['failed', 'Not finished', approve('Approve again', true)],
  }[step.status];

  const node = el('section', { className: 'step' },
    el('h3', { textContent: step.title }),
    el('p', { textContent: step.why }),
    step.action.length > 300
      ? el('details', {}, el('summary', { textContent: 'Read exactly what it will do' }), el('p', { className: 'action', textContent: step.action }))
      : el('p', { className: 'action', textContent: step.action }),
    step.source
      ? el('p', {}, el('a', { href: step.source, textContent: step.source, target: '_blank', rel: 'noopener noreferrer' }),
        step.source_ok === false && ' (this link did not open)', step.source_ok === null && ' (not checked)')
      : el('p', { className: 'from', textContent: 'No official link was found for this.' }),
    (words || button) && el('div', { className: 'controls' }, words && el('span', { className: 'state', textContent: words }), button),
    step.result && el('p', { className: 'result', textContent: step.result }));
  node.dataset.id = step.id;
  node.dataset.state = colour;
  if (step.status === 'approved') node.querySelector('.state').dataset.startsAt = step.starts_at;
  return node;
}

// Everything approved and done, newest first, whichever reel it came from
function doneSteps() {
  return state.reels.flatMap(reel => reel.steps.filter(step => step.status === 'done').map(step => ({ ...step, reel })))
    .sort((a, b) => b.approved_at.localeCompare(a.approved_at)).slice(0, 8);
}

function drawHistory() {
  const done = doneSteps();
  return done.length > 0 && el('section', { className: 'history' }, el('h3', { textContent: 'Done on your PC' }),
    el('ul', {}, ...done.map(({ title, reel }) => {
      const button = el('button', { type: 'button', textContent: title }, el('small', { textContent: reel.title }));
      button.addEventListener('click', () => {
        scrollTo({ top: 0, behavior: 'smooth' });
        centre(film.querySelector(`[data-id="${reel.id}"]`), true);
      });
      return el('li', {}, button);
    })));
}

function drawHow() {
  return el('ol', { className: 'how' }, ...[
    ['Paste a reel or post', 'Any number of links, from your phone or PC. They wait here while your PC is off.'],
    ['Your PC watches it', 'It reads the caption, looks at the pictures, listens to the words and finds the real tools behind them.'],
    ['You choose', 'You get a plan with links. Approve the steps you want, and your PC does only those.'],
  ].map(([title, text]) => el('li', {}, el('h3', { textContent: title }), el('p', { textContent: text }))));
}

function drawPlan() {
  const reel = state.reels.find(item => item.id === selected);
  $('#tidy').hidden = !reel;
  $('#remove').hidden = !reel || beingWorkedOn(reel);
  $('#remove-all').hidden = !removable().length;
  $('#retry-all').hidden = unread().length < 2;
  const now = JSON.stringify([reel, state.helper_on, doneSteps().map(step => step.id)]);
  if (now === shown) return;
  const before = shown && JSON.parse(shown)[0];
  const sameReel = before?.id === reel?.id;
  const details = sameReel && plan.querySelector('details.spoken');
  const open = details ? details.open : matchMedia('(min-width: 62rem)').matches;
  const openSteps = sameReel ? [...plan.querySelectorAll('.step details[open]')].map(node => node.closest('.step').dataset.id) : [];
  shown = now;

  if (!reel) {
    plan.replaceChildren(el('h2', { textContent: 'Nothing on the film yet' }),
      el('p', { textContent: 'Paste a reel or post link above. Your PC reads it and shows a plan here. Nothing happens on your PC until you approve a step.' }), drawHow());
    return;
  }

  const link = el('a', { href: `https://www.instagram.com/${reel.code.startsWith('share_') ? reel.code.replace('share_', 'share/') : `p/${reel.code}/`}`, target: '_blank', rel: 'noopener noreferrer',
    textContent: reel.author ? `Posted by ${reel.author}` : 'Open it on Instagram' });
  const parts = [el('h2', { textContent: reel.title || reelState(reel)[1] })];
  if (reel.status === 'waiting') {
    parts.push(el('p', { textContent: state.helper_on ? 'Your PC will read this reel in a moment.' : 'Your PC reads this reel as soon as it is on. You can close this page.' }));
  } else if (reel.status === 'reading') {
    parts.push(el('p', { textContent: 'Your PC is looking at every page, listening to what is said and looking up what it shows. This takes a minute or two.' }));
  } else if (reel.status === 'failed') {
    parts.push(el('p', { textContent: reel.error }), el('div', { className: 'controls' }, actionButton('Try again', '', () => api('POST', `/api/reels/${reel.id}/retry`))));
  } else {
    parts.push(
      el('p', { textContent: reel.summary }),
    );
    const aside = el('aside', {},
      reel.warnings.length > 0 && el('section', { className: 'warnings' }, el('h3', { textContent: 'Watch out' }),
        el('ul', {}, ...reel.warnings.map(text => el('li', { textContent: text })))),
      reel.spoken && el('details', { className: 'spoken', open }, el('summary', { textContent: 'What was said' }), el('p', { textContent: reel.spoken })),
      drawHistory());
    const steps = el('div', {}, ...(reel.steps.length ? reel.steps.map(drawStep)
      : [el('p', { textContent: "Nothing to do here. You already have what this reel shows, or don't need it." })]));
    parts.push(el('div', { className: reel.steps.length && aside.children.length ? 'columns both' : 'columns' }, steps, aside));
  }
  if (['waiting', 'reading'].includes(reel.status)) parts.push(drawHow());
  parts.push(el('div', { className: 'controls end' }, link));
  plan.replaceChildren(...parts.filter(Boolean));
  for (const node of plan.querySelectorAll('.step details')) node.open = openSteps.includes(node.closest('.step').dataset.id);

  if (!sameReel || before.status !== reel.status) {
    plan.classList.remove('fresh');
    void plan.offsetWidth; // restarts the animation
    plan.classList.add('fresh');
  } else {
    for (const step of reel.steps) {
      if (before.steps.find(old => old.id === step.id)?.status !== step.status) plan.querySelector(`.step[data-id="${step.id}"]`).classList.add('changed');
    }
  }
}

// ─── Keeping up to date ──────────────────────────────────────────────────────

function showPc(words) {
  if ($('#pc').textContent !== words) $('#pc').textContent = words;
}

let drawnFilm = '';
async function refresh() {
  clearTimeout(timer);
  timer = setTimeout(refreshQuietly, 4000);
  const next = await api('GET', '/api/state').catch(err => {
    if (err.status !== 401) {
      showPc("Can't reach the website. Trying again…");
      root.classList.remove('lit', 'working');
    }
    throw err;
  });
  // Only steps worth doing are shown. Plans made before 27 December also list the others
  for (const reel of next.reels) {
    reel.steps = reel.steps.filter(step => step.status !== 'proposed' || !(step.already_have || /suggest skipping/i.test(step.title)));
    reel.warnings = reel.warnings.filter(text => !text.startsWith('Not needed'));
  }
  state = next;
  $('#login').hidden = true;
  $('#room').hidden = $('#logout').hidden = false;
  if (!state.reels.some(reel => reel.id === selected)) selected = state.reels[0]?.id ?? null;
  const working = state.reels.some(reel => reelState(reel)[0] === 'working');
  root.classList.toggle('lit', state.helper_on);
  if (state.helper_on && !drifting) drifting = requestAnimationFrame(drift);
  root.classList.toggle('working', working);
  showPc(!state.helper_on ? 'Your PC is off' : working ? 'Your PC is working' : 'Your PC is on');
  const now = JSON.stringify([state, selected]);
  if (now !== drawnFilm) { drawnFilm = now; drawFilm(); }
  drawPlan();
}
function refreshQuietly() {
  if (document.hidden) return; // starts again when the page is looked at
  refresh().catch(() => {});   // the next try is already set
}
document.addEventListener('visibilitychange', refreshQuietly);

// ─── Motion ──────────────────────────────────────────────────────────────────

// Plays even when Windows has animations off: the owner's choice.
// Dust drifting through the light
const canvas = $('#dust'), pen = canvas.getContext('2d');
const dust = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), size: 1 + Math.random() * 2.4, speed: .4 + Math.random(), turn: Math.random() * 6 }));
let drifting = 0; // stays 0 while the light is off, so a page left open costs nothing
function drift(time) {
  drifting = root.classList.contains('lit') ? requestAnimationFrame(drift) : 0;
  if (!drifting || !canvas.clientWidth) return;
  if (canvas.width !== canvas.clientWidth) { canvas.width = canvas.clientWidth; canvas.height = canvas.clientHeight; }
  pen.clearRect(0, 0, canvas.width, canvas.height);
  for (const mote of dust) {
    const y = (mote.y + time * mote.speed / 60000) % 1;
    const half = 80 + (canvas.width / 2 - 80) * y; // as wide as the beam at this height
    const x = canvas.width / 2 + half * Math.sin(mote.x * 6 + time * mote.speed / 9000);
    pen.globalAlpha = .35 + .3 * Math.sin(time / 900 + mote.turn);
    pen.fillStyle = '#fff3d9';
    pen.beginPath();
    pen.arc(x, y * canvas.height, mote.size, 0, 7);
    pen.fill();
  }
}

refresh().catch(() => {});
