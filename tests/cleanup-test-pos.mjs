// Removes test POs (default prefix ZZTEST-) with their line items and history.
// Uses the raw driver on purpose: the app's models keep history append-only, and
// this is test-data cleanup only. It refuses to touch any database whose name
// does not end in "_test", so production data can't be removed by accident.
// Usage: MONGODB_DB_NAME=pep_brands_fde_test node --env-file=.env tests/cleanup-test-pos.mjs [PREFIX ...]
import mongoose from 'mongoose';

const dbName = process.env.MONGODB_DB_NAME;
if (!dbName?.endsWith('_test')) {
  console.error(`Refusing to clean "${dbName ?? '(default)'}": only *_test databases are allowed.`);
  process.exit(2);
}
const prefixes = process.argv.slice(2).length ? process.argv.slice(2) : ['ZZTEST-'];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

await mongoose.connect(process.env.MONGODB_URI, { dbName });
const db = mongoose.connection.db;
const filter = { poNumber: { $in: prefixes.map((p) => new RegExp(`^${escape(p)}`)) } };
const ids = (await db.collection('purchaseorders').find(filter, { projection: { _id: 1 } }).toArray()).map((d) => d._id);
const lines = await db.collection('polineitems').deleteMany({ purchaseOrder: { $in: ids } });
const hist = await db.collection('poactionhistories').deleteMany({ purchaseOrder: { $in: ids } });
const pos = await db.collection('purchaseorders').deleteMany({ _id: { $in: ids } });
console.log(`[${dbName}] removed ${pos.deletedCount} POs (${prefixes.join(', ')}), ${lines.deletedCount} line items, ${hist.deletedCount} history entries`);
await mongoose.disconnect();
