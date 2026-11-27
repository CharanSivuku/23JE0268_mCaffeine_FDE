import { config } from '../config/env.js';
import { findSessionUser } from '../services/auth.service.js';
import { verifySessionToken } from '../services/token.service.js';
import { parseCookies } from '../utils/cookies.js';
import { forbidden, unauthorized } from '../utils/httpError.js';

/**
 * 401 unless the request carries a valid session cookie for an active user.
 * On success, req.user is the fresh User document from the database.
 */
export async function requireAuth(req, res, next) {
  const token = parseCookies(req.headers.cookie)[config.sessionCookieName];
  if (!token) return next(unauthorized());

  const payload = verifySessionToken(token);
  const user = payload && (await findSessionUser(payload));
  if (!user) return next(unauthorized('Your session has expired. Please log in again.'));

  req.user = user;
  next();
}

/** 403 unless the logged-in user has at least one of the given roles. Use after requireAuth. */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(unauthorized());
    if (!roles.some((r) => req.user.roles.includes(r))) return next(forbidden());
    next();
  };
}

/** Like requireAuth, but never fails: sets req.user when a valid session exists. */
export async function optionalAuth(req, res, next) {
  const token = parseCookies(req.headers.cookie)[config.sessionCookieName];
  const payload = token && verifySessionToken(token);
  req.user = (payload && (await findSessionUser(payload))) || undefined;
  next();
}
