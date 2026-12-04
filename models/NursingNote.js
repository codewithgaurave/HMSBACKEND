const mongoose = require('mongoose');

const nursingNoteSchema = new mongoose.Schema(
  {
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    nurse: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    nurseName: { type: String, required: true, trim: true },
    shift: { type: String, enum: ['Morning', 'Evening', 'Night'], default: 'Morning' },
    wardBed: { type: String, trim: true, default: '' },
    vitals: {
      bp: { type: String, default: '' },
      temp: { type: String, default: '' },
      pulse: { type: String, default: '' },
      spo2: { type: String, default: '' },
      respiratoryRate: { type: String, default: '' },
      weight: { type: String, default: '' },
      recordedAt: { type: Date, default: null }
    },
    careNotes: { type: String, required: true, trim: true },
    careTask: { type: String, trim: true, default: '' },
    taskStatus: { type: String, enum: ['Pending', 'In Progress', 'Completed'], default: 'Pending' },
    medicationGiven: { type: String, trim: true, default: '' },
    handoverNotes: { type: String, trim: true, default: '' },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

nursingNoteSchema.index({ hospitalAdmin: 1, shift: 1 });
module.exports = mongoose.model('NursingNote', nursingNoteSchema);
