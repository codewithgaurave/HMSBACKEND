const mongoose = require('mongoose');

const bloodUnitSchema = new mongoose.Schema(
  {
    bagNumber: { type: String, required: true, trim: true },
    donorName: { type: String, required: true, trim: true },
    donorPhone: { type: String, trim: true, default: '' },
    bloodGroup: {
      type: String,
      enum: ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'],
      required: true
    },
    componentType: {
      type: String,
      enum: [
        'Whole Blood',
        'Packed RBC (PRBC)',
        'Fresh Frozen Plasma (FFP)',
        'Platelets (RDP)',
        'Single Donor Platelets (SDP)'
      ],
      default: 'Whole Blood'
    },
    volumeMl: { type: Number, default: 350, min: 50, max: 1000 },
    screeningStatus: {
      type: String,
      enum: ['Pending', 'Screened Safe', 'Reactive / Discarded'],
      default: 'Screened Safe'
    },
    price: { type: Number, default: 1500, min: 0 },
    units: { type: Number, default: 1, min: 1 },
    collectionDate: { type: Date, default: Date.now },
    expiryDate: { type: Date, required: true },
    status: {
      type: String,
      enum: ['Available', 'Reserved', 'Issued', 'Expired', 'Discarded'],
      default: 'Available'
    },
    issuedToPatient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    issuedToPatientName: { type: String, trim: true, default: '' },
    requestedByDoctor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    requestedByDoctorName: { type: String, trim: true, default: '' },
    crossMatchStatus: {
      type: String,
      enum: ['Not Done', 'Compatible', 'Incompatible'],
      default: 'Not Done'
    },
    issuedAt: { type: Date, default: null },
    issueNotes: { type: String, trim: true, default: '', maxlength: 500 },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

bloodUnitSchema.index({ hospitalAdmin: 1, bloodGroup: 1, status: 1 });
bloodUnitSchema.index({ hospitalAdmin: 1, bagNumber: 1 }, { unique: true });
module.exports = mongoose.model('BloodUnit', bloodUnitSchema);
