import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { config } from '../config/env.js';
import { PO_ACTIONS } from '../config/constants.js';
import { POActionHistory, PurchaseOrder } from '../models/index.js';
import { badRequest, conflict, HttpError, notFoundError } from '../utils/httpError.js';
import { logger } from '../utils/logger.js';
import { assertCanModify, assertCanView } from './poPermissions.service.js';
import {
  createSignedDownloadUrl,
  createSignedUploadUrl,
  deleteObjects,
  downloadObject,
  moveObject,
} from './storage.service.js';
import { runInTransaction } from './transaction.service.js';
import { EXTRACTOR_VERSION, extractPoFromPdf } from './extraction/index.js';
import { ExtractionCache } from '../models/index.js';
import { ROLES } from '../config/constants.js';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
// Upload keys: pending/<poId>/<uuid>.pdf (attach to an existing PO) or
// pending/u/<userId>/<uuid>.pdf (PDF uploaded before the PO exists, for extraction).
const pendingKeyRe = (poId) => new RegExp(`^pending/${poId}/${UUID}\\.pdf$`);
const intakeKeyRe = (userId) => new RegExp(`^pending/u/${userId}/${UUID}\\.pdf$`);
const PDF_MAGIC = Buffer.from('%PDF-');

async function loadPo(id) {
  if (!mongoose.isValidObjectId(id)) throw notFoundError('Purchase order not found.');
  return PurchaseOrder.findById(id);
}

