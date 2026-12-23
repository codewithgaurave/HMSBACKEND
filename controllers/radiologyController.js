const RadiologyOrder = require('../models/RadiologyOrder');
const RadiologyTest = require('../models/RadiologyTest');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const mongoose = require('mongoose');
const path = require('path');
const fs = require('fs');
const { notifySafe } = require('../utils/pushNotification');

const DEFAULT_MODALITY_RATES = {
  'X-Ray': 500,
  Ultrasound: 1200,
  'CT Scan': 3500,
  MRI: 6500
};

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);
const escapeRegex = (value = '') => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const generateScanCode = (modality = 'RAD') => {
  const map = { 'X-Ray': 'XRY', MRI: 'MRI', 'CT Scan': 'CT', Ultrasound: 'USG' };
  const prefix = map[modality] || 'RAD';
  return `RAD-${prefix}-${Math.floor(100 + Math.random() * 900)}-${Date.now().toString().slice(-3)}`;
};

// ==================== SCAN PRICE CATALOG ==================== //

exports.getRadiologyTests = async (req, res, next) => {
  try {
    const { modality, activeOnly = 'true', search } = req.query;
    const query = {};
    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
      }
      query.hospitalAdmin = tenantId;
    }

    if (activeOnly !== 'false') query.isActive = true;
    if (modality && modality !== 'All') query.modality = modality;
    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      query.$or = [{ scanName: rx }, { scanCode: rx }, { bodyPart: rx }, { modality: rx }];
    }

    const tests = await RadiologyTest.find(query).sort({ modality: 1, scanName: 1 });
    res.status(200).json({ success: true, count: tests.length, tests, defaultRates: DEFAULT_MODALITY_RATES });
  } catch (error) {
    next(error);
  }
};

exports.createRadiologyTest = async (req, res, next) => {
  try {
    const tenantId = req.user.role === 'superadmin' ? req.body.hospitalAdmin : getTenantAdminId(req.user);
    if (!tenantId || !mongoose.isValidObjectId(tenantId)) {
      return res.status(400).json({ success: false, message: 'Valid hospital tenant is required.' });
    }

    const { scanName, scanCode, modality, bodyPart, price, turnaroundHours, notes } = req.body;
    if (!scanName || typeof scanName !== 'string' || scanName.trim().length < 2) {
      return res.status(400).json({ success: false, message: 'Scan name must be at least 2 characters.' });
    }
    if (!['X-Ray', 'MRI', 'CT Scan', 'Ultrasound'].includes(modality)) {
      return res.status(400).json({ success: false, message: 'Invalid radiology modality.' });
    }
    const numericPrice = price !== undefined && price !== '' ? Number(price) : DEFAULT_MODALITY_RATES[modality];
    if (!Number.isFinite(numericPrice) || numericPrice < 0) {
      return res.status(400).json({ success: false, message: 'Price must be a valid non-negative amount.' });
    }

    const finalCode = typeof scanCode === 'string' && scanCode.trim()
      ? scanCode.trim().toUpperCase()
      : generateScanCode(modality);

    const test = await RadiologyTest.create({
      scanName: scanName.trim(),
      scanCode: finalCode,
      modality,
      bodyPart: typeof bodyPart === 'string' ? bodyPart.trim() : '',
      price: numericPrice,
      turnaroundHours: Number(turnaroundHours) >= 1 ? Number(turnaroundHours) : 6,
      notes: typeof notes === 'string' ? notes.trim() : '',
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    await AuditLog.create({
      action: 'RADIOLOGY_TEST_CREATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'RadiologyTest',
      targetId: test._id.toString(),
      details: { scanName: test.scanName, scanCode: test.scanCode, modality: test.modality, price: test.price }
    });

    res.status(201).json({ success: true, message: 'Scan rate added to Radiology catalog.', test });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: 'A scan with this code already exists in your hospital.' });
    }
    next(error);
  }
};

