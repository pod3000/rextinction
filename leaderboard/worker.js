// The world ranking for REXTINCTION: a Cloudflare Worker with a D1 database. See README.md in this folder.
//
//   GET  /scores                                -> { top }
//   POST /runs                                  -> { token, top }   when a run starts
//   POST /scores { token, player, name, score } -> { rank, top }    when it ends; rank is null outside the top
//
// Scores are saved the moment a run ends, under ??? until the player types three letters.

const KEEP = 100; // places in the ranking
const ORIGINS = ['https://pod3000.github.io', 'http://localhost:8080', 'http://127.0.0.1:8080'];
const MAX_RUN_MS = 24 * 3600 * 1000; // a run may be paused for a long time
const SLACK_SECONDS = 5; // for slow connections
const CACHE_MS = 5000;

// Keep the same as BASE_SPEED, speedAt() and the distance formula in js/main.js
const BASE_SPEED = 17.5, SPEED_PER_METER = 0.0115, METERS_PER_SPEED = 0.65;

const TOP = 'SELECT name, score FROM scores ORDER BY score DESC, created LIMIT ?';

let cache = { top: null, at: 0 };

// A run gets faster on a fixed curve, so every distance takes a known time to reach
export function fastestSeconds(meters) {
  const k = SPEED_PER_METER * METERS_PER_SPEED;
  return Math.log(1 + (meters * SPEED_PER_METER) / BASE_SPEED) / k;
}

const encoder = new TextEncoder();
const toHex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex) => new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));
function signingKey(secret) {
  if (!secret) throw new Error('RUN_SECRET is not set'); // never fall back to a key anyone could guess
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function createToken(secret) {
  const run = `${crypto.randomUUID()}.${Date.now()}`;
  return `${run}.${toHex(await crypto.subtle.sign('HMAC', await signingKey(secret), encoder.encode(run)))}`;
}

// Returns { id, startedAt }, or null for a token this server didn't make
async function readToken(secret, token) {
  const parts = /^([0-9a-f-]{36})\.(\d{13})\.([0-9a-f]{64})$/.exec(token);
  if (!parts) return null;
  const [, id, startedAt, signature] = parts;
  const real = await crypto.subtle.verify('HMAC', await signingKey(secret), fromHex(signature), encoder.encode(`${id}.${startedAt}`));
  return real ? { id, startedAt: Number(startedAt) } : null;
}

async function readTop(db) {
  if (!cache.top || Date.now() - cache.at > CACHE_MS) {
    const { results } = await db.prepare(TOP).bind(KEEP).all();
    cache = { top: results, at: Date.now() };
  }
  return cache.top;
}

async function saveScore(env, body) {
  const { token, player, name, score } = body ?? {};
  if (typeof token !== 'string' || typeof player !== 'string' || !/^[0-9a-f-]{36}$/.test(player)
    || typeof name !== 'string' || !/^([A-Z]{3}|\?{3})$/.test(name)
    || !Number.isInteger(score) || score < 1 || score > 999999) return [400, { error: 'bad request' }];

  const run = await readToken(env.RUN_SECRET, token);
  if (!run) return [403, { error: 'run' }];
  const took = Date.now() - run.startedAt;
  if (took > MAX_RUN_MS || took / 1000 + SLACK_SECONDS < fastestSeconds(score)) return [403, { error: 'run' }];

  let results;
  try {
    results = await env.DB.batch([
      // One place per player: their best run. The same run may be sent again to change its name.
      env.DB.prepare(`INSERT INTO scores (player, name, score, run, created) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (player) DO UPDATE SET name = excluded.name, score = excluded.score, run = excluded.run,
          created = CASE WHEN excluded.run = scores.run THEN scores.created ELSE excluded.created END
        WHERE excluded.score > scores.score OR (excluded.run = scores.run AND excluded.score = scores.score)`)
        .bind(player, name, score, run.id, Date.now()),
      env.DB.prepare('DELETE FROM scores WHERE player NOT IN (SELECT player FROM scores ORDER BY score DESC, created LIMIT ?)').bind(KEEP),
      env.DB.prepare('SELECT player, name, score FROM scores ORDER BY score DESC, created LIMIT ?').bind(KEEP),
    ]);
  } catch (err) {
    if (String(err).includes('UNIQUE')) return [409, { error: 'run' }]; // this run already belongs to another player
    throw err;
  }
  const rows = results[2].results;
  const top = rows.map((row) => ({ name: row.name, score: row.score })); // player ids stay private
  cache = { top, at: Date.now() };
  return [200, { rank: rows.findIndex((row) => row.player === player) + 1 || null, top }];
}

async function route(request, env) {
  const { pathname } = new URL(request.url);
  if (request.method === 'GET' && pathname === '/scores') return [200, { top: await readTop(env.DB) }];
  if (request.method === 'POST' && pathname === '/runs') return [200, { token: await createToken(env.RUN_SECRET), top: await readTop(env.DB) }];
  if (request.method === 'POST' && pathname === '/scores') {
    const text = await request.text();
    let body = null;
    try { if (text.length < 1000) body = JSON.parse(text); } catch {}
    return saveScore(env, body);
  }
  return [404, { error: 'not found' }];
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (ORIGINS.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...headers, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } });
    }
    let status, body;
    try {
      [status, body] = await route(request, env);
    } catch (err) {
      console.error(err);
      [status, body] = [500, { error: 'server' }];
    }
    return new Response(JSON.stringify(body), { status, headers });
  },
};
