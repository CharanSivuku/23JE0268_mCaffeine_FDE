import { config } from '../config/env.js';
import { revokeSessions, verifyCredentials } from '../services/auth.service.js';
import { sessionCookieOptions, sessionMaxAgeMs, signSessionToken } from '../services/token.service.js';
import { badRequest, unauthorized } from '../utils/httpError.js';
import { logger } from '../utils/logger.js';

// POST /api/auth/login  { identifier, password }  (identifier = username or email)
export async function login(req, res) {
  const { password } = req.body ?? {};
  const identifier = req.body?.identifier ?? req.body?.username ?? req.body?.email;

  if (typeof identifier !== 'string' || !identifier.trim() || typeof password !== 'string' || !password) {
    throw badRequest('Enter your username or email and your password.');
  }

  const user = await verifyCredentials(identifier, password);
  if (!user) {
    logger.warn('Login failed', { identifier: identifier.trim().toLowerCase().slice(0, 254) });
    // Same message whether the user exists or not.
    throw unauthorized('Invalid username/email or password.');
  }

  res.cookie(config.sessionCookieName, signSessionToken(user), {
    ...sessionCookieOptions(),
    maxAge: sessionMaxAgeMs(),
  });
  logger.info('Login succeeded', { userId: user._id.toString(), username: user.username });
  res.status(200).json({ user: user.toPublicJSON() });
}

// POST /api/auth/logout  (works with or without a valid session)
export async function logout(req, res) {
  if (req.user) {
    await revokeSessions(req.user._id);
    logger.info('Logout', { userId: req.user._id.toString() });
  }
  res.clearCookie(config.sessionCookieName, sessionCookieOptions());
  res.status(204).end();
}

// GET /api/auth/me
export function me(req, res) {
  res.status(200).json({ user: req.user.toPublicJSON() });
}
