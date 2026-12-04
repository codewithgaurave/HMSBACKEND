const RadiologyOrder = require('../models/RadiologyOrder');
const User = require('../models/User');
const mongoose = require('mongoose');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);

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
    } else if (req.user.role === 'lab') {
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
      .sort({ createdAt: -1 });

    res.status(200).json({ success: true, count: orders.length, orders });
  } catch (error) {
    next(error);
  }
};

exports.createRadiologyOrder = async (req, res, next) => {
  try {
    const { patientId, doctorId, modality, bodyPart, priority, scheduledDate } = req.body;
    if (!patientId || !modality || !bodyPart) {
      return res.status(400).json({ success: false, message: 'Patient, modality, and body part are required.' });
    }
    if (!mongoose.isValidObjectId(patientId)) {
      return res.status(400).json({ success: false, message: 'A valid patient is required.' });
    }
    if (!['X-Ray', 'MRI', 'CT Scan', 'Ultrasound'].includes(modality)) {
      return res.status(400).json({ success: false, message: 'Invalid radiology modality.' });
    }
    if (!['Normal', 'Urgent', 'Stat'].includes(priority || 'Normal')) {
      return res.status(400).json({ success: false, message: 'Invalid radiology priority.' });
    }
    if (bodyPart.trim().length < 2 || bodyPart.trim().length > 200) {
      return res.status(400).json({ success: false, message: 'Body part must be between 2 and 200 characters.' });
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
      modality,
      bodyPart: bodyPart.trim(),
      priority: priority || 'Normal',
      scheduledDate: scheduledDate || null,
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    res.status(201).json({ success: true, message: 'Radiology scan ordered.', order });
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
    res.status(200).json({ success: true, message: 'Radiology order updated.', order });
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