exports.updateRadiologyTest = async (req, res, next) => {
  try {
    const test = await RadiologyTest.findById(req.params.id);
    if (!test) return res.status(404).json({ success: false, message: 'Radiology scan catalog item not found.' });

    const tenantId = getTenantAdminId(req.user);
    if (req.user.role !== 'superadmin' && test.hospitalAdmin.toString() !== tenantId?.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    const { scanName, scanCode, modality, bodyPart, price, turnaroundHours, notes, isActive } = req.body;
    if (scanName !== undefined) {
      if (String(scanName).trim().length < 2) {
        return res.status(400).json({ success: false, message: 'Scan name must be at least 2 characters.' });
      }
      test.scanName = String(scanName).trim();
    }
    if (scanCode !== undefined && String(scanCode).trim()) {
      test.scanCode = String(scanCode).trim().toUpperCase();
    }
    if (modality !== undefined) {
      if (!['X-Ray', 'MRI', 'CT Scan', 'Ultrasound'].includes(modality)) {
        return res.status(400).json({ success: false, message: 'Invalid radiology modality.' });
      }
      test.modality = modality;
    }
    if (bodyPart !== undefined) test.bodyPart = String(bodyPart).trim();
    if (price !== undefined) {
      const numericPrice = Number(price);
      if (!Number.isFinite(numericPrice) || numericPrice < 0) {
        return res.status(400).json({ success: false, message: 'Price must be a valid non-negative amount.' });
      }
      test.price = numericPrice;
    }
    if (turnaroundHours !== undefined) {
      test.turnaroundHours = Math.max(1, Number(turnaroundHours) || 6);
    }
    if (notes !== undefined) test.notes = String(notes).trim();
    if (isActive !== undefined) test.isActive = Boolean(isActive);

    await test.save();
    res.status(200).json({ success: true, message: 'Scan catalog item updated.', test });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: 'A scan with this code already exists in your hospital.' });
    }
    next(error);
  }
};

