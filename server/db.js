const { createClient } = require('@supabase/supabase-js');
const config = require('./config');

// Uses the secret key, so this client must never be exposed to the browser.
const supabase = createClient(config.supabaseUrl, config.supabaseKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// Database functions raise PT4xx for problems the user can fix (see schema.sql).
async function call(name, params) {
  const { data, error } = await supabase.rpc(name, params);
  if (!error) return data;
  const match = /^PT(4\d\d)$/.exec(error.code || '');
  if (match) throw Object.assign(new Error(error.message), { status: Number(match[1]) });
  throw Object.assign(new Error(error.message || 'Database error'), { cause: error });
}

module.exports = { call };
