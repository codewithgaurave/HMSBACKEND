const mongoose = require('mongoose');

const emergencyCaseSchema = new mongoose.Schema(
  {
    caseNumber: {
      type: String,
      required: true,
      trim: true
    },
    patientName: {
      type: String,
      required: [true, 'Patient name is required'],
      trim: true
    },
    patientPhone: {
      type: String,
      trim: true,
      default: ''
    },
    patient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    age: {
      type: Number,
      default: null
    },
    gender: {
      type: String,
      enum: ['Male', 'Female', 'Other', 'Not Specified'],
      default: 'Not Specified'
    },
    triageLevel: {
      type: String,
      enum: ['Critical', 'Urgent', 'Moderate', 'Minor'],
      default: 'Urgent'
    },
    chiefComplaint: {
      type: String,
      required: [true, 'Chief complaint is required'],
      trim: true
    },
    vitals: {
      bp: { type: String, default: '' },
      pulse: { type: String, default: '' },
      spo2: { type: String, default: '' },
      temp: { type: String, default: '' }
    },
    assignedDoctor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    status: {
      type: String,
      enum: ['Waiting', 'In Treatment', 'Admitted', 'Discharged'],
      default: 'Waiting'
    },
    notes: {
      type: String,
      trim: true,
      default: ''
    },
    arrivalTime: {
      type: Date,
      default: Date.now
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

emergencyCaseSchema.index({ hospitalAdmin: 1, status: 1, triageLevel: 1 });

module.exports = mongoose.model('EmergencyCase', emergencyCaseSchema);
