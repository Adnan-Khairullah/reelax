/**
 * Makes the password hash and secret keys, once.
 *   .env        stays on this PC, for the helper
 *   vercel.env  gets pasted into Vercel, then deleted
 */
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');
const bcrypt = require('bcryptjs');

const file = name => path.join(__dirname, '..', name);
const key = () => randomBytes(32).toString('hex');

async function main() {
  for (const name of ['.env', 'vercel.env']) {
    if (fs.existsSync(file(name))) throw new Error(`${name} already exists. Delete it first if you want new keys.`);
  }
  const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
  const password = (await ask.question('Choose a password for the website (12 characters or more): ')).trim();
  ask.close();
  // bcrypt ignores everything after 72 bytes
  if (password.length < 12 || Buffer.byteLength(password) > 72) throw new Error('Use 12 to 72 characters.');

  const helperKey = key();
  fs.writeFileSync(file('.env'), `SITE_URL=\nHELPER_KEY=${helperKey}\n`);
  fs.writeFileSync(file('vercel.env'), [
    'SUPABASE_URL=', 'SUPABASE_SECRET_KEY=',
    `PASSWORD_HASH=${await bcrypt.hash(password, 12)}`,
    `SESSION_SECRET=${key()}`, `HELPER_KEY=${helperKey}`, `SHARE_KEY=${key()}`, '',
  ].join('\n'));
  console.log('Made .env and vercel.env. README.md says what to do with them.');
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
