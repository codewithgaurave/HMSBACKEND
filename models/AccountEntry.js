const mongoose = require('mongoose');

const accountEntrySchema = new mongoose.Schema(
  {
    entryCode: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: ['Income', 'Expense'],
      required: true
    },
    category: { type: String, required: true, trim: true },
    amount: {
      type: Number,
      required: true,
      min: 0.01,
      set: (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100
    },
    paymentMode: {
      type: String,
      enum: ['Cash', 'Bank', 'Bank Transfer', 'UPI', 'Card', 'Insurance'],
      default: 'Cash'
    },
    description: { type: String, trim: true, default: '' },
    referenceNumber: { type: String, trim: true, default: '' },
    entryDate: { type: Date, default: Date.now },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdByName: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

accountEntrySchema.index({ hospitalAdmin: 1, type: 1, entryDate: -1 });
accountEntrySchema.index({ hospitalAdmin: 1, entryCode: 1 }, { unique: true });

module.exports = mongoose.model('AccountEntry', accountEntrySchema);
