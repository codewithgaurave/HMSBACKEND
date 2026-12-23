const mongoose = require('mongoose');
const NotificationLog = require('../models/NotificationLog');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { sendPanelNotification } = require('../utils/pushNotification');

const ALLOWED_TARGET_ROLES = ['doctor', 'patient', 'nurse', 'lab', 'radiologist', 'staff', 'driver', 'admin'];
const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);
const escapeRegex = (value = '') => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// @desc    Admin/SuperAdmin: View sent & system panel notifications in their hospital
// @route   GET /api/notifications/sent (or GET /api/notifications)
exports.getSentNotifications = async (req, res, next) => {
  try {
    const { targetType, targetRole, priority, search } = req.query;
    const query = {};

    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
      }
      query.hospitalAdmin = tenantId;
    }

    if (targetType && targetType !== 'All') query.targetType = targetType;
    if (targetRole && targetRole !== 'All') query.targetRole = targetRole;
    if (priority && priority !== 'All') query.priority = priority;
    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      query.$or = [
        { title: rx },
        { message: rx },
        { targetRole: rx },
        { 'recipients.userName': rx }
      ];
    }

    const notifications = await NotificationLog.find(query)
      .sort({ createdAt: -1 })
      .limit(150);

    // Count active FCM device tokens in this hospital
    let fcmUsersCount = 0;
    let fcmDevicesCount = 0;
    if (query.hospitalAdmin) {
      const tokenUsers = await User.find({
        $or: [{ _id: query.hospitalAdmin }, { hospitalAdmin: query.hospitalAdmin }, { createdBy: query.hospitalAdmin }],
        'fcmTokens.0': { $exists: true }
      }).select('fcmTokens').lean();
      fcmUsersCount = tokenUsers.length;
      fcmDevicesCount = tokenUsers.reduce((sum, u) => sum + (u.fcmTokens?.length || 0), 0);
    }

    res.status(200).json({
      success: true,
      count: notifications.length,
      fcmSummary: { fcmUsersCount, fcmDevicesCount },
      notifications
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Admin/SuperAdmin: Send In-App + FCM Push notification to a Role, Specific User, or All Hospital Users
// @route   POST /api/notifications
exports.sendNotification = async (req, res, next) => {
  try {
    const { targetType, targetRole, recipientId, title, message, priority, actionUrl, hospitalAdmin } = req.body;

    if (!title || String(title).trim().length < 2) {
      return res.status(400).json({ success: false, message: 'Notification title must be at least 2 characters.' });
    }
    if (!message || String(message).trim().length < 3 || String(message).trim().length > 1500) {
      return res.status(400).json({ success: false, message: 'Notification message must be between 3 and 1500 characters.' });
    }
    if (!['role', 'user', 'all'].includes(targetType)) {
      return res.status(400).json({ success: false, message: 'Target type must be role, user, or all.' });
    }

    const tenantId = req.user.role === 'superadmin'
      ? (hospitalAdmin || req.user.id)
      : getTenantAdminId(req.user);

    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }

    if (targetType === 'role' && !ALLOWED_TARGET_ROLES.includes(targetRole)) {
      return res.status(400).json({ success: false, message: 'Select a valid target role.' });
    }

    if (targetType === 'user') {
      if (!recipientId || !mongoose.isValidObjectId(recipientId)) {
        return res.status(400).json({ success: false, message: 'Select a valid recipient user.' });
      }
      const targetUser = await User.findOne({
        _id: recipientId,
        status: 'active',
        $or: [{ _id: tenantId }, { hospitalAdmin: tenantId }, { createdBy: tenantId }]
      }).select('_id');
      if (!targetUser) {
        return res.status(403).json({ success: false, message: 'Selected user does not belong to this hospital or is inactive.' });
      }
    }

    const sender = await User.findById(req.user.id).select('name role').lean();
    const notification = await sendPanelNotification({
      hospitalAdminId: tenantId,
      senderId: req.user.id,
      senderName: sender?.name || 'Hospital Admin',
      senderRole: sender?.role || req.user.role,
      targetType,
      targetRole: targetType === 'role' ? targetRole : targetType === 'all' ? 'all' : '',
      recipientIds: targetType === 'user' ? [recipientId] : [],
      title,
      message,
      priority: priority || 'Normal',
      actionUrl: actionUrl || ''
    });

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'No active users found for the selected role or recipient in your hospital.'
      });
    }

    await AuditLog.create({
      action: 'PANEL_NOTIFICATION_SENT',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'NotificationLog',
      targetId: notification._id.toString(),
      details: {
        targetType,
        targetRole: notification.targetRole,
        recipientCount: notification.recipients.length,
        fcmTargetedTokens: notification.fcmStats?.targetedTokens || 0
      }
    });

    res.status(201).json({
      success: true,
      message: `Notification sent to ${notification.recipients.length} panel user(s)${notification.fcmStats?.targetedTokens > 0 ? ` (${notification.fcmStats.targetedTokens} FCM token(s))` : ''}.`,
      notification
    });
  } catch (error) {
    next(error);
  }
};

