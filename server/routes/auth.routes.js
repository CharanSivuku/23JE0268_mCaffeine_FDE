import { Router } from 'express';
import { login, logout, me } from '../controllers/auth.controller.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';
import { ensureDb } from '../middleware/ensureDb.js';

const router = Router();

router.use(ensureDb);
router.post('/login', login);
router.post('/logout', optionalAuth, logout);
router.get('/me', requireAuth, me);

export default router;
