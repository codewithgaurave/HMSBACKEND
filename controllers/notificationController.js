const NotificationLog = require('../models/NotificationLog');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);

exports.getNotifications = async (req, res, next) => {
  try {
    const { channel } = req.query;
    const query = {};
    if (req.user.role === 'admin') query.hospitalAdmin = req.user.id;
    if (channel && channel !== 'All') query.channel = channel;

    const notifications = await NotificationLog.find(query).sort({ createdAt: -1 });
    res.status(200).json({ success: true, count: notifications.length, notifications });
  } catch (error) {
    next(error);
  }
};

exports.sendNotification = async (req, res, next) => {
  try {
    const { channel, recipientName, recipientContact, subject, message, scheduledAt } = req.body;
    if (!channel || !recipientName || !recipientContact || !message) {
      return res.status(400).json({ success: false, message: 'Channel, recipient name, contact, and message are required.' });
    }
    if (!['SMS', 'WhatsApp', 'Email'].includes(channel)) {
      return res.status(400).json({ success: false, message: 'Invalid notification channel.' });
    }
    if (recipientName.trim().length < 2 || recipientName.trim().length > 100) {
      return res.status(400).json({ success: false, message: 'Recipient name must be between 2 and 100 characters.' });
    }
    if (message.trim().length < 3 || message.trim().length > 2000) {
      return res.status(400).json({ success: false, message: 'Message must be between 3 and 2000 characters.' });
    }
    if (channel === 'Email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientContact.trim())) {
      return res.status(400).json({ success: false, message: 'A valid recipient email is required.' });
    }
    if (['SMS', 'WhatsApp'].includes(channel) && !/^[6-9]\d{9}$/.test(recipientContact.trim())) {
      return res.status(400).json({ success: false, message: 'A valid 10-digit Indian mobile number is required.' });
    }
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }
    let scheduledDate = null;
    if (scheduledAt) {
      scheduledDate = new Date(scheduledAt);
      if (Number.isNaN(scheduledDate.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid schedule date.' });
      }
      if (scheduledDate <= new Date()) {
        return res.status(400).json({ success: false, message: 'Scheduled notification time must be in the future.' });
      }
    }

    let deliveryStatus = scheduledDate ? 'Scheduled' : 'Sent';
    let providerReference = '';
    let failureReason = '';

    if (!scheduledDate && process.env.NOTIFICATION_WEBHOOK_URL) {
      try {
        const response = await fetch(process.env.NOTIFICATION_WEBHOOK_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(process.env.NOTIFICATION_WEBHOOK_TOKEN
              ? { Authorization: `Bearer ${process.env.NOTIFICATION_WEBHOOK_TOKEN}` }
              : {})
          },
          body: JSON.stringify({
            channel,
            recipientName: recipientName.trim(),
            recipientContact: recipientContact.trim(),
            subject: subject || '',
            message: message.trim(),
            hospitalAdmin: tenantId
          })
        });
        if (!response.ok) {
          deliveryStatus = 'Failed';
          failureReason = `Provider returned HTTP ${response.status}`;
        } else {
          const providerResult = await response.json().catch(() => ({}));
          providerReference = String(providerResult.reference || providerResult.id || '').slice(0, 200);
        }
      } catch (error) {
        deliveryStatus = 'Failed';
        failureReason = error.message?.slice(0, 300) || 'Provider delivery failed';
      }
    }

    const log = await NotificationLog.create({
      channel,
      recipientName: recipientName.trim(),
      recipientContact: recipientContact.trim(),
      subject: subject || '',
      message: message.trim(),
      status: deliveryStatus,
      scheduledAt: scheduledDate,
      providerReference,
      failureReason,
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    res.status(201).json({ success: true, message: `${channel} notification sent.`, notification: log });
  } catch (error) {
    next(error);
  }
};

exports.deleteNotification = async (req, res, next) => {
  try {
    const log = await NotificationLog.findById(req.params.id);
    if (!log) return res.status(404).json({ success: false, message: 'Notification not found.' });
    if (req.user.role === 'admin' && log.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    await log.deleteOne();
    res.status(200).json({ success: true, message: 'Notification deleted.' });
  } catch (error) {
    next(error);
  }
};

exports.processScheduledNotifications = async () => {
  const dueNotifications = await NotificationLog.find({
    status: 'Scheduled',
    scheduledAt: { $lte: new Date() }
  }).limit(100);

  for (const notification of dueNotifications) {
    if (!process.env.NOTIFICATION_WEBHOOK_URL) {
      notification.status = 'Failed';
      notification.failureReason = 'NOTIFICATION_WEBHOOK_URL is not configured';
      await notification.save();
      continue;
    }
    try {
      const response = await fetch(process.env.NOTIFICATION_WEBHOOK_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.NOTIFICATION_WEBHOOK_TOKEN
            ? { Authorization: `Bearer ${process.env.NOTIFICATION_WEBHOOK_TOKEN}` }
            : {})
        },
        body: JSON.stringify({
          channel: notification.channel,
          recipientName: notification.recipientName,
          recipientContact: notification.recipientContact,
          subject: notification.subject,
          message: notification.message,
          hospitalAdmin: notification.hospitalAdmin
        })
      });
      if (!response.ok) {
        notification.status = 'Failed';
        notification.failureReason = `Provider returned HTTP ${response.status}`;
      } else {
        const providerResult = await response.json().catch(() => ({}));
        notification.status = 'Sent';
        notification.providerReference = String(providerResult.reference || providerResult.id || '').slice(0, 200);
        notification.failureReason = '';
      }
      await notification.save();
    } catch (error) {
      notification.status = 'Failed';
      notification.failureReason = error.message?.slice(0, 300) || 'Provider delivery failed';
      await notification.save();
    }
  }
};
