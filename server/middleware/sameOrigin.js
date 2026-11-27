import { forbidden } from '../utils/httpError.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Defence in depth against CSRF alongside SameSite=Lax cookies: a state-changing
// request whose Origin header names another site is refused. Requests without an
// Origin header (curl, Postman, server-to-server) are allowed; they carry no
// browser cookies unless the caller sends them deliberately.
export function sameOrigin(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  const origin = req.headers.origin;
  if (!origin) return next();
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    return next(forbidden('Cross-site request refused.'));
  }
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (originHost !== host) return next(forbidden('Cross-site request refused.'));
  next();
}
