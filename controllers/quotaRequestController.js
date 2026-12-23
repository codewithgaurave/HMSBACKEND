const QuotaRequest = require('../models/QuotaRequest');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { notifySafe } = require('../utils/pushNotification');

// Map resourceType to user schema field
const resourceFieldMap = {
  doctors: 'maxDoctors',
  staffs: 'maxStaffs',
  beds: 'maxBeds',
  departments: 'maxDepartments',
  labs: 'maxLabs',
  drivers: 'maxDrivers',
  ambulances: 'maxAmbulances'
};

// @desc    Admin sends Quota Extension Enquiry / Request to SuperAdmin
// @route   POST /api/quota-requests
// @access  Private (Admin only)
exports.createQuotaRequest = async (req, res, next) => {
  try {
    const { resourceType, requestedAdditional, reason } = req.body;

    if (!resourceType || !requestedAdditional || !reason) {
      return res.status(400).json({
        success: false,
        message: 'Please provide resource type, additional quota count, and reason.'
      });
    }

    const fieldName = resourceFieldMap[resourceType];
    if (!fieldName) {
      return res.status(400).json({ success: false, message: 'Invalid resource type specified.' });
    }

    const admin = await User.findById(req.user.id);
    if (!admin) {
      return res.status(404).json({ success: false, message: 'Admin account not found.' });
    }

    const currentLimit = Number(admin.quotas?.[fieldName]) || 0;
    const additional = Number(requestedAdditional);
    const newTotalLimit = currentLimit + additional;

    const request = await QuotaRequest.create({
      admin: admin._id,
      resourceType,
      currentLimit,
      requestedAdditional: additional,
      newTotalLimit,
      reason: reason.trim(),
      status: 'pending'
    });

    await AuditLog.create({
      action: 'ADMIN_REQUESTED_QUOTA_EXTENSION',
      performedBy: admin._id,
      role: 'admin',
      targetEntity: 'QuotaRequest',
      targetId: request._id.toString(),
      details: {
        resourceType,
        currentLimit,
        requestedAdditional: additional,
        newTotalLimit,
        reason
      }
    });

    notifySafe({
      hospitalAdminId: admin._id,
      senderId: admin._id,
      senderName: admin.name || 'Hospital Admin',
      senderRole: 'admin',
      targetType: 'role',
      targetRole: 'superadmin',
      title: `Quota Extension Request (${resourceType})`,
      message: `${admin.name} requested +${additional} ${resourceType} (Current: ${currentLimit} -> New: ${newTotalLimit}).`,
      priority: 'Important',
      actionUrl: '/superadmin/quota-requests'
    });

    res.status(201).json({
      success: true,
      message: 'Quota extension inquiry submitted to SuperAdmin for review.',
      request
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get Quota Requests list (SuperAdmin sees all, Admin sees own)
// @route   GET /api/quota-requests
// @access  Private (SuperAdmin & Admin)
exports.getQuotaRequests = async (req, res, next) => {
  try {
    const query = {};
    if (req.user.role === 'admin') {
      query.admin = req.user.id;
    }
    if (req.query.status && req.query.status !== 'all') {
      query.status = req.query.status;
    }

    const requests = await QuotaRequest.find(query)
      .populate('admin', 'name email phone status')
      .populate('reviewedBy', 'name email')
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      total: requests.length,
      requests
    });
  } catch (error) {
    next(error);
  }
};

// @desc    SuperAdmin reviews, approves or rejects Quota Request
// @route   PATCH /api/quota-requests/:id/review
// @access  Private (SuperAdmin only)
exports.reviewQuotaRequest = async (req, res, next) => {
  try {
    const { action, approvedAdditional, reviewNotes } = req.body; // action: 'approve' | 'reject'
    const request = await QuotaRequest.findById(req.params.id);

    if (!request) {
      return res.status(404).json({ success: false, message: 'Quota request not found.' });
    }

    if (request.status !== 'pending') {
      return res.status(400).json({
        success: false,
        message: `This request is already marked as ${request.status}.`
      });
    }

    const admin = await User.findById(request.admin);
    if (!admin) {
      return res.status(404).json({ success: false, message: 'Associated administrator account not found.' });
    }

    const fieldName = resourceFieldMap[request.resourceType];

    if (action === 'approve') {
      const currentLimit = Number(admin.quotas?.[fieldName]) || 0;
      const additionalToAdd = approvedAdditional ? Number(approvedAdditional) : request.requestedAdditional;
      const newTotal = currentLimit + additionalToAdd;

      // Update admin quotas
      if (!admin.quotas) admin.quotas = {};
      admin.quotas[fieldName] = newTotal;
      await admin.save();

      request.status = 'approved';
      request.newTotalLimit = newTotal;
      request.reviewNotes = reviewNotes || 'Approved by SuperAdmin';
      request.reviewedBy = req.user.id;
      request.reviewedAt = new Date();
      await request.save();

      await AuditLog.create({
        action: 'SUPERADMIN_APPROVED_QUOTA',
        performedBy: req.user.id,
        role: 'superadmin',
        targetEntity: 'QuotaRequest',
        targetId: request._id.toString(),
        details: {
          adminName: admin.name,
          adminEmail: admin.email,
          resourceType: request.resourceType,
          previousLimit: currentLimit,
          additionalAdded: additionalToAdd,
          newLimit: newTotal
        }
      });

      notifySafe({
        hospitalAdminId: admin._id,
        senderId: req.user.id,
        senderName: req.user.name || 'Super Administrator',
        senderRole: 'superadmin',
        targetType: 'user',
        recipientIds: [admin._id],
        title: `Quota Approved (${request.resourceType})`,
        message: `SuperAdmin approved +${additionalToAdd} ${request.resourceType}. New limit: ${newTotal}.`,
        priority: 'Important',
        actionUrl: '/admin/quota-requests'
      });

      return res.status(200).json({
        success: true,
        message: `Approved! ${additionalToAdd} additional units added. New ${request.resourceType} limit is ${newTotal}.`,
        request
      });
    } else {
      request.status = 'rejected';
      request.reviewNotes = reviewNotes || 'Rejected by SuperAdmin';
      request.reviewedBy = req.user.id;
      request.reviewedAt = new Date();
      await request.save();

      await AuditLog.create({
        action: 'SUPERADMIN_REJECTED_QUOTA',
        performedBy: req.user.id,
        role: 'superadmin',
        targetEntity: 'QuotaRequest',
        targetId: request._id.toString(),
        details: {
          adminName: admin.name,
          adminEmail: admin.email,
          resourceType: request.resourceType,
          reason: reviewNotes
        }
      });

      notifySafe({
        hospitalAdminId: admin._id,
        senderId: req.user.id,
        senderName: req.user.name || 'Super Administrator',
        senderRole: 'superadmin',
        targetType: 'user',
        recipientIds: [admin._id],
        title: `Quota Request Rejected (${request.resourceType})`,
        message: `Your ${request.resourceType} quota request was rejected.${reviewNotes ? ` Note: ${reviewNotes}` : ''}`,
        priority: 'Important',
        actionUrl: '/admin/quota-requests'
      });

      return res.status(200).json({
        success: true,
        message: 'Quota extension inquiry has been rejected.',
        request
      });
    }
  } catch (error) {
    next(error);
  }
};
