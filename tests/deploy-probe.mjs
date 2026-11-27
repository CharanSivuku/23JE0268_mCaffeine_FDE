// Read-only probe for deployment switch-overs. Polls GET /api/health and
// GET /api/auth/me (expects 401) every 250 ms, and GET / every second to see
// which frontend build is live, using Node's pooled fetch (the same client the
// e2e test uses). Writes one JSON line per event. Sends no credentials, writes nothing.
// Usage: node tests/deploy-probe.mjs BASE_URL SECONDS > probe.jsonl
const [BASE, SECONDS = '180'] = process.argv.slice(2);
const end = Date.now() + Number(SECONDS) * 1000;
const log = (o) => process.stdout.write(JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n');

async function probe(path, kind) {
  const t0 = Date.now();
  try {
    const res = await fetch(BASE + path, { headers: { Accept: kind === 'page' ? 'text/html' : 'application/json' } });
    const body = await res.text();
    const out = { kind, path, status: res.status, ms: Date.now() - t0 };
    if (kind === 'page') out.build = (body.match(/assets\/(index-[\w-]+\.js)/) || [])[1];
    log(out);
  } catch (err) {
    log({ kind, path, error: err.message, cause: err.cause?.message, code: err.cause?.code, h2: err.cause?.http2ErrorCode, ms: Date.now() - t0 });
  }
}

let tick = 0;
while (Date.now() < end) {
  const jobs = [probe('/api/health', 'api'), probe('/api/auth/me', 'api')];
  if (tick % 4 === 0) jobs.push(probe('/', 'page'));
  await Promise.all(jobs);
  tick++;
  await new Promise((r) => setTimeout(r, 250));
}
