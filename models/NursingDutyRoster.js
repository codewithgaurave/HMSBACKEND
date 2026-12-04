const mongoose = require('mongoose');

const nursingDutyRosterSchema = new mongoose.Schema(
  {
    nurse: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    nurseName: { type: String, required: true, trim: true },
    department: { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
    ward: { type: String, trim: true, default: '' },
    shift: { type: String, enum: ['Morning', 'Evening', 'Night'], required: true },
    dutyDate: { type: Date, required: true },
    status: { type: String, enum: ['Scheduled', 'Present', 'Absent', 'Leave', 'Completed'], default: 'Scheduled' },
    handoverNotes: { type: String, trim: true, default: '' },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

nursingDutyRosterSchema.index({ hospitalAdmin: 1, dutyDate: 1, shift: 1 });
nursingDutyRosterSchema.index({ nurse: 1, dutyDate: 1, shift: 1 }, { unique: true });

module.exports = mongoose.model('NursingDutyRoster', nursingDutyRosterSchema);
