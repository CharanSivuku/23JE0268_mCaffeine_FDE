import mongoose from 'mongoose';
import {
  CURRENCY,
  EXTRACTION_METHOD_VALUES,
  EXTRACTION_METHODS,
  PO_STATUS,
  PO_STATUS_VALUES,
} from '../config/constants.js';
import { isIntegerPaise } from '../utils/money.js';

const { Schema } = mongoose;

const paiseField = (label, required = false) => ({
  type: Number,
  required: required ? [true, `${label} is required`] : false,
  validate: {
    validator: (v) => v === null || v === undefined || isIntegerPaise(v),
    message: `${label} must be a whole number of paise (no fractions, not negative)`,
  },
});

// Where the original PDF lives in object storage (filled in when uploads are added).
const sourceFileSchema = new Schema(
  {
    // Server-generated key (pos/<poId>/<uuid>.pdf); the user's filename is never part of it.
    storageKey: { type: String, required: true, trim: true, match: /^pos\/[a-f0-9]{24}\/[0-9a-f-]{36}\.pdf$/ },
    originalName: { type: String, trim: true, maxlength: 255 }, // display only
    contentType: { type: String, enum: ['application/pdf'], default: 'application/pdf' },
    sizeBytes: { type: Number, min: 1, max: 5 * 1024 * 1024 },
    sha256: { type: String, match: /^[a-f0-9]{64}$/ },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const purchaseOrderSchema = new Schema(
  {
    // As written on the document (trimmed), for display.
    poNumber: {
      type: String,
      required: [true, 'PO number is required'],
      trim: true,
      maxlength: 64,
    },
    // Normalised key that carries the database-level unique constraint, so
    // "PO-2026-001", "po-2026-001" and " PO-2026-001 " count as the same PO.
    poNumberKey: { type: String, required: true, select: false },

    // Stored as an ISO calendar date string (YYYY-MM-DD): no time zone can shift it.
    poDate: {
      type: String,
      match: [/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'PO date must be YYYY-MM-DD'],
    },
    vendorName: { type: String, trim: true, maxlength: 200 },
    currency: { type: String, enum: [CURRENCY], default: CURRENCY },

    // Total printed on the document vs. the sum of the line items, both in integer paise.
    documentTotalPaise: paiseField('PO total'),
    lineItemsTotalPaise: { ...paiseField('Line items total'), default: 0 },
    lineItemCount: { type: Number, default: 0, min: 0 },

    status: { type: String, enum: PO_STATUS_VALUES, default: PO_STATUS.DRAFT, required: true },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    submittedAt: { type: Date },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    decidedAt: { type: Date },
    rejectionReason: { type: String, trim: true, maxlength: 1000 },

    extractionMethod: {
      type: String,
      enum: EXTRACTION_METHOD_VALUES,
      default: EXTRACTION_METHODS.MANUAL,
    },
    sourceFile: { type: sourceFileSchema, default: undefined },
    // What the server read from the current PDF (kept so reviewers can compare it
    // with what was finally saved). Re-computed by the server on every attach.
    extraction: {
      type: new Schema(
        {
          status: { type: String, enum: ['extracted', 'partial', 'unreadable'], required: true },
          method: { type: String, enum: ['text_layer', 'ocr', 'none'] },
          ocrConfidence: { type: Number, min: 0, max: 100 },
          reason: { type: String, enum: ['no_text_layer', 'garbled_text', 'not_a_po', 'parse_error', null], default: null },
          fields: {
            poNumber: String,
            poDate: String,
            vendorName: String,
            documentTotalPaise: Number,
          },
          warnings: [String],
          lineItemsStatus: { type: String, enum: ['extracted', 'partial', 'not_found', 'too_many'] },
          // Rows as read from the PDF (null = could not be read), in document order.
          lineItems: {
            type: [
              new Schema(
                { sku: String, description: String, quantity: Number, unitPricePaise: Number, lineTotalPaise: Number },
                { _id: false },
              ),
            ],
            default: undefined,
          },
          extractedAt: { type: Date, default: Date.now },
        },
        { _id: false },
      ),
      default: undefined,
    },
    // Earlier PDFs replaced while DRAFT/REJECTED. Kept (not deleted) for the audit trail.
    replacedFiles: { type: [sourceFileSchema], default: undefined },
  },
  {
    timestamps: true,
    // Rejects a save() based on a stale copy (two tabs editing the same draft).
    optimisticConcurrency: true,
  },
);

export function normalizePoNumber(value) {
  return String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

purchaseOrderSchema.pre('validate', function setKey() {
  if (this.isModified('poNumber') || this.isNew) {
    this.poNumberKey = normalizePoNumber(this.poNumber);
  }
});

// Unique across the whole application, every status and every creator.
purchaseOrderSchema.index({ poNumberKey: 1 }, { unique: true, name: 'uniq_po_number' });
// "My POs" list for creators.
purchaseOrderSchema.index({ createdBy: 1, updatedAt: -1 });
// Approver queue: SUBMITTED POs, oldest first.
purchaseOrderSchema.index({ status: 1, submittedAt: 1 });

export const PurchaseOrder =
  mongoose.models.PurchaseOrder || mongoose.model('PurchaseOrder', purchaseOrderSchema);
