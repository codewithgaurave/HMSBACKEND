const mongoose = require('mongoose');

const insuranceClaimSchema = new mongoose.Schema(
  {
    claimNumber: { type: String, required: true, trim: true },
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    providerName: { type: String, required: true, trim: true },
    tpaName: { type: String, trim: true, default: '' },
    policyNumber: { type: String, required: true, trim: true },
    claimType: {
      type: String,
      enum: ['Cashless', 'Reimbursement'],
      default: 'Cashless'
    },
    claimAmount: {
      type: Number,
      required: true,
      min: 0.01,
      set: (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100
    },
    approvedAmount: {
      type: Number,
      default: 0,
      min: 0,
      set: (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100
    },
    status: {
      type: String,
      enum: ['Submitted', 'Under Review', 'Approved', 'Rejected', 'Settled'],
      default: 'Submitted'
    },
    invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', default: null },
    invoiceNumber: { type: String, trim: true, default: '' },
    settledWithBilling: { type: Boolean, default: false },
    settledAt: { type: Date, default: null },
    remarks: { type: String, trim: true, default: '' },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

insuranceClaimSchema.index({ hospitalAdmin: 1, status: 1 });
insuranceClaimSchema.index({ hospitalAdmin: 1, claimNumber: 1 }, { unique: true });

module.exports = mongoose.model('InsuranceClaim', insuranceClaimSchema);
