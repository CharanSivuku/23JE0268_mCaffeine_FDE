// Authentication end-to-end: login (username/email), failures, cookie flags,
// forged/expired/wrong-secret tokens, logout revocation, CSRF origin check.
// Usage: node --env-file=.env tests/auth.e2e.mjs [BASE_URL]   (read-only apart from lastLoginAt/tokenVersion of test users)
import jwt from 'jsonwebtoken';

const BASE = process.argv.slice(2).find((a) => !a.startsWith('--')) || 'http://localhost:3001';
const PW = process.env.SEED_PASSWORD;
const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
if (!health.database?.name?.endsWith('_test')) {
  console.error(`Refusing to run: ${BASE} uses database "${health.database?.name}", not a *_test database.`);
  process.exit(2);
}
let pass = 0, fail = 0;
const expect = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  -> ${extra}` : ''}`); };
const req = async (method, path, { body, cookie, origin } = {}) => {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(origin ? { Origin: origin } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null), setCookie: res.headers.get('set-cookie') };
};
const login = (identifier, password = PW) => req('POST', '/auth/login', { body: { identifier, password } });
const cookieOf = (r) => r.setCookie?.split(';')[0];

console.log('== login');
for (const id of ['creator1', 'CREATOR1', ' creator1 ', 'creator1@pepbrands.example', 'Creator1@PepBrands.Example', 'approver1', 'lead1', 'creator2']) {
  const r = await login(id);
  expect(`login "${id}" -> 200`, r.status === 200 && r.data.user.username === id.trim().toLowerCase().split('@')[0], r.status);
}
let r = await login('creator1');
expect('response has roles, never the password hash', Array.isArray(r.data.user.roles) && !JSON.stringify(r.data).includes('passwordHash') && !JSON.stringify(r.data).includes('$2b$'));
expect('cookie is HttpOnly + SameSite=Lax + Path=/ + 8h', /HttpOnly/i.test(r.setCookie) && /SameSite=Lax/i.test(r.setCookie) && /Path=\//.test(r.setCookie) && /Max-Age=28800/.test(r.setCookie), r.setCookie);
const lead = await login('lead1');
expect('lead1 holds both roles', JSON.stringify(lead.data.user.roles.sort()) === '["APPROVER","CREATOR"]');

console.log('\n== failures');
r = await login('creator1', 'wrong-password');
expect('wrong password -> 401 generic', r.status === 401 && r.data.error === 'Invalid username/email or password.' && !r.setCookie);
r = await login('nobody-here', 'whatever');
expect('unknown user -> same 401 message', r.status === 401 && r.data.error === 'Invalid username/email or password.');
expect('missing password -> 400', (await req('POST', '/auth/login', { body: { identifier: 'creator1' } })).status === 400);
expect('missing identifier -> 400', (await req('POST', '/auth/login', { body: { password: 'x' } })).status === 400);
expect('non-string password -> 400', (await req('POST', '/auth/login', { body: { identifier: 'creator1', password: { $ne: '' } } })).status === 400);
expect('NoSQL-style identifier object -> 400', (await req('POST', '/auth/login', { body: { identifier: { $gt: '' }, password: 'x' } })).status === 400);
expect('malformed JSON -> 400', (await req('POST', '/auth/login', { body: '{bad' })).status === 400);

console.log('\n== protected routes and tokens');
for (const [m, p] of [['GET', '/auth/me'], ['GET', '/purchase-orders?view=mine'], ['POST', '/purchase-orders'], ['GET', '/anything'], ['POST', '/pdf-intake/upload-url']]) {
  expect(`${m} ${p} without cookie -> 401`, (await req(m, p, { body: m === 'POST' ? {} : undefined })).status === 401);
}
const me = await req('GET', '/auth/me', { cookie: cookieOf(lead) });
expect('/me with a valid cookie -> 200 with the right user', me.status === 200 && me.data.user.username === 'lead1');
const sub = jwt.decode(cookieOf(lead).split('=')[1]).sub;
const forge = (secret, opts = {}) => `pep_session=${jwt.sign({ ver: 0 }, secret, { algorithm: 'HS256', subject: sub, issuer: 'pep-brands-po', expiresIn: '1h', ...opts })}`;
expect('alg "none" token -> 401', (await req('GET', '/auth/me', { cookie: `pep_session=${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub, ver: 0 })).toString('base64url')}.` })).status === 401);
expect('token signed with a different secret -> 401', (await req('GET', '/auth/me', { cookie: forge('x'.repeat(48)) })).status === 401);
expect('expired token -> 401', (await req('GET', '/auth/me', { cookie: forge(process.env.JWT_SECRET, { expiresIn: -10 }) })).status === 401);
expect('wrong issuer -> 401', (await req('GET', '/auth/me', { cookie: forge(process.env.JWT_SECRET, { issuer: 'someone-else' }) })).status === 401);
expect('garbage cookie -> 401', (await req('GET', '/auth/me', { cookie: 'pep_session=not-a-jwt' })).status === 401);

console.log('\n== logout revokes the session');
const c2 = await login('creator2');
const old = cookieOf(c2);
r = await req('POST', '/auth/logout', { cookie: old });
expect('logout -> 204 and clears the cookie', r.status === 204 && /pep_session=;/.test(r.setCookie ?? ''), r.setCookie);
expect('old token replayed after logout -> 401', (await req('GET', '/auth/me', { cookie: old })).status === 401);
expect('logout without a session is harmless (204)', (await req('POST', '/auth/logout')).status === 204);
const fresh = await login('creator2');
expect('logging in again works', (await req('GET', '/auth/me', { cookie: cookieOf(fresh) })).status === 200);

console.log('\n== cross-site requests');
expect('POST with a foreign Origin -> 403', (await req('POST', '/auth/login', { body: { identifier: 'creator1', password: PW }, origin: 'https://evil.example' })).status === 403);
expect('POST with own Origin -> allowed', (await req('POST', '/auth/login', { body: { identifier: 'creator1', password: PW }, origin: BASE })).status === 200);

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
