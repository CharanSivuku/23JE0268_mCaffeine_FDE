import mongoose from 'mongoose';
import { PO_ACTIONS, PO_STATUS, ROLES } from '../config/constants.js';
import { POActionHistory, POLineItem, PurchaseOrder, User, normalizePoNumber } from '../models/index.js';
import { badRequest, conflict, forbidden, notFoundError } from '../utils/httpError.js';
import { runPoChecks } from './poChecks.service.js';
import { assertCanDecide, assertCanModify, assertCanView, permissionsFor } from './poPermissions.service.js';
import { runInTransaction } from './transaction.service.js';

const USER_FIELDS = 'username displayName';

// ---------- helpers ----------

async function loadPo(id, session = null) {
  if (!mongoose.isValidObjectId(id)) throw notFoundError('Purchase order not found.');
  return PurchaseOrder.findById(id).session(session);
}

function headerOf(po) {
  return {
    poNumber: po.poNumber,
    poDate: po.poDate,
    vendorName: po.vendorName,
    documentTotalPaise: po.documentTotalPaise,
  };
}

function historyEntry(po, user, action, fromStatus, toStatus, remark) {
  return {
    purchaseOrder: po._id,
    action,
    actor: user._id,
    actorUsername: user.username,
    actorRoles: [...user.roles],
    fromStatus,
    toStatus,
    remark: remark || undefined,
  };
}

const userRef = (u) => (u && u.username ? { id: String(u._id), username: u.username, displayName: u.displayName } : null);

function serializeSummary(po, viewer) {
  return {
    id: String(po._id),
    poNumber: po.poNumber,
    poDate: po.poDate ?? null,
    vendorName: po.vendorName ?? null,
    documentTotalPaise: po.documentTotalPaise ?? null,
    lineItemsTotalPaise: po.lineItemsTotalPaise ?? 0,
    lineItemCount: po.lineItemCount ?? 0,
    status: po.status,
    createdBy: userRef(po.createdBy),
    createdAt: po.createdAt,
    updatedAt: po.updatedAt,
    submittedAt: po.submittedAt ?? null,
    decidedAt: po.decidedAt ?? null,
    permissions: permissionsFor(po, viewer),
  };
}

function serializeLine(li) {
  return {
    id: String(li._id),
    lineNo: li.lineNo,
    sku: li.sku ?? null,
    description: li.description ?? null,
    quantity: li.quantity,
    unitPricePaise: li.unitPricePaise,
    lineTotalPaise: li.lineTotalPaise,
  };
}

function serializeHistory(h) {
  return {
    id: String(h._id),
    action: h.action,
    actor: { id: String(h.actor), username: h.actorUsername },
    actorRoles: h.actorRoles,
    fromStatus: h.fromStatus,
    toStatus: h.toStatus,
    remark: h.remark ?? null,
    at: h.createdAt,
  };
}

// What was read from the PDF, and which saved values differ from it (edited by the user).
function serializeExtraction(po, lines = []) {
  const e = po.extraction;
  const current = { poNumber: po.poNumber, poDate: po.poDate, vendorName: po.vendorName, documentTotalPaise: po.documentTotalPaise };
  const read = Object.entries(e.fields?.toObject?.() ?? e.fields ?? {}).filter(([, v]) => v !== undefined && v !== null);
  return {
    status: e.status,
    method: e.method ?? (e.status === 'unreadable' ? 'none' : 'text_layer'),
    ocrConfidence: e.ocrConfidence ?? null,
    reason: e.reason ?? null,
    fieldsRead: read.map(([k]) => k),
    editedFields: read.filter(([k, v]) => current[k] !== v).map(([k]) => k),
    warnings: e.warnings ?? [],
    lineItemsStatus: e.lineItemsStatus ?? null,
    lineItemsRead: e.lineItems?.length ?? 0,
    // True when the saved rows differ from what was read (any value, count or order).
    lineItemsEdited: Boolean(e.lineItems?.length) && JSON.stringify(e.lineItems.map(rowKey)) !== JSON.stringify(lines.map(rowKey)),
    extractedAt: e.extractedAt,
  };
}

const rowKey = (r) => [r.sku ?? null, r.description ?? null, r.quantity ?? null, r.unitPricePaise ?? null, r.lineTotalPaise ?? null];

function totalsOf(lineItems) {
  return {
    lineItemsTotalPaise: lineItems.reduce((s, li) => s + (li.lineTotalPaise || 0), 0),
    lineItemCount: lineItems.length,
  };
}

// ---------- reads ----------

/**
 * view = 'mine'    creator's own POs (any status)
 *        'pending' approver queue: every SUBMITTED PO
 *        'all'     approver overview: every non-draft PO, plus the approver's own drafts
 */
