const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Please provide a full name'],
      trim: true,
      maxlength: [100, 'Name cannot exceed 100 characters']
    },
    email: {
      type: String,
      required: [true, 'Please provide an email address'],
      unique: true,
      trim: true,
      lowercase: true,
      match: [
        /^\w+([.-]?\w+)*@\w+([.-]?\w+)*(\.\w{2,3})+$/,
        'Please provide a valid email address'
      ]
    },
    password: {
      type: String,
      required: [true, 'Please provide a password'],
      minlength: [6, 'Password must be at least 6 characters'],
      select: false
    },
    role: {
      type: String,
      enum: ['superadmin', 'admin', 'doctor', 'patient', 'lab', 'radiologist', 'nurse', 'driver', 'staff'],
      default: 'patient'
    },
    phone: {
      type: String,
      trim: true,
      default: ''
    },
    avatar: {
      type: String,
      default: ''
    },
    status: {
      type: String,
      enum: ['active', 'inactive', 'blocked'],
      default: 'active'
    },
    blockReason: {
      type: String,
      trim: true,
      default: ''
    },
    blockedAt: {
      type: Date
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    // Multi-tenant isolation: Links doctor, staff, patient to specific Hospital Admin
    hospitalAdmin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    // SuperAdmin Controlled Quotas / Limits for Admins
    quotas: {
      maxDoctors: {
        type: Number,
        default: 50 // 0 means unlimited or specific maximum allowed
      },
      maxStaffs: {
        type: Number,
        default: 50 // Total lab + staff members
      },
      maxBeds: {
        type: Number,
        default: 100 // Total beds allowed to be registered
      },
      maxDepartments: {
        type: Number,
        default: 20 // Total departments allowed to create
      },
      maxLabs: {
        type: Number,
        default: 50 // Total diagnostic test catalog items
      },
      maxDrivers: {
        type: Number,
        default: 5 // Total drivers allowed to be registered
      },
      maxAmbulances: {
        type: Number,
        default: 5 // Total ambulance vehicles allowed to be registered
      }
    },
    // SuperAdmin Controlled Module Feature Access Toggles for Admins
    permissions: {
      canManageDoctors: { type: Boolean, default: true },
      canManageStaffs: { type: Boolean, default: true },
      canManageBeds: { type: Boolean, default: true },
      canManageDepartments: { type: Boolean, default: true },
      canManageLabs: { type: Boolean, default: true },
      canManagePatients: { type: Boolean, default: true },
      canManageAppointments: { type: Boolean, default: true },
      canManageSettings: { type: Boolean, default: true },
      canManageDrivers: { type: Boolean, default: true },
      canManageAmbulances: { type: Boolean, default: true }
    },
    // Specialized laboratory capabilities (for role === 'lab')
    assignedLabCategories: [
      {
        type: String,
        trim: true
      }
    ],
    assignedLabTests: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'LabTest'
      }
    ],
    fcmTokens: {
      type: [
        {
          token: { type: String, required: true, trim: true },
          device: { type: String, trim: true, default: 'web' },
          updatedAt: { type: Date, default: Date.now }
        }
      ],
      default: []
    },
    lastLogin: {
      type: Date
    }
  },
  {
    timestamps: true
  }
);

// Hash password prior to saving
userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) {
    return next();
  }
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

// Compare entered password with hashed password
userSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

// Generate signed JWT
userSchema.methods.generateSignedToken = function () {
  return jwt.sign(
    { id: this._id, role: this.role },
    process.env.JWT_SECRET || 'hospital_management_jwt_secret',
    { expiresIn: process.env.JWT_EXPIRE || '24h' }
  );
};

module.exports = mongoose.model('User', userSchema);
