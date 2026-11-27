// Idempotent seed: creates or updates the four test users and syncs every index.
// Safe to run any number of times. Usage: npm run seed
//
// Passwords come from the environment, never from this file:
//   SEED_PASSWORD               shared default for all four users
//   SEED_PASSWORD_<USERNAME>    optional per-user override, e.g. SEED_PASSWORD_LEAD1
import mongoose from 'mongoose';
import { ROLES } from '../config/constants.js';
import { ExtractionCache, POActionHistory, POLineItem, PurchaseOrder, User } from '../models/index.js';
import { hashPassword } from '../services/auth.service.js';
import { connectToDatabase } from '../services/db.service.js';
import bcrypt from 'bcrypt';

const USERS = [
  { username: 'creator1', email: 'creator1@pepbrands.example', displayName: 'Creator One', roles: [ROLES.CREATOR] },
  { username: 'creator2', email: 'creator2@pepbrands.example', displayName: 'Creator Two', roles: [ROLES.CREATOR] },
  { username: 'approver1', email: 'approver1@pepbrands.example', displayName: 'Approver One', roles: [ROLES.APPROVER] },
  { username: 'lead1', email: 'lead1@pepbrands.example', displayName: 'Lead One', roles: [ROLES.CREATOR, ROLES.APPROVER] },
];

function passwordFor(username) {
  const pw = process.env[`SEED_PASSWORD_${username.toUpperCase()}`] || process.env.SEED_PASSWORD;
  if (!pw || pw.length < 8) {
    throw new Error(`Set SEED_PASSWORD (min 8 chars) or SEED_PASSWORD_${username.toUpperCase()} before seeding`);
  }
  return pw;
}

async function main() {
  await connectToDatabase();

  for (const model of [User, PurchaseOrder, POLineItem, POActionHistory, ExtractionCache]) {
    await model.syncIndexes();
  }
  console.log('Indexes synced');

  for (const spec of USERS) {
    const password = passwordFor(spec.username);
    const existing = await User.findOne({ username: spec.username }).select('+passwordHash');

    if (!existing) {
      await User.create({ ...spec, passwordHash: await hashPassword(password) });
      console.log(`created  ${spec.username} [${spec.roles.join(', ')}]`);
      continue;
    }

    const changes = [];
    for (const key of ['email', 'displayName']) {
      if (existing[key] !== spec[key]) { existing[key] = spec[key]; changes.push(key); }
    }
    if ([...existing.roles].sort().join() !== [...spec.roles].sort().join()) {
      existing.roles = spec.roles; changes.push('roles');
    }
    if (!existing.isActive) { existing.isActive = true; changes.push('isActive'); }
    // Only rehash when the configured password differs, so reruns are no-ops.
    if (!(await bcrypt.compare(password, existing.passwordHash))) {
      existing.passwordHash = await hashPassword(password);
      existing.tokenVersion += 1; // old sessions end when the password changes
      changes.push('password');
    }

    if (changes.length) {
      await existing.save();
      console.log(`updated  ${spec.username} (${changes.join(', ')})`);
    } else {
      console.log(`ok       ${spec.username} (no changes)`);
    }
  }
}

main()
  .catch((err) => {
    console.error('Seed failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
