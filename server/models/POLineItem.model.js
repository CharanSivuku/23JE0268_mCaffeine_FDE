import mongoose from 'mongoose';
import { isIntegerPaise } from '../utils/money.js';

const { Schema } = mongoose;

const poLineItemSchema = new Schema(
  {
    purchaseOrder: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, immutable: true },
    lineNo: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isInteger, message: 'Line number must be a whole number' },
    },
    sku: { type: String, trim: true, maxlength: 64 },
    description: { type: String, trim: true, maxlength: 500 },
    // Up to 3 decimals so weights/volumes (e.g. 12.5 kg) are allowed.
    quantity: {
      type: Number,
      required: [true, 'Quantity is required'],
      validate: {
        validator: (v) => v > 0 && Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6,
        message: 'Quantity must be positive with at most 3 decimals',
      },
    },
    unitPricePaise: {
      type: Number,
      required: [true, 'Unit price is required'],
      validate: { validator: (v) => isIntegerPaise(v) && v > 0, message: 'Unit price must be positive whole paise' },
    },
    // As printed on the document; the line-maths check compares it with quantity x unit price.
    lineTotalPaise: {
      type: Number,
      required: [true, 'Line total is required'],
      validate: { validator: isIntegerPaise, message: 'Line total must be whole paise, not negative' },
    },
  },
  { timestamps: true },
);

poLineItemSchema.index({ purchaseOrder: 1, lineNo: 1 }, { unique: true });

export const POLineItem = mongoose.models.POLineItem || mongoose.model('POLineItem', poLineItemSchema);
