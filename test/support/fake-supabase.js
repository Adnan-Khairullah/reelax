/**
 * Local stand-in for Supabase: runs the real schema.sql in an embedded Postgres
 * and answers the function calls the server makes.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', '..', 'supabase', 'schema.sql'), 'utf8');

// The parts of a Supabase project that schema.sql expects to exist already
const SUPABASE_BASE = `
  create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

const name = value => {
  if (!/^\w+$/.test(value)) throw new Error(`Bad name: ${value}`);
  return `"${value}"`;
};

async function startFakeSupabase() {
  const db = new PGlite();
  await db.exec(SUPABASE_BASE);
  await db.exec(SCHEMA);
  await db.exec(SCHEMA); // must be safe to run twice

  function call(fn, args = {}, role = 'service_role') {
    const list = Object.keys(args).map((arg, i) => `${name(arg)} => $${i + 1}`).join(', ');
    return db.transaction(async tx => {
      await tx.exec(`set local role ${name(role)}`);
      const { rows } = await tx.query(`select to_jsonb(public.${name(fn)}(${list})) as result`, Object.values(args));
      return rows[0].result;
    });
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    res.setHeader('content-type', 'application/json');
    try {
      res.end(JSON.stringify(await call(req.url.replace('/rest/v1/rpc/', ''), raw ? JSON.parse(raw) : {})));
    } catch (err) {
      res.statusCode = Number(/^PT(\d+)$/.exec(err.code || '')?.[1] || 400);
      res.end(JSON.stringify({ code: err.code, message: err.message, details: null, hint: null }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  return {
    db, call,
    url: `http://127.0.0.1:${server.address().port}`,
    async stop() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await db.close();
    },
  };
}

module.exports = { startFakeSupabase };
