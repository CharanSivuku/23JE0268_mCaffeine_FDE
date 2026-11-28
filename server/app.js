import express from 'express';
import apiRoutes from './routes/index.js';
import healthRoutes from './routes/health.routes.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';

const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

app.use('/api', apiRoutes);
// Also at the root, for uptime monitors that expect GET /health (same JSON, 200 or 503).
app.use('/health', healthRoutes);

app.use(notFound);
app.use(errorHandler);

export default app;
