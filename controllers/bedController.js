const Bed = require('../models/Bed');
const BedAllocationHistory = require('../models/BedAllocationHistory');
const Department = require('../models/Department');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');

// @desc    Get all beds with department, status, wardType filters & pagination
// @route   GET /api/beds
// @access  Private (Admin, Doctor)
exports.getBeds = async (req, res, next) => {
  try {
    const { department, status, wardType, search, page = 1, limit = 50 } = req.query;

    const query = {};

    // Multi-tenant SaaS: Admin only sees beds of their hospital
    if (req.user && req.user.role === 'admin') {
      query.$or = [
        { hospitalAdmin: req.user.id },
        { createdBy: req.user.id }
      ];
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
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit));

    // Calculate aggregated overview stats for current tenant
    const baseTenantQuery = req.user && req.user.role === 'admin'
      ? { $or: [{ hospitalAdmin: req.user.id }, { createdBy: req.user.id }] }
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
    if (req.user && req.user.role === 'admin') {
      deptQuery.$or = [{ hospitalAdmin: req.user.id }, { createdBy: req.user.id }];
      bedScope.$or = [{ hospitalAdmin: req.user.id }, { createdBy: req.user.id }];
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

    // SuperAdmin Quotas & Permissions Check for Admin
    if (req.user && req.user.role === 'admin') {
      const adminUser = await User.findById(req.user.id);
      if (adminUser) {
        if (adminUser.permissions?.canManageBeds === false) {
          return res.status(403).json({
            success: false,
            message: 'Permission denied: Super Administrator has restricted your permission to add hospital beds.'
          });
        }
        const maxBeds = adminUser.quotas?.maxBeds ?? 100;
        const currentCount = await Bed.countDocuments({});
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
      hospitalAdmin: req.user ? req.user.id : null,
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
    const { patientId, patientName, patientPhone, attendingDoctorId, doctorName, admissionReason, checkInTime, expectedCheckOutTime } = req.body;

    const bed = await Bed.findById(req.params.id).populate('department');
    if (!bed) {
      return res.status(404).json({ success: false, message: 'Bed not found.' });
    }

    if (bed.status === 'occupied') {
      return res.status(400).json({
        success: false,
        message: `Bed ${bed.bedNumber} is already occupied by ${bed.patientName || 'another patient'}.`
      });
    }

    if (!patientName || !patientName.trim()) {
      return res.status(400).json({ success: false, message: 'Patient name is required.' });
    }

    const checkInDate = checkInTime ? new Date(checkInTime) : new Date();
    const expectedOutDate = expectedCheckOutTime ? new Date(expectedCheckOutTime) : null;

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
      allocatedBy: req.user.id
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

    if (sourceBed.status !== 'occupied') {
      return res.status(400).json({ success: false, message: 'Source bed is currently vacant; no patient to transfer.' });
    }

    const targetBed = await Bed.findById(targetBedId).populate('department');
    if (!targetBed) {
      return res.status(404).json({ success: false, message: 'Target bed not found.' });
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

// @desc    Check-out/Discharge patient from a bed
// @route   POST /api/beds/:id/check-out
// @access  Private (Admin, Doctor)
exports.checkOutPatient = async (req, res, next) => {
  try {
    const { dischargeNotes, actualCheckOutTime } = req.body;

    const bed = await Bed.findById(req.params.id).populate('department');
    if (!bed) {
      return res.status(404).json({ success: false, message: 'Bed not found.' });
    }

    if (bed.status !== 'occupied') {
      return res.status(400).json({ success: false, message: 'Bed is not occupied.' });
    }

    const checkOutDate = actualCheckOutTime ? new Date(actualCheckOutTime) : new Date();

    // Update active history record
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

        await history.save();
      }
    }

    const patientName = bed.patientName;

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
        checkOutTime: checkOutDate
      }
    });

    res.status(200).json({
      success: true,
      message: `Patient ${patientName} discharged from Bed ${bed.bedNumber} successfully.`,
      bed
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
    const activeAllocations = await BedAllocationHistory.find({ status: 'active' })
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
