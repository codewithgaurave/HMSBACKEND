const NursingNote = require('../models/NursingNote');
const NursingDutyRoster = require('../models/NursingDutyRoster');
const User = require('../models/User');
const Bed = require('../models/Bed');
const Department = require('../models/Department');
const AuditLog = require('../models/AuditLog');
const mongoose = require('mongoose');
const Appointment = require('../models/Appointment');
const { getNurseAssignments } = require('../utils/nursingAssignments');
const { notifySafe } = require('../utils/pushNotification');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);

exports.getNursingNotes = async (req, res, next) => {
  try {
    const { shift, patientId, taskStatus, page = 1, limit = 50 } = req.query;
    const query = {};
    if (req.user.role === 'admin') query.hospitalAdmin = req.user.id;
    else if (req.user.role === 'nurse') {
      query.hospitalAdmin = getTenantAdminId(req.user);
      query.nurse = req.user.id;
    } else if (req.user.role === 'doctor') {
      query.hospitalAdmin = getTenantAdminId(req.user);
      if (req.user.hospitalAdmin) {
        query.hospitalAdmin = req.user.hospitalAdmin;
      }
      const patientIds = await Appointment.find({ doctor: req.user.id }).distinct('patient');
      query.patient = { $in: patientIds };
    }
    else if (req.user.role === 'patient') query.patient = req.user.id;

    if (shift && shift !== 'All') query.shift = shift;
    if (patientId && req.user.role === 'patient') {
      if (patientId.toString() !== req.user.id) {
        return res.status(403).json({ success: false, message: 'You can only view your own nursing records.' });
      }
      query.patient = req.user.id;
    } else if (patientId && req.user.role === 'doctor') {
      const authorized = query.patient?.$in?.some((id) => id.toString() === patientId.toString());
      if (!authorized) {
        return res.status(403).json({ success: false, message: 'No authorized clinical relationship with this patient.' });
      }
      query.patient = patientId;
    } else if (patientId) {
      query.patient = patientId;
    }
    if (taskStatus && taskStatus !== 'All') query.taskStatus = taskStatus;

    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(limit) || 50));
    const total = await NursingNote.countDocuments(query);
    const notes = await NursingNote.find(query)
      .populate('patient', 'name email phone')
      .populate('nurse', 'name email')
      .sort({ createdAt: -1 })
      .skip((pageNumber - 1) * pageSize)
      .limit(pageSize);
    res.status(200).json({ success: true, count: total, page: pageNumber, totalPages: Math.ceil(total / pageSize), notes });
  } catch (error) {
    next(error);
  }
};

