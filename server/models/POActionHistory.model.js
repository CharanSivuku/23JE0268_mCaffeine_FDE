import mongoose from 'mongoose';
import { PO_ACTION_VALUES, PO_STATUS_VALUES, ROLE_VALUES } from '../config/constants.js';

const { Schema } = mongoose;

const poActionHistorySchema = new Schema(
  {
    purchaseOrder: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, immutable: true },
    action: { type: String, enum: PO_ACTION_VALUES, required: true, immutable: true },
    actor: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    // Snapshot of who acted, so the record stays readable even if the user changes later.
    actorUsername: { type: String, required: true, immutable: true },
    actorRoles: { type: [{ type: String, enum: ROLE_VALUES }], immutable: true },
    fromStatus: { type: String, enum: [...PO_STATUS_VALUES, null], default: null, immutable: true },
    toStatus: { type: String, enum: PO_STATUS_VALUES, required: true, immutable: true },
    remark: { type: String, trim: true, maxlength: 1000, immutable: true },
  },
  // Server time only; there is no updatedAt because entries never change.
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

poActionHistorySchema.index({ purchaseOrder: 1, createdAt: 1 });

// Append-only: block every update and delete path at the model layer.
const blocked = function appendOnly() {
  throw new Error('PO action history is append-only');
};
for (const op of [
  'updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace',
  'deleteOne', 'deleteMany', 'findOneAndDelete',
]) {
  poActionHistorySchema.pre(op, { document: false, query: true }, blocked);
}
poActionHistorySchema.pre('deleteOne', { document: true, query: false }, blocked);
poActionHistorySchema.pre('save', function onlyInsert() {
  if (!this.isNew) throw new Error('PO action history is append-only');
});

export const POActionHistory =
  mongoose.models.POActionHistory || mongoose.model('POActionHistory', poActionHistorySchema);
