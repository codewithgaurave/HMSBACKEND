const mongoose = require('mongoose');

const invoiceTransactionSchema = new mongoose.Schema({
  type: { type: String, enum: ['Payment', 'Refund'], required: true },
  amount: { type: Number, required: true, min: 0.01, set: (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100 },
  paymentMethod: {
    type: String,
    enum: ['Cash', 'Card', 'UPI', 'Insurance', 'Bank Transfer'],
    required: true
  },
  reference: { type: String, trim: true, default: '' },
  note: { type: String, trim: true, default: '' },
  performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  performedByName: { type: String, trim: true, default: '' },
  performedByRole: { type: String, trim: true, default: '' }
}, { timestamps: true });

const invoiceSchema = new mongoose.Schema(
  {
    invoiceNumber: { type: String, required: true, trim: true },
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    category: {
      type: String,
      enum: ['OPD', 'IPD', 'Lab', 'Radiology', 'Blood Bank', 'OT', 'Ambulance', 'Consolidated', 'Other'],
      default: 'OPD'
    },
    description: { type: String, required: true, trim: true },
    billedItems: {
      type: [
        {
          kind: { type: String, enum: ['OPD', 'IPD', 'Lab', 'Radiology', 'Blood Bank', 'OT', 'Ambulance', 'Other'], default: 'Other' },
          sourceId: { type: mongoose.Schema.Types.ObjectId, default: null },
          label: { type: String, trim: true, default: '' },
          amount: { type: Number, default: 0 }
        }
      ],
      default: []
    },
    amount: { type: Number, required: true, min: 0, set: (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100 },
    paidAmount: { type: Number, default: 0, min: 0, set: (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100 },
    refundedAmount: { type: Number, default: 0, min: 0, set: (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100 },
    transactions: { type: [invoiceTransactionSchema], default: [] },
    paymentMethod: {
      type: String,
      enum: ['Cash', 'Card', 'UPI', 'Insurance', 'Bank Transfer'],
      default: 'Cash'
    },
    status: {
      type: String,
      enum: ['Pending', 'Partial', 'Paid', 'Refunded'],
      default: 'Pending'
    },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdByName: { type: String, trim: true, default: '' },
    createdByRole: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

invoiceSchema.index({ hospitalAdmin: 1, status: 1, category: 1 });
invoiceSchema.index({ hospitalAdmin: 1, invoiceNumber: 1 }, { unique: true });

module.exports = mongoose.model('Invoice', invoiceSchema);
