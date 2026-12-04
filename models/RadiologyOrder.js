const mongoose = require('mongoose');

const radiologyOrderSchema = new mongoose.Schema(
  {
    orderNumber: {
      type: String,
      required: true,
      trim: true
    },
    patient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    doctor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    modality: {
      type: String,
      enum: ['X-Ray', 'MRI', 'CT Scan', 'Ultrasound'],
      required: true
    },
    bodyPart: {
      type: String,
      required: [true, 'Body part / scan region is required'],
      trim: true
    },
    priority: {
      type: String,
      enum: ['Normal', 'Urgent', 'Stat'],
      default: 'Normal'
    },
    status: {
      type: String,
      enum: ['Requested', 'Scheduled', 'In Progress', 'Completed', 'Published', 'Cancelled'],
      default: 'Requested'
    },
    findings: {
      type: String,
      trim: true,
      default: ''
    },
    impression: {
      type: String,
      trim: true,
      default: ''
    },
    scheduledDate: {
      type: Date,
      default: null
    },
    completedAt: {
      type: Date,
      default: null
    },
    hospitalAdmin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    }
  },
  { timestamps: true }
);

radiologyOrderSchema.index({ hospitalAdmin: 1, status: 1, modality: 1 });

module.exports = mongoose.model('RadiologyOrder', radiologyOrderSchema);
