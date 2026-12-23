const SurgerySchedule = require('../models/SurgerySchedule');
const User = require('../models/User');
const mongoose = require('mongoose');
const { notifySafe } = require('../utils/pushNotification');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);
const timeToMinutes = (value) => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value || '');
  return match ? (Number(match[1]) * 60) + Number(match[2]) : null;
};

exports.getSurgeries = async (req, res, next) => {
  try {
    const { status, otRoom, search } = req.query;
    const query = {};

    if (req.user.role === 'admin') {
      query.hospitalAdmin = req.user.id;
    } else if (req.user.role === 'doctor') {
      const tenantId = getTenantAdminId(req.user);
      if (tenantId) query.hospitalAdmin = tenantId;
      query.leadSurgeon = req.user.id;
    } else if (req.user.role === 'patient') {
      query.patient = req.user.id;
    }

    if (status && status !== 'All') query.status = status;
    if (otRoom && otRoom !== 'All') query.otRoom = otRoom;
    if (search) {
      query.$or = [
        { surgeryName: { $regex: search, $options: 'i' } },
        { surgeryCode: { $regex: search, $options: 'i' } },
        { otRoom: { $regex: search, $options: 'i' } }
      ];
    }

    const surgeries = await SurgerySchedule.find(query)
      .populate('patient', 'name email phone')
      .populate('leadSurgeon', 'name email')
      .sort({ scheduledDate: 1 });

    res.status(200).json({ success: true, count: surgeries.length, surgeries });
  } catch (error) {
    next(error);
  }
};

