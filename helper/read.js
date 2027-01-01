/**
 * Reads one public reel or post without logging in: caption, author, pictures of every page and speech.
 * Uses the installed Chrome (or Edge) and ffmpeg.
 */
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { reelCode } = require('../server/link');

const run = promisify(execFile);
const MODEL = path.join(__dirname, '..', 'models', 'ggml-small.bin');
const FRAMES = 12;
const FRAMES_PER_SHEET = 6;
const PICTURE_WIDTH = 800; // enough to read text on a page, and half the tokens of the full size
const MAX_BYTES = 200 * 1024 * 1024;

const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
];

// The page also carries other people's reels, so match on the code
function findReel(html, code) {
  const found = [];
  const find = value => {
    if (!value || typeof value !== 'object') return;
    if (value.code === code && value.user) found.push(value);
    Object.values(value).forEach(find);
  };
  for (const [, json] of html.matchAll(/<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
    if (!json.includes(code)) continue;
    try { find(JSON.parse(json)); } catch { /* not the data we need */ }
  }
  if (!found.length) {
    if (/<title>[^<]*isn.t available/i.test(html)) throw new Error('This post was removed or the link is wrong.');
    throw new Error("Instagram didn't show this post without logging in. It may be private or age-limited.");
  }
  // Instagram lists the post more than once, and not every copy has the pages
  const post = found.find(item => pagesOf(item).length) ?? found[0];
  const pages = pagesOf(post);
  const expected = Math.max(...found.map(item => item.carousel_media_count ?? 0));
  if (pages.length < expected) throw new Error(`Instagram showed only ${pages.length} of the ${expected} pages of this post. Try it again later.`);
  return { code, author: post.user.username ?? '', caption: post.caption?.text ?? '', pages };
}

// A reel is one video, a post is one or more pictures and videos. The first version listed is the largest
function pagesOf(post) {
  return (post.carousel_media?.length ? post.carousel_media : [post]).map(({ video_versions: videos, image_versions2: pictures }) => (
    videos?.[0]?.url ? { video: videos[0].url } : { picture: pictures?.candidates?.[0]?.url }
  )).filter(page => page.video || page.picture);
}

async function loadPage(code, dir) {
  const browser = BROWSERS.find(file => fs.existsSync(file));
  if (!browser) throw new Error('Chrome or Edge is needed to read reels.');
  const { stdout } = await run(browser, [
    '--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(dir, 'browser')}`,
    '--virtual-time-budget=15000', '--dump-dom', `https://www.instagram.com/reel/${code}/`,
  ], { timeout: 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return stdout;
}

async function download(from, file) {
  const { protocol, hostname } = new URL(from);
  if (protocol !== 'https:' || !/\.(fbcdn\.net|cdninstagram\.com)$/.test(hostname)) {
    throw new Error('The file is on an unexpected server.');
  }
  const res = await fetch(from, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Downloading the post failed (${res.status}).`);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('A file in the post is too large.');
    chunks.push(chunk);
  }
  fs.writeFileSync(file, Buffer.concat(chunks));
}

// Contact sheets of evenly spaced frames, so on-screen text can be read
async function takeFrames(video, dir, name, count) {
  const { stdout } = await run('ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video], { windowsHide: true });
  const every = Math.max(Number(stdout) / count, 0.5);
  await run('ffmpeg', ['-v', 'error', '-i', video,
    '-vf', `fps=1/${every},scale=480:-2,tile=3x${FRAMES_PER_SHEET / 3}`, path.join(dir, `${name}-%d.jpg`)],
  { timeout: 120_000, windowsHide: true });
  return fs.readdirSync(dir).filter(file => file.startsWith(`${name}-`)).sort();
}

// Speech to text on this PC, with the whisper filter built into ffmpeg
async function transcribe(video, dir, name) {
  if (!fs.existsSync(MODEL)) return '';
  // Relative, because a drive letter's colon would end the filter option
  const model = path.relative(dir, MODEL).replaceAll('\\', '/');
  await run('ffmpeg', ['-v', 'error', '-i', video, '-vn',
    '-af', `whisper=model='${model}':language=auto:queue=20:destination=${name}.txt:format=text`, '-f', 'null', '-'],
  { cwd: dir, timeout: 10 * 60_000, windowsHide: true });
  return fs.readFileSync(path.join(dir, `${name}.txt`), 'utf8').trim();
}

// Instagram answers a share link by forwarding to the reel or post
async function openShareLink(code) {
  const res = await fetch(`https://www.instagram.com/share/${code.slice('share_'.length)}`,
    { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  const found = reelCode(res.headers.get('location'));
  if (!found || found.startsWith('share_')) throw new Error("This share link doesn't lead to a reel or post. Copy the link again in Instagram.");
  return found;
}

// Files go in `dir`, which the caller deletes
async function readReel(link, dir) {
  let code = reelCode(link);
  if (!code) throw new Error("That isn't an Instagram reel or post link.");
  if (code.startsWith('share_')) code = await openShareLink(code);
  const { pages, ...reel } = findReel(await loadPage(code, dir), code);
  return { ...reel, link: `https://www.instagram.com/reel/${code}/`, ...await readPages(pages, dir) };
}

async function readPages(pages, dir) {
  const many = pages.length > 1;
  const names = pages.map((page, i) => `page-${String(i + 1).padStart(2, '0')}`);
  const frames = await Promise.all(pages.map(async ({ picture }, i) => {
    if (!picture) return [];
    const file = path.join(dir, names[i]);
    await download(picture, file);
    await run('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1',
      '-vf', `scale='min(${PICTURE_WIDTH},iw)':-2`, `${file}.jpg`], { timeout: 60_000, windowsHide: true });
    return [`${names[i]}.jpg`];
  }));
  const spoken = [];
  // One video at a time, because speech to text uses the whole processor
  for (const [i, { video }] of pages.entries()) {
    if (!video) continue;
    const file = path.join(dir, `${names[i]}.mp4`);
    await download(video, file);
    const [taken, words] = await Promise.all([
      takeFrames(file, dir, names[i], many ? FRAMES_PER_SHEET : FRAMES),
      transcribe(file, dir, names[i]).catch(() => ''), // a silent video still has its pictures
    ]);
    frames[i] = taken;
    if (words) spoken.push(many ? `Page ${i + 1}: ${words}` : words);
  }
  return { frames: frames.flat(), spoken: spoken.join('\n') };
}

async function withTempDir(work) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-'));
  try {
    return await work(dir);
  } finally {
    // Chrome can hold its files for a moment after closing
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

module.exports = { findReel, readReel, withTempDir, run };

if (require.main === module) {
  withTempDir(dir => readReel(process.argv[2], dir))
    .then(reel => console.log(reel), err => { console.error(err.message); process.exitCode = 1; });
}