exports.createNursingNote = async (req, res, next) => {
  try {
    const { patientId, nurseId, nurseName, shift, wardBed, vitals, careNotes, careTask, taskStatus, medicationGiven, handoverNotes } = req.body;
    if (!patientId || !mongoose.isValidObjectId(patientId)) {
      return res.status(400).json({ success: false, message: 'A valid patient is required.' });
    }
    if (req.user.role !== 'nurse' && !nurseId && (!nurseName || typeof nurseName !== 'string' || nurseName.trim().length < 2)) {
      return res.status(400).json({ success: false, message: 'Nurse selection or nurse name is required.' });
    }
    if (!careNotes || typeof careNotes !== 'string' || careNotes.trim().length < 3 || careNotes.trim().length > 2000) {
      return res.status(400).json({ success: false, message: 'Care notes must be between 3 and 2000 characters.' });
    }
    if (shift && !['Morning', 'Evening', 'Night'].includes(shift)) {
      return res.status(400).json({ success: false, message: 'Invalid nursing shift.' });
    }
    if (taskStatus && !['Pending', 'In Progress', 'Completed'].includes(taskStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid care task status.' });
    }

    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }
    const patient = await User.findOne({
      _id: patientId,
      role: 'patient',
      $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
    });
    if (!patient) {
      return res.status(403).json({ success: false, message: 'Patient does not belong to this hospital.' });
    }
    if (req.user.role === 'doctor') {
      const relationship = await Appointment.exists({ doctor: req.user.id, patient: patientId });
      if (!relationship) {
        return res.status(403).json({ success: false, message: 'No authorized clinical relationship with this patient.' });
      }
    }
    if (req.user.role === 'nurse') {
      const assignments = await getNurseAssignments(req.user.id, tenantId);
      const isAssigned = assignments.some((assignment) =>
        assignment.patients.some((bed) => bed.currentPatient._id.toString() === patientId)
      );
      if (!isAssigned) {
        return res.status(403).json({
          success: false,
          message: 'You can only document patients assigned to your active duty ward. Ask your admin to assign your shift and ward.'
        });
      }
    }

    let assignedNurseId = req.user.role === 'nurse' ? req.user.id : null;
    let resolvedNurseName = typeof nurseName === 'string' ? nurseName.trim() : '';

    if (req.user.role === 'nurse') {
      if (!resolvedNurseName) {
        const currentNurse = await User.findById(req.user.id).select('name');
        resolvedNurseName = currentNurse?.name || 'Nurse';
      }
    } else if (nurseId) {
      if (!mongoose.isValidObjectId(nurseId)) {
        return res.status(400).json({ success: false, message: 'Invalid nurse identifier.' });
      }
      const nurseRecord = await User.findOne({
        _id: nurseId,
        role: 'nurse',
        status: 'active',
        $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
      });
      if (!nurseRecord) {
        return res.status(403).json({ success: false, message: 'Selected nurse is outside this hospital or inactive.' });
      }
      assignedNurseId = nurseRecord._id;
      resolvedNurseName = nurseRecord.name;
    }

    if (!resolvedNurseName || resolvedNurseName.length < 2) {
      return res.status(400).json({ success: false, message: 'A valid nurse selection is required.' });
    }

    const note = await NursingNote.create({
      patient: patientId,
      nurse: assignedNurseId,
      nurseName: resolvedNurseName,
      shift: shift || 'Morning',
      wardBed: typeof wardBed === 'string' ? wardBed.trim().slice(0, 100) : '',
      vitals: {
        bp: vitals?.bp?.toString().trim().slice(0, 30) || '',
        temp: vitals?.temp?.toString().trim().slice(0, 30) || '',
        pulse: vitals?.pulse?.toString().trim().slice(0, 30) || '',
        spo2: vitals?.spo2?.toString().trim().slice(0, 30) || '',
        respiratoryRate: vitals?.respiratoryRate?.toString().trim().slice(0, 30) || '',
        weight: vitals?.weight?.toString().trim().slice(0, 30) || '',
        recordedAt: new Date()
      },
      careNotes: careNotes.trim(),
      careTask: typeof careTask === 'string' ? careTask.trim().slice(0, 300) : '',
      taskStatus: taskStatus || 'Pending',
      medicationGiven: typeof medicationGiven === 'string' ? medicationGiven.trim().slice(0, 300) : '',
      handoverNotes: typeof handoverNotes === 'string' ? handoverNotes.trim().slice(0, 1000) : '',
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    await AuditLog.create({
      action: 'NURSING_CARE_RECORDED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'NursingNote',
      targetId: note._id.toString(),
      details: { patient: patientId, shift, taskStatus: note.taskStatus }
    });

    res.status(201).json({ success: true, message: 'Nursing note recorded.', note });
  } catch (error) {
    next(error);
  }
};

exports.deleteNursingNote = async (req, res, next) => {
  try {
    const note = await NursingNote.findById(req.params.id);
    if (!note) return res.status(404).json({ success: false, message: 'Nursing note not found.' });
    if (req.user.role === 'admin' && note.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (req.user.role === 'nurse' && note.nurse?.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'You can only delete nursing records created by you.' });
    }
    await note.deleteOne();
    res.status(200).json({ success: true, message: 'Nursing note deleted.' });
  } catch (error) {
    next(error);
  }
};

exports.updateNursingNote = async (req, res, next) => {
  try {
    const note = await NursingNote.findById(req.params.id);
    if (!note) return res.status(404).json({ success: false, message: 'Nursing note not found.' });
    const tenantId = getTenantAdminId(req.user);
    if (tenantId && note.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (req.user.role === 'doctor') {
      const relationship = await Appointment.exists({ doctor: req.user.id, patient: note.patient });
      if (!relationship) {
        return res.status(403).json({ success: false, message: 'No authorized clinical relationship with this patient.' });
      }
    }
    if (req.user.role === 'nurse' && note.nurse?.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'You can only update nursing records created by you.' });
    }

    const allowed = ['nurseName', 'shift', 'wardBed', 'careNotes', 'careTask', 'taskStatus', 'medicationGiven', 'handoverNotes', 'vitals'];
    for (const field of allowed) {
      if (req.body[field] === undefined) continue;
      if (field === 'shift' && !['Morning', 'Evening', 'Night'].includes(req.body[field])) {
        return res.status(400).json({ success: false, message: 'Invalid nursing shift.' });
      }
      if (field === 'taskStatus' && !['Pending', 'In Progress', 'Completed'].includes(req.body[field])) {
        return res.status(400).json({ success: false, message: 'Invalid care task status.' });
      }
      if (field === 'taskStatus' && req.body[field] !== note.taskStatus) {
        const allowedTransitions = {
          Pending: ['In Progress', 'Completed'],
          'In Progress': ['Pending', 'Completed'],
          Completed: []
        };
        if (!allowedTransitions[note.taskStatus].includes(req.body[field])) {
          return res.status(400).json({
            success: false,
            message: `Care task cannot transition from ${note.taskStatus} to ${req.body[field]}`
          });
        }
      }
      if (field === 'careNotes' && (typeof req.body[field] !== 'string' || req.body[field].trim().length < 3)) {
        return res.status(400).json({ success: false, message: 'Care notes must be at least 3 characters.' });
      }
      note[field] = req.body[field];
    }
    await note.save();

    await AuditLog.create({
      action: 'NURSING_CARE_UPDATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'NursingNote',
      targetId: note._id.toString(),
      details: { patient: note.patient, taskStatus: note.taskStatus }
    });

    res.status(200).json({ success: true, message: 'Nursing record updated.', note });
  } catch (error) {
    next(error);
  }
};

