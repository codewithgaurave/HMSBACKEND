const mongoose = require('mongoose');
const crypto = require('crypto');

const generateUHID = () => {
  const year = new Date().getFullYear();
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `UHID-${year}-${suffix}`;
};

const patientProfileSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true
    },
    uhid: {
      type: String,
      unique: true,
      sparse: true,
      uppercase: true,
      trim: true
    },
    dateOfBirth: {
      type: Date
    },
    gender: {
      type: String,
      enum: ['Male', 'Female', 'Other', 'Not Specified'],
      default: 'Not Specified'
    },
    bloodGroup: {
      type: String,
      enum: ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown'],
      default: 'Unknown'
    },
    address: {
      type: String,
      trim: true,
      default: ''
    },
    emergencyContact: {
      name: { type: String, default: '' },
      relationship: { type: String, default: '' },
      phone: { type: String, default: '' }
    },
    knownAllergies: {
      type: [String],
      default: []
    },
    chronicConditions: {
      type: [String],
      default: []
    },
    insuranceProvider: {
      type: String,
      default: ''
    },
    insurancePolicyNumber: {
      type: String,
      default: ''
    }
  },
  {
    timestamps: true
  }
);

patientProfileSchema.pre('validate', async function (next) {
  if (this.uhid) return next();

  let uhid;
  do {
    uhid = generateUHID();
  } while (await mongoose.model('PatientProfile').exists({ uhid }));

  this.uhid = uhid;
  next();
});

module.exports = mongoose.model('PatientProfile', patientProfileSchema);
