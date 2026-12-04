const mongoose = require('mongoose');

const hrLeaveSchema = new mongoose.Schema(
  {
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'HREmployee', required: true },
    employeeName: { type: String, required: true, trim: true },
    leaveType: { type: String, enum: ['Casual', 'Sick', 'Annual', 'Unpaid', 'Other'], required: true },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    status: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending' },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

hrLeaveSchema.index({ hospitalAdmin: 1, startDate: -1 });
hrLeaveSchema.index({ employee: 1, startDate: 1, endDate: 1 });

module.exports = mongoose.model('HRLeave', hrLeaveSchema);
