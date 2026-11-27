import { connectToDatabase } from '../services/db.service.js';
import { HttpError } from '../utils/httpError.js';
import { logger } from '../utils/logger.js';

// Opens (or reuses) the MongoDB connection before handlers that need it.
export async function ensureDb(req, res, next) {
  try {
    await connectToDatabase();
    next();
  } catch (err) {
    logger.error('Database unavailable', { path: req.path, error: err.message });
    next(new HttpError(503, 'The service is temporarily unavailable. Please try again shortly.'));
  }
}
