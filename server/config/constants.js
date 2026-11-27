export const ROLES = Object.freeze({
  CREATOR: 'CREATOR',
  APPROVER: 'APPROVER',
});
export const ROLE_VALUES = Object.values(ROLES);

// DRAFT -> SUBMITTED -> APPROVED (final) | REJECTED -> SUBMITTED (resubmit)
export const PO_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  SUBMITTED: 'SUBMITTED',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
});
export const PO_STATUS_VALUES = Object.values(PO_STATUS);

export const PO_ACTIONS = Object.freeze({
  CREATE: 'CREATE',
  SUBMIT: 'SUBMIT',
  RESUBMIT: 'RESUBMIT',
  APPROVE: 'APPROVE',
  REJECT: 'REJECT',
  ATTACH_PDF: 'ATTACH_PDF',
});
export const PO_ACTION_VALUES = Object.values(PO_ACTIONS);

export const EXTRACTION_METHODS = Object.freeze({
  TEXT_LAYER: 'text_layer',
  OCR: 'ocr',
  MANUAL: 'manual',
});
export const EXTRACTION_METHOD_VALUES = Object.values(EXTRACTION_METHODS);

export const CURRENCY = 'INR';
