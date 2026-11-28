// Read-only smoke test for any deployment, production included. It sends no
// valid credentials and performs no writes: failed logins never touch the
// database (no lastLoginAt update), and every other request is unauthenticated.
// Usage: node tests/live-smoke.mjs BASE_URL
const BASE = process.argv[2] || 'https://pep-brands-fde.vercel.app';
let pass = 0, fail = 0;
const expect = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok ? `  -> ${extra}` : ''}`); };
const req = async (method, path, body, headers = {}) => {
  const res = await fetch(BASE + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
};

let r = await req('GET', '/api/health');
// Vercel's platform bot protection can answer scripted traffic with a JS challenge
// page (HTTP 403, HTML). That is not an app response, so stop instead of reporting
// 15 misleading failures. Browsers pass the challenge automatically.
if (typeof r.data === 'string' && r.data.includes('Vercel Security Checkpoint')) {
  console.error('Vercel Security Checkpoint is challenging this client (HTTP 403 HTML), so the app was not reached.');
  console.error('Wait for it to clear, or run the same checks from a browser session on the site.');
  process.exit(4);
}
expect('health 200 + database connected', r.status === 200 && r.data.database?.status === 'connected', JSON.stringify(r.data));
const root = await req('GET', '/health');
expect('GET /health -> same JSON health report (not the SPA page)', root.status === 200 && root.headers.get('content-type')?.startsWith('application/json') && root.data.database?.status === 'connected', `${root.status} ${root.headers.get('content-type')}`);
r = await req('GET', '/');
const js = (String(r.data).match(/assets\/(index-[\w-]+\.js)/) || [])[1];
expect('frontend served', r.status === 200 && !!js);
const bundle = js ? await (await fetch(`${BASE}/assets/${js}`)).text() : '';
expect('live bundle has approval-remark UI', bundle.includes('Remark (optional, saved in the history)'));
expect('live bundle has dropped-connection handling', bundle.includes('The connection dropped'));
for (const [m, p] of [['GET', '/api/auth/me'], ['GET', '/api/purchase-orders?view=mine'], ['GET', '/api/purchase-orders?view=pending'], ['POST', '/api/purchase-orders'], ['PATCH', '/api/purchase-orders/000000000000000000000000'], ['POST', '/api/purchase-orders/000000000000000000000000/approve'], ['POST', '/api/purchase-orders/000000000000000000000000/reject'], ['GET', '/api/anything']]) {
  r = await req(m, p, m === 'GET' ? undefined : {});
  expect(`${m} ${p} without session -> 401`, r.status === 401, r.status);
}
r = await req('POST', '/api/auth/login', { identifier: 'creator1', password: 'definitely-wrong' });
expect('wrong password -> 401 generic', r.status === 401 && r.data.error === 'Invalid username/email or password.');
r = await req('POST', '/api/auth/login', { identifier: 'no-such-user', password: 'x' });
expect('unknown user -> same 401', r.status === 401 && r.data.error === 'Invalid username/email or password.');
r = await req('GET', '/api/auth/me', undefined, { Cookie: 'pep_session=eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.' });
expect('forged token -> 401', r.status === 401);
r = await req('POST', '/api/auth/login', { identifier: 'x', password: 'y' }, { Origin: 'https://evil.example' });
expect('cross-site POST -> 403', r.status === 403);
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
