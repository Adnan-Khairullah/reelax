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
  { author: 'petergriffin.ai', title: '5 Claude Code plugins: you already have 4',
    summary: 'Ponytail, Unslop, Elephant Goldfish and Claude Code Setup are already installed. The only new one is Agent Reach, which lets your agent read web pages, videos and posts.',
    spoken: "Peter, how's everyone's Claude Code ten times better than mine?\nBecause they installed these five plugins.",
    project: 'reel-thingy', project_why: 'It could read posts that need more than a caption.',
    warnings: ['Agent Reach is not a Claude Code plugin, even though the reel lists it as one.', 'Its Reddit and X access needs your login cookies. Skip those channels.'],
    steps: [
      step('Agent Reach', 'It lets Claude Code read YouTube, GitHub, RSS feeds and Reddit.', 'pipx install https://github.com/Panniantong/agent-reach/archive/main.zip\nagent-reach install --env=auto --safe', { source: 'https://github.com/Panniantong/agent-reach' }),
      step('Ponytail', 'It pushes Claude to write less code.', 'Nothing to install. You already have ponytail@ponytail.', { already_have: true, source: '' }),
    ] },
  { author: 'someone', title: 'Search code faster with ripgrep', summary: 'One free tool.', spoken: '', project: '', project_why: '', warnings: [],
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