export async function listPurchaseOrders(user, { view = 'mine', status } = {}) {
  const filter = {};
  if (view === 'mine') {
    if (!user.roles.includes(ROLES.CREATOR)) throw forbidden('Only creators have their own POs.');
    filter.createdBy = user._id;
  } else if (view === 'pending') {
    if (!user.roles.includes(ROLES.APPROVER)) throw forbidden('Only approvers can see the approval queue.');
    filter.status = PO_STATUS.SUBMITTED;
  } else if (view === 'all') {
    if (!user.roles.includes(ROLES.APPROVER)) throw forbidden('Only approvers can see all POs.');
    filter.$or = [{ status: { $ne: PO_STATUS.DRAFT } }, { createdBy: user._id }];
  } else {
    throw badRequest('view must be one of: mine, pending, all.');
  }
  if (status) {
    if (!Object.values(PO_STATUS).includes(status)) throw badRequest('Unknown status filter.');
    filter.status = filter.status && filter.status !== status ? '__none__' : status;
  }

  const sort = view === 'pending' ? { submittedAt: 1 } : { updatedAt: -1 };
  const pos = await PurchaseOrder.find(filter).sort(sort).limit(500).populate('createdBy', USER_FIELDS);
  return pos.map((po) => serializeSummary(po, user));
}

export async function getPurchaseOrder(user, id) {
  const po = await loadPo(id);
  return buildDetail(user, po);
}

/**
 * Serialises a PO for the detail view. Anything the caller already holds (the
 * line items it just wrote, the PO returned by its own update) is reused; the
 * rest — users, line items, history — is fetched in ONE parallel batch instead
 * of the previous findOne -> populate -> find chain. The view check still runs here.
 */
async function buildDetail(user, po, { lineItems, history } = {}) {
  assertCanView(po, user);

  const userIds = [po.createdBy, po.decidedBy].filter(Boolean).map(String);
  const missingIds = [...new Set(userIds)].filter((uid) => uid !== String(user._id));
  const [users, lines, hist] = await Promise.all([
    missingIds.length ? User.find({ _id: { $in: missingIds } }).select(USER_FIELDS) : [],
    lineItems ?? POLineItem.find({ purchaseOrder: po._id }).sort({ lineNo: 1 }),
    history ?? POActionHistory.find({ purchaseOrder: po._id }).sort({ createdAt: 1, _id: 1 }),
  ]);
  const byId = new Map([[String(user._id), user], ...users.map((u) => [String(u._id), u])]);
  const ref = (uid) => (uid ? userRef(byId.get(String(uid))) : null);
  lines.sort((a, b) => a.lineNo - b.lineNo);

  return {
    ...serializeSummary(po, user),
    createdBy: ref(po.createdBy),
    decidedBy: ref(po.decidedBy),
    rejectionReason: po.rejectionReason ?? null,
    extractionMethod: po.extractionMethod,
    // Metadata only; the file itself is reached through GET /:id/pdf (signed URL).
    sourceFile: po.sourceFile?.storageKey
      ? {
          fileName: po.sourceFile.originalName ?? 'document.pdf',
          sizeBytes: po.sourceFile.sizeBytes ?? null,
          uploadedAt: po.sourceFile.uploadedAt ?? null,
        }
      : null,
    replacedFileCount: po.replacedFiles?.length ?? 0,
    extraction: po.extraction?.status ? serializeExtraction(po, lines) : null,
    lineItems: lines.map(serializeLine),
    history: hist.map(serializeHistory),
    checks: runPoChecks(headerOf(po), lines),
  };
}

/** Dry-run the checks for the form, including the duplicate PO number check. */
export async function checkDraft(user, header, lineItems = [], excludeId) {
  const result = runPoChecks(header, lineItems);
  if (header.poNumber) {
    const filter = { poNumberKey: normalizePoNumber(header.poNumber) };
    if (excludeId && mongoose.isValidObjectId(excludeId)) filter._id = { $ne: excludeId };
    if (await PurchaseOrder.exists(filter)) {
      result.errors.unshift({ field: 'poNumber', message: 'A PO with this number already exists.' });
      result.ok = false;
    }
  }
  return result;
}

// ---------- writes ----------

export async function createPurchaseOrder(user, header, lineItems = []) {
  if (!user.roles.includes(ROLES.CREATOR)) throw forbidden('Only creators can create purchase orders.');

  const result = await runInTransaction(async (session) => {
    const [po] = await PurchaseOrder.create(
      [{ ...header, ...totalsOf(lineItems), status: PO_STATUS.DRAFT, createdBy: user._id }],
      { session },
    );
    const lines = lineItems.length
      ? await POLineItem.insertMany(
          lineItems.map((li) => ({ ...li, purchaseOrder: po._id })),
          { session },
        )
      : [];
    const history = await POActionHistory.create([historyEntry(po, user, PO_ACTIONS.CREATE, null, PO_STATUS.DRAFT)], { session });
    return { po, lines, history };
  });
  // Committed: the new PO, its lines and its single history entry are all in hand.
  return buildDetail(user, result.po, { lineItems: result.lines, history: result.history });
}

