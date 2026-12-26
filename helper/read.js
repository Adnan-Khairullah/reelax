/**
 * Reads one public reel without logging in: caption, author, still frames and speech.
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
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
];

// The page also carries other people's reels, so match on the code
function findReel(html, code) {
  const find = value => {
    if (!value || typeof value !== 'object') return null;
    if (value.code === code && value.user) return value;
    for (const child of Object.values(value)) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  for (const [, json] of html.matchAll(/<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
    if (!json.includes(code)) continue;
    let data;
    try { data = JSON.parse(json); } catch { continue; }
    const reel = find(data);
    if (reel) {
      return {
        code,
        author: reel.user.username ?? '',
        caption: reel.caption?.text ?? '',
        videoUrl: reel.video_versions?.[0]?.url ?? null,
      };
    }
  }
  if (/<title>[^<]*isn.t available/i.test(html)) throw new Error('This reel was removed or the link is wrong.');
  throw new Error("Instagram didn't show this reel without logging in. It may be private or age-limited.");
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

async function downloadVideo(videoUrl, file) {
  const { protocol, hostname } = new URL(videoUrl);
  if (protocol !== 'https:' || !/\.(fbcdn\.net|cdninstagram\.com)$/.test(hostname)) {
    throw new Error('The video is on an unexpected server.');
  }
  const res = await fetch(videoUrl, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`The video download failed (${res.status}).`);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_VIDEO_BYTES) throw new Error('The video is too large.');
    chunks.push(chunk);
  }
  fs.writeFileSync(file, Buffer.concat(chunks));
}

// Contact sheets of evenly spaced frames, so on-screen text can be read
async function takeFrames(video, dir) {
  const { stdout } = await run('ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video], { windowsHide: true });
  const every = Math.max(Number(stdout) / FRAMES, 0.5);
  await run('ffmpeg', ['-v', 'error', '-i', video,
    '-vf', `fps=1/${every},scale=480:-2,tile=3x${FRAMES_PER_SHEET / 3}`, path.join(dir, 'frames-%d.jpg')],
  { timeout: 120_000, windowsHide: true });
  return fs.readdirSync(dir).filter(name => /^frames-\d+\.jpg$/.test(name));
}

// Speech to text on this PC, with the whisper filter built into ffmpeg
async function transcribe(video, dir) {
  if (!fs.existsSync(MODEL)) return '';
  // Relative, because a drive letter's colon would end the filter option
  const model = path.relative(dir, MODEL).replaceAll('\\', '/');
  await run('ffmpeg', ['-v', 'error', '-i', video, '-vn',
    '-af', `whisper=model='${model}':language=auto:queue=20:destination=spoken.txt:format=text`, '-f', 'null', '-'],
  { cwd: dir, timeout: 10 * 60_000, windowsHide: true });
  return fs.readFileSync(path.join(dir, 'spoken.txt'), 'utf8').trim();
}

// Instagram answers a share link by forwarding to the reel
async function openShareLink(code) {
  const res = await fetch(`https://www.instagram.com/share/${code.slice('share_'.length)}`,
    { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  const found = reelCode(res.headers.get('location'));
  if (!found || found.startsWith('share_')) throw new Error("This share link doesn't lead to a reel. Copy the link again in Instagram.");
  return found;
}

// Files go in `dir`, which the caller deletes
async function readReel(link, dir) {
  let code = reelCode(link);
  if (!code) throw new Error("That isn't an Instagram reel link.");
  if (code.startsWith('share_')) code = await openShareLink(code);
  const { videoUrl, ...reel } = findReel(await loadPage(code, dir), code);
  Object.assign(reel, { frames: [], spoken: '' });
  if (videoUrl) {
    const video = path.join(dir, 'reel.mp4');
    await downloadVideo(videoUrl, video);
    [reel.frames, reel.spoken] = await Promise.all([
      takeFrames(video, dir),
      transcribe(video, dir).catch(() => ''), // a silent reel still has its caption and frames
    ]);
  }
  return reel;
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
