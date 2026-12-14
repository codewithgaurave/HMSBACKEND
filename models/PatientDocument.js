const mongoose = require('mongoose');

const patientDocumentSchema = new mongoose.Schema(
  {
    hospitalAdmin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    patient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Patient is required']
    },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    documentTitle: {
      type: String,
      required: [true, 'Document title is required'],
      trim: true
    },
    documentType: {
      type: String,
      enum: [
        'Lab Report',
        'Radiology / Scan',
        'Prescription',
        'Refer Letter',
        'Consent Form',
        'ID Proof',
        'Discharge Summary',
        'Other'
      ],
      default: 'Other'
    },
    notes: {
      type: String,
      trim: true,
      default: ''
    },
    fileUrl: {
      type: String,
      required: [true, 'Uploaded file path is required']
    },
    fileName: {
      type: String,
      required: [true, 'Original file name is required']
    },
    fileSize: {
      type: Number,
      default: 0
    },
    mimeType: {
      type: String,
      default: ''
    },
    recordDate: {
      type: Date,
      default: Date.now
    }
  },
  {
    timestamps: true
  }
);

patientDocumentSchema.index({ hospitalAdmin: 1, patient: 1, createdAt: -1 });

module.exports = mongoose.model('PatientDocument', patientDocumentSchema);
