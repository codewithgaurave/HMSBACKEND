const mongoose = require('mongoose');

const ambulanceSchema = new mongoose.Schema(
  {
    vehicleNumber: {
      type: String,
      required: [true, 'Vehicle number is required'],
      trim: true,
      uppercase: true,
      maxlength: [30, 'Vehicle number cannot exceed 30 characters']
    },
    vehicleName: {
      type: String,
      trim: true,
      default: 'Emergency Ambulance',
      maxlength: [100, 'Vehicle name cannot exceed 100 characters']
    },
    ambulanceType: {
      type: String,
      enum: [
        'BLS (Basic Life Support)',
        'ALS (Advanced Life Support)',
        'ICU / Cardiac',
        'Neonatal',
        'Patient Transport'
      ],
      default: 'BLS (Basic Life Support)'
    },
    defaultDriver: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    status: {
      type: String,
      enum: ['Available', 'On Trip', 'Maintenance'],
      default: 'Available'
    },
    notes: {
      type: String,
      trim: true,
      default: '',
      maxlength: [300, 'Notes cannot exceed 300 characters']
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

ambulanceSchema.index({ hospitalAdmin: 1, vehicleNumber: 1 }, { unique: true });
ambulanceSchema.index({ hospitalAdmin: 1, status: 1 });

module.exports = mongoose.model('Ambulance', ambulanceSchema);
