const mongoose = require('mongoose');

const notificationLogSchema = new mongoose.Schema(
  {
    channel: {
      type: String,
      enum: ['SMS', 'WhatsApp', 'Email'],
      required: true
    },
    recipientName: { type: String, required: true, trim: true },
    recipientContact: { type: String, required: true, trim: true },
    subject: { type: String, trim: true, default: '' },
    message: { type: String, required: true, trim: true },
    scheduledAt: { type: Date, default: null },
    providerReference: { type: String, trim: true, default: '' },
    failureReason: { type: String, trim: true, default: '' },
    status: {
      type: String,
      enum: ['Sent', 'Scheduled', 'Failed'],
      default: 'Sent'
    },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

notificationLogSchema.index({ hospitalAdmin: 1, channel: 1, status: 1 });
module.exports = mongoose.model('NotificationLog', notificationLogSchema);
