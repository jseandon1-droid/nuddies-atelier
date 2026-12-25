/* Nuddies Atelier — accounts API (Cloudflare Worker + D1).
 *
 * Zero personal data: accounts are a username + password. No email, phone, real name, IP
 * address, user agent, cookies or analytics are collected or stored, and Workers logging is
 * off (wrangler.toml). The one exception to "never reads": the sign-in, sign-up, recovery,
 * proof-of-work and holdings routes key short-lived abuse counters on the caller's address. Only a peppered
 * HMAC of it is written (rate_limits.k), never the address itself, and the row expires with its
 * window (15 min to 1 h). It is never linked to an account or returned.
 *
 * Secrets never arrive in readable form. The browser turns the password into
 *   authKey = PBKDF2-SHA256(password, "nuddies-atelier/v1/auth/<username>", 600 000 rounds)
 * and the 12 recovery words into
 *   recoveryKey = SHA-256("nuddies-atelier/v1/recovery/<username>/<words>")
 * and the server stores only HMAC-SHA256(PEPPER, kind | random salt | key). The PEPPER is a
 * Worker secret that never touches the database, so a stolen database alone cannot even be
 * brute-forced, and with the pepper every guess still costs 600k PBKDF2 rounds.
 *
 * Sessions are random 256-bit bearer tokens; only their SHA-256 is stored. 60-day lifetime.
 * Brute force, without letting strangers lock anyone out:
 *   sign-in   10 wrong passwords per username+address and 50 per address in 15 min, then 429.
 *             A username never locks: past 20 misses from anywhere in an hour, each further
 *             attempt on it needs a proof-of-work.
 *   recovery  5 wrong tries per username+address and 20 per address in 1 h, then 429;
 *             the username's recovery only locks (1 h) after 50 consecutive misses from anywhere.
 *   requests  /v1/login 60 per 10 min, /v1/signup and /v1/recover 20 per hour, /v1/pow 30 per
 *             10 min, per address; Helius-backed routes 30 per 10 min, per user+address.
 * Addresses are counted per IPv4 address or per IPv6 /64; wrong guesses are also capped per
 * IPv6 /48 (100 sign-in per 15 min, 40 recovery per hour). Sign-ups need a small proof-of-work
 * (no CAPTCHA, no tracking).
 */

const enc = new TextEncoder();
const dec = new TextDecoder();
const now = () => Math.floor(Date.now() / 1000);

const SESSION_TTL = 60 * 24 * 3600;
// Global per-username recovery lock: only reached by a distributed attack, so it sits far above the
// per-address limits below (which are what a single attacker actually runs into). Sign-in has no
// such lock (strangers could use it to shut the owner out); see login_user.
const MAX_REC_FAILS = 50, REC_LOCK_SECS = 60 * 60;
// [cap, window seconds]. *_req count every request; the rest count failures only.
const LIMITS = {
  login_req: [60, 600], signup_req: [20, 3600], recover_req: [20, 3600], pow_req: [30, 600], helius_req: [30, 600],
  login_pair: [10, 15 * 60], login_ip: [50, 15 * 60], login_48: [100, 15 * 60],
  rec_pair: [5, 60 * 60], rec_ip: [20, 60 * 60], rec_48: [40, 60 * 60],
  // Wrong passwords per username from anywhere; past the cap, attempts need a proof-of-work.
  // The count expires with its window.
  login_user: [20, 60 * 60],
};
const POW_BITS = 17, POW_TTL = 10 * 60;
const WALLET_TTL = 5 * 60;
const MAX_CREATIONS = 300;
const MAX_BODY = 8192;
const RESERVED = new Set(['admin', 'administrator', 'mod', 'moderator', 'nuddies', 'nuddiesnwo', 'atelier',
  'official', 'support', 'staff', 'team', 'root', 'system', 'null', 'undefined', 'anonymous']);

class HttpError extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra || {}; }
}

