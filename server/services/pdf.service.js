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

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const pendingKeyRe = (poId) => new RegExp(`^pending/${poId}/${UUID}\\.pdf$`);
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

  if (contentType !== 'application/pdf') throw badRequest('Only PDF files can be uploaded.');
  if (!Number.isInteger(size) || size <= 0) throw badRequest('The file is empty.');
  if (size > config.maxPdfBytes) {
    throw new HttpError(413, `The file is ${mb(size)}. The limit is ${mb(config.maxPdfBytes)}.`);
  }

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
  if (typeof key !== 'string' || !pendingKeyRe(po._id).test(key)) {
    throw badRequest('Unknown upload. Please choose the file again.');
  }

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
    logger.warn('PDF upload rejected', { poId: String(po._id), userId: String(user._id), reason: message });
    throw new HttpError(status, message);
  };
  if (file.tooLarge) await reject(413, `The file is larger than ${mb(config.maxPdfBytes)}.`);
  if (!file.size) await reject(400, 'The file is empty.');
  if (!file.bytes.subarray(0, 1024).includes(PDF_MAGIC)) {
    // Spec allows the header anywhere in the first 1024 bytes; real PDFs start with it.
    await reject(400, 'This file is not a valid PDF (missing %PDF- signature).');
  }
  if (file.contentType && file.contentType !== 'application/pdf') {
    await reject(400, 'Only PDF files can be uploaded.');
  }

  const finalKey = key.replace(/^pending\//, 'pos/');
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
        { $set: { sourceFile }, ...(previous ? { $push: { replacedFiles: previous } } : {}) },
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

/** Signed, short-lived link to the current PDF, only for users who may view the PO. */
export async function getDownloadUrl(user, poId) {
  const po = await loadPo(poId);
  assertCanView(po, user); // 404 for anyone who can't see the PO
  if (!po.sourceFile?.storageKey) throw notFoundError('This PO has no PDF attached.');
  const url = await createSignedDownloadUrl(po.sourceFile.storageKey);
  return { url, expiresIn: config.signedUrlTtlSeconds, fileName: po.sourceFile.originalName };
}
