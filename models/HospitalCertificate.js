const mongoose = require('mongoose');

const hospitalCertificateSchema = new mongoose.Schema(
  {
    certificateNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true
    },
    certificateType: {
      type: String,
      enum: ['Refer Letter', 'Birth Certificate', 'Death Certificate', 'Discharge Letter'],
      required: [true, 'Certificate type is required']
    },
    hospitalAdmin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    patient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    patientName: {
      type: String,
      required: [true, 'Patient / person name is required'],
      trim: true
    },
    patientAge: {
      type: String,
      trim: true,
      default: ''
    },
    patientGender: {
      type: String,
      trim: true,
      default: ''
    },
    patientPhone: {
      type: String,
      trim: true,
      default: ''
    },
    patientAddress: {
      type: String,
      trim: true,
      default: ''
    },
    doctor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    doctorName: {
      type: String,
      trim: true,
      default: ''
    },
    issuedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    issuedDate: {
      type: Date,
      default: Date.now
    },
    status: {
      type: String,
      enum: ['Issued', 'Draft', 'Cancelled'],
      default: 'Issued'
    },
    remarks: {
      type: String,
      trim: true,
      default: ''
    },
    referDetails: {
      referredToHospital: { type: String, trim: true, default: '' },
      referredToDepartment: { type: String, trim: true, default: '' },
      referredDoctor: { type: String, trim: true, default: '' },
      reasonForReferral: { type: String, trim: true, default: '' },
      clinicalSummary: { type: String, trim: true, default: '' },
      vitalsAtReferral: { type: String, trim: true, default: '' },
      urgency: {
        type: String,
        enum: ['Routine', 'Urgent', 'Emergency', ''],
        default: 'Routine'
      }
    },
    birthDetails: {
      childName: { type: String, trim: true, default: '' },
      childGender: {
        type: String,
        enum: ['Male', 'Female', 'Other', ''],
        default: ''
      },
      dateOfBirth: { type: Date },
      timeOfBirth: { type: String, trim: true, default: '' },
      birthWeight: { type: String, trim: true, default: '' },
      deliveryType: { type: String, trim: true, default: '' },
      motherName: { type: String, trim: true, default: '' },
      fatherName: { type: String, trim: true, default: '' },
      placeOfBirth: { type: String, trim: true, default: '' }
    },
    deathDetails: {
      dateOfDeath: { type: Date },
      timeOfDeath: { type: String, trim: true, default: '' },
      causeOfDeath: { type: String, trim: true, default: '' },
      mannerOfDeath: { type: String, trim: true, default: '' },
      wardOrLocation: { type: String, trim: true, default: '' },
      certifiedBy: { type: String, trim: true, default: '' },
      bodyHandedOverTo: { type: String, trim: true, default: '' }
    },
    dischargeDetails: {
      admissionDate: { type: Date },
      dischargeDate: { type: Date },
      wardAndBed: { type: String, trim: true, default: '' },
      admissionDiagnosis: { type: String, trim: true, default: '' },
      finalDiagnosis: { type: String, trim: true, default: '' },
      treatmentGiven: { type: String, trim: true, default: '' },
      investigationsSummary: { type: String, trim: true, default: '' },
      medicationsSummary: { type: String, trim: true, default: '' },
      followUpInstructions: { type: String, trim: true, default: '' },
      conditionAtDischarge: { type: String, trim: true, default: 'Stable' }
    }
  },
  {
    timestamps: true
  }
);

hospitalCertificateSchema.index({ hospitalAdmin: 1, certificateType: 1, createdAt: -1 });
hospitalCertificateSchema.index({ hospitalAdmin: 1, patient: 1 });

module.exports = mongoose.model('HospitalCertificate', hospitalCertificateSchema);
