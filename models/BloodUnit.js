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
    units: { type: Number, default: 1, min: 1 },
    collectionDate: { type: Date, default: Date.now },
    expiryDate: { type: Date, required: true },
    status: {
      type: String,
      enum: ['Available', 'Reserved', 'Issued', 'Expired'],
      default: 'Available'
    },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

bloodUnitSchema.index({ hospitalAdmin: 1, bloodGroup: 1, status: 1 });
bloodUnitSchema.index({ hospitalAdmin: 1, bagNumber: 1 }, { unique: true });
module.exports = mongoose.model('BloodUnit', bloodUnitSchema);
