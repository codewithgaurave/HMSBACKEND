const mongoose = require('mongoose');

const quotaRequestSchema = new mongoose.Schema(
  {
    admin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    resourceType: {
      type: String,
      enum: ['doctors', 'staffs', 'beds', 'departments', 'labs', 'drivers', 'ambulances'],
      required: true
    },
    currentLimit: {
      type: Number,
      required: true,
      default: 0
    },
    requestedAdditional: {
      type: Number,
      required: true,
      min: [1, 'Must request at least 1 additional unit']
    },
    newTotalLimit: {
      type: Number,
      required: true
    },
    reason: {
      type: String,
      required: [true, 'Please provide reason for quota extension inquiry'],
      trim: true
    },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending'
    },
    reviewNotes: {
      type: String,
      default: ''
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User'
    },
    reviewedAt: {
      type: Date
    }
  },
  { timestamps: true }
);

module.exports = mongoose.model('QuotaRequest', quotaRequestSchema);
