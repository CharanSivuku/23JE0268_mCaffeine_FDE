import {
  approvePurchaseOrder,
  checkDraft,
  createPurchaseOrder,
  getPurchaseOrder,
  listPurchaseOrders,
  rejectPurchaseOrder,
  submitPurchaseOrder,
  updatePurchaseOrder,
} from '../services/po.service.js';
import { parsePoInput } from '../services/poInput.service.js';
import { logger } from '../utils/logger.js';

const audit = (event, req, po) =>
  logger.info(event, { userId: String(req.user._id), username: req.user.username, poId: po.id, poNumber: po.poNumber, status: po.status });

// GET /api/purchase-orders?view=mine|pending|all&status=...
export async function list(req, res) {
  const items = await listPurchaseOrders(req.user, { view: req.query.view, status: req.query.status });
  res.json({ items });
}

// GET /api/purchase-orders/:id
export async function getOne(req, res) {
  res.json({ purchaseOrder: await getPurchaseOrder(req.user, req.params.id) });
}

// POST /api/purchase-orders
export async function create(req, res) {
  const { header, lineItems } = parsePoInput(req.body, { partial: false });
  const po = await createPurchaseOrder(req.user, header, lineItems);
  audit('PO created', req, po);
  res.status(201).json({ purchaseOrder: po });
}

// PATCH /api/purchase-orders/:id
export async function update(req, res) {
  const { header, lineItems } = parsePoInput(req.body, { partial: true });
  const po = await updatePurchaseOrder(req.user, req.params.id, header, lineItems);
  audit('PO updated', req, po);
  res.json({ purchaseOrder: po });
}

// POST /api/purchase-orders/check   (dry run of the checks for the form)
export async function check(req, res) {
  const { header, lineItems } = parsePoInput(req.body, { partial: true });
  res.json({ checks: await checkDraft(req.user, header, lineItems ?? [], req.body?.excludeId) });
}

// POST /api/purchase-orders/:id/submit
export async function submit(req, res) {
  const po = await submitPurchaseOrder(req.user, req.params.id);
  audit('PO submitted', req, po);
  res.json({ purchaseOrder: po });
}

// POST /api/purchase-orders/:id/approve   { remark? }
export async function approve(req, res) {
  const po = await approvePurchaseOrder(req.user, req.params.id, req.body?.remark);
  audit('PO approved', req, po);
  res.json({ purchaseOrder: po });
}

// POST /api/purchase-orders/:id/reject   { reason }
export async function reject(req, res) {
  const po = await rejectPurchaseOrder(req.user, req.params.id, req.body?.reason);
  audit('PO rejected', req, po);
  res.json({ purchaseOrder: po });
}
