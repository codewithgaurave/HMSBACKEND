const mongoose = require('mongoose');

const ambulanceTripSchema = new mongoose.Schema(
  {
    tripCode: { type: String, required: true, trim: true },
    vehicleNumber: { type: String, required: true, trim: true },
    driver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    driverName: { type: String, required: true, trim: true },
    driverPhone: { type: String, trim: true, default: '' },
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    patientName: { type: String, trim: true, default: '' },
    pickupLocation: { type: String, required: true, trim: true },
    dropLocation: { type: String, trim: true, default: 'Hospital ER' },
    distanceKm: { type: Number, default: 0, min: 0 },
    fare: { type: Number, default: 0, min: 0 },
    status: {
      type: String,
      enum: ['Available', 'Dispatched', 'Completed'],
      default: 'Dispatched'
    },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

ambulanceTripSchema.index({ hospitalAdmin: 1, status: 1 });
ambulanceTripSchema.index({ hospitalAdmin: 1, tripCode: 1 }, { unique: true });
module.exports = mongoose.model('AmbulanceTrip', ambulanceTripSchema);