exports.getDutyRoster = async (req, res, next) => {
  try {
    const { dutyDate, shift } = req.query;
    const tenantId = getTenantAdminId(req.user);
    const query = {};
    if (tenantId) query.hospitalAdmin = tenantId;
    if (shift && shift !== 'All') query.shift = shift;
    if (req.user.role === 'nurse') query.nurse = req.user.id;
    if (dutyDate) {
      const start = new Date(dutyDate);
      start.setHours(0, 0, 0, 0);
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      query.dutyDate = { $gte: start, $lt: end };
    }
    const roster = await NursingDutyRoster.find(query)
      .populate('nurse', 'name email')
      .populate('department', 'name code')
      .sort({ dutyDate: 1, shift: 1 });
    res.status(200).json({ success: true, count: roster.length, roster });
  } catch (error) {
    next(error);
  }
};

exports.getMyAssignments = async (req, res, next) => {
  try {
    const assignments = await getNurseAssignments(
      req.user.id,
      getTenantAdminId(req.user),
      req.query.dutyDate
    );
    res.status(200).json({ success: true, assignments });
  } catch (error) {
    next(error);
  }
};

exports.createDutyRoster = async (req, res, next) => {
  try {
    const { nurseId, nurseName, department, ward, shift, dutyDate, status, handoverNotes } = req.body;
    if (!nurseId || !mongoose.isValidObjectId(nurseId)) {
      return res.status(400).json({ success: false, message: 'A valid nurse is required.' });
    }
    if (!ward || typeof ward !== 'string' || !Bed.schema.path('wardType').enumValues.includes(ward.trim())) {
      return res.status(400).json({ success: false, message: 'Select a valid ward type.' });
    }
    if (!shift || !['Morning', 'Evening', 'Night'].includes(shift)) {
      return res.status(400).json({ success: false, message: 'A valid shift is required.' });
    }
    if (!dutyDate || Number.isNaN(new Date(dutyDate).getTime())) {
      return res.status(400).json({ success: false, message: 'A valid duty date is required.' });
    }
    const date = new Date(dutyDate);
    date.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (date < today) {
      return res.status(400).json({ success: false, message: 'Duty date cannot be in the past.' });
    }
    if (status && !['Scheduled', 'Present', 'Absent', 'Leave', 'Completed'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid duty status.' });
    }
    if (status && status !== 'Scheduled') {
      return res.status(400).json({ success: false, message: 'New roster entries must start with Scheduled status.' });
    }
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });

    const nurse = await User.findOne({
      _id: nurseId,
      role: 'nurse',
      status: 'active',
      $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
    });
    if (!nurse) return res.status(403).json({ success: false, message: 'Nurse is outside this hospital or inactive.' });

    if (department) {
      const departmentRecord = await Department.findOne({
        _id: department,
        $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
      });
      if (!departmentRecord) {
        return res.status(403).json({ success: false, message: 'Department is outside this hospital.' });
      }
    }

    const roster = await NursingDutyRoster.create({
      nurse: nurse._id,
      nurseName: nurseName?.trim() || nurse.name,
      department: department || null,
      ward: typeof ward === 'string' ? ward.trim().slice(0, 100) : '',
      shift,
      dutyDate: date,
      status: status || 'Scheduled',
      handoverNotes: typeof handoverNotes === 'string' ? handoverNotes.trim().slice(0, 1000) : '',
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    notifySafe({
      hospitalAdminId: tenantId,
      senderId: req.user.id,
      senderName: req.user.name || 'Nursing Admin',
      senderRole: req.user.role,
      targetType: 'user',
      recipientIds: [nurse._id],
      title: `Duty Roster Assigned: ${roster.ward}`,
      message: `${roster.shift} shift scheduled on ${date.toLocaleDateString('en-IN')} for ${roster.ward} ward.`,
      priority: 'Important',
      actionUrl: '/nurse/roster'
    });

    res.status(201).json({ success: true, message: 'Duty roster added.', roster });
  } catch (error) {
    if (error?.code === 11000) return res.status(400).json({ success: false, message: 'This nurse already has a roster entry for the same shift and date.' });
    next(error);
  }
};

exports.updateDutyRoster = async (req, res, next) => {
  try {
    const roster = await NursingDutyRoster.findById(req.params.id);
    if (!roster) return res.status(404).json({ success: false, message: 'Duty roster not found.' });
    const tenantId = getTenantAdminId(req.user);
    if (tenantId && roster.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (req.user.role === 'nurse' && roster.nurse.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'You can only update your own duty roster entry.' });
    }
    if (req.body.status && !['Scheduled', 'Present', 'Absent', 'Leave', 'Completed'].includes(req.body.status)) {
      return res.status(400).json({ success: false, message: 'Invalid duty status.' });
    }
    if (req.body.status && req.body.status !== roster.status) {
      const allowedTransitions = {
        Scheduled: ['Present', 'Absent', 'Leave', 'Completed'],
        Present: ['Absent', 'Leave', 'Completed'],
        Absent: [],
        Leave: [],
        Completed: []
      };
      if (!allowedTransitions[roster.status].includes(req.body.status)) {
        return res.status(400).json({
          success: false,
          message: `Duty roster cannot transition from ${roster.status} to ${req.body.status}.`
        });
      }
      roster.status = req.body.status;
    }
    if (req.body.handoverNotes !== undefined) roster.handoverNotes = String(req.body.handoverNotes).trim().slice(0, 1000);
    await roster.save();
    if (roster.hospitalAdmin && req.body.status && req.user.id !== roster.nurse.toString()) {
      notifySafe({
        hospitalAdminId: roster.hospitalAdmin,
        senderId: req.user.id,
        senderName: req.user.name || 'Nursing Admin',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [roster.nurse],
        title: `Duty Roster Updated (${roster.status})`,
        message: `Your ${roster.shift} shift for ${roster.ward} ward was marked ${roster.status}.`,
        priority: 'Normal',
        actionUrl: '/nurse/roster'
      });
    }
    res.status(200).json({ success: true, message: 'Duty roster updated.', roster });
  } catch (error) {
    next(error);
  }
};

exports.deleteDutyRoster = async (req, res, next) => {
  try {
    const roster = await NursingDutyRoster.findById(req.params.id);
    if (!roster) return res.status(404).json({ success: false, message: 'Duty roster not found.' });
    const tenantId = getTenantAdminId(req.user);
    if (tenantId && roster.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    await roster.deleteOne();
    res.status(200).json({ success: true, message: 'Duty roster deleted.' });
  } catch (error) {
    next(error);
  }
};
