import { config } from '../config/env.js';
import { pingDatabase } from '../services/db.service.js';

// Config only (no network call): shows whether file storage is set up and which bucket.
const storageInfo = () => ({ configured: Boolean(config.supabaseUrl && config.supabaseServiceKey), bucket: config.storageBucket });

export async function getHealth(req, res) {
  const timestamp = new Date().toISOString();
  try {
    const { latencyMs, dbName } = await pingDatabase();
    res.status(200).json({
      status: 'ok',
      database: { status: 'connected', name: dbName, latencyMs },
      storage: storageInfo(),
      timestamp,
    });
  } catch (err) {
    console.error('Health check failed:', err.message);
    res.status(503).json({
      status: 'unavailable',
      database: { status: 'disconnected' },
      storage: storageInfo(),
      timestamp,
    });
  }
}
