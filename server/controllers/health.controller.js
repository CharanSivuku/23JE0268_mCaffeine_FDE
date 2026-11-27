import { pingDatabase } from '../services/db.service.js';

export async function getHealth(req, res) {
  const timestamp = new Date().toISOString();
  try {
    const { latencyMs, dbName } = await pingDatabase();
    res.status(200).json({
      status: 'ok',
      database: { status: 'connected', name: dbName, latencyMs },
      timestamp,
    });
  } catch (err) {
    console.error('Health check failed:', err.message);
    res.status(503).json({
      status: 'unavailable',
      database: { status: 'disconnected' },
      timestamp,
    });
  }
}