exports.toggleRadiologyTest = async (req, res, next) => {
  try {
    const test = await RadiologyTest.findById(req.params.id);
    if (!test) return res.status(404).json({ success: false, message: 'Radiology scan catalog item not found.' });

    const tenantId = getTenantAdminId(req.user);
    if (req.user.role !== 'superadmin' && test.hospitalAdmin.toString() !== tenantId?.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    test.isActive = !test.isActive;
    await test.save();
    res.status(200).json({ success: true, message: `Scan marked ${test.isActive ? 'active' : 'inactive'}.`, test });
  } catch (error) {
    next(error);
  }
};

exports.deleteRadiologyTest = async (req, res, next) => {
  try {
    const test = await RadiologyTest.findById(req.params.id);
    if (!test) return res.status(404).json({ success: false, message: 'Radiology scan catalog item not found.' });

    const tenantId = getTenantAdminId(req.user);
    if (req.user.role !== 'superadmin' && test.hospitalAdmin.toString() !== tenantId?.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    await test.deleteOne();
    res.status(200).json({ success: true, message: 'Scan removed from catalog.' });
  } catch (error) {
    next(error);
  }
};

// ==================== RADIOLOGY ORDERS ==================== //

exports.getRadiologyOrders = async (req, res, next) => {
  try {
    const { modality, status, search } = req.query;
    const query = {};

    if (req.user.role === 'admin') {
      query.hospitalAdmin = req.user.id;
    } else if (req.user.role === 'doctor') {
      const tenantId = getTenantAdminId(req.user);
      if (tenantId) query.hospitalAdmin = tenantId;
      query.doctor = req.user.id;
    } else if (req.user.role === 'patient') {
      query.patient = req.user.id;
    } else if (req.user.role === 'radiologist') {
      const tenantId = getTenantAdminId(req.user);
      if (tenantId) query.hospitalAdmin = tenantId;
    }

    if (modality && modality !== 'All') query.modality = modality;
    if (status && status !== 'All') query.status = status;
    if (search) {
      query.$or = [
        { orderNumber: { $regex: search, $options: 'i' } },
        { bodyPart: { $regex: search, $options: 'i' } }
      ];
    }

    const orders = await RadiologyOrder.find(query)
      .populate('patient', 'name email phone')
      .populate('doctor', 'name email')
      .populate('radiologyTest', 'scanName scanCode modality price')
      .populate('performedBy', 'name email')
      .sort({ createdAt: -1 });

    res.status(200).json({ success: true, count: orders.length, orders });
  } catch (error) {
    next(error);
  }
};

exports.createRadiologyOrder = async (req, res, next) => {
  try {
    const { radiologyTestId, patientId, doctorId, modality, bodyPart, scanName, price, priority, scheduledDate } = req.body;
    if (!patientId) {
      return res.status(400).json({ success: false, message: 'Patient is required.' });
    }
    if (!mongoose.isValidObjectId(patientId)) {
      return res.status(400).json({ success: false, message: 'A valid patient is required.' });
    }
    if (!['Normal', 'Urgent', 'Stat'].includes(priority || 'Normal')) {
      return res.status(400).json({ success: false, message: 'Invalid radiology priority.' });
    }
    if (scheduledDate) {
      const scheduled = new Date(scheduledDate);
      if (Number.isNaN(scheduled.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid scheduled date.' });
      }
    }

    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }

    let selectedCatalogTest = null;
    let resolvedModality = modality;
    let resolvedBodyPart = typeof bodyPart === 'string' ? bodyPart.trim() : '';
    let resolvedScanName = typeof scanName === 'string' ? scanName.trim() : '';
    let resolvedPrice = 0;

    if (radiologyTestId) {
      if (!mongoose.isValidObjectId(radiologyTestId)) {
        return res.status(400).json({ success: false, message: 'Invalid scan catalog item selected.' });
      }
      selectedCatalogTest = await RadiologyTest.findOne({ _id: radiologyTestId, hospitalAdmin: tenantId });
      if (!selectedCatalogTest) {
        return res.status(403).json({ success: false, message: 'Selected scan does not belong to this hospital.' });
      }
      if (!selectedCatalogTest.isActive) {
        return res.status(400).json({ success: false, message: 'Selected scan is currently inactive in the catalog.' });
      }
      resolvedModality = selectedCatalogTest.modality;
      resolvedScanName = selectedCatalogTest.scanName;
      resolvedBodyPart = resolvedBodyPart || selectedCatalogTest.bodyPart || selectedCatalogTest.scanName;
      resolvedPrice = Number(selectedCatalogTest.price || 0);
    } else {
      if (!resolvedModality || !resolvedBodyPart) {
        return res.status(400).json({ success: false, message: 'Select a catalog scan or provide modality and body part.' });
      }
      if (!['X-Ray', 'MRI', 'CT Scan', 'Ultrasound'].includes(resolvedModality)) {
        return res.status(400).json({ success: false, message: 'Invalid radiology modality.' });
      }
      if (resolvedBodyPart.length < 2 || resolvedBodyPart.length > 200) {
        return res.status(400).json({ success: false, message: 'Body part must be between 2 and 200 characters.' });
      }
      resolvedPrice = price !== undefined && price !== '' && Number.isFinite(Number(price)) && Number(price) >= 0
        ? Number(price)
        : (DEFAULT_MODALITY_RATES[resolvedModality] || 0);
    }

    const patient = await User.findOne({
      _id: patientId,
      role: 'patient',
      status: 'active',
      $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
    });
    if (!patient) {
      return res.status(403).json({ success: false, message: 'Patient is outside this hospital or inactive.' });
    }
    let referringDoctor = doctorId || null;
    if (referringDoctor) {
      if (!mongoose.isValidObjectId(referringDoctor)) {
        return res.status(400).json({ success: false, message: 'Invalid referring doctor.' });
      }
      const doctor = await User.findOne({
        _id: referringDoctor,
        role: 'doctor',
        status: 'active',
        $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
      });
      if (!doctor) {
        return res.status(403).json({ success: false, message: 'Doctor is outside this hospital or inactive.' });
      }
    } else if (req.user.role === 'doctor') {
      referringDoctor = req.user.id;
    }

    let orderNumber;
    do {
      orderNumber = `RAD-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
    } while (await RadiologyOrder.exists({ hospitalAdmin: tenantId, orderNumber }));

    const order = await RadiologyOrder.create({
      orderNumber,
      patient: patientId,
      doctor: referringDoctor,
      radiologyTest: selectedCatalogTest ? selectedCatalogTest._id : null,
      scanName: resolvedScanName,
      modality: resolvedModality,
      bodyPart: resolvedBodyPart,
      price: resolvedPrice,
      priority: priority || 'Normal',
      scheduledDate: scheduledDate || null,
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    const populated = await RadiologyOrder.findById(order._id)
      .populate('patient', 'name email phone')
      .populate('doctor', 'name email')
      .populate('radiologyTest', 'scanName scanCode modality price');

    notifySafe({
      hospitalAdminId: tenantId,
      senderId: req.user.id,
      senderName: req.user.name || 'Doctor/Admin',
      senderRole: req.user.role,
      targetType: 'role',
      targetRole: 'radiologist',
      title: `New ${resolvedModality} Scan Order (${order.priority})`,
      message: `${order.orderNumber}: ${resolvedScanName || resolvedBodyPart} for ${populated?.patient?.name || 'Patient'}.`,
      priority: ['Urgent', 'Stat'].includes(order.priority) ? 'Urgent' : 'Important',
      actionUrl: '/radiology/orders'
    });

    notifySafe({
      hospitalAdminId: tenantId,
      senderId: req.user.id,
      senderName: req.user.name || 'Hospital Radiology',
      senderRole: req.user.role,
      targetType: 'user',
      recipientIds: [patientId],
      title: 'Radiology Scan Ordered',
      message: `${resolvedModality}${resolvedScanName ? ` (${resolvedScanName})` : ''} scan (${order.orderNumber}) has been ordered.`,
      priority: 'Normal',
      actionUrl: '/patient/radiology'
    });

    res.status(201).json({ success: true, message: 'Radiology scan ordered.', order: populated });
  } catch (error) {
    next(error);
  }
};

exports.updateRadiologyOrder = async (req, res, next) => {
  try {
    const order = await RadiologyOrder.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, message: 'Radiology order not found.' });

    const tenantId = getTenantAdminId(req.user);
    if (tenantId && order.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (req.user.role === 'doctor' && order.doctor?.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'You can only update radiology orders referring to you.' });
    }

    const { status, findings, impression, scheduledDate } = req.body;
    if (status) {
      const allowedStatuses = ['Requested', 'Scheduled', 'In Progress', 'Completed', 'Published', 'Cancelled'];
      if (!allowedStatuses.includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid radiology status.' });
      }
      const allowedTransitions = {
        Requested: ['Scheduled', 'In Progress', 'Cancelled'],
        Scheduled: ['In Progress', 'Cancelled'],
        'In Progress': ['Completed', 'Cancelled'],
        Completed: ['Published'],
        Published: []
      };
      if (status !== order.status && !(allowedTransitions[order.status] || []).includes(status)) {
        return res.status(400).json({
          success: false,
          message: `Radiology order cannot transition from ${order.status} to ${status}.`
        });
      }
      if (status === 'Completed' && !String(findings || order.findings).trim() && !String(impression || order.impression).trim()) {
        return res.status(400).json({ success: false, message: 'Findings or impression are required before completion.' });
      }
      order.status = status;
      if (status === 'Completed' || status === 'Published') {
        order.completedAt = new Date();
        order.performedBy = req.user.id;
      } else if (status === 'In Progress' && !order.performedBy) {
        order.performedBy = req.user.id;
      }
    }
    if (findings !== undefined) {
      if (typeof findings !== 'string' || findings.length > 3000) {
        return res.status(400).json({ success: false, message: 'Findings cannot exceed 3000 characters.' });
      }
      order.findings = findings.trim();
    }
    if (impression !== undefined) {
      if (typeof impression !== 'string' || impression.length > 2000) {
        return res.status(400).json({ success: false, message: 'Impression cannot exceed 2000 characters.' });
      }
      order.impression = impression.trim();
    }
    if (scheduledDate !== undefined) {
      if (!scheduledDate) {
        order.scheduledDate = null;
      } else {
        const scheduled = new Date(scheduledDate);
        if (Number.isNaN(scheduled.getTime())) {
          return res.status(400).json({ success: false, message: 'Invalid scheduled date.' });
        }
        order.scheduledDate = scheduled;
      }
    }

    await order.save();
    const populated = await RadiologyOrder.findById(order._id)
      .populate('patient', 'name email phone')
      .populate('doctor', 'name email')
      .populate('radiologyTest', 'scanName scanCode modality price')
      .populate('performedBy', 'name email');

    if (status && order.hospitalAdmin) {
      notifySafe({
        hospitalAdminId: order.hospitalAdmin,
        senderId: req.user.id,
        senderName: req.user.name || 'Radiology Desk',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [order.patient],
        title: `Radiology Scan ${status}`,
        message: `Your ${order.modality} order (${order.orderNumber}) status is now ${status}.`,
        priority: ['Completed', 'Published', 'Cancelled'].includes(status) ? 'Important' : 'Normal',
        actionUrl: '/patient/radiology'
      });

      if (['Completed', 'Published'].includes(status) && order.doctor) {
        notifySafe({
          hospitalAdminId: order.hospitalAdmin,
          senderId: req.user.id,
          senderName: req.user.name || 'Radiology Desk',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [order.doctor],
          title: `Radiology Findings ${status}`,
          message: `${order.modality} report (${order.orderNumber}) for ${populated?.patient?.name || 'Patient'} is ${status.toLowerCase()}.`,
          priority: 'Important',
          actionUrl: '/doctor/radiology'
        });
      }
    }

    res.status(200).json({ success: true, message: 'Radiology order updated.', order: populated });
  } catch (error) {
    next(error);
  }
};

exports.uploadRadiologyReport = async (req, res, next) => {
  try {
    const order = await RadiologyOrder.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, message: 'Radiology order not found.' });

    const tenantId = getTenantAdminId(req.user);
    if (req.user.role !== 'superadmin' && (!tenantId || order.hospitalAdmin.toString() !== tenantId.toString())) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Please upload a PDF or image scan report file.' });
    }

    const { findings, impression, status } = req.body;
    if (findings !== undefined) {
      if (typeof findings !== 'string' || findings.length > 3000) {
        return res.status(400).json({ success: false, message: 'Findings cannot exceed 3000 characters.' });
      }
      order.findings = findings.trim();
    }
    if (impression !== undefined) {
      if (typeof impression !== 'string' || impression.length > 2000) {
        return res.status(400).json({ success: false, message: 'Impression cannot exceed 2000 characters.' });
      }
      order.impression = impression.trim();
    }

    if (order.reportUrl && order.reportUrl.startsWith('/uploads/radiology-reports/')) {
      const oldName = path.basename(order.reportUrl);
      const oldPath = path.join(__dirname, '../uploads/radiology-reports', oldName);
      if (fs.existsSync(oldPath)) {
        fs.unlinkSync(oldPath);
      }
    }

    order.reportUrl = `/uploads/radiology-reports/${req.file.filename}`;
    order.reportFileName = req.file.originalname || req.file.filename;
    order.performedBy = req.user.id;

    if (status && ['Completed', 'Published'].includes(status)) {
      if (!order.impression && !order.findings) {
        return res.status(400).json({ success: false, message: 'Findings or impression are required before completion.' });
      }
      order.status = status;
      order.completedAt = new Date();
    }

    await order.save();

    await AuditLog.create({
      action: 'RADIOLOGY_REPORT_UPLOADED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'RadiologyOrder',
      targetId: order._id.toString(),
      details: { orderNumber: order.orderNumber, reportFileName: order.reportFileName, status: order.status }
    });

    const populated = await RadiologyOrder.findById(order._id)
      .populate('patient', 'name email phone')
      .populate('doctor', 'name email')
      .populate('radiologyTest', 'scanName scanCode modality price')
      .populate('performedBy', 'name email');

    if (order.hospitalAdmin) {
      notifySafe({
        hospitalAdminId: order.hospitalAdmin,
        senderId: req.user.id,
        senderName: req.user.name || 'Radiology Desk',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [order.patient],
        title: 'Radiology Report Uploaded',
        message: `Your ${order.modality}${order.scanName ? ` (${order.scanName})` : ''} scan report (${order.orderNumber}) has been uploaded.`,
        priority: 'Important',
        actionUrl: '/patient/radiology'
      });

      if (order.doctor) {
        notifySafe({
          hospitalAdminId: order.hospitalAdmin,
          senderId: req.user.id,
          senderName: req.user.name || 'Radiology Desk',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [order.doctor],
          title: 'Radiology Scan Report Ready',
          message: `Scan report uploaded for ${populated?.patient?.name || 'Patient'} (${order.orderNumber} — ${order.modality}).`,
          priority: 'Important',
          actionUrl: '/doctor/radiology'
        });
      }
    }

    res.status(200).json({ success: true, message: 'Radiology report uploaded successfully.', order: populated });
  } catch (error) {
    next(error);
  }
};

exports.deleteRadiologyOrder = async (req, res, next) => {
  try {
    const order = await RadiologyOrder.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, message: 'Radiology order not found.' });

    const tenantId = getTenantAdminId(req.user);
    if (tenantId && order.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (['In Progress', 'Completed', 'Published'].includes(order.status)) {
      return res.status(400).json({ success: false, message: 'Started or published radiology orders cannot be deleted.' });
    }

    await order.deleteOne();
    res.status(200).json({ success: true, message: 'Radiology order deleted.' });
  } catch (error) {
    next(error);
  }
};
