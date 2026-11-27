// Every PO authorization rule lives here, so it can be read (and defended) in one place.
// The order of checks decides the status code:
//   role missing -> 403, PO not visible to you -> 404, visible but not yours -> 403,
//   wrong status -> 409.
import { PO_STATUS, ROLES } from '../config/constants.js';
import { conflict, forbidden, notFoundError } from '../utils/httpError.js';

const EDITABLE = new Set([PO_STATUS.DRAFT, PO_STATUS.REJECTED]);

export function isOwner(po, user) {
  const creatorId = po.createdBy?._id ?? po.createdBy;
  return String(creatorId) === String(user._id);
}

/**
 * Who can see a PO:
 *  - its creator, in any status;
 *  - approvers, once it has left DRAFT (they need SUBMITTED to decide, and
 *    APPROVED/REJECTED for the audit trail). Another creator's drafts stay private.
 * Anyone else gets 404, so a creator can't even confirm that another creator's PO id exists.
 */
export function canView(po, user) {
  if (isOwner(po, user)) return true;
  return user.roles.includes(ROLES.APPROVER) && po.status !== PO_STATUS.DRAFT;
}

/** The flags the UI uses to show or hide buttons (the server still re-checks every action). */
export function permissionsFor(po, user) {
  const owner = isOwner(po, user);
  const creator = user.roles.includes(ROLES.CREATOR);
  const approver = user.roles.includes(ROLES.APPROVER);
  const editable = owner && creator && EDITABLE.has(po.status);
  const decidable = approver && !owner && po.status === PO_STATUS.SUBMITTED;
  return {
    isOwner: owner,
    canEdit: editable,
    canSubmit: editable,
    canApprove: decidable,
    canReject: decidable,
    // Explains a hidden approve button for a user who holds both roles.
    selfApprovalBlocked: approver && owner && po.status === PO_STATUS.SUBMITTED,
  };
}

const NOT_FOUND = 'Purchase order not found.';

export function assertCanView(po, user) {
  if (!po || !canView(po, user)) throw notFoundError(NOT_FOUND);
}

/** Edit and submit share one rule: the creator, while the PO is DRAFT or REJECTED. */
export function assertCanModify(po, user, verb = 'edit') {
  if (!user.roles.includes(ROLES.CREATOR)) throw forbidden(`Only creators can ${verb} purchase orders.`);
  assertCanView(po, user);
  if (!isOwner(po, user)) throw forbidden(`Only the person who created this PO can ${verb} it.`);
  if (!EDITABLE.has(po.status)) {
    throw conflict(
      po.status === PO_STATUS.APPROVED
        ? `This PO is approved and can no longer be changed.`
        : `This PO is ${po.status} and locked until an approver decides it.`,
      { status: po.status },
    );
  }
}

/** Approve and reject: an approver, not the creator, while SUBMITTED. */
export function assertCanDecide(po, user, verb) {
  if (!user.roles.includes(ROLES.APPROVER)) throw forbidden(`Only approvers can ${verb} purchase orders.`);
  assertCanView(po, user);
  if (isOwner(po, user)) throw forbidden(`You cannot ${verb} a PO you created. Another approver must decide it.`);
  if (po.status !== PO_STATUS.SUBMITTED) {
    throw conflict(`This PO is already ${po.status}. Only SUBMITTED POs can be ${verb === 'approve' ? 'approved' : 'rejected'}.`, { status: po.status });
  }
}
