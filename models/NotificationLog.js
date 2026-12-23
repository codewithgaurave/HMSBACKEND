const mongoose = require('mongoose');

const notificationRecipientSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    userName: { type: String, trim: true, default: '' },
    userRole: { type: String, trim: true, default: '' },
    read: { type: Boolean, default: false },
    readAt: { type: Date, default: null }
  },
  { _id: false }
);

const notificationLogSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 140 },
    message: { type: String, required: true, trim: true, maxlength: 1500 },
    priority: {
      type: String,
      enum: ['Normal', 'Important', 'Urgent'],
      default: 'Normal'
    },
    targetType: {
      type: String,
      enum: ['role', 'user', 'all', 'system'],
      default: 'user'
    },
    targetRole: { type: String, trim: true, default: '' },
    actionUrl: { type: String, trim: true, default: '' },
    senderName: { type: String, trim: true, default: 'Hospital Admin' },
    senderRole: { type: String, trim: true, default: 'admin' },
    recipients: { type: [notificationRecipientSchema], default: [] },
    fcmStats: {
      targetedTokens: { type: Number, default: 0 },
      deliveredCount: { type: Number, default: 0 },
      failedCount: { type: Number, default: 0 },
      mode: { type: String, default: 'in_app_only' }
    },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

notificationLogSchema.index({ hospitalAdmin: 1, createdAt: -1 });
notificationLogSchema.index({ 'recipients.user': 1, createdAt: -1 });

module.exports = mongoose.model('NotificationLog', notificationLogSchema);
