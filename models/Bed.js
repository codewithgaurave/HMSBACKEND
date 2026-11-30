const mongoose = require('mongoose');

const bedSchema = new mongoose.Schema(
  {
    bedNumber: {
      type: String,
      required: [true, 'Please provide a bed number/identifier'],
      trim: true,
      uppercase: true,
      maxlength: [30, 'Bed number cannot exceed 30 characters']
    },
    department: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      required: [true, 'Please assign the bed to a department']
    },
    wardType: {
      type: String,
      enum: ['General Ward', 'ICU', 'HDU', 'CCU', 'NICU', 'Emergency', 'Semi-Private', 'Private Deluxe', 'Post-Op Recovery', 'Maternity'],
      default: 'General Ward'
    },
    roomNumber: {
      type: String,
      trim: true,
      default: ''
    },
    floor: {
      type: String,
      trim: true,
      default: 'Ground Floor'
    },
    dailyCharge: {
      type: Number,
      required: [true, 'Please specify daily rate/charges for this bed'],
      min: [0, 'Daily charge cannot be negative'],
      default: 1000
    },
    status: {
      type: String,
      enum: ['available', 'occupied', 'maintenance', 'reserved'],
      default: 'available'
    },
    currentPatient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    patientName: {
      type: String,
      trim: true,
      default: ''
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
      trim: true,
      default: ''
    },
    admissionReason: {
      type: String,
      trim: true,
      default: ''
    },
    admissionDate: {
      type: Date,
      default: null
    },
    checkInTime: {
      type: Date,
      default: null
    },
    expectedCheckOutTime: {
      type: Date,
      default: null
    },
    currentAllocationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'BedAllocationHistory',
      default: null
    },
    transferredFromBedNumber: {
      type: String,
      default: ''
    },
    notes: {
      type: String,
      trim: true,
      default: ''
    },
    // Multi-tenant: Belongs to specific Hospital Admin
    hospitalAdmin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    }
  },
  {
    timestamps: true
  }
);

// Compound unique index: Each bedNumber must be unique within a department
bedSchema.index({ department: 1, bedNumber: 1 }, { unique: true });
bedSchema.index({ department: 1, status: 1 });

module.exports = mongoose.model('Bed', bedSchema);
