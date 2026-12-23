const mongoose = require('mongoose');

const radiologyTestSchema = new mongoose.Schema(
  {
    scanName: {
      type: String,
      required: [true, 'Scan / study name is required'],
      trim: true,
      maxlength: [150, 'Scan name cannot exceed 150 characters']
    },
    scanCode: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      maxlength: [30, 'Scan code cannot exceed 30 characters']
    },
    modality: {
      type: String,
      enum: ['X-Ray', 'MRI', 'CT Scan', 'Ultrasound'],
      required: [true, 'Modality is required']
    },
    bodyPart: {
      type: String,
      trim: true,
      default: '',
      maxlength: [150, 'Body part cannot exceed 150 characters']
    },
    price: {
      type: Number,
      required: [true, 'Scan price is required'],
      min: [0, 'Price cannot be negative']
    },
    turnaroundHours: {
      type: Number,
      default: 6,
      min: [1, 'Turnaround hours must be at least 1']
    },
    notes: {
      type: String,
      trim: true,
      default: '',
      maxlength: [300, 'Notes cannot exceed 300 characters']
    },
    isActive: {
      type: Boolean,
      default: true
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

radiologyTestSchema.index({ hospitalAdmin: 1, scanCode: 1 }, { unique: true });
radiologyTestSchema.index({ hospitalAdmin: 1, isActive: 1, modality: 1 });

module.exports = mongoose.model('RadiologyTest', radiologyTestSchema);
