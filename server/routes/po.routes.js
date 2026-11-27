import { Router } from 'express';
import { approve, check, create, getOne, list, reject, submit, update } from '../controllers/po.controller.js';

// Mounted behind requireAuth (see routes/index.js). Role, ownership and status
// rules are enforced in services/poPermissions.service.js for every action.
const router = Router();

router.get('/', list);
router.post('/', create);
router.post('/check', check);
router.get('/:id', getOne);
router.patch('/:id', update);
router.post('/:id/submit', submit);
router.post('/:id/approve', approve);
router.post('/:id/reject', reject);

export default router;
