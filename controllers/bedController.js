const Bed = require('../models/Bed');
const BedAllocationHistory = require('../models/BedAllocationHistory');
const Department = require('../models/Department');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const mongoose = require('mongoose');
const MedicalRecord = require('../models/MedicalRecord');
const HospitalCertificate = require('../models/HospitalCertificate');
const LabRequest = require('../models/LabRequest');
const RadiologyOrder = require('../models/RadiologyOrder');
const Prescription = require('../models/Prescription');
const NursingNote = require('../models/NursingNote');
const PatientProfile = require('../models/PatientProfile');
const { notifySafe } = require('../utils/pushNotification');

const generateDischargeCertNumber = () => {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = Math.floor(1000 + Math.random() * 9000);
  return `CERT-DSC-${datePart}-${randPart}`;
};

const authorizeBedDischargeAccess = (bed, user) => {
  if (user.role === 'admin' && bed.hospitalAdmin?.toString() !== user.id) {
    return 'Bed belongs to another hospital.';
  }
  if (user.role === 'staff') {
    const tenantId = user.hospitalAdmin || user.createdBy;
    if (!tenantId || bed.hospitalAdmin?.toString() !== tenantId.toString()) {
      return 'Bed belongs to another hospital.';
    }
  }
  if (user.role === 'doctor') {
    const tenantId = user.hospitalAdmin || user.createdBy;
    if (tenantId && bed.hospitalAdmin?.toString() !== tenantId.toString()) {
      return 'Bed belongs to another hospital.';
    }
    if (bed.attendingDoctor?.toString() !== user.id) {
      return 'You can only discharge patients assigned to you.';
    }
  }
  return null;
};

const collectPatientIpdContext = async (bed) => {
  const patientId = bed.currentPatient?._id || bed.currentPatient;
  if (!patientId) {
    return {
      admissionDiagnosis: bed.admissionReason || '',
      investigationsSummary: '',
      medicationsSummary: '',
      treatmentGiven: '',
      counts: { labCount: 0, radiologyCount: 0, prescriptionCount: 0, nursingCount: 0 },
      patientAge: '',
      patientGender: '',
      patientAddress: ''
    };
  }

  const staySince = bed.admissionDate || bed.checkInTime || null;
  const stayFilter = staySince ? { createdAt: { $gte: new Date(new Date(staySince).getTime() - 24 * 60 * 60 * 1000) } } : {};

  const [profile, labRequests, radiologyOrders, prescriptions, nursingNotes] = await Promise.all([
    PatientProfile.findOne({ user: patientId }).lean(),
    LabRequest.find({ patient: patientId, ...stayFilter }).populate('labTest', 'testName category').sort({ createdAt: -1 }).limit(25).lean(),
    RadiologyOrder.find({ patient: patientId, ...stayFilter }).sort({ createdAt: -1 }).limit(25).lean(),
    Prescription.find({ patient: patientId, ...stayFilter }).sort({ createdAt: -1 }).limit(15).lean(),
    NursingNote.find({ patient: patientId, ...stayFilter }).sort({ createdAt: -1 }).limit(25).lean()
  ]);

  let patientAge = '';
  if (profile?.dateOfBirth) {
    const years = Math.floor((Date.now() - new Date(profile.dateOfBirth).getTime()) / (365.25 * 24 * 60 * 60 * 1000));
    if (years >= 0 && years < 140) patientAge = `${years} yrs`;
  }

  const labLines = labRequests.map((lr) => {
    const name = lr.labTest?.testName || 'Lab Test';
    return `• Lab: ${name} (${lr.status})`;
  });
  const radLines = radiologyOrders.map((ro) => {
    const imp = ro.impression ? ` — Impression: ${ro.impression}` : '';
    return `• ${ro.modality}: ${ro.bodyPart} (${ro.status})${imp}`;
  });

  const medLines = [];
  prescriptions.forEach((rx) => {
    (rx.medications || []).forEach((m) => {
      medLines.push(`• ${m.medicineName} ${m.dosage} — ${m.frequency} (${m.duration})${m.instructions ? ` [${m.instructions}]` : ''}`);
    });
  });
  nursingNotes.forEach((nn) => {
    if (nn.medicationGiven?.trim()) {
      medLines.push(`• Nursing Log (${nn.shift}): ${nn.medicationGiven.trim()}`);
    }
  });

  const careLines = nursingNotes
    .filter((nn) => nn.careNotes?.trim())
    .slice(0, 8)
    .map((nn) => `• ${nn.shift} Shift: ${nn.careNotes.trim()}`);

  const latestDiagnosis = prescriptions[0]?.diagnosis || bed.admissionReason || '';

  return {
    admissionDiagnosis: bed.admissionReason || '',
    finalDiagnosis: latestDiagnosis,
    investigationsSummary: [...labLines, ...radLines].join('\n'),
    medicationsSummary: medLines.join('\n'),
    treatmentGiven: careLines.join('\n'),
    counts: {
      labCount: labRequests.length,
      radiologyCount: radiologyOrders.length,
      prescriptionCount: prescriptions.length,
      nursingCount: nursingNotes.length
    },
    patientAge,
    patientGender: profile?.gender && profile.gender !== 'Not Specified' ? profile.gender : '',
    patientAddress: profile?.address || ''
  };
};

