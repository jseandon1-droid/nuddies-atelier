// Runs the Worker in Node against an in-memory SQLite database (no Cloudflare account needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
const { default: worker } = await import('data:text/javascript,' + encodeURIComponent(source));
const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).all(...args)[0] ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { raw: db, prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.all())) };
}
const PEPPER = 'a'.repeat(64), K = (c) => c.repeat(64), SALT = '0'.repeat(32);
const setup = () => ({ DB: d1(), PEPPER, ALLOWED_ORIGINS: 'https://atelier.nuddiesnwo.xyz' });
const mac = (...parts) => createHmac('sha256', Buffer.from(PEPPER, 'hex')).update(parts.join('|')).digest('hex');
const addUser = (env, name) => env.DB.raw.prepare('INSERT INTO users (username, salt, auth_hash, rec_hash, created_day) VALUES (?, ?, ?, ?, ?)')
  .run(name, SALT, mac('auth', SALT, K('1')), mac('rec', SALT, K('2')), '2026-01-01');

async function call(env, method, path, { body, ip = '192.0.2.1', token } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': ip };
  if (token) headers.authorization = 'Bearer ' + token;
  const r = await worker.fetch(new Request('https://api.test' + path, { method, headers, body: body && JSON.stringify(body) }), env, { waitUntil() {} });
  return { status: r.status, body: await r.json() };
}
const login = (env, username, authKey, ip, pow) => call(env, 'POST', '/v1/login', { ip, body: { username, authKey, pow } });
async function solve(env, ip) {
  const { challenge, bits } = (await call(env, 'GET', '/v1/pow', { ip })).body;
  for (let i = 0; ; i++) {
    const h = createHash('sha256').update(challenge + ':' + i).digest();
    if (h.readUInt32BE(0) < 2 ** (32 - bits)) return { challenge, counter: String(i) };
  }
}
// 20 wrong passwords from two addresses: enough to pass the username threshold.
async function attack(env, username) {
  for (let i = 0; i < 20; i++) assert.equal((await login(env, username, K('f'), '198.51.100.' + (i % 2))).status, 401);
}

test('strangers cannot lock an owner out; past the threshold sign-in needs a proof-of-work', async () => {
  const env = setup(); addUser(env, 'owner');
  await attack(env, 'owner');
  for (let i = 0; i < 250; i++) await login(env, 'owner', K('f'), `10.1.${i}.1`);
  const bare = await login(env, 'owner', K('1'), '203.0.113.9');
  assert.deepEqual([bare.status, bare.body.error], [400, 'pow_required']);
  const pow = await solve(env, '203.0.113.9');
  assert.equal((await login(env, 'owner', K('1'), '203.0.113.9', pow)).status, 200);
  assert.equal((await login(env, 'owner', K('1'), '203.0.113.9', pow)).body.error, 'pow_expired');
});

test('unknown usernames ask for a proof-of-work the same way', async () => {
  const env = setup();
  await attack(env, 'nobody');
  assert.equal((await login(env, 'nobody', K('1'), '203.0.113.9')).body.error, 'pow_required');
});

test('the failure count expires with its window', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const env = setup(); addUser(env, 'owner');
  await attack(env, 'owner');
  assert.equal((await login(env, 'owner', K('1'), '203.0.113.9')).body.error, 'pow_required');
  t.mock.timers.tick(60 * 60 * 1000);
  assert.equal((await login(env, 'owner', K('1'), '203.0.113.9')).status, 200);
});

test('wrong passwords are capped per IPv6 /48 across /64s', async () => {
  const env = setup();
  for (let i = 0; i < 100; i++) assert.equal((await login(env, 'user' + i, K('f'), `2001:db8:1:${i.toString(16)}::1`)).status, 401);
  assert.equal((await login(env, 'another', K('f'), '2001:db8:1:ffff::1')).status, 429);
  assert.equal((await login(env, 'another', K('f'), '2001:db8:2::1')).status, 401);
});

test('sign-up is rate limited before the username check', async () => {
  const env = setup(); addUser(env, 'owner');
  const body = { username: 'owner', authKey: K('1'), recoveryKey: K('2') };
  for (let i = 0; i < 20; i++) assert.equal((await call(env, 'POST', '/v1/signup', { body })).status, 409);
  assert.equal((await call(env, 'POST', '/v1/signup', { body })).status, 429);
});

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function wallet() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  let n = BigInt('0x' + raw.toString('hex')), address = '';
  while (n) { address = B58[Number(n % 58n)] + address; n /= 58n; }
  for (const b of raw) { if (b) break; address = '1' + address; }
  return { address, sign: (msg) => sign(null, Buffer.from(msg), privateKey).toString('base64') };
}
async function signedIn() {
  const env = setup(); addUser(env, 'owner');
  return { env, token: (await login(env, 'owner', K('1'))).body.token };
}
const challenge = async ({ env, token }, address) => (await call(env, 'GET', '/v1/wallet/challenge?address=' + address, { token })).body;
const link = ({ env, token }, w, ch, signature = w.sign(ch.message)) =>
  call(env, 'POST', '/v1/wallet', { token, body: { address: w.address, challenge: ch.challenge, signature } });