exports.createSurgery = async (req, res, next) => {
  try {
    const { surgeryName, otRoom, patientId, leadSurgeonId, anesthesiaType, scheduledDate, startTime, estimatedDurationMins } = req.body;
    if (!surgeryName || !otRoom || !patientId || !leadSurgeonId || !scheduledDate) {
      return res.status(400).json({ success: false, message: 'Surgery name, OT room, patient, surgeon, and date are required.' });
    }
    if (typeof surgeryName !== 'string' || surgeryName.trim().length < 3 || surgeryName.trim().length > 200) {
      return res.status(400).json({ success: false, message: 'Surgery name must be between 3 and 200 characters.' });
    }
    if (!mongoose.isValidObjectId(patientId) || !mongoose.isValidObjectId(leadSurgeonId)) {
      return res.status(400).json({ success: false, message: 'A valid patient and lead surgeon are required.' });
    }
    if (!['General', 'Local', 'Spinal', 'Epidural', 'Sedation'].includes(anesthesiaType || 'General')) {
      return res.status(400).json({ success: false, message: 'Invalid anesthesia type.' });
    }
    const scheduled = new Date(scheduledDate);
    if (Number.isNaN(scheduled.getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid scheduled date.' });
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (scheduled < today) {
      return res.status(400).json({ success: false, message: 'Surgery date cannot be in the past.' });
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime || '09:00')) {
      return res.status(400).json({ success: false, message: 'Start time must use HH:mm format.' });
    }
    const duration = Number(estimatedDurationMins || 90);
    if (!Number.isInteger(duration) || duration < 15 || duration > 1440) {
      return res.status(400).json({ success: false, message: 'Estimated duration must be between 15 and 1440 minutes.' });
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
    const surgeon = await User.findOne({
      _id: leadSurgeonId,
      role: 'doctor',
      status: 'active',
      $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
    });
    if (!surgeon) {
      return res.status(403).json({ success: false, message: 'Lead surgeon is outside this hospital or inactive.' });
    }

    let surgeryCode;
    do {
      surgeryCode = `OT-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
    } while (await SurgerySchedule.exists({ hospitalAdmin: tenantId, surgeryCode }));

    const dayStart = new Date(scheduled);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);
    const candidateStart = timeToMinutes(startTime || '09:00');
    const candidateEnd = candidateStart + duration;
    const existingSchedules = await SurgerySchedule.find({
      hospitalAdmin: tenantId,
      scheduledDate: { $gte: dayStart, $lt: dayEnd },
      status: { $in: ['Scheduled', 'In Progress'] }
    });
    const conflict = existingSchedules.find((scheduled) => {
      if (scheduled.otRoom !== otRoom.trim() && scheduled.leadSurgeon.toString() !== leadSurgeonId.toString()) {
        return false;
      }
      const existingStart = timeToMinutes(scheduled.startTime);
      if (existingStart === null) return false;
      const existingEnd = existingStart + (Number(scheduled.estimatedDurationMins) || 90);
      return candidateStart < existingEnd && candidateEnd > existingStart;
    });
    if (conflict) {
      return res.status(409).json({ success: false, message: 'The selected OT room is already booked at this date and time.' });
    }

    const surgery = await SurgerySchedule.create({
      surgeryCode,
      surgeryName: surgeryName.trim(),
      otRoom: otRoom.trim(),
      patient: patientId,
      leadSurgeon: leadSurgeonId,
      anesthesiaType: anesthesiaType || 'General',
      scheduledDate,
      startTime: startTime || '09:00',
      estimatedDurationMins: duration,
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    const schedDateStr = new Date(scheduled).toLocaleDateString('en-IN');
    notifySafe({
      hospitalAdminId: tenantId,
      senderId: req.user.id,
      senderName: req.user.name || 'OT Coordinator',
      senderRole: req.user.role,
      targetType: 'user',
      recipientIds: [leadSurgeonId],
      title: `OT Surgery Assigned: ${surgery.otRoom}`,
      message: `${surgery.surgeryName} (${surgery.surgeryCode}) for ${patient.name} on ${schedDateStr} at ${surgery.startTime}.`,
      priority: 'Important',
      actionUrl: '/doctor/dashboard'
    });

    notifySafe({
      hospitalAdminId: tenantId,
      senderId: req.user.id,
      senderName: req.user.name || 'Hospital OT Desk',
      senderRole: req.user.role,
      targetType: 'user',
      recipientIds: [patientId],
      title: 'Surgery Scheduled in OT',
      message: `Your procedure "${surgery.surgeryName}" is scheduled in ${surgery.otRoom} on ${schedDateStr} at ${surgery.startTime} (Surgeon: ${surgeon.name}).`,
      priority: 'Important',
      actionUrl: '/patient/medical-records'
    });

    notifySafe({
      hospitalAdminId: tenantId,
      senderId: req.user.id,
      senderName: req.user.name || 'OT Coordinator',
      senderRole: req.user.role,
      targetType: 'role',
      targetRole: 'nurse',
      title: `OT Prep Alert: ${surgery.otRoom}`,
      message: `${surgery.surgeryName} scheduled for ${patient.name} on ${schedDateStr} at ${surgery.startTime}.`,
      priority: 'Normal',
      actionUrl: '/nurse/care'
    });

    res.status(201).json({ success: true, message: 'Surgery scheduled in OT.', surgery });
  } catch (error) {
    next(error);
  }
};

exports.updateSurgery = async (req, res, next) => {
  try {
    const surgery = await SurgerySchedule.findById(req.params.id);
    if (!surgery) return res.status(404).json({ success: false, message: 'Surgery record not found.' });

    const tenantId = getTenantAdminId(req.user);
    if (tenantId && surgery.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (req.user.role === 'doctor' && surgery.leadSurgeon.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'You can only update surgeries assigned to you.' });
    }

    if (req.body.status !== undefined) {
      const allowedStatuses = ['Scheduled', 'In Progress', 'Completed', 'Cancelled'];
      if (!allowedStatuses.includes(req.body.status)) {
        return res.status(400).json({ success: false, message: 'Invalid surgery status.' });
      }
      const allowedTransitions = {
        Scheduled: ['In Progress', 'Cancelled'],
        'In Progress': ['Completed', 'Cancelled'],
        Completed: [],
        Cancelled: []
      };
      if (req.body.status !== surgery.status && !allowedTransitions[surgery.status].includes(req.body.status)) {
        return res.status(400).json({
          success: false,
          message: `Surgery cannot transition from ${surgery.status} to ${req.body.status}.`
        });
      }
      surgery.status = req.body.status;
    }
    if (req.body.otRoom !== undefined) {
      if (typeof req.body.otRoom !== 'string' || req.body.otRoom.trim().length < 1 || req.body.otRoom.trim().length > 50) {
        return res.status(400).json({ success: false, message: 'OT room must be between 1 and 50 characters.' });
      }
      surgery.otRoom = req.body.otRoom.trim();
    }
    if (req.body.startTime !== undefined) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(req.body.startTime)) {
        return res.status(400).json({ success: false, message: 'Start time must use HH:mm format.' });
      }
      surgery.startTime = req.body.startTime;
    }
    if (req.body.scheduledDate !== undefined) {
      const scheduled = new Date(req.body.scheduledDate);
      if (Number.isNaN(scheduled.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid scheduled date.' });
      }
      surgery.scheduledDate = scheduled;
    }
    if (req.body.anesthesiaType !== undefined) {
      if (!['General', 'Local', 'Spinal', 'Epidural', 'Sedation'].includes(req.body.anesthesiaType)) {
        return res.status(400).json({ success: false, message: 'Invalid anesthesia type.' });
      }
      surgery.anesthesiaType = req.body.anesthesiaType;
    }
    if (req.body.postOpNotes !== undefined) {
      if (typeof req.body.postOpNotes !== 'string' || req.body.postOpNotes.length > 3000) {
        return res.status(400).json({ success: false, message: 'Post-op notes cannot exceed 3000 characters.' });
      }
      surgery.postOpNotes = req.body.postOpNotes.trim();
    }

    if (req.body.scheduledDate !== undefined || req.body.startTime !== undefined || req.body.otRoom !== undefined) {
      const dayStart = new Date(surgery.scheduledDate);
      dayStart.setHours(0, 0, 0, 0);
      const dayEnd = new Date(dayStart);
      dayEnd.setDate(dayEnd.getDate() + 1);
      const candidateStart = timeToMinutes(surgery.startTime);
      const candidateEnd = candidateStart + (Number(surgery.estimatedDurationMins) || 90);
      const existingSchedules = await SurgerySchedule.find({
        _id: { $ne: surgery._id },
        hospitalAdmin: tenantId,
        scheduledDate: { $gte: dayStart, $lt: dayEnd },
        status: { $in: ['Scheduled', 'In Progress'] }
      });
      const conflict = existingSchedules.find((scheduled) => {
        if (scheduled.otRoom !== surgery.otRoom && scheduled.leadSurgeon.toString() !== surgery.leadSurgeon.toString()) {
          return false;
        }
        const existingStart = timeToMinutes(scheduled.startTime);
        if (existingStart === null) return false;
        const existingEnd = existingStart + (Number(scheduled.estimatedDurationMins) || 90);
        return candidateStart < existingEnd && candidateEnd > existingStart;
      });
      if (conflict) {
        return res.status(409).json({ success: false, message: 'The OT room or lead surgeon has another overlapping surgery at this time.' });
      }
    }

    await surgery.save();

    if (req.body.status !== undefined || req.body.scheduledDate !== undefined || req.body.startTime !== undefined || req.body.otRoom !== undefined) {
      const otTenantId = surgery.hospitalAdmin;
      if (otTenantId) {
        notifySafe({
          hospitalAdminId: otTenantId,
          senderId: req.user.id,
          senderName: req.user.name || 'OT Desk',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [surgery.patient],
          title: `OT Schedule Update (${surgery.status})`,
          message: `Surgery "${surgery.surgeryName}" (${surgery.otRoom}, ${surgery.startTime}) status: ${surgery.status}.`,
          priority: ['In Progress', 'Cancelled'].includes(surgery.status) ? 'Important' : 'Normal',
          actionUrl: '/patient/medical-records'
        });
        if (req.user.id !== surgery.leadSurgeon.toString()) {
          notifySafe({
            hospitalAdminId: otTenantId,
            senderId: req.user.id,
            senderName: req.user.name || 'OT Desk',
            senderRole: req.user.role,
            targetType: 'user',
            recipientIds: [surgery.leadSurgeon],
            title: `OT Surgery Update (${surgery.status})`,
            message: `${surgery.surgeryCode}: ${surgery.surgeryName} (${surgery.otRoom}, ${surgery.startTime}) is now ${surgery.status}.`,
            priority: 'Important',
            actionUrl: '/doctor/dashboard'
          });
        }
      }
    }

    res.status(200).json({ success: true, message: 'OT schedule updated.', surgery });
  } catch (error) {
    next(error);
  }
};

exports.deleteSurgery = async (req, res, next) => {
  try {
    const surgery = await SurgerySchedule.findById(req.params.id);
    if (!surgery) return res.status(404).json({ success: false, message: 'Surgery record not found.' });

    const tenantId = getTenantAdminId(req.user);
    if (tenantId && surgery.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (['In Progress', 'Completed'].includes(surgery.status)) {
      return res.status(400).json({ success: false, message: 'Started or completed surgeries cannot be deleted.' });
    }

    await surgery.deleteOne();
    res.status(200).json({ success: true, message: 'Surgery schedule removed.' });
  } catch (error) {
    next(error);
  }
};
