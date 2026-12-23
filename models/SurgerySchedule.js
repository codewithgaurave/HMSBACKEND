const mongoose = require('mongoose');

const surgeryScheduleSchema = new mongoose.Schema(
  {
    surgeryCode: {
      type: String,
      required: true,
      trim: true
    },
    surgeryName: {
      type: String,
      required: [true, 'Surgery / procedure name is required'],
      trim: true
    },
    otRoom: {
      type: String,
      required: [true, 'OT room is required'],
      trim: true
    },
    patient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    leadSurgeon: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    anesthesiaType: {
      type: String,
      enum: ['General', 'Local', 'Spinal', 'Epidural', 'Sedation'],
      default: 'General'
    },
    scheduledDate: {
      type: Date,
      required: true
    },
    startTime: {
      type: String,
      default: '09:00'
    },
    estimatedDurationMins: {
      type: Number,
      default: 90
    },
    fee: {
      type: Number,
      default: 0,
      min: 0
    },
    status: {
      type: String,
      enum: ['Scheduled', 'In Progress', 'Completed', 'Cancelled'],
      default: 'Scheduled'
    },
    postOpNotes: {
      type: String,
      trim: true,
      default: ''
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

surgeryScheduleSchema.index({ hospitalAdmin: 1, scheduledDate: 1, status: 1 });

module.exports = mongoose.model('SurgerySchedule', surgeryScheduleSchema);
