import mongoose from 'mongoose';
import { logger } from '../utils/logger.js';

// Turns any error into a friendly JSON response. Users never see a stack trace;
// unexpected errors are logged with their stack for the host's log viewer.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  // Malformed JSON body
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'The request body is not valid JSON.' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'The request is too large.' });
  }
  if (err instanceof mongoose.Error.ValidationError) {
    const fields = Object.fromEntries(Object.entries(err.errors).map(([k, e]) => [k, e.message]));
    return res.status(400).json({ error: 'Some fields are invalid.', fields });
  }
  if (err instanceof mongoose.Error.CastError) {
    return res.status(400).json({ error: `Invalid value for ${err.path}.` });
  }
  if (err?.code === 11000) {
    // Unique index violation. Say what clashed, never whose record it is.
    const key = Object.keys(err.keyPattern || {})[0];
    const message = key === 'poNumberKey' ? 'A PO with this number already exists.' : 'This record already exists.';
    return res.status(409).json({ error: message, code: 'DUPLICATE' });
  }
  if (err instanceof mongoose.Error.VersionError) {
    return res.status(409).json({ error: 'This record was changed by someone else. Reload and try again.' });
  }

  const status = err.status || err.statusCode || 500;
  if (status >= 500) {
    logger.error(err.message || 'Unhandled error', {
      method: req.method,
      path: req.path,
      userId: req.user?._id?.toString(),
      stack: err.stack,
    });
  }
  const body = { error: err.expose || status < 500 ? err.message : 'Something went wrong on our side. Please try again.' };
  if (err.details) Object.assign(body, err.details);
  res.status(status).json(body);
}
