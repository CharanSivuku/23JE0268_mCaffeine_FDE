import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { ensureDb } from '../middleware/ensureDb.js';
import { sameOrigin } from '../middleware/sameOrigin.js';
import authRoutes from './auth.routes.js';
import healthRoutes from './health.routes.js';
import poRoutes from './po.routes.js';

const router = Router();

router.use(sameOrigin);

// Public routes
router.use('/health', healthRoutes);
router.use('/auth', authRoutes);

// Everything below requires a valid session. Protected-by-default: any /api path
// not matched above answers 401 to an anonymous caller before it can answer 404.
router.use(ensureDb, requireAuth);
router.use('/purchase-orders', poRoutes);

export default router;