/** Display-only filename: no path parts, no control characters, bounded length. */
function cleanName(name) {
  const base = String(name ?? '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (base || 'document.pdf').slice(0, 255);
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/**
 * Step 1: the PO's creator asks to upload. Checks permission, declared type and
 * size, then returns a one-time upload URL for a server-generated key.
 */
export async function requestUpload(user, poId, { fileName, contentType, size } = {}) {
  const po = await loadPo(poId);
  assertCanModify(po, user, 'attach a PDF to');

  checkDeclared(contentType, size);

  const key = `pending/${po._id}/${randomUUID()}.pdf`;
  const uploadUrl = await createSignedUploadUrl(key);
  return { key, uploadUrl, fileName: cleanName(fileName), maxBytes: config.maxPdfBytes };
}

/**
 * Step 2: after the browser uploaded, the server checks the ACTUAL bytes
 * (size, %PDF- signature, stored MIME type) and only then attaches the file.
 * Anything that fails is deleted from storage.
 */
export async function confirmUpload(user, poId, { key, fileName } = {}) {
  const po = await loadPo(poId);
  assertCanModify(po, user, 'attach a PDF to');
  if (typeof key !== 'string' || !(pendingKeyRe(po._id).test(key) || intakeKeyRe(user._id).test(key))) {
    throw badRequest('Unknown upload. Please choose the file again.');
  }

  const file = await verifyStoredPdf(key, { userId: user._id, poId: po._id });
  const result = await extractCached(file.bytes);
  const extraction = toExtractionRecord(result);

  const finalKey = `pos/${po._id}/${key.split('/').pop()}`;
  await moveObject(key, finalKey);

  const sourceFile = {
    storageKey: finalKey,
    originalName: cleanName(fileName),
    contentType: 'application/pdf',
    sizeBytes: file.size,
    sha256: createHash('sha256').update(file.bytes).digest('hex'),
    uploadedBy: user._id,
    uploadedAt: new Date(),
  };

  try {
    await runInTransaction(async (session) => {
      // Conditional on owner + editable status: a PO that was submitted or
      // approved meanwhile cannot get its document swapped.
      const previous = po.sourceFile ? po.sourceFile.toObject() : null;
      const updated = await PurchaseOrder.findOneAndUpdate(
        { _id: po._id, createdBy: user._id, status: { $in: ['DRAFT', 'REJECTED'] } },
        {
          $set: { sourceFile, extraction, extractionMethod: extraction.status === 'unreadable' ? 'manual' : result.method },
          ...(previous ? { $push: { replacedFiles: previous } } : {}),
        },
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!updated) throw conflict('This PO can no longer be changed.');
      await POActionHistory.create(
        [
          {
            purchaseOrder: po._id,
            action: PO_ACTIONS.ATTACH_PDF,
            actor: user._id,
            actorUsername: user.username,
            actorRoles: [...user.roles],
            fromStatus: po.status,
            toStatus: po.status,
            remark: previous
              ? `Replaced ${previous.originalName ?? 'PDF'} with ${sourceFile.originalName}`
              : `Attached ${sourceFile.originalName}`,
          },
        ],
        { session },
      );
    });
  } catch (err) {
    await deleteObjects([finalKey]); // compensate: storage is not part of the Mongo transaction
    throw err;
  }

  logger.info('PDF attached', { poId: String(po._id), userId: String(user._id), key: finalKey, sizeBytes: file.size });
  return sourceFile;
}

/**
 * Downloads an uploaded object and checks the ACTUAL bytes: size cap, %PDF-
 * signature, stored MIME type. Anything that fails is deleted from storage.
 */
async function verifyStoredPdf(key, logContext) {
  let file;
  try {
    file = await downloadObject(key, config.maxPdfBytes);
  } catch (err) {
    if (err.storageStatus === 400 || err.storageStatus === 404) {
      throw badRequest('The upload did not finish. Please choose the file again.');
    }
    throw err;
  }
  const reject = async (status, message) => {
    await deleteObjects([key]);
    logger.warn('PDF upload rejected', { ...logContext, reason: message });
    throw new HttpError(status, message);
  };
  if (file.tooLarge) await reject(413, `The file is larger than ${mb(config.maxPdfBytes)}.`);
  if (!file.size) await reject(400, 'The file is empty.');
  // The PDF spec allows the header anywhere in the first 1024 bytes; real PDFs start with it.
  if (!file.bytes.subarray(0, 1024).includes(PDF_MAGIC)) {
    await reject(400, 'This file is not a valid PDF (missing %PDF- signature).');
  }
  if (file.contentType && file.contentType !== 'application/pdf') {
    await reject(400, 'Only PDF files can be uploaded.');
  }
  return file;
}

/** The subset of an extraction result stored on the PO. */
function toExtractionRecord(result) {
  const f = result.fields;
  return {
    status: result.status,
    method: result.method,
    ocrConfidence: result.method === 'ocr' ? result.ocr?.confidence ?? undefined : undefined,
    reason: result.reason ?? null,
    fields: {
      poNumber: f.poNumber?.value,
      poDate: f.poDate?.value,
      vendorName: f.vendorName?.value,
      documentTotalPaise: f.documentTotal?.value,
    },
    warnings: [...result.warnings, ...(result.lineItems?.warnings ?? [])],
    lineItemsStatus: result.lineItems?.status ?? 'not_found',
    lineItems: (result.lineItems?.items ?? []).map((i) => ({
      sku: i.sku ?? undefined,
      description: i.description ?? undefined,
      quantity: i.quantity ?? undefined,
      unitPricePaise: i.unitPricePaise ?? undefined,
      lineTotalPaise: i.lineTotalPaise ?? undefined,
    })),
    extractedAt: new Date(),
  };
}

// ---------- PDF-first intake (before the PO exists) ----------

/** Step 1 for a new PO: upload URL under the creator's own intake prefix. */
export async function requestIntakeUpload(user, { fileName, contentType, size } = {}) {
  if (!user.roles.includes(ROLES.CREATOR)) throw new HttpError(403, 'Only creators can upload purchase orders.');
  checkDeclared(contentType, size);
  const key = `pending/u/${user._id}/${randomUUID()}.pdf`;
  return { key, uploadUrl: await createSignedUploadUrl(key), fileName: cleanName(fileName), maxBytes: config.maxPdfBytes };
}

/**
 * Step 2: verify the uploaded bytes and read the header fields from the text
 * layer. Values are suggestions for the form; nothing is saved here. When the
 * PO is saved, the same key is attached and the server extracts again itself.
 */
export async function extractIntake(user, { key } = {}) {
  if (!user.roles.includes(ROLES.CREATOR)) throw new HttpError(403, 'Only creators can upload purchase orders.');
  if (typeof key !== 'string' || !intakeKeyRe(user._id).test(key)) {
    throw badRequest('Unknown upload. Please choose the file again.');
  }
  const file = await verifyStoredPdf(key, { userId: String(user._id), intake: true });
  const result = await extractCached(file.bytes);
  logger.info('PDF extraction', {
    userId: String(user._id),
    status: result.status,
    reason: result.reason,
    fieldsFound: Object.keys(result.fields).length,
    lineItems: result.lineItems.items.length,
    lineItemsStatus: result.lineItems.status,
    method: result.method,
    ocr: result.ocr?.attempted ? `${result.ocr.outcome}${result.ocr.confidence != null ? ` ${result.ocr.confidence}%` : ''} ${result.ocr.durationMs}ms` : undefined,
    durationMs: result.durationMs,
  });
  const fields = Object.fromEntries(Object.entries(result.fields).map(([k, v]) => [k, { value: v.value, raw: v.raw }]));
  return { key, sizeBytes: file.size, ...result, fields };
}

/** Extraction by file content hash: OCR (seconds) runs at most once per file and version. */
async function extractCached(bytes) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const hit = await ExtractionCache.findOne({ sha256, version: EXTRACTOR_VERSION }).lean();
  if (hit) return hit.result;
  const result = await extractPoFromPdf(bytes);
  await ExtractionCache.updateOne(
    { sha256, version: EXTRACTOR_VERSION },
    { $setOnInsert: { result, createdAt: new Date() } },
    { upsert: true },
  ).catch((err) => logger.warn('Extraction cache write failed', { error: err.message }));
  return result;
}

function checkDeclared(contentType, size) {
  if (contentType !== 'application/pdf') throw badRequest('Only PDF files can be uploaded.');
  if (!Number.isInteger(size) || size <= 0) throw badRequest('The file is empty.');
  if (size > config.maxPdfBytes) throw new HttpError(413, `The file is ${mb(size)}. The limit is ${mb(config.maxPdfBytes)}.`);
}

/** Signed, short-lived link to the current PDF, only for users who may view the PO. */
export async function getDownloadUrl(user, poId) {
  const po = await loadPo(poId);
  assertCanView(po, user); // 404 for anyone who can't see the PO
  if (!po.sourceFile?.storageKey) throw notFoundError('This PO has no PDF attached.');
  const url = await createSignedDownloadUrl(po.sourceFile.storageKey);
  return { url, expiresIn: config.signedUrlTtlSeconds, fileName: po.sourceFile.originalName };
}
