/**
 * Runs the website on throwaway data, without Supabase. Everything is lost on exit.
 * Set HELPER_KEY to let the real helper connect; EMPTY=1 starts without sample reels.
 */
const DEMO_PASSWORD = 'demo-pass-1';
const PORT = process.env.DEMO_PORT || 3190;
const { randomBytes } = require('crypto');

const step = (title, why, action, extra) => ({
  title, why, action, source: 'https://github.com/a/b', source_ok: true, already_have: false, ...extra });
const PLANS = [
  { author: 'petergriffin.ai', title: 'Make AI videos on your own PC with Wan 2.2',
    summary: 'The reel shows Wan 2.2, a free video model that runs at home. ComfyUI is the practical way to use it, and it needs a suitable graphics card, so the first step checks that.',
    spoken: 'Stop spending 129 dollars a month on AI video.\nThis one is free and runs on your own machine.',
    warnings: ['"Unlimited" depends on your graphics card. On 8 GB, expect short clips and slow runs.', 'The model files are about 18 GB. Check your disk first.'],
    steps: [
      step('ComfyUI', 'The app that runs the video model on your PC.', 'Check for an NVIDIA card with 8 GB or more, and stop if there is none.\nThen install ComfyUI from its official project.', { source: 'https://github.com/Comfy-Org/ComfyUI' }),
      step('Wan 2.2 model (suggest skipping)', 'The free model that makes the clips.\nWhy skip it: On 8 GB each clip takes many minutes. It is worth it with 16 GB or more.', 'Download the 5B model files, about 18 GB, into the ComfyUI models folder.', { source: 'https://github.com/Wan-Video/Wan2.2' }),
      step('ffmpeg', 'It joins the clips into one video.', 'Nothing to install. You already have ffmpeg.', { already_have: true, source: '' }),
    ] },
  { author: 'someone', title: 'Search code faster with ripgrep', summary: 'One free tool.', spoken: '', warnings: [],
    steps: [step('ripgrep', 'It searches a whole project in a moment.', 'winget install -e --id BurntSushi.ripgrep.MSVC', { source: 'https://github.com/BurntSushi/ripgrep' })] },
];

async function main() {
  const supabase = await require('../test/support/fake-supabase').startFakeSupabase();
  Object.assign(process.env, {
    SUPABASE_URL: supabase.url, SUPABASE_SECRET_KEY: 'demo',
    SESSION_SECRET: randomBytes(32).toString('hex'),
    HELPER_KEY: process.env.HELPER_KEY || randomBytes(32).toString('hex'),
    SHARE_KEY: randomBytes(32).toString('hex'),
    PASSWORD_HASH: await require('bcryptjs').hash(DEMO_PASSWORD, 10),
  });

  if (!process.env.EMPTY) {
    for (const [i, code] of ['DgxqoPSTMrN', 'DhLbhymzSgf', 'DhBCqboR01a', 'DhI0ceftEXY'].entries()) {
      await supabase.call('add_reels', { p_codes: [code] });
      const job = await supabase.call('next_job');
      if (PLANS[i]) await supabase.call('finish_reel', { p_id: job.id, p_plan: PLANS[i] });
      if (i === 1) {
        const { reels } = await supabase.call('site_state');
        await supabase.call('set_step_approval', { p_id: reels[0].steps[0].id, p_approved: true });
        await supabase.db.query("update public.steps set approved_at = now() - interval '1 hour' where status = 'approved'");
        const { id } = await supabase.call('next_job');
        await supabase.call('finish_step', { p_id: id, p_ok: true, p_result: 'ripgrep 15 is installed. Type rg in a new terminal to use it.' });
      }
      if (i === 2) await supabase.call('fail_reel', { p_id: job.id, p_error: 'This reel was removed or the link is wrong.' });
    }
  }

  require('../server/index').listen(PORT, '127.0.0.1', () => {
    console.log(`Demo running at http://127.0.0.1:${PORT} with password ${DEMO_PASSWORD}`);
  });
}

main();
