// Runs the complete test suite against a local API on the TEST database and TEST bucket,
// then removes the test data. Usage: npm test
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 3190;
const BASE = `http://localhost:${PORT}`;
const testEnv = { ...process.env, MONGODB_DB_NAME: 'pep_brands_fde_test', SUPABASE_BUCKET: 'po-pdfs-test', PDF_SIGNED_URL_TTL: '5', PORT: String(PORT) };

const run = (args, env = testEnv) =>
  new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
    child.stderr.on('data', (d) => { out += d; process.stderr.write(d); });
    child.on('close', (code) => resolve({ code, out, ms: Date.now() - started }));
  });

const api = spawn(process.execPath, ['--env-file-if-exists=.env', 'server/local.js'], { cwd: root, env: testEnv, stdio: ['ignore', 'ignore', 'pipe'] });
let apiErr = '';
api.stderr.on('data', (d) => { apiErr += d; });
const results = [];
try {
  for (let i = 0; i < 50; i++) {
    const h = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null);
    if (h?.database?.status === 'connected') break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const suites = [
    ['unit: money, dates, totals, permissions', ['--test', 'tests/unit.test.mjs']],
    ['unit: L1/L2 extraction + OCR', ['--test', 'tests/extraction.test.mjs']],
    ['e2e: authentication', ['--env-file-if-exists=.env', 'tests/auth.e2e.mjs', BASE]],
    ['e2e: RBAC, workflow, concurrency, duplicates', ['--env-file-if-exists=.env', 'tests/workflow.e2e.mjs', BASE]],
    ['e2e: PDF storage and access', ['--env-file-if-exists=.env', 'tests/pdf.e2e.mjs', BASE]],
    ['e2e: extraction, OCR, validation, totals', ['--env-file-if-exists=.env', 'tests/extraction.e2e.mjs', BASE]],
  ];
  for (const [name, args] of suites) {
    console.log(`\n######## ${name}`);
    const r = await run(args);
    const node = /ℹ pass (\d+)[\s\S]*?ℹ fail (\d+)/.exec(r.out);
    const own = /(\d+) passed, (\d+) failed/.exec(r.out);
    const [p, f] = node ? [node[1], node[2]] : own ? [own[1], own[2]] : ['?', '?'];
    results.push({ name, ok: r.code === 0, passed: p, failed: f, s: (r.ms / 1000).toFixed(1) });
  }
} finally {
  console.log('\n######## cleanup');
  await run(['--env-file-if-exists=.env', 'tests/cleanup-test-pos.mjs', 'ZZTEST-']);
  api.kill();
}
console.log('\n================ SUMMARY ================');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(46)} ${String(r.passed).padStart(4)} passed ${String(r.failed).padStart(3)} failed  ${r.s}s`);
const total = results.reduce((a, r) => a + (Number(r.passed) || 0), 0);
const failed = results.filter((r) => !r.ok).length;
console.log(`TOTAL ${total} checks, ${failed} suite(s) failed${apiErr.includes('"level":"error"') ? ' (API logged errors)' : ''}`);
process.exitCode = failed ? 1 : 0;
