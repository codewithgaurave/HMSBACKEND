const mongoose = require('mongoose');

const hrAttendanceSchema = new mongoose.Schema(
  {
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'HREmployee', required: true },
    employeeName: { type: String, required: true, trim: true },
    date: { type: Date, required: true },
    status: { type: String, enum: ['Present', 'Absent', 'On Leave'], required: true },
    checkIn: { type: Date, default: null },
    checkOut: { type: Date, default: null },
    notes: { type: String, trim: true, default: '', maxlength: 500 },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

hrAttendanceSchema.index({ hospitalAdmin: 1, date: -1 });
hrAttendanceSchema.index({ employee: 1, date: 1 }, { unique: true });

module.exports = mongoose.model('HRAttendance', hrAttendanceSchema);