test('wallet message names the domain, full address, chain, nonce and both times', async () => {
  const s = await signedIn(), w = wallet(), ch = await challenge(s, w.address);
  const lines = ch.message.split('\n');
  assert.equal(lines[0], 'atelier.nuddiesnwo.xyz wants you to sign in with your Solana account:');
  assert.equal(lines[1], w.address);
  for (const l of ['URI: https://atelier.nuddiesnwo.xyz', 'Version: 1', 'Chain ID: mainnet', 'Nonce: ' + ch.challenge]) assert.ok(lines.includes(l), l);
  assert.match(ch.message, /\nIssued At: .+Z\nExpiration Time: .+Z$/);
  assert.equal((await link(s, w, ch)).body.wallet, w.address);
});

test('a wallet nonce works once, even when the first signature was bad', async () => {
  const s = await signedIn(), w = wallet();
  let ch = await challenge(s, w.address);
  assert.equal((await link(s, w, ch, wallet().sign(ch.message))).body.error, 'bad_signature');
  assert.equal((await link(s, w, ch)).body.error, 'challenge_expired');
  ch = await challenge(s, w.address);
  assert.equal((await link(s, w, ch)).status, 200);
  assert.equal((await link(s, w, ch)).body.error, 'challenge_expired');
});

test('a wallet nonce is bound to its address and expires', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const s = await signedIn(), w = wallet(), other = wallet();
  let ch = await challenge(s, w.address);
  assert.equal((await link(s, other, ch)).body.error, 'challenge_expired');
  t.mock.timers.tick(5 * 60 * 1000 + 1000);
  assert.equal((await link(s, w, ch)).body.error, 'challenge_expired');
});

test('Helius-backed routes are limited per user and address', async () => {
  const { env, token } = await signedIn();
  for (let i = 0; i < 15; i++) {
    assert.equal((await call(env, 'GET', '/v1/holdings', { token })).body.error, 'no_wallet');
    assert.equal((await call(env, 'PUT', '/v1/pfp', { token, body: { kind: null } })).status, 200);
  }
  assert.equal((await call(env, 'GET', '/v1/holdings', { token })).status, 429);
  assert.equal((await call(env, 'PUT', '/v1/pfp', { token, body: { kind: null } })).status, 429);
  assert.equal((await call(env, 'GET', '/v1/holdings', { token, ip: '192.0.2.2' })).status, 400);
});

test('strangers cannot block recovery; past the threshold it needs a proof-of-work', async () => {
  const env = setup(); addUser(env, 'owner');
  const recover = (recoveryKey, ip, pow) => call(env, 'POST', '/v1/recover', { ip, body: { username: 'owner', recoveryKey, newAuthKey: K('3'), newRecoveryKey: K('4'), pow } });
  for (let i = 0; i < 20; i++) assert.equal((await recover(K('f'), '198.51.100.' + (i % 5))).status, 401);
  for (let i = 0; i < 60; i++) assert.equal((await recover(K('f'), `10.2.${i}.1`)).body.error, 'pow_required');
  assert.equal((await recover(K('2'), '203.0.113.9')).body.error, 'pow_required');
  assert.equal((await recover(K('2'), '203.0.113.9', await solve(env, '203.0.113.9'))).status, 200);
});

test('accounts stay off in frames other than The Order, with or without ancestorOrigins', () => {
  const js = readFileSync(new URL('../../accounts.js', import.meta.url), 'utf8');
  const code = js.slice(js.indexOf('  const ORDER_ORIGINS'), js.indexOf('\n', js.indexOf('  const foreignFrame')));
  const foreign = new Function('window', 'location', 'document', code + '\nreturn foreignFrame();');
  const framed = { top: {} }, top = {}; top.top = top;
  assert.equal(foreign(top, {}, { referrer: 'https://evil.example/' }), false);
  for (const o of ['https://nuddiesnwo.xyz', 'https://www.nuddiesnwo.xyz']) {
    assert.equal(foreign(framed, {}, { referrer: o + '/the-order/' }), false);
    assert.equal(foreign(framed, { ancestorOrigins: [o] }, { referrer: '' }), false);
  }
  for (const r of ['', 'https://evil.example/', 'http://nuddiesnwo.xyz/', 'https://nuddiesnwo.xyz.evil.example/'])
    assert.equal(foreign(framed, {}, { referrer: r }), true, r);
  assert.equal(foreign(framed, { ancestorOrigins: ['https://evil.example'] }, { referrer: 'https://nuddiesnwo.xyz/' }), true);
});
