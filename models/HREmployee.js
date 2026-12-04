const mongoose = require('mongoose');

const hrEmployeeSchema = new mongoose.Schema(
  {
    empCode: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    designation: { type: String, required: true, trim: true },
    department: { type: String, trim: true, default: 'General' },
    phone: { type: String, trim: true, default: '' },
    salary: { type: Number, required: true, min: 0 },
    attendanceStatus: {
      type: String,
      enum: ['Present', 'Absent', 'On Leave'],
      default: 'Present'
    },
    payrollStatus: {
      type: String,
      enum: ['Pending', 'Paid'],
      default: 'Pending'
    },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

hrEmployeeSchema.index({ hospitalAdmin: 1, empCode: 1 }, { unique: true });
hrEmployeeSchema.index({ hospitalAdmin: 1, attendanceStatus: 1, payrollStatus: 1 });
module.exports = mongoose.model('HREmployee', hrEmployeeSchema);
