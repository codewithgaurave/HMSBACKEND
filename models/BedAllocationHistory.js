const mongoose = require('mongoose');

const bedAllocationHistorySchema = new mongoose.Schema(
  {
    bed: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Bed',
      required: true
    },
    bedNumber: {
      type: String,
      required: true
    },
    department: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      required: true
    },
    departmentName: {
      type: String,
      default: ''
    },
    patient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    patientName: {
      type: String,
      required: true,
      trim: true
    },
    patientPhone: {
      type: String,
      trim: true,
      default: ''
    },
    attendingDoctor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    doctorName: {
      type: String,
      default: ''
    },
    admissionReason: {
      type: String,
      trim: true,
      default: ''
    },
    checkInTime: {
      type: Date,
      required: true,
      default: Date.now
    },
    expectedCheckOutTime: {
      type: Date,
      default: null
    },
    actualCheckOutTime: {
      type: Date,
      default: null
    },
    status: {
      type: String,
      enum: ['active', 'transferred', 'discharged'],
      default: 'active'
    },
    dailyCharge: {
      type: Number,
      default: 0
    },
    totalBilledDays: {
      type: Number,
      default: 0
    },
    totalCharge: {
      type: Number,
      default: 0
    },
    // Transfer tracking
    transferredToBed: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Bed',
      default: null
    },
    transferredToBedNumber: {
      type: String,
      default: ''
    },
    transferredToRoom: {
      type: String,
      default: ''
    },
    transferReason: {
      type: String,
      default: ''
    },
    transferTime: {
      type: Date,
      default: null
    },
    transferredFromBedNumber: {
      type: String,
      default: ''
    },
    allocatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    dischargeNotes: {
      type: String,
      default: ''
    },
    hospitalAdmin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    }
  },
  {
    timestamps: true
  }
);

bedAllocationHistorySchema.index({ bed: 1, status: 1 });
bedAllocationHistorySchema.index({ patient: 1, status: 1 });
bedAllocationHistorySchema.index({ checkInTime: -1 });

module.exports = mongoose.model('BedAllocationHistory', bedAllocationHistorySchema);
