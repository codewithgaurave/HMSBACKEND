const mongoose = require('mongoose');

const branchSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 150 },
    code: { type: String, required: true, trim: true, uppercase: true, maxlength: 30 },
    address: { type: String, required: true, trim: true, maxlength: 500 },
    phone: { type: String, trim: true, default: '', maxlength: 20 },
    email: { type: String, trim: true, lowercase: true, default: '', maxlength: 150 },
    timezone: { type: String, trim: true, default: 'Asia/Kolkata', maxlength: 100 },
    isActive: { type: Boolean, default: true },
    isMain: { type: Boolean, default: false },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

branchSchema.index({ hospitalAdmin: 1, code: 1 }, { unique: true });

module.exports = mongoose.model('Branch', branchSchema);
