// Removes test POs (default prefix ZZTEST-) with their line items, history and
// stored PDFs. Uses the raw driver on purpose: the app's models keep history
// append-only, and this is test-data cleanup only. Refuses any database whose
// name does not end in "_test" and any bucket whose name does not end in "-test".
// Usage: MONGODB_DB_NAME=pep_brands_fde_test SUPABASE_BUCKET=po-pdfs-test node --env-file=.env tests/cleanup-test-pos.mjs [PREFIX ...]
import mongoose from 'mongoose';

const dbName = process.env.MONGODB_DB_NAME;
if (!dbName?.endsWith('_test')) {
  console.error(`Refusing to clean "${dbName ?? '(default)'}": only *_test databases are allowed.`);
  process.exit(2);
}
const bucket = process.env.SUPABASE_BUCKET;
const storageOn = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY && bucket);
if (storageOn && !bucket.endsWith('-test')) {
  console.error(`Refusing to delete files from bucket "${bucket}": only *-test buckets are allowed.`);
  process.exit(2);
}
const prefixes = process.argv.slice(2).length ? process.argv.slice(2) : ['ZZTEST-'];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const sb = (method, path, json) =>
  fetch(`${process.env.SUPABASE_URL.replace(/\/+$/, '')}/storage/v1${path}`, {
    method,
    headers: { apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json' },
    body: JSON.stringify(json),
  });

await mongoose.connect(process.env.MONGODB_URI, { dbName });
const db = mongoose.connection.db;
const filter = { poNumber: { $in: prefixes.map((p) => new RegExp(`^${escape(p)}`)) } };
const pos = await db.collection('purchaseorders').find(filter, { projection: { _id: 1 } }).toArray();
const ids = pos.map((d) => d._id);

let files = 0;
if (storageOn) {
  for (const id of ids) {
    for (const folder of [`pos/${id}`, `pending/${id}`]) {
      const res = await sb('POST', `/object/list/${bucket}`, { prefix: folder, limit: 1000 });
      const names = res.ok ? (await res.json()).map((o) => `${folder}/${o.name}`) : [];
      if (names.length) {
        await sb('DELETE', `/object/${bucket}`, { prefixes: names });
        files += names.length;
      }
    }
  }
}
// Uploads made before a PO existed (pending/u/<userId>/...): in a test bucket these
// are all test leftovers (e.g. PDFs picked in the form but never saved).
if (storageOn) {
  const users = await sb('POST', `/object/list/${bucket}`, { prefix: 'pending/u', limit: 1000 });
  for (const u of users.ok ? await users.json() : []) {
    const folder = `pending/u/${u.name}`;
    const res = await sb('POST', `/object/list/${bucket}`, { prefix: folder, limit: 1000 });
    const names = res.ok ? (await res.json()).map((o) => `${folder}/${o.name}`) : [];
    if (names.length) {
      await sb('DELETE', `/object/${bucket}`, { prefixes: names });
      files += names.length;
    }
  }
}
const lines = await db.collection('polineitems').deleteMany({ purchaseOrder: { $in: ids } });
const hist = await db.collection('poactionhistories').deleteMany({ purchaseOrder: { $in: ids } });
const del = await db.collection('purchaseorders').deleteMany({ _id: { $in: ids } });
// Extraction cache entries in the test database are test leftovers too.
const cacheGone = (await db.collection('extractioncaches').deleteMany({})).deletedCount;
console.log(`[${dbName}${storageOn ? ` / ${bucket}` : ''}] removed ${cacheGone} cache entries, ${del.deletedCount} POs (${prefixes.join(', ')}), ${lines.deletedCount} line items, ${hist.deletedCount} history entries, ${files} files`);
await mongoose.disconnect();