// @desc    All Logged-in Panels: Fetch my in-app notifications + unread count
// @route   GET /api/notifications/my
exports.getMyNotifications = async (req, res, next) => {
  try {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const userId = new mongoose.Types.ObjectId(req.user.id);

    const [logs, currentUser] = await Promise.all([
      NotificationLog.find({ 'recipients.user': userId })
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean(),
      User.findById(req.user.id).select('fcmTokens').lean()
    ]);

    const items = logs.map((log) => {
      const rec = (log.recipients || []).find((r) => r.user.toString() === req.user.id) || {};
      return {
        _id: log._id,
        title: log.title,
        message: log.message,
        priority: log.priority,
        targetType: log.targetType,
        targetRole: log.targetRole,
        actionUrl: log.actionUrl,
        senderName: log.senderName,
        senderRole: log.senderRole,
        read: Boolean(rec.read),
        readAt: rec.readAt || null,
        createdAt: log.createdAt
      };
    });

    const unreadCount = items.filter((n) => !n.read).length;

    res.status(200).json({
      success: true,
      unreadCount,
      fcmTokenCount: currentUser?.fcmTokens?.length || 0,
      notifications: items
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Mark a single notification as read for the logged-in user
// @route   PATCH /api/notifications/:id/read
exports.markAsRead = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid notification ID.' });
    }
    await NotificationLog.updateOne(
      { _id: req.params.id, 'recipients.user': req.user.id },
      { $set: { 'recipients.$.read': true, 'recipients.$.readAt': new Date() } }
    );
    res.status(200).json({ success: true, message: 'Marked as read.' });
  } catch (error) {
    next(error);
  }
};

// @desc    Mark all unread notifications as read for the logged-in user
// @route   PATCH /api/notifications/read-all
exports.markAllAsRead = async (req, res, next) => {
  try {
    await NotificationLog.updateMany(
      { recipients: { $elemMatch: { user: req.user.id, read: false } } },
      { $set: { 'recipients.$.read': true, 'recipients.$.readAt': new Date() } }
    );
    res.status(200).json({ success: true, message: 'All notifications marked as read.' });
  } catch (error) {
    next(error);
  }
};

// @desc    Register / refresh user's FCM push token
// @route   POST /api/notifications/fcm-token
exports.registerFcmToken = async (req, res, next) => {
  try {
    const { token, device } = req.body;
    const cleanToken = String(token || '').trim();
    if (!cleanToken || cleanToken.length < 10 || cleanToken.length > 500) {
      return res.status(400).json({ success: false, message: 'A valid FCM token (10-500 chars) is required.' });
    }

    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });

    const existing = (user.fcmTokens || []).filter((t) => t.token !== cleanToken);
    existing.unshift({
      token: cleanToken,
      device: String(device || 'web').trim().slice(0, 40),
      updatedAt: new Date()
    });
    user.fcmTokens = existing.slice(0, 10);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'FCM push token registered for this panel.',
      fcmTokenCount: user.fcmTokens.length
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Remove user's FCM push token
// @route   DELETE /api/notifications/fcm-token
exports.removeFcmToken = async (req, res, next) => {
  try {
    const cleanToken = String(req.body?.token || '').trim();
    if (!cleanToken) {
      await User.updateOne({ _id: req.user.id }, { $set: { fcmTokens: [] } });
    } else {
      await User.updateOne({ _id: req.user.id }, { $pull: { fcmTokens: { token: cleanToken } } });
    }
    res.status(200).json({ success: true, message: 'FCM token removed.' });
  } catch (error) {
    next(error);
  }
};

// @desc    Admin/SuperAdmin: Delete notification log
// @route   DELETE /api/notifications/:id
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
