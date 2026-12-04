const EmergencyCase = require('../models/EmergencyCase');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);

exports.getEmergencyCases = async (req, res, next) => {
  try {
    const { triageLevel, status, search } = req.query;
    const query = {};

    if (req.user.role === 'admin') {
      query.hospitalAdmin = req.user.id;
    } else if (req.user.role === 'doctor') {
      const tenantId = getTenantAdminId(req.user);
      if (tenantId) query.hospitalAdmin = tenantId;
      query.assignedDoctor = req.user.id;
    }

    if (triageLevel && triageLevel !== 'All') query.triageLevel = triageLevel;
    if (status && status !== 'All') query.status = status;
    if (search) {
      query.$or = [
        { patientName: { $regex: search, $options: 'i' } },
        { caseNumber: { $regex: search, $options: 'i' } },
        { chiefComplaint: { $regex: search, $options: 'i' } }
      ];
    }

    const cases = await EmergencyCase.find(query)
      .populate('assignedDoctor', 'name email')
      .populate('patient', 'name email phone')
      .sort({ arrivalTime: -1 });

    res.status(200).json({ success: true, count: cases.length, cases });
  } catch (error) {
    next(error);
  }
};

exports.createEmergencyCase = async (req, res, next) => {
  try {
    const { patientName, patientPhone, patientId, age, gender, triageLevel, chiefComplaint, vitals, assignedDoctor, notes } = req.body;
    if (!patientName || !chiefComplaint) {
      return res.status(400).json({ success: false, message: 'Patient name and chief complaint are required.' });
    }

    const tenantId = getTenantAdminId(req.user);
    const caseNumber = `ER-${Date.now().toString().slice(-6)}`;

    const newCase = await EmergencyCase.create({
      caseNumber,
      patientName: patientName.trim(),
      patientPhone: patientPhone || '',
      patient: patientId || null,
      age: age || null,
      gender: gender || 'Not Specified',
      triageLevel: triageLevel || 'Urgent',
      chiefComplaint: chiefComplaint.trim(),
      vitals: vitals || {},
      assignedDoctor: assignedDoctor || null,
      notes: notes || '',
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    res.status(201).json({ success: true, message: 'Emergency case registered.', case: newCase });
  } catch (error) {
    next(error);
  }
};

exports.updateEmergencyCase = async (req, res, next) => {
  try {
    const erCase = await EmergencyCase.findById(req.params.id);
    if (!erCase) return res.status(404).json({ success: false, message: 'Emergency case not found.' });

    if (req.user.role === 'admin' && erCase.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    const fields = ['triageLevel', 'status', 'assignedDoctor', 'vitals', 'notes'];
    fields.forEach((f) => {
      if (req.body[f] !== undefined) erCase[f] = req.body[f];
    });

    await erCase.save();
    res.status(200).json({ success: true, message: 'Emergency case updated.', case: erCase });
  } catch (error) {
    next(error);
  }
};

exports.deleteEmergencyCase = async (req, res, next) => {
  try {
    const erCase = await EmergencyCase.findById(req.params.id);
    if (!erCase) return res.status(404).json({ success: false, message: 'Emergency case not found.' });

    if (req.user.role === 'admin' && erCase.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    await erCase.deleteOne();
    res.status(200).json({ success: true, message: 'Emergency case removed.' });
  } catch (error) {
    next(error);
  }
};
