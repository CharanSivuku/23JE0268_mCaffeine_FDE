import jwt from 'jsonwebtoken';
import { config, getJwtSecret } from '../config/env.js';

const ALGORITHM = 'HS256';
const ISSUER = 'pep-brands-po';

// The token carries only the user id and the user's token version. Roles are
// re-read from the database on every request, so a role change takes effect at once.
export function signSessionToken(user) {
  return jwt.sign({ ver: user.tokenVersion }, getJwtSecret(), {
    algorithm: ALGORITHM,
    subject: user._id.toString(),
    issuer: ISSUER,
    expiresIn: config.jwtExpiresIn,
  });
}

/** Returns the decoded payload, or null for any invalid, expired or tampered token. */
export function verifySessionToken(token) {
  try {
    return jwt.verify(token, getJwtSecret(), { algorithms: [ALGORITHM], issuer: ISSUER });
  } catch (err) {
    if (err instanceof jwt.JsonWebTokenError) return null; // includes TokenExpiredError
    throw err; // e.g. missing JWT_SECRET: a server misconfiguration, not a bad token
  }
}

// HTTP-only so page scripts can't read it; SameSite=Lax so other sites can't send it
// with a cross-site POST; Secure on Vercel so it only travels over HTTPS.
export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'lax',
    path: '/',
  };
}

export function sessionMaxAgeMs() {
  const m = /^(\d+)([smhd])$/.exec(config.jwtExpiresIn);
  if (!m) return 8 * 60 * 60 * 1000;
  return Number(m[1]) * { s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7 }[m[2]];
}