export async function updatePurchaseOrder(user, id, header, lineItems) {
  const result = await runInTransaction(async (session) => {
    const po = await loadPo(id, session);
    assertCanModify(po, user, 'edit');

    const $set = { ...header };
    if ('poNumber' in header) $set.poNumberKey = normalizePoNumber(header.poNumber);
    if (lineItems) Object.assign($set, totalsOf(lineItems));

    // Conditional on owner + editable status + unchanged since we read it, so an
    // edit can never land on a PO that was submitted or approved in the meantime.
    const updated = await PurchaseOrder.findOneAndUpdate(
      { _id: po._id, createdBy: user._id, status: { $in: [PO_STATUS.DRAFT, PO_STATUS.REJECTED] }, updatedAt: po.updatedAt },
      { $set },
      { returnDocument: 'after', runValidators: true, session },
    );
    if (!updated) throw conflict('This PO changed while you were editing. Reload and try again.');

    let lines;
    if (lineItems) {
      await POLineItem.deleteMany({ purchaseOrder: po._id }, { session });
      lines = lineItems.length
        ? await POLineItem.insertMany(
            lineItems.map((li) => ({ ...li, purchaseOrder: po._id })),
            { session },
          )
        : [];
    }
    return { po: updated, lines };
  });
  return buildDetail(user, result.po, { lineItems: result.lines });
}

export async function submitPurchaseOrder(user, id) {
  const result = await runInTransaction(async (session) => {
    const po = await loadPo(id, session);
    assertCanModify(po, user, 'submit');

    // The checks run here, on what is stored, whatever the browser showed.
    const lineItems = await POLineItem.find({ purchaseOrder: po._id }).session(session);
    const checks = runPoChecks(headerOf(po), lineItems);
    if (!checks.ok) {
      throw badRequest('Fix the highlighted problems before submitting.', { checks });
    }

    const fromStatus = po.status;
    const action = fromStatus === PO_STATUS.REJECTED ? PO_ACTIONS.RESUBMIT : PO_ACTIONS.SUBMIT;
    const updated = await PurchaseOrder.findOneAndUpdate(
      { _id: po._id, createdBy: user._id, status: fromStatus, updatedAt: po.updatedAt },
      {
        $set: { status: PO_STATUS.SUBMITTED, submittedAt: new Date() },
        $unset: { decidedBy: 1, decidedAt: 1, rejectionReason: 1 },
      },
      { returnDocument: 'after', session },
    );
    if (!updated) throw conflict('This PO changed while you were submitting it. Reload and try again.');

    await POActionHistory.create([historyEntry(po, user, action, fromStatus, PO_STATUS.SUBMITTED)], { session });
    return { po: updated, lines: lineItems };
  });
  return buildDetail(user, result.po, { lineItems: result.lines });
}

async function decide(user, id, verb, remark) {
  const toStatus = verb === 'approve' ? PO_STATUS.APPROVED : PO_STATUS.REJECTED;
  const updatedPo = await runInTransaction(async (session) => {
    const po = await loadPo(id, session);
    assertCanDecide(po, user, verb); // 403 / 404 / 409 before looking at the body

    const text = typeof remark === 'string' ? remark.trim() : '';
    if (verb === 'reject' && !text) {
      throw badRequest('A reason is required to reject a PO.', { fields: { reason: 'Enter a reason.' } });
    }
    if (text.length > 1000) throw badRequest('Keep the reason under 1000 characters.', { fields: { reason: 'Too long.' } });

    // Atomic compare-and-set: only one request can move SUBMITTED -> decided.
    // A concurrent second approve either finds status != SUBMITTED, or hits a
    // write conflict that withTransaction retries; either way it ends in 409.
    const updated = await PurchaseOrder.findOneAndUpdate(
      { _id: po._id, status: PO_STATUS.SUBMITTED, createdBy: { $ne: user._id } },
      {
        $set: {
          status: toStatus,
          decidedBy: user._id,
          decidedAt: new Date(),
          ...(verb === 'reject' ? { rejectionReason: text } : {}),
        },
      },
      { returnDocument: 'after', session },
    );
    if (!updated) {
      const current = await loadPo(id, session);
      throw conflict(`This PO is already ${current?.status ?? 'gone'}.`, { status: current?.status });
    }

    const action = verb === 'approve' ? PO_ACTIONS.APPROVE : PO_ACTIONS.REJECT;
    await POActionHistory.create([historyEntry(po, user, action, PO_STATUS.SUBMITTED, toStatus, text)], { session });
    return updated;
  });
  return buildDetail(user, updatedPo);
}

export const approvePurchaseOrder = (user, id, remark) => decide(user, id, 'approve', remark);
export const rejectPurchaseOrder = (user, id, reason) => decide(user, id, 'reject', reason);
