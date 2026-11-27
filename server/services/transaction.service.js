import mongoose from 'mongoose';
import { logger } from '../utils/logger.js';

let transactionsUnsupported = false;

/**
 * Runs `work(session)` in a MongoDB transaction so the PO change and its history
 * entry commit together or not at all. Atlas (a replica set) supports this.
 * withTransaction retries the whole callback on transient errors such as write
 * conflicts between two concurrent approvals.
 *
 * On a standalone mongod (no transactions) it falls back to running without a
 * session; the conditional status updates still prevent double transitions.
 */
export async function runInTransaction(work) {
  if (transactionsUnsupported) return work(null);

  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    const unsupported =
      err?.code === 20 || /Transaction numbers are only allowed|transactions are not supported/i.test(err?.message ?? '');
    if (!unsupported) throw err;
    transactionsUnsupported = true;
    logger.warn('MongoDB transactions unsupported; continuing without them');
    return work(null);
  } finally {
    await session.endSession();
  }
}