// @desc    Get all beds with department, status, wardType filters & pagination
// @route   GET /api/beds
// @access  Private (Admin, Doctor)
exports.getBeds = async (req, res, next) => {
  try {
    const { department, status, wardType, search, page = 1, limit = 50 } = req.query;

    const query = {};

    // Multi-tenant SaaS: Admin & Staff see beds of their hospital
    if (req.user && (req.user.role === 'admin' || req.user.role === 'staff')) {
      const tenantId = req.user.role === 'admin' ? req.user.id : (req.user.hospitalAdmin || req.user.createdBy);
      if (tenantId) {
        query.$or = [
          { hospitalAdmin: tenantId },
          { createdBy: tenantId }
        ];
      }
    } else if (req.user && req.user.role === 'doctor') {
      const tenantId = req.user.hospitalAdmin || req.user.createdBy;
      if (tenantId) {
        query.$and = [
          { $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }] },
          { $or: [{ status: 'available' }, { attendingDoctor: req.user.id }] }
        ];
      }
    }

    if (department && department !== 'all') {
      query.department = department;
    }

    if (status && status !== 'all') {
      query.status = status;
    }

    if (wardType && wardType !== 'all') {
      query.wardType = wardType;
    }

    if (search) {
      const searchCond = {
        $or: [
          { bedNumber: { $regex: search, $options: 'i' } },
          { roomNumber: { $regex: search, $options: 'i' } },
          { patientName: { $regex: search, $options: 'i' } }
        ]
      };
      if (query.$or) {
        query.$and = [{ $or: query.$or }, searchCond];
        delete query.$or;
      } else {
        query.$or = searchCond.$or;
      }
    }

    const skip = (Number(page) - 1) * Number(limit);
    const totalBeds = await Bed.countDocuments(query);
    const beds = await Bed.find(query)
      .populate('department', 'name code location')
      .populate('currentPatient', 'name email phone')
      .populate('attendingDoctor', 'name email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit));

    // Calculate aggregated overview stats for current tenant
    const tenantStaffId = req.user?.role === 'staff' ? (req.user.hospitalAdmin || req.user.createdBy) : null;
    const baseTenantQuery =
      req.user && req.user.role === 'admin'
        ? { $or: [{ hospitalAdmin: req.user.id }, { createdBy: req.user.id }] }
        : tenantStaffId
          ? { $or: [{ hospitalAdmin: tenantStaffId }, { createdBy: tenantStaffId }] }
          : req.user && req.user.role === 'doctor' && (req.user.hospitalAdmin || req.user.createdBy)
            ? { $or: [{ hospitalAdmin: req.user.hospitalAdmin || req.user.createdBy }, { createdBy: req.user.hospitalAdmin || req.user.createdBy }] }
            : {};
    const totalCount = await Bed.countDocuments(baseTenantQuery);
    const availableCount = await Bed.countDocuments({ ...baseTenantQuery, status: 'available' });
    const occupiedCount = await Bed.countDocuments({ ...baseTenantQuery, status: 'occupied' });
    const maintenanceCount = await Bed.countDocuments({ ...baseTenantQuery, status: 'maintenance' });

    res.status(200).json({
      success: true,
      total: totalBeds,
      page: Number(page),
      totalPages: Math.ceil(totalBeds / Number(limit)),
      stats: {
        total: totalCount,
        available: availableCount,
        occupied: occupiedCount,
        maintenance: maintenanceCount
      },
      beds
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get department-wise bed summary statistics
// @route   GET /api/beds/summary
// @access  Private (Admin, Doctor)
exports.getDepartmentBedSummary = async (req, res, next) => {
  try {
    const deptQuery = { status: 'active' };
    const bedScope = {};
    if (req.user && (req.user.role === 'admin' || req.user.role === 'staff')) {
      const tenantId = req.user.role === 'admin' ? req.user.id : (req.user.hospitalAdmin || req.user.createdBy);
      if (tenantId) {
        deptQuery.$or = [{ hospitalAdmin: tenantId }, { createdBy: tenantId }];
        bedScope.$or = [{ hospitalAdmin: tenantId }, { createdBy: tenantId }];
      }
    } else if (req.user && req.user.role === 'doctor') {
      const tenantId = req.user.hospitalAdmin || req.user.createdBy;
      if (tenantId) {
        deptQuery.$or = [{ hospitalAdmin: tenantId }, { createdBy: tenantId }];
        bedScope.$or = [{ hospitalAdmin: tenantId }, { createdBy: tenantId }];
      }
    }

    const departments = await Department.find(deptQuery).select('name code location');

    const summary = await Promise.all(
      departments.map(async (dept) => {
        const total = await Bed.countDocuments({ department: dept._id, ...bedScope });
        const available = await Bed.countDocuments({ department: dept._id, status: 'available', ...bedScope });
        const occupied = await Bed.countDocuments({ department: dept._id, status: 'occupied', ...bedScope });
        const maintenance = await Bed.countDocuments({ department: dept._id, status: 'maintenance', ...bedScope });

        return {
          departmentId: dept._id,
          name: dept.name,
          code: dept.code,
          location: dept.location,
          total,
          available,
          occupied,
          maintenance,
          occupancyRate: total > 0 ? Math.round((occupied / total) * 100) : 0
        };
      })
    );

    res.status(200).json({
      success: true,
      summary
    });
  } catch (error) {
    next(error);
  }
};

// Helper to extract clean ward prefix
const getWardCode = (wardType = '') => {
  const map = {
    'ICU': 'ICU',
    'HDU': 'HDU',
    'CCU': 'CCU',
    'NICU': 'NICU',
    'Emergency': 'EMR',
    'General Ward': 'GEN',
    'Semi-Private': 'SPV',
    'Private Deluxe': 'DLX',
    'Post-Op Recovery': 'REC',
    'Maternity': 'MAT'
  };
  return map[wardType] || 'BED';
};

// @desc    Generate next auto bed code for a given department & ward
// @route   GET /api/beds/next-number
// @access  Private (Admin)
exports.getNextBedNumber = async (req, res, next) => {
  try {
    const { department, wardType } = req.query;
    if (!department) {
      return res.status(400).json({ success: false, message: 'Department ID is required.' });
    }

    const dept = await Department.findById(department);
    if (!dept) {
      return res.status(404).json({ success: false, message: 'Department not found.' });
    }
    const tenantId = req.user.role === 'admin' ? req.user.id : (req.user.hospitalAdmin || req.user.createdBy);
    if (
      ['admin', 'staff'].includes(req.user.role) &&
      (!tenantId ||
        (dept.hospitalAdmin?.toString() !== tenantId.toString() &&
          dept.createdBy?.toString() !== tenantId.toString()))
    ) {
      return res.status(403).json({ success: false, message: 'Department belongs to another hospital.' });
    }

    const deptCode = (dept.code || dept.name.substring(0, 4)).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const wardCode = getWardCode(wardType);
    const prefix = `${deptCode}-${wardCode}`;

    // Count existing beds matching prefix in this department
    const totalMatching = await Bed.countDocuments({
      department: dept._id,
      bedNumber: { $regex: `^${prefix}-`, $options: 'i' }
    });

    let nextSeq = totalMatching + 1;
    let candidateNumber = `${prefix}-${String(nextSeq).padStart(2, '0')}`;

    // Ensure uniqueness
    while (await Bed.findOne({ department: dept._id, bedNumber: candidateNumber })) {
      nextSeq++;
      candidateNumber = `${prefix}-${String(nextSeq).padStart(2, '0')}`;
    }

    res.status(200).json({
      success: true,
      bedNumber: candidateNumber,
      prefix,
      sequence: nextSeq
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Create new Bed under a Department
// @route   POST /api/beds
// @access  Private (Admin)
exports.createBed = async (req, res, next) => {
  try {
    let {
      bedNumber,
      department,
      wardType,
      roomNumber,
      floor,
      dailyCharge,
      status,
      notes
    } = req.body;

    if (!department) {
      return res.status(400).json({
        success: false,
        message: 'Department is required.'
      });
    }

    const tenantId = req.user
      ? (req.user.role === 'admin' ? req.user.id : (req.user.hospitalAdmin || req.user.createdBy))
      : null;

    // SuperAdmin Quotas & Permissions Check for Hospital Tenant (Admin / Staff)
    if (req.user && ['admin', 'staff'].includes(req.user.role)) {
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant is not assigned for this user.' });
      }
      const adminUser = await User.findById(tenantId);
      if (adminUser) {
        if (adminUser.permissions?.canManageBeds === false) {
          return res.status(403).json({
            success: false,
            message: 'Permission denied: Super Administrator has restricted your permission to add hospital beds.'
          });
        }
        const maxBeds = adminUser.quotas?.maxBeds ?? 100;
        const currentCount = await Bed.countDocuments({
          $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
        });
        if (maxBeds > 0 && currentCount >= maxBeds) {
          return res.status(403).json({
            success: false,
            quotaExceeded: true,
            resourceType: 'beds',
            resourceLabel: 'Hospital Beds',
            currentUsage: currentCount,
            currentLimit: maxBeds,
            message: `Bed quota limit reached (${currentCount}/${maxBeds}). Please submit a quota extension request to the Super Administrator.`
          });
        }
      }
    }

    const deptExists = await Department.findById(department);
    if (!deptExists) {
      return res.status(404).json({
        success: false,
        message: 'Selected department does not exist.'
      });
    }
    if (
      req.user &&
      ['admin', 'staff'].includes(req.user.role) &&
      deptExists.hospitalAdmin?.toString() !== tenantId.toString() &&
      deptExists.createdBy?.toString() !== tenantId.toString()
    ) {
      return res.status(403).json({ success: false, message: 'Department belongs to another hospital.' });
    }

    // If bedNumber not provided, auto generate based on department & ward
    if (!bedNumber || !bedNumber.trim()) {
      const deptCode = (deptExists.code || deptExists.name.substring(0, 4)).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const wardCode = getWardCode(wardType);
      const prefix = `${deptCode}-${wardCode}`;

      const totalMatching = await Bed.countDocuments({
        department: deptExists._id,
        bedNumber: { $regex: `^${prefix}-`, $options: 'i' }
      });

      let nextSeq = totalMatching + 1;
      bedNumber = `${prefix}-${String(nextSeq).padStart(2, '0')}`;
      while (await Bed.findOne({ department: deptExists._id, bedNumber })) {
        nextSeq++;
        bedNumber = `${prefix}-${String(nextSeq).padStart(2, '0')}`;
      }
    }

    // Check duplicate bed in this department
    const existing = await Bed.findOne({
      department,
      bedNumber: bedNumber.trim().toUpperCase()
    });

    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Bed "${bedNumber.trim().toUpperCase()}" already exists in department "${deptExists.name}".`
      });
    }

    const bed = await Bed.create({
      bedNumber: bedNumber.trim().toUpperCase(),
      department,
      wardType: wardType || 'General Ward',
      roomNumber: roomNumber ? roomNumber.trim() : '',
      floor: floor ? floor.trim() : 'Ground Floor',
      dailyCharge: dailyCharge !== undefined ? Number(dailyCharge) : 1000,
      status: status || 'available',
      notes: notes ? notes.trim() : '',
      hospitalAdmin: tenantId || (req.user ? req.user.id : null),
      createdBy: req.user ? req.user.id : null
    });

    await bed.populate('department', 'name code location');

    await AuditLog.create({
      action: 'BED_CREATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Bed',
      targetId: bed._id.toString(),
      details: {
        bedNumber: bed.bedNumber,
        department: deptExists.name,
        wardType: bed.wardType,
        dailyCharge: bed.dailyCharge
      }
    });

    res.status(201).json({
      success: true,
      message: `Bed ${bed.bedNumber} created successfully in ${deptExists.name}.`,
      bed
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update Bed details
// @route   PUT /api/beds/:id
// @access  Private (Admin)
exports.updateBed = async (req, res, next) => {
  try {
    const {
      bedNumber,
      department,
      wardType,
      roomNumber,
      floor,
      dailyCharge,
      status,
      patientName,
      notes
    } = req.body;

    const bed = await Bed.findById(req.params.id);
    if (!bed) {
      return res.status(404).json({ success: false, message: 'Bed not found.' });
    }
    if (['admin', 'staff', 'doctor'].includes(req.user.role)) {
      const tenantId = req.user.role === 'admin' ? req.user.id : (req.user.hospitalAdmin || req.user.createdBy);
      if (!tenantId || bed.hospitalAdmin?.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Bed belongs to another hospital.' });
      }
    }

    if (department && department !== bed.department.toString()) {
      const deptExists = await Department.findById(department);
      if (!deptExists) {
        return res.status(404).json({ success: false, message: 'New department not found.' });
      }
      bed.department = department;
    }

    if (bedNumber) {
      const duplicate = await Bed.findOne({
        _id: { $ne: bed._id },
        department: bed.department,
        bedNumber: bedNumber.trim().toUpperCase()
      });
      if (duplicate) {
        return res.status(400).json({
          success: false,
          message: `Bed number "${bedNumber.trim().toUpperCase()}" already exists in this department.`
        });
      }
      bed.bedNumber = bedNumber.trim().toUpperCase();
    }

    if (wardType) bed.wardType = wardType;
    if (roomNumber !== undefined) bed.roomNumber = roomNumber.trim();
    if (floor !== undefined) bed.floor = floor.trim();
    if (dailyCharge !== undefined) bed.dailyCharge = Number(dailyCharge);
    if (status) bed.status = status;
    if (patientName !== undefined) bed.patientName = patientName.trim();
    if (notes !== undefined) bed.notes = notes.trim();

    await bed.save();
    await bed.populate('department', 'name code location');

    res.status(200).json({
      success: true,
      message: `Bed ${bed.bedNumber} updated successfully.`,
      bed
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Quick toggle bed status (e.g. available <-> occupied <-> maintenance)
// @route   PATCH /api/beds/:id/status
// @access  Private (Admin, Doctor)
exports.updateBedStatus = async (req, res, next) => {
  try {
    const { status, patientName } = req.body;
    if (!status || !['available', 'occupied', 'maintenance', 'reserved'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status provided.' });
    }

    const bed = await Bed.findById(req.params.id);
    if (!bed) {
      return res.status(404).json({ success: false, message: 'Bed not found.' });
    }
    if (req.user.role === 'admin' && bed.hospitalAdmin?.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Bed belongs to another hospital.' });
    }
    if (req.user.role === 'doctor' || req.user.role === 'staff') {
      const tenantId = req.user.hospitalAdmin || req.user.createdBy;
      if (tenantId && bed.hospitalAdmin?.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Bed belongs to another hospital.' });
      }
    }

    bed.status = status;
    if (status === 'occupied') {
      bed.patientName = patientName ? patientName.trim() : bed.patientName;
      bed.admissionDate = new Date();
    } else if (status === 'available') {
      bed.patientName = '';
      bed.currentPatient = null;
      bed.admissionDate = null;
    }

    await bed.save();
    await bed.populate('department', 'name code location');

    res.status(200).json({
      success: true,
      message: `Bed status changed to ${status}.`,
      bed
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Admit/Check-in patient to a bed
// @route   POST /api/beds/:id/check-in
// @access  Private (Admin, Doctor)
exports.checkInPatient = async (req, res, next) => {
  try {
    const body = req.body;
    const patientId = body.patientId || body.patient;
    const attendingDoctorId = body.attendingDoctorId || body.attendingDoctor;
    const { patientName, patientPhone, doctorName, admissionReason, checkInTime, expectedCheckOutTime } = body;

    const bed = await Bed.findById(req.params.id).populate('department');
    if (!bed) {
      return res.status(404).json({ success: false, message: 'Bed not found.' });
    }
    if (req.user.role === 'admin' && bed.hospitalAdmin?.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Bed belongs to another hospital.' });
    }
    if (req.user.role === 'doctor' || req.user.role === 'staff') {
      const tenantId = req.user.hospitalAdmin || req.user.createdBy;
      if (tenantId && bed.hospitalAdmin?.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Bed belongs to another hospital.' });
      }
    }

    if (patientId && !mongoose.isValidObjectId(patientId)) {
      return res.status(400).json({ success: false, message: 'Invalid patient identifier.' });
    }
    if (attendingDoctorId && !mongoose.isValidObjectId(attendingDoctorId)) {
      return res.status(400).json({ success: false, message: 'Invalid attending doctor identifier.' });
    }
    if (typeof patientName !== 'string' || patientName.trim().length < 2) {
      return res.status(400).json({ success: false, message: 'Patient name is required and must be at least 2 characters.' });
    }
    if (!patientId) {
      return res.status(400).json({ success: false, message: 'A registered patient is required.' });
    }
    if (!attendingDoctorId) {
      return res.status(400).json({ success: false, message: 'An attending doctor is required.' });
    }
    if (admissionReason && (typeof admissionReason !== 'string' || admissionReason.trim().length < 3)) {
      return res.status(400).json({ success: false, message: 'Admission reason must be at least 3 characters.' });
    }

    const checkInDate = checkInTime ? new Date(checkInTime) : new Date();
    const expectedOutDate = expectedCheckOutTime ? new Date(expectedCheckOutTime) : null;
    if (Number.isNaN(checkInDate.getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid admission/check-in time.' });
    }
    if (expectedOutDate && (Number.isNaN(expectedOutDate.getTime()) || expectedOutDate <= checkInDate)) {
      return res.status(400).json({ success: false, message: 'Expected discharge time must be after check-in time.' });
    }
    if (patientId) {
      const patient = await User.findOne({ _id: patientId, role: 'patient', status: 'active' });
      if (!patient) {
        return res.status(404).json({ success: false, message: 'Registered patient not found.' });
      }
      const patientTenant = patient.hospitalAdmin || patient.createdBy;
      if (patientTenant && bed.hospitalAdmin && patientTenant.toString() !== bed.hospitalAdmin.toString()) {
        return res.status(403).json({ success: false, message: 'Patient belongs to another hospital.' });
      }
      if (await BedAllocationHistory.exists({ patient: patientId, status: 'active' })) {
        return res.status(400).json({ success: false, message: 'Patient already has an active IPD admission.' });
      }
    }
    if (attendingDoctorId) {
      const doctor = await User.findOne({ _id: attendingDoctorId, role: 'doctor', status: 'active' });
      if (!doctor) {
        return res.status(404).json({ success: false, message: 'Active attending doctor not found.' });
      }
      const doctorTenant = doctor.hospitalAdmin || doctor.createdBy;
      if (
        doctorTenant &&
        bed.hospitalAdmin &&
        doctorTenant.toString() !== bed.hospitalAdmin.toString()
      ) {
        return res.status(403).json({ success: false, message: 'Attending doctor belongs to another hospital.' });
      }
    }

    if (bed.status === 'occupied') {
      return res.status(400).json({
        success: false,
        message: `Bed ${bed.bedNumber} is already occupied by ${bed.patientName || 'another patient'}.`
      });
    }
    if (!['available', 'reserved'].includes(bed.status)) {
      return res.status(400).json({
        success: false,
        message: `Bed ${bed.bedNumber} is currently in maintenance and cannot accept an admission.`
      });
    }

    if (!patientName || !patientName.trim()) {
      return res.status(400).json({ success: false, message: 'Patient name is required.' });
    }

    // Create Allocation History record
    const history = await BedAllocationHistory.create({
      bed: bed._id,
      bedNumber: bed.bedNumber,
      department: bed.department._id,
      departmentName: bed.department.name,
      patient: patientId || null,
      patientName: patientName.trim(),
      patientPhone: patientPhone ? patientPhone.trim() : '',
      attendingDoctor: attendingDoctorId || null,
      doctorName: doctorName ? doctorName.trim() : '',
      admissionReason: admissionReason ? admissionReason.trim() : '',
      checkInTime: checkInDate,
      expectedCheckOutTime: expectedOutDate,
      dailyCharge: bed.dailyCharge,
      status: 'active',
      allocatedBy: req.user.id,
      hospitalAdmin: bed.hospitalAdmin || (req.user.role === 'admin' ? req.user.id : null)
    });

    // Update Bed state
    bed.status = 'occupied';
    bed.currentPatient = patientId || null;
    bed.patientName = patientName.trim();
    bed.patientPhone = patientPhone ? patientPhone.trim() : '';
    bed.attendingDoctor = attendingDoctorId || null;
    bed.doctorName = doctorName ? doctorName.trim() : '';
    bed.admissionReason = admissionReason ? admissionReason.trim() : '';
    bed.admissionDate = checkInDate;
    bed.checkInTime = checkInDate;
    bed.expectedCheckOutTime = expectedOutDate;
    bed.currentAllocationId = history._id;
    bed.transferredFromBedNumber = '';

    await bed.save();

    await AuditLog.create({
      action: 'PATIENT_BED_CHECKIN',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Bed',
      targetId: bed._id.toString(),
      details: {
        bedNumber: bed.bedNumber,
        department: bed.department.name,
        patientName: bed.patientName,
        checkInTime: bed.checkInTime
      }
    });

    const ipdTenantId = bed.hospitalAdmin || (req.user.role === 'admin' ? req.user.id : null);
    if (ipdTenantId) {
      if (attendingDoctorId) {
        notifySafe({
          hospitalAdminId: ipdTenantId,
          senderId: req.user.id,
          senderName: req.user.name || 'IPD Desk',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [attendingDoctorId],
          title: `New IPD Admission: Bed ${bed.bedNumber}`,
          message: `${bed.patientName} admitted to ${bed.department?.name || bed.wardType || 'Ward'} (${bed.bedNumber}).`,
          priority: 'Important',
          actionUrl: '/doctor/patients'
        });
      }
      if (patientId) {
        notifySafe({
          hospitalAdminId: ipdTenantId,
          senderId: req.user.id,
          senderName: req.user.name || 'IPD Desk',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [patientId],
          title: `IPD Bed Admitted: ${bed.bedNumber}`,
          message: `You have been admitted to ${bed.department?.name || bed.wardType || 'Ward'} (Bed ${bed.bedNumber}) under ${bed.doctorName || 'Attending Doctor'}.`,
          priority: 'Normal',
          actionUrl: '/patient/dashboard'
        });
      }
      notifySafe({
        hospitalAdminId: ipdTenantId,
        senderId: req.user.id,
        senderName: req.user.name || 'IPD Desk',
        senderRole: req.user.role,
        targetType: 'role',
        targetRole: 'nurse',
        title: `New Ward Admission: Bed ${bed.bedNumber}`,
        message: `${bed.patientName} admitted in ${bed.wardType || bed.department?.name || 'Ward'} (Bed ${bed.bedNumber}).`,
        priority: 'Important',
        actionUrl: '/nurse/care'
      });
    }

    res.status(200).json({
      success: true,
      message: `Patient ${patientName} admitted to bed ${bed.bedNumber} successfully.`,
      bed,
      history
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Transfer patient to another bed / room
// @route   POST /api/beds/:id/transfer
// @access  Private (Admin, Doctor)
exports.transferPatient = async (req, res, next) => {
  try {
    const { targetBedId, transferReason } = req.body;

    const sourceBed = await Bed.findById(req.params.id).populate('department');
    if (!sourceBed) {
      return res.status(404).json({ success: false, message: 'Source bed not found.' });
    }
    if (req.user.role === 'admin' && sourceBed.hospitalAdmin?.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Source bed belongs to another hospital.' });
    }
    if (req.user.role === 'staff') {
      const tenantId = req.user.hospitalAdmin || req.user.createdBy;
      if (!tenantId || sourceBed.hospitalAdmin?.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Source bed belongs to another hospital.' });
      }
    }
    if (req.user.role === 'doctor') {
      const tenantId = req.user.hospitalAdmin || req.user.createdBy;
      if (tenantId && sourceBed.hospitalAdmin?.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Source bed belongs to another hospital.' });
      }
      if (sourceBed.attendingDoctor?.toString() !== req.user.id) {
        return res.status(403).json({ success: false, message: 'You can only transfer patients assigned to you.' });
      }
    }

    if (sourceBed.status !== 'occupied') {
      return res.status(400).json({ success: false, message: 'Source bed is currently vacant; no patient to transfer.' });
    }

    const targetBed = await Bed.findById(targetBedId).populate('department');
    if (!targetBed) {
      return res.status(404).json({ success: false, message: 'Target bed not found.' });
    }
    if (
      (req.user.role === 'admin' && targetBed.hospitalAdmin?.toString() !== req.user.id) ||
      (sourceBed.hospitalAdmin && targetBed.hospitalAdmin && sourceBed.hospitalAdmin.toString() !== targetBed.hospitalAdmin.toString())
    ) {
      return res.status(403).json({ success: false, message: 'Target bed belongs to another hospital or tenant.' });
    }
    if (!transferReason || typeof transferReason !== 'string' || transferReason.trim().length < 3) {
      return res.status(400).json({ success: false, message: 'A transfer reason is required (minimum 3 characters).' });
    }

    if (targetBed.status === 'occupied') {
      return res.status(400).json({
        success: false,
        message: `Target bed ${targetBed.bedNumber} is already occupied.`
      });
    }

    const transferDate = new Date();

    // 1. Close current allocation record as transferred
    if (sourceBed.currentAllocationId) {
      const activeHistory = await BedAllocationHistory.findById(sourceBed.currentAllocationId);
      if (activeHistory) {
        activeHistory.status = 'transferred';
        activeHistory.actualCheckOutTime = transferDate;
        activeHistory.transferredToBed = targetBed._id;
        activeHistory.transferredToBedNumber = targetBed.bedNumber;
        activeHistory.transferredToRoom = targetBed.roomNumber || 'General';
        activeHistory.transferReason = transferReason ? transferReason.trim() : 'Clinical Transfer';
        activeHistory.transferTime = transferDate;

        // Calculate days billed on source bed
        const diffMs = Math.max(0, transferDate.getTime() - new Date(activeHistory.checkInTime).getTime());
        const days = Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
        activeHistory.totalBilledDays = days;
        activeHistory.totalCharge = days * (activeHistory.dailyCharge || 0);

        await activeHistory.save();
      }
    }

    // 2. Create new allocation record for target bed
    const newHistory = await BedAllocationHistory.create({
      bed: targetBed._id,
      bedNumber: targetBed.bedNumber,
      department: targetBed.department._id,
      departmentName: targetBed.department.name,
      patient: sourceBed.currentPatient,
      patientName: sourceBed.patientName,
      hospitalAdmin: targetBed.hospitalAdmin || sourceBed.hospitalAdmin || (req.user.role === 'admin' ? req.user.id : null),
      patientPhone: sourceBed.patientPhone,
      attendingDoctor: sourceBed.attendingDoctor,
      doctorName: sourceBed.doctorName,
      admissionReason: sourceBed.admissionReason,
      checkInTime: transferDate,
      expectedCheckOutTime: sourceBed.expectedCheckOutTime,
      dailyCharge: targetBed.dailyCharge,
      status: 'active',
      transferredFromBedNumber: sourceBed.bedNumber,
      transferReason: transferReason ? transferReason.trim() : 'Clinical Transfer',
      allocatedBy: req.user.id
    });

    // 3. Update target bed
    targetBed.status = 'occupied';
    targetBed.currentPatient = sourceBed.currentPatient;
    targetBed.patientName = sourceBed.patientName;
    targetBed.patientPhone = sourceBed.patientPhone;
    targetBed.attendingDoctor = sourceBed.attendingDoctor;
    targetBed.doctorName = sourceBed.doctorName;
    targetBed.admissionReason = sourceBed.admissionReason;
    targetBed.admissionDate = sourceBed.admissionDate;
    targetBed.checkInTime = transferDate;
    targetBed.expectedCheckOutTime = sourceBed.expectedCheckOutTime;
    targetBed.currentAllocationId = newHistory._id;
    targetBed.transferredFromBedNumber = sourceBed.bedNumber;
    await targetBed.save();

    // 4. Release source bed (set to maintenance for cleaning/sanitization or available)
    sourceBed.status = 'maintenance';
    sourceBed.currentPatient = null;
    sourceBed.patientName = '';
    sourceBed.patientPhone = '';
    sourceBed.attendingDoctor = null;
    sourceBed.doctorName = '';
    sourceBed.admissionReason = '';
    sourceBed.admissionDate = null;
    sourceBed.checkInTime = null;
    sourceBed.expectedCheckOutTime = null;
    sourceBed.currentAllocationId = null;
    sourceBed.transferredFromBedNumber = '';
    await sourceBed.save();

    await AuditLog.create({
      action: 'PATIENT_BED_TRANSFERRED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Bed',
      targetId: targetBed._id.toString(),
      details: {
        fromBed: sourceBed.bedNumber,
        toBed: targetBed.bedNumber,
        patientName: targetBed.patientName,
        transferReason
      }
    });

    const transferTenantId = targetBed.hospitalAdmin || sourceBed.hospitalAdmin || (req.user.role === 'admin' ? req.user.id : null);
    if (transferTenantId) {
      if (targetBed.currentPatient) {
        notifySafe({
          hospitalAdminId: transferTenantId,
          senderId: req.user.id,
          senderName: req.user.name || 'IPD Desk',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [targetBed.currentPatient],
          title: `Bed Transferred to ${targetBed.bedNumber}`,
          message: `You have been transferred from Bed ${sourceBed.bedNumber} to ${targetBed.department?.name || targetBed.wardType || 'Ward'} (Bed ${targetBed.bedNumber}).`,
          priority: 'Important',
          actionUrl: '/patient/dashboard'
        });
      }
      if (targetBed.attendingDoctor && req.user.id !== targetBed.attendingDoctor.toString()) {
        notifySafe({
          hospitalAdminId: transferTenantId,
          senderId: req.user.id,
          senderName: req.user.name || 'IPD Desk',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [targetBed.attendingDoctor],
          title: `Patient Bed Transfer: ${targetBed.patientName}`,
          message: `${targetBed.patientName} moved from Bed ${sourceBed.bedNumber} to Bed ${targetBed.bedNumber}.`,
          priority: 'Normal',
          actionUrl: '/doctor/patients'
        });
      }
      notifySafe({
        hospitalAdminId: transferTenantId,
        senderId: req.user.id,
        senderName: req.user.name || 'IPD Desk',
        senderRole: req.user.role,
        targetType: 'role',
        targetRole: 'nurse',
        title: `Ward Transfer: ${sourceBed.bedNumber} -> ${targetBed.bedNumber}`,
        message: `${targetBed.patientName} transferred from Bed ${sourceBed.bedNumber} to ${targetBed.bedNumber}. Reason: ${transferReason}`,
        priority: 'Important',
        actionUrl: '/nurse/care'
      });
    }

    res.status(200).json({
      success: true,
      message: `Patient ${targetBed.patientName} successfully transferred from Bed ${sourceBed.bedNumber} to Bed ${targetBed.bedNumber}.`,
      sourceBed,
      targetBed,
      newHistory
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get auto-collected IPD stay context (Jaanch & Dawai) before discharge
// @route   GET /api/beds/:id/discharge-context
// @access  Private (Admin, Doctor)
exports.getDischargeContext = async (req, res, next) => {
  try {
    const bed = await Bed.findById(req.params.id)
      .populate('department', 'name code')
      .populate('currentPatient', 'name email phone')
      .populate('attendingDoctor', 'name email');

    if (!bed) {
      return res.status(404).json({ success: false, message: 'Bed not found.' });
    }
    const accessErr = authorizeBedDischargeAccess(bed, req.user);
    if (accessErr) {
      return res.status(403).json({ success: false, message: accessErr });
    }
    if (bed.status !== 'occupied') {
      return res.status(400).json({ success: false, message: 'Bed is not occupied.' });
    }

    const context = await collectPatientIpdContext(bed);
    res.status(200).json({ success: true, context });
  } catch (error) {
    next(error);
  }
};

// @desc    Check-out/Discharge patient from a bed
// @route   POST /api/beds/:id/check-out
// @access  Private (Admin, Doctor)
exports.checkOutPatient = async (req, res, next) => {
  try {
    const {
      dischargeNotes,
      actualCheckOutTime,
      finalDiagnosis,
      treatmentGiven,
      investigationsSummary,
      medicationsSummary,
      followUpInstructions,
      conditionAtDischarge,
      generateDischargeLetter = true
    } = req.body;

    if (!dischargeNotes || typeof dischargeNotes !== 'string' || dischargeNotes.trim().length < 3) {
      return res.status(400).json({ success: false, message: 'Discharge summary / notes are required.' });
    }

    const bed = await Bed.findById(req.params.id).populate('department');
    if (!bed) {
      return res.status(404).json({ success: false, message: 'Bed not found.' });
    }
    const accessErr = authorizeBedDischargeAccess(bed, req.user);
    if (accessErr) {
      return res.status(403).json({ success: false, message: accessErr });
    }

    if (bed.status !== 'occupied') {
      return res.status(400).json({ success: false, message: 'Bed is not occupied.' });
    }

    const checkOutDate = actualCheckOutTime ? new Date(actualCheckOutTime) : new Date();
    if (Number.isNaN(checkOutDate.getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid actual discharge time.' });
    }
    if (bed.checkInTime && checkOutDate < new Date(bed.checkInTime)) {
      return res.status(400).json({ success: false, message: 'Discharge time cannot be before admission time.' });
    }

    const tenantId = bed.hospitalAdmin || (req.user.role === 'admin' ? req.user.id : req.user.hospitalAdmin || null);
    const patientProfile = bed.currentPatient ? await PatientProfile.findOne({ user: bed.currentPatient }).lean() : null;
    let patientAge = '';
    if (patientProfile?.dateOfBirth) {
      const years = Math.floor((Date.now() - new Date(patientProfile.dateOfBirth).getTime()) / (365.25 * 24 * 60 * 60 * 1000));
      if (years >= 0 && years < 140) patientAge = `${years} yrs`;
    }

    // Update active history record
    let billingSummary = null;
    if (bed.currentAllocationId) {
      const history = await BedAllocationHistory.findById(bed.currentAllocationId);
      if (history) {
        history.status = 'discharged';
        history.actualCheckOutTime = checkOutDate;
        history.dischargeNotes = dischargeNotes ? dischargeNotes.trim() : '';

        // Calculate billed stay duration
        const diffMs = Math.max(0, checkOutDate.getTime() - new Date(history.checkInTime).getTime());
        const days = Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
        history.totalBilledDays = days;
        history.totalCharge = days * (history.dailyCharge || 0);
        billingSummary = { billedDays: days, totalCharge: history.totalCharge };

        await history.save();
      }
    }

    if (bed.currentPatient) {
      await MedicalRecord.create({
        patient: bed.currentPatient,
        doctor: bed.attendingDoctor || req.user.id,
        hospitalAdmin: tenantId,
        recordType: 'Discharge Summary',
        title: `IPD Discharge Summary - Bed ${bed.bedNumber}`,
        description: dischargeNotes ? dischargeNotes.trim() : `Patient discharged from bed ${bed.bedNumber}.`,
        diagnosis: (finalDiagnosis || bed.admissionReason || '').trim(),
        treatmentPlan: (followUpInstructions || medicationsSummary || 'Discharge instructions and follow-up to be reviewed.').trim(),
        doctorNotes: dischargeNotes ? dischargeNotes.trim() : '',
        recordedDate: checkOutDate
      });
    }

    let dischargeCertificate = null;
    if (generateDischargeLetter !== false && tenantId) {
      dischargeCertificate = await HospitalCertificate.create({
        certificateNumber: generateDischargeCertNumber(),
        certificateType: 'Discharge Letter',
        hospitalAdmin: tenantId,
        patient: bed.currentPatient || null,
        patientName: bed.patientName || 'Inpatient',
        patientAge,
        patientGender: patientProfile?.gender && patientProfile.gender !== 'Not Specified' ? patientProfile.gender : '',
        patientPhone: bed.patientPhone || '',
        patientAddress: patientProfile?.address || '',
        doctor: bed.attendingDoctor || null,
        doctorName: bed.doctorName || req.user.name || 'Attending Medical Officer',
        issuedBy: req.user.id,
        issuedDate: checkOutDate,
        status: 'Issued',
        remarks: dischargeNotes.trim(),
        dischargeDetails: {
          admissionDate: bed.admissionDate || bed.checkInTime || checkOutDate,
          dischargeDate: checkOutDate,
          wardAndBed: `${bed.wardType || 'Ward'} / ${bed.bedNumber}`,
          admissionDiagnosis: bed.admissionReason || '',
          finalDiagnosis: (finalDiagnosis || bed.admissionReason || 'Completed Inpatient Treatment').trim(),
          treatmentGiven: (treatmentGiven || dischargeNotes).trim(),
          investigationsSummary: (investigationsSummary || '').trim(),
          medicationsSummary: (medicationsSummary || '').trim(),
          followUpInstructions: (followUpInstructions || dischargeNotes).trim(),
          conditionAtDischarge: (conditionAtDischarge || 'Stable').trim()
        }
      });
    }

    const patientName = bed.patientName;
    const dischargedPatientId = bed.currentPatient;
    const dischargedDoctorId = bed.attendingDoctor;

    // Release bed -> set to available (or maintenance)
    bed.status = 'available';
    bed.currentPatient = null;
    bed.patientName = '';
    bed.patientPhone = '';
    bed.attendingDoctor = null;
    bed.doctorName = '';
    bed.admissionReason = '';
    bed.admissionDate = null;
    bed.checkInTime = null;
    bed.expectedCheckOutTime = null;
    bed.currentAllocationId = null;
    bed.transferredFromBedNumber = '';

    await bed.save();

    await AuditLog.create({
      action: 'PATIENT_BED_DISCHARGED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Bed',
      targetId: bed._id.toString(),
      details: {
        bedNumber: bed.bedNumber,
        patientName,
        checkOutTime: checkOutDate,
        dischargeCertificateNumber: dischargeCertificate?.certificateNumber || null
      }
    });

    if (tenantId) {
      if (dischargedPatientId) {
        notifySafe({
          hospitalAdminId: tenantId,
          senderId: req.user.id,
          senderName: req.user.name || 'Hospital IPD',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [dischargedPatientId],
          title: 'IPD Discharge Completed',
          message: `You have been discharged from Bed ${bed.bedNumber}.${dischargeCertificate ? ` Discharge Letter: ${dischargeCertificate.certificateNumber}` : ''}`,
          priority: 'Important',
          actionUrl: '/patient/medical-records'
        });
      }
      if (dischargedDoctorId && req.user.id !== dischargedDoctorId.toString()) {
        notifySafe({
          hospitalAdminId: tenantId,
          senderId: req.user.id,
          senderName: req.user.name || 'Hospital IPD',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [dischargedDoctorId],
          title: `IPD Patient Discharged: ${patientName}`,
          message: `${patientName} was discharged from Bed ${bed.bedNumber}.`,
          priority: 'Normal',
          actionUrl: '/doctor/patients'
        });
      }
      notifySafe({
        hospitalAdminId: tenantId,
        senderId: req.user.id,
        senderName: req.user.name || 'Hospital IPD',
        senderRole: req.user.role,
        targetType: 'role',
        targetRole: 'staff',
        title: `IPD Discharge Ready for Billing (${bed.bedNumber})`,
        message: `${patientName} discharged from Bed ${bed.bedNumber}${billingSummary ? ` (${billingSummary.billedDays} day(s) • ₹${billingSummary.totalCharge})` : ''}.`,
        priority: 'Important',
        actionUrl: '/staff/billing'
      });
    }

    res.status(200).json({
      success: true,
      message: `Patient ${patientName} discharged from Bed ${bed.bedNumber} successfully.`,
      bed,
      billing: billingSummary,
      dischargeCertificate
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get complete allocation & transfer history for a bed or patient
// @route   GET /api/beds/:id/history
// @access  Private (Admin, Doctor)
exports.getBedHistory = async (req, res, next) => {
  try {
    const bed = await Bed.findById(req.params.id);
    if (!bed) {
      return res.status(404).json({ success: false, message: 'Bed not found.' });
    }
    if (req.user.role === 'admin' && bed.hospitalAdmin?.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Bed belongs to another hospital.' });
    }
    if (req.user.role === 'doctor' || req.user.role === 'staff') {
      const tenantId = req.user.hospitalAdmin || req.user.createdBy;
      if (tenantId && bed.hospitalAdmin?.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Bed belongs to another hospital.' });
      }
    }

    const history = await BedAllocationHistory.find({ bed: req.params.id })
      .populate('patient', 'name email phone')
      .populate('attendingDoctor', 'name email phone')
      .populate('allocatedBy', 'name role')
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      history
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get all active patient admissions across all beds
// @route   GET /api/beds/admissions/active
// @access  Private (Admin, Doctor)
exports.getActiveAdmissions = async (req, res, next) => {
  try {
    const query = { status: 'active' };
    if (req.user && (req.user.role === 'admin' || req.user.role === 'staff')) {
      const tenantId = req.user.role === 'admin' ? req.user.id : (req.user.hospitalAdmin || req.user.createdBy);
      if (tenantId) query.hospitalAdmin = tenantId;
    } else if (req.user && req.user.role === 'doctor') {
      query.attendingDoctor = req.user.id;
    }

    const activeAllocations = await BedAllocationHistory.find(query)
      .populate('bed', 'bedNumber wardType roomNumber floor dailyCharge status')
      .populate('department', 'name code location')
      .populate('patient', 'name email phone')
      .populate('attendingDoctor', 'name email')
      .sort({ checkInTime: -1 });

    res.status(200).json({
      success: true,
      total: activeAllocations.length,
      admissions: activeAllocations
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete Bed
// @route   DELETE /api/beds/:id
// @access  Private (Admin)
exports.deleteBed = async (req, res, next) => {
  try {
    const bed = await Bed.findById(req.params.id);
    if (!bed) {
      return res.status(404).json({ success: false, message: 'Bed not found.' });
    }
    if (req.user.role === 'admin' && bed.hospitalAdmin?.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Bed belongs to another hospital.' });
    }

    if (bed.status === 'occupied') {
      return res.status(400).json({
        success: false,
        message: 'Cannot delete an occupied bed. Please discharge or transfer the patient first.'
      });
    }

    await bed.deleteOne();

    res.status(200).json({
      success: true,
      message: `Bed ${bed.bedNumber} deleted successfully.`
    });
  } catch (error) {
    next(error);
  }
};
