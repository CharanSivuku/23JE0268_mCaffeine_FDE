import bcrypt from 'bcrypt';
import { config } from '../config/env.js';
import { User } from '../models/index.js';

// Used when the user does not exist, so a wrong username takes as long as a wrong
// password and response timing doesn't reveal which usernames are real.
let dummyHashPromise;
const dummyHash = () => (dummyHashPromise ??= bcrypt.hash('not-a-real-password', config.bcryptRounds));

export const hashPassword = (plain) => bcrypt.hash(plain, config.bcryptRounds);

/**
 * Check a username-or-email plus password. Returns the user on success, null otherwise.
 * The caller shows one generic message for every failure.
 */
export async function verifyCredentials(identifier, password) {
  const id = String(identifier ?? '').trim().toLowerCase();
  if (!id || typeof password !== 'string' || !password) return null;

  const field = id.includes('@') ? 'email' : 'username';
  const user = await User.findOne({ [field]: id }).select('+passwordHash');

  if (!user) {
    await bcrypt.compare(password, await dummyHash());
    return null;
  }
  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok || !user.isActive) return null;

  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  return user;
}

/** Load the user named by a verified token, or null if they no longer qualify. */
export async function findSessionUser(payload) {
  if (!payload?.sub) return null;
  const user = await User.findById(payload.sub);
  if (!user || !user.isActive || user.tokenVersion !== payload.ver) return null;
  return user;
}

/** Invalidate every token issued so far for this user. */
export async function revokeSessions(userId) {
  await User.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
}