// ---------- encoding helpers ----------
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
function fromHex(s) { const a = new Uint8Array(s.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(s.substr(i * 2, 2), 16); return a; }
function b64url(bytes) { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function b64urlDecode(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const bin = atob(s); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a; }
function b64Decode(s) { const bin = atob(s); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a; }
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  if (typeof s !== 'string' || !s.length || s.length > 64) return null;
  const bytes = [0];
  for (const ch of s) {
    const v = B58.indexOf(ch); if (v < 0) return null;
    let carry = v;
    for (let i = 0; i < bytes.length; i++) { carry += bytes[i] * 58; bytes[i] = carry & 0xff; carry >>= 8; }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (const ch of s) { if (ch === '1') bytes.push(0); else break; }
  return new Uint8Array(bytes.reverse());
}
function safeEq(a, b) { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
function randBytes(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return a; }
async function sha256hex(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }

// ---------- pepper / MAC ----------
let keyCache = null;
async function pepperKey(env) {
  const p = env.PEPPER;
  if (typeof p !== 'string' || !/^[0-9a-f]{64}$/.test(p)) throw new HttpError(503, 'not_configured');
  if (keyCache && keyCache.p === p) return keyCache.k;
  const k = await crypto.subtle.importKey('raw', fromHex(p), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  keyCache = { p, k }; return k;
}
async function mac(env, ...parts) { return hex(await crypto.subtle.sign('HMAC', await pepperKey(env), enc.encode(parts.join('|')))); }
async function signTok(env, kind, payload) { const body = b64url(enc.encode(JSON.stringify(payload))); return body + '.' + await mac(env, 'tok', kind, body); }
async function openTok(env, kind, tok) {
  if (typeof tok !== 'string' || tok.length > 800) return null;
  const i = tok.indexOf('.'); if (i < 1) return null;
  const body = tok.slice(0, i), sig = tok.slice(i + 1);
  if (!safeEq(await mac(env, 'tok', kind, body), sig)) return null;
  try { const p = JSON.parse(dec.decode(b64urlDecode(body))); return (p && p.e >= now()) ? p : null; } catch { return null; }
}

// ---------- validation ----------
function normUser(u) {
  if (typeof u !== 'string') throw new HttpError(400, 'bad_username');
  u = u.trim().toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(u)) throw new HttpError(400, 'bad_username');
  return u;
}
function checkKey(k) { if (typeof k !== 'string' || !/^[0-9a-f]{64}$/.test(k)) throw new HttpError(400, 'bad_key'); return k; }
const CAT_RE = /^[A-Za-z][A-Za-z0-9 &'-]{0,39}$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9 ._'&()+,-]{0,118}\.png$/;
function canonCombo(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new HttpError(400, 'bad_combo');
  const keys = Object.keys(c);
  if (!keys.length || keys.length > 16) throw new HttpError(400, 'bad_combo');
  const out = {};
  for (const k of keys.sort()) {
    const v = c[k];
    if (!CAT_RE.test(k) || !(v === null || (typeof v === 'string' && FILE_RE.test(v)))) throw new HttpError(400, 'bad_combo');
    out[k] = v;
  }
  return JSON.stringify(out);
}
function solAddr(a) { const b = b58decode(a); if (!b || b.length !== 32) throw new HttpError(400, 'bad_address'); return b; }
function httpsUrl(u) { return (typeof u === 'string' && /^https:\/\/[^\s"'<>]{1,500}$/.test(u)) ? u : null; }

// ---------- per-address abuse counters ----------
// Counter identity: IPv4 = the full address; IPv6 = its /64 (one subscriber usually holds a whole
// /64, so per-address limits would be trivial to dodge). IPv4-mapped IPv6 counts as IPv4.
function expandIpv6(s) {
  if (!s.includes(':') || s.length > 45) return null;
  let tail = [];
  const v4 = s.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) {
    const q = v4[2].split('.').map(Number);
    if (q.some((x) => x > 255)) return null;
    tail = [(q[0] << 8) | q[1], (q[2] << 8) | q[3]];
    s = v4[1].endsWith('::') ? v4[1] : v4[1].slice(0, -1);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const part = (x) => (x === '' ? [] : x.split(':'));
  const head = part(halves[0]), rest = halves.length === 2 ? part(halves[1]) : [];
  for (const x of [...head, ...rest]) if (!/^[0-9a-f]{1,4}$/.test(x)) return null;
  const n = head.length + rest.length + tail.length;
  if (halves.length === 1 ? n !== 8 : n > 7) return null;
  return [...head.map((x) => parseInt(x, 16)), ...Array(8 - n).fill(0), ...rest.map((x) => parseInt(x, 16)), ...tail];
}
function ipKey(req) {
  const s = String(req.headers.get('cf-connecting-ip') || '0.0.0.0').slice(0, 64).trim().toLowerCase().replace(/%.*$/, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return '4:' + s;
  const g = expandIpv6(s);
  if (!g) return 'x:' + s;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return `4:${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  return '6:' + g.slice(0, 4).map((x) => x.toString(16)).join(':') + '::/64';
}
// Fixed-window counters (atomic upsert). The key is a peppered HMAC: the address is never stored.
async function bump(env, scopes) {
  const t = now(), keys = [];
  for (const [scope, id] of scopes) {
    const win = LIMITS[scope][1], w = Math.floor(t / win);
    keys.push({ scope, k: scope + ':' + w + ':' + (await mac(env, 'rl', scope, id)).slice(0, 32), exp: (w + 1) * win, retry: (w + 1) * win - t });
  }
  const res = await env.DB.batch(keys.map((c) => env.DB.prepare(
    'INSERT INTO rate_limits (k, n, exp) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n').bind(c.k, c.exp)));
  let retry = 0, left = Infinity;
  keys.forEach((c, i) => {
    const n = res[i].results[0].n, cap = LIMITS[c.scope][0];
    if (n > cap) retry = Math.max(retry, c.retry); else left = Math.min(left, cap - n);
  });
  const release = () => env.DB.batch(keys.map((c) => env.DB.prepare('UPDATE rate_limits SET n = n - 1 WHERE k = ? AND n > 0').bind(c.k)));
  return { retry, left, release };
}
// Every request counts. With userId, the counter is per user+address.
async function limitRequests(env, req, scope, userId) {
  const r = await bump(env, [[scope, userId === undefined ? ipKey(req) : userId + '|' + ipKey(req)]]);
  if (r.retry) throw new HttpError(429, 'locked', { retryAfter: r.retry });
}
// Failures only: a slot is taken before the check (so parallel guesses cannot slip past the cap)
// and handed back when the attempt turns out not to be a wrong guess.
async function reserveFailure(env, req, pairScope, ipScope, netScope, username) {
  const ip = ipKey(req);
  const scopes = [[pairScope, username + '|' + ip], [ipScope, ip]];
  // IPv6 only: one customer or host can hold a whole /48, which is 65,536 separate /64s.
  if (ip.startsWith('6:')) scopes.push([netScope, ip.slice(2).split(':').slice(0, 3).join(':') + '::/48']);
  const r = await bump(env, scopes);
  if (r.retry) { await r.release(); throw new HttpError(429, 'locked', { retryAfter: r.retry }); }
  return r;
}

// ---------- sessions ----------
async function newSession(env, userId) {
  const token = 'nat_' + b64url(randBytes(32));
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires) VALUES (?, ?, ?)')
    .bind(await sha256hex(token), userId, now() + SESSION_TTL).run();
  return token;
}
async function authed(req, env) {
  const m = /^Bearer (nat_[A-Za-z0-9_-]{43})$/.exec(req.headers.get('authorization') || '');
  if (!m) throw new HttpError(401, 'signed_out');
  const th = await sha256hex(m[1]);
  const row = await env.DB.prepare(
    'SELECT s.user_id AS id, s.expires, u.username, u.salt, u.auth_hash, u.wallet, u.pfp ' +
    'FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').bind(th).first();
  if (!row || row.expires < now()) {
    if (row) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(th).run();
    throw new HttpError(401, 'signed_out');
  }
  row.token_hash = th; return row;
}
// Checks a password-derived key behind the failure counters. row may be null (unknown username):
// the same work is done and the miss counts, so usernames cannot be probed for free.
// The username's own count never refuses anyone; past its cap it only asks for a proof-of-work.
async function guardedPassword(env, req, username, row, authKey, pow) {
  const slot = await reserveFailure(env, req, 'login_pair', 'login_ip', 'login_48', username);
  let user;
  try {
    user = await bump(env, [['login_user', username]]);
    if (user.retry) await spendPow(env, pow);
    const h = await mac(env, 'auth', row ? row.salt : '00000000000000000000000000000000', authKey);
    if (!row || !safeEq(h, row.auth_hash)) throw new HttpError(401, 'bad_credentials');
  } catch (e) {
    if (e instanceof HttpError && e.code === 'bad_credentials') e.extra.attemptsLeft = slot.left;
    else { await slot.release(); if (user) await user.release(); }   // not a wrong guess
    throw e;
  }
  await slot.release(); await user.release();
}
function parsePfp(s) { try { return s ? JSON.parse(s) : null; } catch { return null; } }
async function me(env, userId) {
  const u = await env.DB.prepare('SELECT username, wallet, pfp, created_day FROM users WHERE id = ?').bind(userId).first();
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM creations WHERE user_id = ?').bind(userId).first();
  return { username: u.username, wallet: u.wallet || null, pfp: parsePfp(u.pfp), creations: n ? n.n : 0,
    since: u.created_day, holdings: !!env.HELIUS_API_KEY };
}

// ---------- proof of work ----------
function leadingZeroBits(h) { let n = 0; for (const ch of h) { const v = parseInt(ch, 16); if (v === 0) { n += 4; continue; } n += Math.clz32(v) - 28; break; } return n; }
async function spendPow(env, pow) {
  if (!pow || typeof pow.counter !== 'string' || !/^\d{1,12}$/.test(pow.counter)) throw new HttpError(400, 'pow_required');
  const p = await openTok(env, 'pow', pow.challenge);
  if (!p) throw new HttpError(400, 'pow_expired');
  if (leadingZeroBits(await sha256hex(pow.challenge + ':' + pow.counter)) < p.b) throw new HttpError(400, 'pow_invalid');
  const r = await env.DB.prepare('INSERT OR IGNORE INTO pow_used (nonce, expires) VALUES (?, ?)').bind(p.n, p.e).run();
  if (!r.meta || r.meta.changes !== 1) throw new HttpError(400, 'pow_expired');
}

// ---------- Solana ----------
async function edVerify(pub, sig, msg) {
  let last;
  for (const alg of [{ name: 'Ed25519' }, { name: 'NODE-ED25519', namedCurve: 'NODE-ED25519' }]) {
    let key;
    try { key = await crypto.subtle.importKey('raw', pub, alg, false, ['verify']); } catch (e) { last = e; continue; }
    return crypto.subtle.verify(alg, key, sig, msg);
  }
  throw last;
}
// Sign In With Solana layout. accounts.js rebuilds this text and refuses to sign anything else,
// so change both together.
function walletMessage(env, username, address, p) {
  const host = env.SITE_HOST || 'atelier.nuddiesnwo.xyz';
  return `${host} wants you to sign in with your Solana account:\n${address}\n\n` +
    `Link this wallet to the Nuddies Atelier account ${username}. This is not a transaction. It costs nothing and gives no access to your funds.\n\n` +
    `URI: https://${host}\nVersion: 1\nChain ID: mainnet\nNonce: ${p.nonce}\n` +
    `Issued At: ${new Date(p.issued * 1000).toISOString()}\nExpiration Time: ${new Date(p.expires * 1000).toISOString()}`;
}
async function helius(env, method, params) {
  if (!env.HELIUS_API_KEY) throw new HttpError(503, 'holdings_unavailable');
  let r;
  try {
    // HELIUS_URL is only overridden by the test suite (a local mock); production uses Helius mainnet.
    r = await fetch((env.HELIUS_URL || 'https://mainnet.helius-rpc.com/') + '?api-key=' + encodeURIComponent(env.HELIUS_API_KEY), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'atelier', method, params }) });
  } catch { throw new HttpError(502, 'holdings_upstream'); }
  if (!r.ok) throw new HttpError(502, 'holdings_upstream');
  const j = await r.json().catch(() => null);
  if (!j || j.error) throw new HttpError(502, 'holdings_upstream');
  return j.result;
}
function inCollection(env, a) { return Array.isArray(a.grouping) && a.grouping.some((g) => g.group_key === 'collection' && g.group_value === env.COLLECTION); }
function assetView(a) {
  const c = a.content || {}, files = Array.isArray(c.files) ? c.files : [];
  const image = httpsUrl(c.links && c.links.image) || httpsUrl(files[0] && files[0].uri);
  return { mint: a.id, name: String((c.metadata && c.metadata.name) || 'Nuddies').slice(0, 80), image,
    thumb: httpsUrl(files[0] && files[0].cdn_uri) || image };
}

// ---------- request plumbing ----------
async function readJson(req) {
  const len = +(req.headers.get('content-length') || 0);
  if (len > MAX_BODY) throw new HttpError(413, 'too_large');
  const t = await req.text();
  if (t.length > MAX_BODY) throw new HttpError(413, 'too_large');
  try { const j = JSON.parse(t || '{}'); if (j && typeof j === 'object') return j; } catch {}
  throw new HttpError(400, 'bad_json');
}
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

async function route(req, env, ctx) {
  const url = new URL(req.url), p = url.pathname, m = req.method;

  if (m === 'GET' && p === '/v1/health') return json({ ok: true, configured: /^[0-9a-f]{64}$/.test(env.PEPPER || ''), holdings: !!env.HELIUS_API_KEY });

  if (m === 'GET' && p === '/v1/pow') {
    await limitRequests(env, req, 'pow_req');
    const pl = { n: hex(randBytes(16)), e: now() + POW_TTL, b: POW_BITS };
    return json({ challenge: await signTok(env, 'pow', pl), bits: POW_BITS });
  }

  if (m === 'POST' && p === '/v1/signup') {
    await limitRequests(env, req, 'signup_req');
    const b = await readJson(req);
    const username = normUser(b.username); checkKey(b.authKey); checkKey(b.recoveryKey);
    if (RESERVED.has(username)) throw new HttpError(409, 'username_taken');
    if (await env.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind(username).first()) throw new HttpError(409, 'username_taken');
    await spendPow(env, b.pow);
    const salt = hex(randBytes(16));
    const day = new Date().toISOString().slice(0, 10);
    let row;
    try {
      row = await env.DB.prepare('INSERT INTO users (username, salt, auth_hash, rec_hash, created_day) VALUES (?, ?, ?, ?, ?) RETURNING id')
        .bind(username, salt, await mac(env, 'auth', salt, b.authKey), await mac(env, 'rec', salt, b.recoveryKey), day).first();
    } catch (e) {
      if (/UNIQUE/i.test(String(e && e.message))) throw new HttpError(409, 'username_taken');
      throw e;
    }
    return json({ token: await newSession(env, row.id), me: await me(env, row.id) }, 201);
  }

  if (m === 'POST' && p === '/v1/login') {
    await limitRequests(env, req, 'login_req');
    const b = await readJson(req);
    const username = normUser(b.username); checkKey(b.authKey);
    const row = await env.DB.prepare('SELECT id, salt, auth_hash FROM users WHERE username = ?').bind(username).first();
    await guardedPassword(env, req, username, row, b.authKey, b.pow);
    return json({ token: await newSession(env, row.id), me: await me(env, row.id) });
  }

  if (m === 'POST' && p === '/v1/recover') {
    await limitRequests(env, req, 'recover_req');
    const b = await readJson(req);
    const username = normUser(b.username); checkKey(b.recoveryKey); checkKey(b.newAuthKey); checkKey(b.newRecoveryKey);
    const slot = await reserveFailure(env, req, 'rec_pair', 'rec_ip', 'rec_48', username);
    const row = await env.DB.prepare('SELECT id, salt, rec_hash, rec_fails, rec_locked_until FROM users WHERE username = ?').bind(username).first();
    const t = now();
    if (!row) { await mac(env, 'rec', '00000000000000000000000000000000', b.recoveryKey); throw new HttpError(401, 'bad_recovery', { attemptsLeft: slot.left }); }
    if (row.rec_locked_until > t) { await slot.release(); throw new HttpError(429, 'locked', { retryAfter: row.rec_locked_until - t }); }
    if (!safeEq(await mac(env, 'rec', row.salt, b.recoveryKey), row.rec_hash)) {
      const r = await env.DB.prepare('UPDATE users SET rec_fails = rec_fails + 1 WHERE id = ? RETURNING rec_fails').bind(row.id).first();
      if (r && r.rec_fails >= MAX_REC_FAILS) {
        await env.DB.prepare('UPDATE users SET rec_fails = 0, rec_locked_until = ? WHERE id = ?').bind(t + REC_LOCK_SECS, row.id).run();
        throw new HttpError(429, 'locked', { retryAfter: REC_LOCK_SECS });
      }
      throw new HttpError(401, 'bad_recovery', { attemptsLeft: slot.left });
    }
    await slot.release();
    // Fresh salt + both secrets replaced; the old recovery words stop working and every device is signed out.
    const salt = hex(randBytes(16));
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET salt = ?, auth_hash = ?, rec_hash = ?, rec_fails = 0, rec_locked_until = 0 WHERE id = ?')
        .bind(salt, await mac(env, 'auth', salt, b.newAuthKey), await mac(env, 'rec', salt, b.newRecoveryKey), row.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.id),
    ]);
    return json({ token: await newSession(env, row.id), me: await me(env, row.id) });
  }

  // ----- everything below needs a session -----
  const user = await authed(req, env);

  if (m === 'GET' && p === '/v1/me') return json(await me(env, user.id));

  if (m === 'POST' && p === '/v1/logout') {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.token_hash).run();
    return json({ ok: true });
  }

  if (m === 'POST' && p === '/v1/password') {
    const b = await readJson(req); checkKey(b.authKey); checkKey(b.newAuthKey);
    await guardedPassword(env, req, user.username, user, b.authKey, b.pow);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET auth_hash = ? WHERE id = ?').bind(await mac(env, 'auth', user.salt, b.newAuthKey), user.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.id, user.token_hash),
    ]);
    return json({ ok: true });
  }

  if (m === 'POST' && p === '/v1/account/delete') {
    const b = await readJson(req); checkKey(b.authKey);
    await guardedPassword(env, req, user.username, user, b.authKey, b.pow);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM creations WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM wallet_nonces WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
    ]);
    return json({ ok: true, deleted: true });
  }

  if (m === 'GET' && p === '/v1/creations') {
    const r = await env.DB.prepare('SELECT id, combo, created FROM creations WHERE user_id = ? ORDER BY id DESC LIMIT ?').bind(user.id, MAX_CREATIONS).all();
    return json({ items: (r.results || []).map((x) => ({ id: x.id, combo: JSON.parse(x.combo), created: x.created })), max: MAX_CREATIONS });
  }

  if (m === 'POST' && p === '/v1/creations') {
    const b = await readJson(req); const combo = canonCombo(b.combo);
    const dup = await env.DB.prepare('SELECT id FROM creations WHERE user_id = ? AND combo = ?').bind(user.id, combo).first();
    if (dup) return json({ id: dup.id, existed: true });
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM creations WHERE user_id = ?').bind(user.id).first();
    if (n && n.n >= MAX_CREATIONS) throw new HttpError(409, 'creations_full', { max: MAX_CREATIONS });
    const r = await env.DB.prepare('INSERT INTO creations (user_id, combo, created) VALUES (?, ?, ?) RETURNING id').bind(user.id, combo, now()).first();
    return json({ id: r.id }, 201);
  }

  let mm;
  if (m === 'DELETE' && (mm = /^\/v1\/creations\/(\d{1,15})$/.exec(p))) {
    const id = +mm[1];
    const r = await env.DB.prepare('DELETE FROM creations WHERE id = ? AND user_id = ?').bind(id, user.id).run();
    if (!r.meta || !r.meta.changes) throw new HttpError(404, 'not_found');
    const pfp = parsePfp(user.pfp);
    if (pfp && pfp.kind === 'creation' && pfp.id === id) await env.DB.prepare('UPDATE users SET pfp = NULL WHERE id = ?').bind(user.id).run();
    return json({ ok: true });
  }

  if (m === 'PUT' && p === '/v1/pfp') {
    await limitRequests(env, req, 'helius_req', user.id);
    const b = await readJson(req);
    let pfp = null;
    if (b.kind === 'creation') {
      const c = await env.DB.prepare('SELECT id, combo FROM creations WHERE id = ? AND user_id = ?').bind(+b.id || 0, user.id).first();
      if (!c) throw new HttpError(404, 'not_found');
      pfp = { kind: 'creation', id: c.id, combo: JSON.parse(c.combo) };
    } else if (b.kind === 'held') {
      if (!user.wallet) throw new HttpError(400, 'no_wallet');
      solAddr(b.mint);
      const a = await helius(env, 'getAsset', { id: b.mint });
      if (!a || a.burnt || !a.ownership || a.ownership.owner !== user.wallet || !inCollection(env, a)) throw new HttpError(403, 'not_held');
      const v = assetView(a);
      pfp = { kind: 'held', mint: v.mint, name: v.name, image: v.image, thumb: v.thumb };
    } else if (b.kind !== null) throw new HttpError(400, 'bad_pfp');
    await env.DB.prepare('UPDATE users SET pfp = ? WHERE id = ?').bind(pfp ? JSON.stringify(pfp) : null, user.id).run();
    return json({ pfp });
  }

  if (m === 'GET' && p === '/v1/wallet/challenge') {
    const address = url.searchParams.get('address');
    solAddr(address);
    const issued = now(), pl = { nonce: hex(randBytes(16)), issued, expires: issued + WALLET_TTL };
    // One open challenge per account: a new one replaces the last, so the table cannot pile up.
    await env.DB.prepare('INSERT OR REPLACE INTO wallet_nonces (user_id, nonce, address, issued, expires, used) VALUES (?, ?, ?, ?, ?, 0)')
      .bind(user.id, pl.nonce, address, pl.issued, pl.expires).run();
    return json({ challenge: pl.nonce, message: walletMessage(env, user.username, address, pl) });
  }

  if (m === 'POST' && p === '/v1/wallet') {
    const b = await readJson(req);
    const pub = solAddr(b.address);
    let sig; try { sig = b64Decode(String(b.signature || '')); } catch { sig = null; }
    if (!sig || sig.length !== 64) throw new HttpError(400, 'bad_signature');
    // The nonce is spent before the signature is checked: one try per challenge, no replay.
    const pl = await env.DB.prepare('UPDATE wallet_nonces SET used = 1 WHERE user_id = ? AND nonce = ? AND address = ? AND used = 0 AND expires >= ? RETURNING nonce, issued, expires')
      .bind(user.id, String(b.challenge || ''), String(b.address), now()).first();
    if (!pl) throw new HttpError(400, 'challenge_expired');
    if (!await edVerify(pub, sig, enc.encode(walletMessage(env, user.username, b.address, pl)))) throw new HttpError(400, 'bad_signature');
    // One wallet, one account: a wallet already proven by another account can't be linked again.
    if (await env.DB.prepare('SELECT 1 FROM users WHERE wallet = ? AND id != ?').bind(b.address, user.id).first()) throw new HttpError(409, 'wallet_taken');
    const pfp = parsePfp(user.pfp);
    const clear = pfp && pfp.kind === 'held' && user.wallet !== b.address;
    try {
      await env.DB.prepare('UPDATE users SET wallet = ?' + (clear ? ', pfp = NULL' : '') + ' WHERE id = ?').bind(b.address, user.id).run();
    } catch (e) {
      if (/UNIQUE/i.test(String(e && e.message))) throw new HttpError(409, 'wallet_taken');
      throw e;
    }
    return json(await me(env, user.id));
  }

  if (m === 'DELETE' && p === '/v1/wallet') {
    const pfp = parsePfp(user.pfp);
    await env.DB.prepare('UPDATE users SET wallet = NULL' + (pfp && pfp.kind === 'held' ? ', pfp = NULL' : '') + ' WHERE id = ?').bind(user.id).run();
    return json(await me(env, user.id));
  }

  if (m === 'GET' && p === '/v1/holdings') {
    await limitRequests(env, req, 'helius_req', user.id);
    if (!user.wallet) throw new HttpError(400, 'no_wallet');
    const r = await helius(env, 'searchAssets', { ownerAddress: user.wallet, grouping: ['collection', env.COLLECTION], page: 1, limit: 1000 });
    const items = ((r && r.items) || []).filter((a) => !a.burnt && inCollection(env, a)).map(assetView);
    // A PFP set from a Nuddie that has since left the wallet is cleared.
    const pfp = parsePfp(user.pfp);
    let cleared = false;
    if (pfp && pfp.kind === 'held' && !items.some((x) => x.mint === pfp.mint)) {
      await env.DB.prepare('UPDATE users SET pfp = NULL WHERE id = ?').bind(user.id).run(); cleared = true;
    }
    return json({ wallet: user.wallet, items, pfpCleared: cleared });
  }

  throw new HttpError(404, 'not_found');
}

