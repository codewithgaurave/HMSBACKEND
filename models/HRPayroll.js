const mongoose = require('mongoose');

const hrPayrollSchema = new mongoose.Schema(
  {
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'HREmployee', required: true },
    employeeName: { type: String, required: true, trim: true },
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    basicSalary: { type: Number, required: true, min: 0 },
    bonus: { type: Number, default: 0, min: 0 },
    deductions: { type: Number, default: 0, min: 0 },
    netPay: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ['Pending', 'Paid'], default: 'Pending' },
    paidAt: { type: Date, default: null },
    paidBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

hrPayrollSchema.index({ hospitalAdmin: 1, month: -1 });
hrPayrollSchema.index({ employee: 1, month: 1 }, { unique: true });

module.exports = mongoose.model('HRPayroll', hrPayrollSchema);