const BASE_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'cross-origin',
  // JSON only: nothing here may run, load or be framed if a response is ever opened as a page.
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-frame-options': 'DENY',
};

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get('origin');
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const cors = {};
    if (origin) {
      if (!allowed.includes(origin)) return new Response(JSON.stringify({ error: 'origin_not_allowed' }), { status: 403, headers: { ...BASE_HEADERS, 'content-type': 'application/json' } });
      Object.assign(cors, { 'access-control-allow-origin': origin, vary: 'Origin',
        'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '86400' });
    }
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...BASE_HEADERS, ...cors } });
    let res;
    try { res = await route(req, env, ctx); }
    catch (e) {
      res = e instanceof HttpError ? json({ error: e.code, ...e.extra }, e.status) : json({ error: 'server_error' }, 500);
      if (e instanceof HttpError && e.extra.retryAfter) res.headers.set('retry-after', String(e.extra.retryAfter));
    }
    for (const [k, v] of Object.entries({ ...BASE_HEADERS, ...cors })) res.headers.set(k, v);
    // Housekeeping on a small share of requests: expired sessions and spent challenges are deleted.
    if (env.DB && Math.random() < 0.03) {
      const t = now();
      ctx.waitUntil(env.DB.batch([
        env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(t),
        env.DB.prepare('DELETE FROM pow_used WHERE expires < ?').bind(t),
        env.DB.prepare('DELETE FROM rate_limits WHERE exp < ?').bind(t),
        env.DB.prepare('DELETE FROM wallet_nonces WHERE expires < ?').bind(t),
      ]).catch(() => {}));
    }
    return res;
  },
};
