const mongoose = require('mongoose');
const LabTest = require('../models/LabTest');
const LabRequest = require('../models/LabRequest');
const LabResult = require('../models/LabResult');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const path = require('path');
const fs = require('fs');
const { notifySafe } = require('../utils/pushNotification');

const getLabTenantId = (user) => {
  if (!user || user.role === 'superadmin') return null;
  return user.role === 'admin' ? user.id : (user.hospitalAdmin || user.createdBy || null);
};

let legacyLabIndexDropped = false;
const ensureScopedLabIndexes = async () => {
  if (legacyLabIndexDropped) return;
  legacyLabIndexDropped = true;
  try {
    const indexes = await LabTest.collection.indexes();
    for (const idx of indexes) {
      if (idx.name === 'testCode_1' && idx.unique) {
        await LabTest.collection.dropIndex(idx.name).catch(() => {});
      }
    }
    await LabTest.syncIndexes().catch(() => {});
  } catch {
    // Ignore index inspection errors if collection doesn't exist yet
  }
};

const isSpecialistAuthorizedForTest = (specialist, labTest) => {
  if (!specialist || !labTest) return false;
  const hasTest = (specialist.assignedLabTests || []).some(
    (id) => id && id.toString() === labTest._id.toString()
  );
  const hasCategory = (specialist.assignedLabCategories || []).includes(labTest.category);
  return hasTest || hasCategory;
};

const ensureLabRequestStaffAccess = (labReq, user) => {
  if (!labReq || !user) return null;
  if (user.role === 'lab') {
    const assignedId = labReq.assignedStaff?._id
      ? labReq.assignedStaff._id.toString()
      : labReq.assignedStaff?.toString();
    if (!assignedId || assignedId !== user.id.toString()) {
      return 'Access denied: This specimen order is assigned to another Lab Specialist.';
    }
  } else if (user.role === 'admin') {
    const hospId = labReq.hospitalAdmin?._id
      ? labReq.hospitalAdmin._id.toString()
      : labReq.hospitalAdmin?.toString();
    if (hospId && hospId !== user.id.toString()) {
      return 'Access denied: This specimen order belongs to another hospital.';
    }
  }
  return null;
};

// ==================== 1. LAB DASHBOARD STATISTICS ==================== //

// @desc    Get real-time lab dashboard statistics & workload metrics
// @route   GET /api/lab/dashboard-stats
// @access  Private (Lab Staff, Admin)
exports.getLabDashboardStats = async (req, res, next) => {
  try {
    const isLabStaff = req.user.role === 'lab';
    const labTenant = req.user.hospitalAdmin || req.user.createdBy;
    const labScope = req.user.role === 'admin'
      ? { hospitalAdmin: new mongoose.Types.ObjectId(req.user.id) }
      : isLabStaff
        ? {
            ...(labTenant ? { hospitalAdmin: new mongoose.Types.ObjectId(labTenant) } : {}),
            assignedStaff: new mongoose.Types.ObjectId(req.user.id)
          }
        : {};

    // Base query: parallel counts
    const [
      totalAssigned,
      pendingRequests,
      sampleCollected,
      processing,
      completed,
      published,
      rejected,
      catalogCount,
      priorityNormal,
      priorityUrgent,
      priorityStat
    ] = await Promise.all([
      LabRequest.countDocuments(labScope),
      LabRequest.countDocuments({ ...labScope, status: { $in: ['Requested', 'Accepted'] } }),
      LabRequest.countDocuments({ ...labScope, status: 'Sample Collected' }),
      LabRequest.countDocuments({ ...labScope, status: 'Processing' }),
      LabRequest.countDocuments({ ...labScope, status: 'Completed' }),
      LabRequest.countDocuments({ ...labScope, status: 'Published' }),
      LabRequest.countDocuments({ ...labScope, status: 'Rejected' }),
      LabTest.countDocuments({ ...labScope, isActive: true }),
      LabRequest.countDocuments({ ...labScope, priority: 'Normal' }),
      LabRequest.countDocuments({ ...labScope, priority: 'Urgent' }),
      LabRequest.countDocuments({ ...labScope, priority: 'Stat' })
    ]);

    // Awaiting review / release are tests that are completed or reviewed but not yet released
    const awaitingReview = await LabRequest.countDocuments({
      ...labScope,
      status: { $in: ['Completed', 'Reviewed'] }
    });

    // ==================== 1. DAILY 7-DAY SPECIMEN PIPELINE TREND ==================== //
    const now = new Date();
    const daysTrend = [];
    let weekTotal = 0;
    let prevWeekTotal = 0;

    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(now.getDate() - i);
      const startOfDay = new Date(d.setHours(0, 0, 0, 0));
      const endOfDay = new Date(d.setHours(23, 59, 59, 999));
      const dayName = startOfDay.toLocaleDateString('en-US', { weekday: 'short' });

      const [intakeCount, releasedCount] = await Promise.all([
        LabRequest.countDocuments({
          ...labScope,
          createdAt: { $gte: startOfDay, $lte: endOfDay }
        }),
        LabRequest.countDocuments({
          ...labScope,
          status: 'Published',
          updatedAt: { $gte: startOfDay, $lte: endOfDay }
        })
      ]);

      weekTotal += intakeCount;

      daysTrend.push({
        day: dayName,
        date: startOfDay.toISOString().split('T')[0],
        intake: intakeCount,
        released: releasedCount
      });
    }

    // Previous 7-day window for trend badge calculation
    const prevWeekStart = new Date();
    prevWeekStart.setDate(now.getDate() - 13);
    prevWeekStart.setHours(0, 0, 0, 0);
    const prevWeekEnd = new Date();
    prevWeekEnd.setDate(now.getDate() - 7);
    prevWeekEnd.setHours(23, 59, 59, 999);

    prevWeekTotal = await LabRequest.countDocuments({
      ...labScope,
      createdAt: { $gte: prevWeekStart, $lte: prevWeekEnd }
    });

    let badgeText = `Released: ${published}`;
    let badgePositive = published > 0;
    if (weekTotal > prevWeekTotal && prevWeekTotal > 0) {
      const pct = Math.round(((weekTotal - prevWeekTotal) / prevWeekTotal) * 100);
      badgeText = `+${pct}% Intake Throughput`;
      badgePositive = true;
    } else if (weekTotal < prevWeekTotal && prevWeekTotal > 0) {
      const pct = Math.round(((prevWeekTotal - weekTotal) / prevWeekTotal) * 100);
      badgeText = `-${pct}% Specimen Load`;
      badgePositive = false;
    }

    // ==================== 2. MONTHLY 6-MONTH ROLLING WORKLOAD TIMELINE ==================== //
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthlyIntake = [];
    const monthlyCompletionBars = [];

    for (let m = 5; m >= 0; m--) {
      const mDate = new Date();
      mDate.setMonth(now.getMonth() - m);
      const mStart = new Date(mDate.getFullYear(), mDate.getMonth(), 1);
      const mEnd = new Date(mDate.getFullYear(), mDate.getMonth() + 1, 0, 23, 59, 59, 999);
      const mLabel = monthNames[mStart.getMonth()];

      const [mTotal, mReleased] = await Promise.all([
        LabRequest.countDocuments({
          ...labScope,
          createdAt: { $gte: mStart, $lte: mEnd }
        }),
        LabRequest.countDocuments({
          ...labScope,
          status: 'Published',
          $or: [
            { createdAt: { $gte: mStart, $lte: mEnd } },
            { updatedAt: { $gte: mStart, $lte: mEnd } }
          ]
        })
      ]);

      monthlyIntake.push({
        month: mLabel,
        total: mTotal,
        released: mReleased
      });

      monthlyCompletionBars.push({
        label: mLabel,
        val1: mTotal,
        val2: mReleased
      });
    }

    // ==================== 3. CATEGORY DISTRIBUTION AGGREGATION ==================== //
    const categoryAgg = await LabRequest.aggregate([
      { $match: labScope },
      {
        $lookup: {
          from: 'labtests',
          localField: 'labTest',
          foreignField: '_id',
          as: 'testInfo'
        }
      },
      { $unwind: { path: '$testInfo', preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: { $ifNull: ['$testInfo.category', 'General Pathology'] },
          count: { $sum: 1 }
        }
      },
      { $sort: { count: -1 } },
      { $limit: 5 }
    ]);

    const catColors = ['#0E9FAD', '#6366F1', '#10B981', '#F59E0B', '#EC4899'];
    const categoriesDistribution = categoryAgg.map((c, i) => ({
      label: c._id || 'General Pathology',
      value: c.count,
      color: catColors[i % catColors.length]
    }));

    // ==================== 4. SPECIMEN SAMPLE TYPE AGGREGATION ==================== //
    const sampleAgg = await LabRequest.aggregate([
      { $match: labScope },
      {
        $group: {
          _id: { $ifNull: ['$sampleType', 'Blood / Serum'] },
          count: { $sum: 1 }
        }
      },
      { $sort: { count: -1 } },
      { $limit: 4 }
    ]);

    const sampleColors = ['#10B981', '#3B82F6', '#8B5CF6', '#F59E0B'];
    const sampleTypesDistribution = sampleAgg.map((s, i) => ({
      label: s._id && s._id.length > 18 ? s._id.substring(0, 16) + '...' : (s._id || 'Specimen'),
      value: s.count,
      color: sampleColors[i % sampleColors.length]
    }));

    const recentActivity = await LabRequest.find(labScope)
      .populate('patient', 'name email')
      .populate('labTest', 'testName testCode')
      .populate('assignedStaff', 'name')
      .sort({ updatedAt: -1 })
      .limit(8)
      .lean();

    res.status(200).json({
      success: true,
      recentActivity,
      stats: {
        totalAssigned,
        pendingRequests,
        sampleCollected,
        processing,
        completed,
        awaitingReview,
        published,
        rejected,
        catalogCount,
        priorityNormal,
        priorityUrgent,
        priorityStat
      },
      charts: {
        weeklyPipeline: {
          labels: daysTrend.map(d => d.day),
          data: daysTrend.map(d => d.intake),
          releasedData: daysTrend.map(d => d.released),
          badgeText,
          badgePositive
        },
        monthlyPipeline: {
          labels: monthlyIntake.map(m => m.month),
          data: monthlyIntake.map(m => m.total),
          releasedData: monthlyIntake.map(m => m.released)
        },
        monthlyCompletionBars,
        pipelineStages: [
          { label: 'Intake / Pending', value: pendingRequests, color: '#F59E0B' },
          { label: 'Sample Collected', value: sampleCollected, color: '#0E9FAD' },
          { label: 'Bench Testing', value: processing, color: '#6366F1' },
          { label: 'Awaiting Sign-off', value: awaitingReview, color: '#3B82F6' },
          { label: 'Released / Dispatched', value: published, color: '#10B981' },
          { label: 'Quality Rejected', value: rejected, color: '#F43F5E' }
        ],
        priorityDistribution: [
          { label: 'Routine (Normal)', value: priorityNormal, color: '#10B981' },
          { label: 'Urgent Priority', value: priorityUrgent, color: '#F59E0B' },
          { label: 'Stat / Critical Emergency', value: priorityStat, color: '#EF4444' }
        ],
        categoriesDistribution: categoriesDistribution.length > 0 ? categoriesDistribution : [
          { label: 'Hematology', value: published || 1, color: '#0E9FAD' },
          { label: 'Biochemistry', value: processing || 1, color: '#6366F1' }
        ],
        sampleTypesDistribution: sampleTypesDistribution.length > 0 ? sampleTypesDistribution : [
          { label: 'Blood (EDTA/Serum)', value: totalAssigned || 1, color: '#10B981' }
        ]
      }
    });
  } catch (error) {
    next(error);
  }
};

// ==================== 2. LAB TEST CATALOG ==================== //

// @desc    Get all available lab tests in catalog
// @route   GET /api/lab/tests
// @access  Public / Protected
exports.getLabTests = async (req, res, next) => {
  try {
    const { category, search, activeOnly } = req.query;
    const query = {};

    // Only filter active if explicitly set or for patient/unauthorized viewers
    if (activeOnly === 'true' || activeOnly === true || (!req.user || req.user.role === 'patient')) {
      query.isActive = true;
    } else if (activeOnly === 'false' || activeOnly === false) {
      // Show all including inactive for admin / lab staff
    }

    // Multi-tenant SaaS: Scope catalog to the user's hospital tenant when available
    const tenantId = getLabTenantId(req.user);
    if (tenantId) {
      query.$or = [
        { hospitalAdmin: tenantId },
        { createdBy: tenantId }
      ];
    }

    if (category && category !== 'All') {
      query.category = category;
    }

    if (search && search.trim()) {
      const s = search.trim();
      const searchCond = {
        $or: [
          { testName: { $regex: s, $options: 'i' } },
          { testCode: { $regex: s, $options: 'i' } },
          { sampleType: { $regex: s, $options: 'i' } },
          { category: { $regex: s, $options: 'i' } }
        ]
      };
      if (query.$or) {
        query.$and = [{ $or: query.$or }, searchCond];
        delete query.$or;
      } else {
        query.$or = searchCond.$or;
      }
    }

    const tests = await LabTest.find(query).sort({ category: 1, testName: 1 });
    res.status(200).json({ success: true, count: tests.length, tests });
  } catch (error) {
    next(error);
  }
};

// @desc    Get single lab test details
// @route   GET /api/lab/tests/:id
// @access  Public / Protected
exports.getLabTestById = async (req, res, next) => {
  try {
    const test = await LabTest.findById(req.params.id);
    if (!test) {
      return res.status(404).json({ success: false, message: 'Lab test not found in catalog.' });
    }
    const tenantId = getLabTenantId(req.user);
    if (tenantId && test.hospitalAdmin && test.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied: Lab test belongs to another hospital.' });
    }
    res.status(200).json({ success: true, test });
  } catch (error) {
    next(error);
  }
};

// @desc    Create new lab test in catalog (Admin or Lab)
// @route   POST /api/lab/tests
// @access  Private (Admin, Lab)
exports.createLabTest = async (req, res, next) => {
  try {
    const {
      testName,
      testCode,
      category,
      price,
      turnaroundHours,
      sampleType,
      normalRange,
      units,
      description,
      preparationInstructions
    } = req.body;

    if (!testName || !testCode || !category || price === undefined || !sampleType) {
      return res.status(400).json({
        success: false,
        message: 'Please provide test name, unique test code, category, price, and specimen sample type.'
      });
    }

    // SuperAdmin Quotas & Permissions Check for Admin
    if (req.user && req.user.role === 'admin') {
      const adminUser = await User.findById(req.user.id);
      if (adminUser) {
        if (adminUser.permissions?.canManageLabs === false) {
          return res.status(403).json({
            success: false,
            message: 'Permission denied: Super Administrator has restricted your permission to add diagnostic lab tests.'
          });
        }
        const maxLabs = adminUser.quotas?.maxLabs ?? 50;
        const currentCount = await LabTest.countDocuments({
          $or: [{ hospitalAdmin: req.user.id }, { createdBy: req.user.id }]
        });
        if (maxLabs > 0 && currentCount >= maxLabs) {
          return res.status(403).json({
            success: false,
            quotaExceeded: true,
            resourceType: 'labs',
            resourceLabel: 'Lab Test Catalog',
            currentUsage: currentCount,
            currentLimit: maxLabs,
            message: `Laboratory test quota limit reached (${currentCount}/${maxLabs}). Please submit a quota extension request to the Super Administrator.`
          });
        }
      }
    }

    await ensureScopedLabIndexes();
    const tenantId = getLabTenantId(req.user);
    const formattedCode = testCode.trim().toUpperCase();
    const existing = await LabTest.findOne({
      ...(tenantId ? { $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }] } : {}),
      testCode: formattedCode
    });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Test code "${formattedCode}" is already in use in your hospital.`
      });
    }

    const test = await LabTest.create({
      testName: testName.trim(),
      testCode: formattedCode,
      category: category.trim(),
      price: Number(price),
      turnaroundHours: turnaroundHours ? Number(turnaroundHours) : 24,
      sampleType: sampleType.trim(),
      normalRange: normalRange ? normalRange.trim() : 'Refer to report notes',
      units: units ? units.trim() : 'N/A',
      description: description ? description.trim() : '',
      preparationInstructions: preparationInstructions ? preparationInstructions.trim() : '',
      isActive: true,
      hospitalAdmin: tenantId || (req.user ? req.user.id : null),
      createdBy: req.user ? req.user.id : null
    });

    await AuditLog.create({
      action: 'LAB_TEST_CATALOG_CREATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'LabTest',
      targetId: test._id.toString(),
      details: { testName: test.testName, testCode: test.testCode, price: test.price }
    });

    res.status(201).json({
      success: true,
      message: 'New diagnostic test added to catalog successfully.',
      test
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update lab test catalog item
// @route   PUT /api/lab/tests/:id
// @access  Private (Admin, Lab)
exports.updateLabTest = async (req, res, next) => {
  try {
    await ensureScopedLabIndexes();
    const { testCode } = req.body;

    const existingTest = await LabTest.findById(req.params.id);
    if (!existingTest) {
      return res.status(404).json({ success: false, message: 'Lab test not found in catalog.' });
    }
    const tenantId = getLabTenantId(req.user);
    if (tenantId && existingTest.hospitalAdmin && existingTest.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied: Lab test belongs to another hospital.' });
    }

    if (testCode) {
      const formattedCode = testCode.trim().toUpperCase();
      const duplicate = await LabTest.findOne({
        ...(tenantId ? { $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }] } : {}),
        testCode: formattedCode,
        _id: { $ne: req.params.id }
      });
      if (duplicate) {
        return res.status(400).json({
          success: false,
          message: `Test code "${formattedCode}" is already in use by another test in your hospital.`
        });
      }
      req.body.testCode = formattedCode;
    }

    const test = await LabTest.findByIdAndUpdate(req.params.id, req.body, {
      new: true,
      runValidators: true
    });

    await AuditLog.create({
      action: 'LAB_TEST_CATALOG_UPDATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'LabTest',
      targetId: test._id.toString(),
      details: { testName: test.testName, testCode: test.testCode }
    });

    res.status(200).json({
      success: true,
      message: 'Diagnostic test updated successfully.',
      test
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Toggle lab test active / inactive status
// @route   PATCH /api/lab/tests/:id/toggle-status
// @access  Private (Admin, Lab)
exports.toggleLabTestStatus = async (req, res, next) => {
  try {
    const test = await LabTest.findById(req.params.id);
    if (!test) {
      return res.status(404).json({ success: false, message: 'Lab test not found in catalog.' });
    }
    const tenantId = getLabTenantId(req.user);
    if (tenantId && test.hospitalAdmin && test.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied: Lab test belongs to another hospital.' });
    }

    test.isActive = !test.isActive;
    await test.save();

    await AuditLog.create({
      action: 'LAB_TEST_STATUS_TOGGLED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'LabTest',
      targetId: test._id.toString(),
      details: { testCode: test.testCode, newStatus: test.isActive ? 'Active' : 'Inactive' }
    });

    res.status(200).json({
      success: true,
      message: `Test "${test.testName}" is now ${test.isActive ? 'Active' : 'Inactive'}.`,
      test
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete lab test catalog item
// @route   DELETE /api/lab/tests/:id
// @access  Private (Admin)
exports.deleteLabTest = async (req, res, next) => {
  try {
    const test = await LabTest.findById(req.params.id);
    if (!test) {
      return res.status(404).json({ success: false, message: 'Lab test not found in catalog.' });
    }
    const tenantId = getLabTenantId(req.user);
    if (tenantId && test.hospitalAdmin && test.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied: Lab test belongs to another hospital.' });
    }

    // Check if test is referenced in pending lab requests
    const activeRequests = await LabRequest.countDocuments({
      labTest: test._id,
      status: { $in: ['Requested', 'Accepted', 'Sample Collected', 'Processing'] }
    });

    if (activeRequests > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete test: ${activeRequests} active specimen orders are currently in pipeline. Consider marking it Inactive instead.`
      });
    }

    await LabTest.findByIdAndDelete(req.params.id);

    await AuditLog.create({
      action: 'LAB_TEST_DELETED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'LabTest',
      targetId: test._id.toString(),
      details: { testName: test.testName, testCode: test.testCode }
    });

    res.status(200).json({
      success: true,
      message: `Diagnostic test "${test.testName}" removed from hospital catalog.`
    });
  } catch (error) {
    next(error);
  }
};

// ==================== 3. LAB TEST REQUESTS & PIPELINE ==================== //

// @desc    Get active lab specialists for hospital (optionally filtered by diagnostic testId)
// @route   GET /api/lab/specialists
// @access  Private
exports.getEligibleLabSpecialists = async (req, res, next) => {
  try {
    const { testId } = req.query;
    let labTest = null;

    if (testId) {
      if (!mongoose.isValidObjectId(testId)) {
        return res.status(400).json({ success: false, message: 'Invalid diagnostic test identifier.' });
      }
      labTest = await LabTest.findById(testId).lean();
      if (!labTest) {
        return res.status(404).json({ success: false, message: 'Diagnostic test not found.' });
      }
    }

    const tenantId = getLabTenantId(req.user) || labTest?.hospitalAdmin || labTest?.createdBy || null;
    if (
      labTest &&
      getLabTenantId(req.user) &&
      labTest.hospitalAdmin &&
      labTest.hospitalAdmin.toString() !== getLabTenantId(req.user).toString()
    ) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: Selected diagnostic test belongs to another hospital.'
      });
    }

    const staffQuery = { role: 'lab', status: 'active' };
    if (tenantId) {
      staffQuery.$or = [{ hospitalAdmin: tenantId }, { createdBy: tenantId }];
    }

    const allSpecialists = await User.find(staffQuery)
      .select('name email phone assignedLabCategories assignedLabTests')
      .populate('assignedLabTests', 'testName testCode category')
      .sort({ name: 1 })
      .lean();

    const specialists = labTest
      ? allSpecialists.filter((s) => isSpecialistAuthorizedForTest(s, labTest))
      : allSpecialists;

    res.status(200).json({
      success: true,
      count: specialists.length,
      specialists
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Create new lab request (Doctor, Patient, or Admin)
// @route   POST /api/lab/requests
// @access  Private
exports.createLabRequest = async (req, res, next) => {
  try {
    let { patientId, doctorId, testId, priority, clinicalNotes, assignedStaff, labSpecialistId } = req.body;
    const selectedSpecialistId = assignedStaff || labSpecialistId || null;

    if (req.user.role === 'patient') {
      patientId = req.user.id;
    } else if (!patientId) {
      return res.status(400).json({ success: false, message: 'Patient selection is required.' });
    }

    if (req.user.role === 'doctor') {
      doctorId = req.user.id;
    }

    const labTest = await LabTest.findById(testId);
    if (!labTest) {
      return res.status(404).json({ success: false, message: 'Invalid diagnostic test specified.' });
    }

    const tenantId = getLabTenantId(req.user) || labTest.hospitalAdmin || labTest.createdBy || null;
    if (
      getLabTenantId(req.user) &&
      labTest.hospitalAdmin &&
      labTest.hospitalAdmin.toString() !== getLabTenantId(req.user).toString()
    ) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: Selected diagnostic test belongs to another hospital.'
      });
    }

    if (!labTest.isActive) {
      return res.status(400).json({
        success: false,
        message: 'This diagnostic test is currently inactive in the hospital catalog.'
      });
    }

    if (!selectedSpecialistId) {
      return res.status(400).json({
        success: false,
        message: 'Please select an assigned Lab Specialist for this diagnostic test. If none appears, ask Hospital Admin to assign one first.'
      });
    }
    if (!mongoose.isValidObjectId(selectedSpecialistId)) {
      return res.status(400).json({ success: false, message: 'Invalid Lab Specialist selected.' });
    }

    const specialistQuery = { _id: selectedSpecialistId, role: 'lab', status: 'active' };
    if (tenantId) {
      specialistQuery.$or = [{ hospitalAdmin: tenantId }, { createdBy: tenantId }];
    }
    const assignedSpecialist = await User.findOne(specialistQuery).lean();
    if (!assignedSpecialist) {
      return res.status(404).json({
        success: false,
        message: 'Selected Lab Specialist is inactive or does not belong to this hospital.'
      });
    }
    if (!isSpecialistAuthorizedForTest(assignedSpecialist, labTest)) {
      return res.status(400).json({
        success: false,
        message: `Lab Specialist "${assignedSpecialist.name}" is not authorized for "${labTest.testName}" (${labTest.category}).`
      });
    }

    // Calculate expected turnaround completion date
    const expectedHours = labTest.turnaroundHours || 24;
    const expectedCompletionDate = new Date(Date.now() + expectedHours * 3600 * 1000);

    const request = await LabRequest.create({
      patient: patientId,
      doctor: doctorId || null,
      labTest: testId,
      requestedBy: req.user.id,
      assignedStaff: assignedSpecialist._id,
      priority: priority || 'Normal',
      sampleType: labTest.sampleType,
      clinicalNotes: clinicalNotes ? clinicalNotes.trim() : '',
      expectedCompletionDate,
      hospitalAdmin: tenantId,
      status: 'Requested',
      statusHistory: [
        {
          status: 'Requested',
          updatedBy: req.user.id,
          timestamp: new Date(),
          note: `Test requested by ${req.user.name} (${req.user.role}) -> Assigned to ${assignedSpecialist.name}`
        }
      ]
    });

    await AuditLog.create({
      action: 'LAB_REQUEST_CREATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'LabRequest',
      targetId: request._id.toString(),
      details: {
        testId: labTest._id.toString(),
        testName: labTest.testName,
        patientId,
        assignedStaff: assignedSpecialist._id.toString(),
        priority: request.priority
      }
    });

    const populated = await LabRequest.findById(request._id)
      .populate('labTest')
      .populate('patient', 'name email phone')
      .populate('doctor', 'name email')
      .populate('assignedStaff', 'name email');

    if (tenantId) {
      notifySafe({
        hospitalAdminId: tenantId,
        senderId: req.user.id,
        senderName: populated?.doctor?.name || req.user.name || 'Doctor',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [assignedSpecialist._id],
        title: `New Lab Test Assigned (${request.priority})`,
        message: `${labTest.testName} (${labTest.sampleType}) for ${populated?.patient?.name || 'Patient'}.`,
        priority: ['Urgent', 'Emergency', 'Stat'].includes(request.priority) ? 'Urgent' : 'Important',
        actionUrl: '/lab/queue'
      });

      if (req.user.role !== 'patient') {
        notifySafe({
          hospitalAdminId: tenantId,
          senderId: req.user.id,
          senderName: populated?.doctor?.name || req.user.name || 'Hospital Lab',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [patientId],
          title: 'Lab Test Ordered',
          message: `${labTest.testName} has been requested (Assigned Lab Specialist: ${assignedSpecialist.name}).`,
          priority: 'Normal',
          actionUrl: '/patient/lab-reports'
        });
      }
    }

    res.status(201).json({
      success: true,
      message: 'Laboratory investigation requested successfully.',
      labRequest: populated
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get lab requests based on role with search, filters, pagination
// @route   GET /api/lab/requests
// @access  Private
exports.getLabRequests = async (req, res, next) => {
  try {
    const {
      status,
      priority,
      search,
      startDate,
      endDate,
      page = 1,
      limit = 15
    } = req.query;

    const query = {};

    // Role-based access control
    if (req.user.role === 'patient') {
      query.patient = req.user.id;
    } else if (req.user.role === 'doctor') {
      query.doctor = req.user.id;
    } else if (req.user.role === 'admin') {
      query.hospitalAdmin = req.user.id;
    } else if (req.user.role === 'lab') {
      const tenantId = getLabTenantId(req.user);
      if (tenantId) query.hospitalAdmin = tenantId;
      query.assignedStaff = req.user.id;
    }

    // Status filter
    if (status && status !== 'All') {
      query.status = status;
    }

    // Priority filter
    if (priority && priority !== 'All') {
      query.priority = priority;
    }

    // Date range filter
    if (startDate || endDate) {
      query.createdAt = {};
      if (startDate) query.createdAt.$gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        query.createdAt.$lte = end;
      }
    }

    // Search filter across patient names, test names, codes
    if (search && search.trim()) {
      const s = search.trim();
      const matchedUsers = await User.find({
        $or: [
          { name: { $regex: s, $options: 'i' } },
          { email: { $regex: s, $options: 'i' } },
          { phone: { $regex: s, $options: 'i' } }
        ]
      }).select('_id');

      const matchedTests = await LabTest.find({
        $or: [
          { testName: { $regex: s, $options: 'i' } },
          { testCode: { $regex: s, $options: 'i' } }
        ]
      }).select('_id');

      const userIds = matchedUsers.map((u) => u._id);
      const testIds = matchedTests.map((t) => t._id);

      query.$or = [
        { patient: { $in: userIds } },
        { doctor: { $in: userIds } },
        { labTest: { $in: testIds } }
      ];
    }

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.max(1, Number(limit) || 15);
    const skip = (pageNum - 1) * limitNum;

    const total = await LabRequest.countDocuments(query);
    const requests = await LabRequest.find(query)
      .populate('labTest')
      .populate('patient', 'name email phone')
      .populate('doctor', 'name email')
      .populate('assignedStaff', 'name email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    res.status(200).json({
      success: true,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      requests
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get detailed single lab request
// @route   GET /api/lab/requests/:id
// @access  Private
exports.getLabRequestById = async (req, res, next) => {
  try {
    const labReq = await LabRequest.findById(req.params.id)
      .populate('labTest')
      .populate('patient', 'name email phone')
      .populate('doctor', 'name email')
      .populate('assignedStaff', 'name email')
      .populate('sampleCollectedBy', 'name email')
      .populate('rejectedBy', 'name email')
      .populate('reviewedBy', 'name email')
      .populate('publishedBy', 'name email')
      .populate('statusHistory.updatedBy', 'name email role');

    if (!labReq) {
      return res.status(404).json({ success: false, message: 'Lab request not found.' });
    }

    // Role-based authorization
    if (req.user.role === 'patient' && labReq.patient._id.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Unauthorized access to this lab request.' });
    }
    if (req.user.role === 'doctor' && labReq.doctor && labReq.doctor._id.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Unauthorized access to this patient request.' });
    }
    const staffAccessErr = ensureLabRequestStaffAccess(labReq, req.user);
    if (staffAccessErr) {
      return res.status(403).json({ success: false, message: staffAccessErr });
    }

    res.status(200).json({ success: true, labRequest: labReq });
  } catch (error) {
    next(error);
  }
};

// ==================== 4. SAMPLE COLLECTION & WORKFLOW STATE MACHINE ==================== //

// @desc    Update lab request status through systematic custody chain
// @route   PATCH /api/lab/requests/:id/status
// @access  Private (Lab Staff or Admin)
exports.updateRequestStatus = async (req, res, next) => {
  try {
    const { status, note, rejectionReason, sampleType, sampleNotes } = req.body;

    const validStatuses = [
      'Requested',
      'Accepted',
      'Sample Collected',
      'Processing',
      'Completed',
      'Reviewed',
      'Published',
      'Rejected',
      'Cancelled'
    ];

    if (!validStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status "${status}". Allowed values: ${validStatuses.join(', ')}`
      });
    }

    const labReq = await LabRequest.findById(req.params.id).populate('labTest');
    if (!labReq) {
      return res.status(404).json({ success: false, message: 'Lab request not found.' });
    }
    const staffAccessErr = ensureLabRequestStaffAccess(labReq, req.user);
    if (staffAccessErr) {
      return res.status(403).json({ success: false, message: staffAccessErr });
    }

    // Enforce valid transitions state machine
    const current = labReq.status;
    const allowedTransitions = {
      Requested: ['Accepted', 'Rejected', 'Cancelled'],
      Accepted: ['Sample Collected', 'Rejected', 'Cancelled'],
      'Sample Collected': ['Processing', 'Rejected', 'Cancelled'],
      Processing: ['Completed', 'Sample Collected', 'Rejected', 'Cancelled'],
      Completed: ['Reviewed', 'Published', 'Processing'],
      Reviewed: ['Published', 'Processing'],
      Published: [], // Released reports cannot directly jump status; requires amendments
      Rejected: ['Requested'], // Admin can reopen if needed
      Cancelled: []
    };

    if (allowedTransitions[current] && !allowedTransitions[current].includes(status) && req.user.role !== 'admin') {
      return res.status(400).json({
        success: false,
        message: `Invalid workflow transition from "${current}" to "${status}".`
      });
    }

    // Specific validation per transition
    if (status === 'Rejected') {
      if (!rejectionReason || !rejectionReason.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Clinical rejection reason is mandatory when rejecting a sample request.'
        });
      }
      labReq.rejectionReason = rejectionReason.trim();
      labReq.rejectedAt = new Date();
      labReq.rejectedBy = req.user.id;
    }

    if (status === 'Sample Collected') {
      labReq.sampleCollectedAt = new Date();
      labReq.sampleCollectedBy = req.user.id;
      if (sampleType && sampleType.trim()) {
        labReq.sampleType = sampleType.trim();
      }
      if (sampleNotes && sampleNotes.trim()) {
        labReq.sampleNotes = sampleNotes.trim();
      }
    }

    if (status === 'Accepted' && !labReq.assignedStaff) {
      labReq.assignedStaff = req.user.id;
    }

    labReq.status = status;
    labReq.statusHistory.push({
      status,
      updatedBy: req.user.id,
      timestamp: new Date(),
      note: note || (status === 'Rejected' ? `Sample rejected: ${rejectionReason}` : `Workflow progressed to ${status}`)
    });

    await labReq.save();

    await AuditLog.create({
      action: `LAB_STATUS_${status.toUpperCase().replace(/\s+/g, '_')}`,
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'LabRequest',
      targetId: labReq._id.toString(),
      details: {
        from: current,
        to: status,
        rejectionReason: status === 'Rejected' ? rejectionReason : undefined
      }
    });

    const populated = await LabRequest.findById(labReq._id)
      .populate('labTest')
      .populate('patient', 'name email phone')
      .populate('doctor', 'name email')
      .populate('assignedStaff', 'name email');

    if (labReq.hospitalAdmin && ['Sample Collected', 'Rejected', 'Cancelled', 'Published'].includes(status)) {
      const testName = populated?.labTest?.testName || 'Lab Test';
      const patientLabel = populated?.patient?.name || 'Patient';
      notifySafe({
        hospitalAdminId: labReq.hospitalAdmin,
        senderId: req.user.id,
        senderName: req.user.name || 'Laboratory',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [labReq.patient],
        title: `Lab Test Update: ${status}`,
        message:
          status === 'Rejected'
            ? `${testName} sample was rejected: ${rejectionReason}`
            : status === 'Sample Collected'
              ? `Sample collected for ${testName}. Processing will begin shortly.`
              : `${testName} request status changed to ${status}.`,
        priority: status === 'Rejected' ? 'Important' : 'Normal',
        actionUrl: '/patient/lab-reports'
      });

      if (labReq.doctor && ['Rejected', 'Sample Collected', 'Published'].includes(status)) {
        notifySafe({
          hospitalAdminId: labReq.hospitalAdmin,
          senderId: req.user.id,
          senderName: req.user.name || 'Laboratory',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [labReq.doctor],
          title: `Lab ${status}: ${testName}`,
          message:
            status === 'Rejected'
              ? `${testName} for ${patientLabel} was rejected: ${rejectionReason}`
              : `${testName} for ${patientLabel} is now "${status}".`,
          priority: status === 'Rejected' ? 'Important' : 'Normal',
          actionUrl: '/doctor/lab-requests'
        });
      }
    }

    res.status(200).json({
      success: true,
      message: `Request status transitioned to "${status}".`,
      labRequest: populated
    });
  } catch (error) {
    next(error);
  }
};

// ==================== 5. RESULTS ENTRY, AMENDMENTS & REPORT PUBLISHING ==================== //

// @desc    Record or update test results and submit/publish
// @route   POST /api/lab/results
// @access  Private (Lab Staff or Admin)
exports.recordLabResult = async (req, res, next) => {
  try {
    const { requestId, parameters, remarks, publishNow, amendmentReason } = req.body;

    if (!requestId) {
      return res.status(400).json({ success: false, message: 'Request ID is required.' });
    }

    const labReq = await LabRequest.findById(requestId).populate('labTest');
    if (!labReq) {
      return res.status(404).json({ success: false, message: 'Lab request not found.' });
    }
    const staffAccessErr = ensureLabRequestStaffAccess(labReq, req.user);
    if (staffAccessErr) {
      return res.status(403).json({ success: false, message: staffAccessErr });
    }

    let parsedParameters = parameters;
    if (typeof parameters === 'string') {
      try {
        parsedParameters = JSON.parse(parameters);
      } catch (e) {
        return res.status(400).json({ success: false, message: 'Invalid parameters format.' });
      }
    }

    if (!Array.isArray(parsedParameters) || parsedParameters.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'At least one measured test parameter result is required.'
      });
    }

    // Validate parameters
    for (const p of parsedParameters) {
      if (!p.parameterName || p.measuredValue === undefined || p.measuredValue === '') {
        return res.status(400).json({
          success: false,
          message: 'Each parameter must have a valid parameter name and measured value.'
        });
      }
    }

    let result = await LabResult.findOne({ labRequest: requestId });

    // Handle file upload
    let reportFileUrl = '';
    let reportFileName = '';
    let reportFileMimeType = '';
    if (req.file) {
      reportFileUrl = `/uploads/lab-reports/${req.file.filename}`;
      reportFileName = req.file.originalname;
      reportFileMimeType = req.file.mimetype;
    }

    const isPublishing = publishNow === true || publishNow === 'true';

    if (!result) {
      result = new LabResult({
        labRequest: requestId,
        patient: labReq.patient,
        performedBy: req.user.id,
        parameters: parsedParameters,
        remarks: remarks || 'Sample tested following standardized clinical pathology protocols.',
        reportFileUrl: reportFileUrl || '',
        reportFileName: reportFileName || '',
        reportFileMimeType: reportFileMimeType || ''
      });
    } else {
      // If already released, handle auditable amendment
      if (result.publishedAt) {
        if (!amendmentReason || !amendmentReason.trim()) {
          return res.status(400).json({
            success: false,
            message: 'An official amendment reason is mandatory to modify released pathology results.'
          });
        }

        result.amendmentHistory.push({
          amendedAt: new Date(),
          amendedBy: req.user.id,
          reason: amendmentReason.trim(),
          previousParameters: result.parameters,
          previousRemarks: result.remarks
        });
      }

      result.parameters = parsedParameters;
      if (remarks) result.remarks = remarks;
      if (reportFileUrl) {
        result.reportFileUrl = reportFileUrl;
        result.reportFileName = reportFileName;
        result.reportFileMimeType = reportFileMimeType;
      }
    }

    if (isPublishing) {
      result.publishedAt = new Date();
      result.publishedBy = req.user.id;
      labReq.status = 'Published';
      labReq.publishedAt = new Date();
      labReq.publishedBy = req.user.id;
    } else {
      labReq.status = 'Completed';
    }

    labReq.statusHistory.push({
      status: labReq.status,
      updatedBy: req.user.id,
      timestamp: new Date(),
      note: isPublishing
        ? 'Official verified diagnostic report released'
        : 'Bench results recorded; pending final review'
    });

    await result.save();
    await labReq.save();

    await AuditLog.create({
      action: isPublishing ? 'LAB_REPORT_RELEASED' : 'LAB_RESULT_RECORDED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'LabResult',
      targetId: result._id.toString(),
      details: {
        requestId,
        parameterCount: parsedParameters.length,
        isAmended: result.amendmentHistory.length > 0,
        published: isPublishing
      }
    });

    if (labReq.hospitalAdmin) {
      const testTitle = labReq.labTest?.testName || 'Lab Test';
      if (isPublishing) {
        notifySafe({
          hospitalAdminId: labReq.hospitalAdmin,
          senderId: req.user.id,
          senderName: req.user.name || 'Pathology Lab',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [labReq.patient],
          title: `Lab Report Ready: ${testTitle}`,
          message: `Your verified ${testTitle} diagnostic report has been published.${reportFileName ? ` File attached: ${reportFileName}` : ''}`,
          priority: 'Important',
          actionUrl: '/patient/lab-reports'
        });
        if (labReq.doctor) {
          notifySafe({
            hospitalAdminId: labReq.hospitalAdmin,
            senderId: req.user.id,
            senderName: req.user.name || 'Pathology Lab',
            senderRole: req.user.role,
            targetType: 'user',
            recipientIds: [labReq.doctor],
            title: `Lab Report Released: ${testTitle}`,
            message: `Verified report for ${testTitle} is now available for review.`,
            priority: 'Important',
            actionUrl: '/doctor/lab-requests'
          });
        }
      } else {
        notifySafe({
          hospitalAdminId: labReq.hospitalAdmin,
          senderId: req.user.id,
          senderName: req.user.name || 'Lab Specialist',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [labReq.hospitalAdmin],
          title: `Lab Result Completed (Pending Release)`,
          message: `Bench results recorded for ${testTitle}. Ready for review & release.`,
          priority: 'Normal',
          actionUrl: '/admin/laboratory'
        });
      }
    }

    res.status(200).json({
      success: true,
      message: isPublishing
        ? 'Official diagnostic report published and released successfully.'
        : 'Test results saved as completed (awaiting review/release).',
      result
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Review and release lab results (Supervisor / Pathologist)
// @route   PATCH /api/lab/results/:requestId/review
// @access  Private (Lab Staff, Admin)
exports.reviewAndReleaseResult = async (req, res, next) => {
  try {
    const { action, notes } = req.body; // action: 'review' | 'release'

    const labReq = await LabRequest.findById(req.params.requestId);
    if (!labReq) {
      return res.status(404).json({ success: false, message: 'Lab request not found.' });
    }
    const staffAccessErr = ensureLabRequestStaffAccess(labReq, req.user);
    if (staffAccessErr) {
      return res.status(403).json({ success: false, message: staffAccessErr });
    }

    const result = await LabResult.findOne({ labRequest: req.params.requestId });
    if (!result) {
      return res.status(404).json({
        success: false,
        message: 'Cannot review or release: no results have been recorded for this request yet.'
      });
    }

    if (action === 'review') {
      labReq.status = 'Reviewed';
      labReq.reviewedBy = req.user.id;
      labReq.reviewedAt = new Date();
      labReq.reviewNotes = notes || 'Diagnostic results verified and approved by supervising pathologist.';

      result.reviewedBy = req.user.id;
      result.reviewedAt = new Date();

      labReq.statusHistory.push({
        status: 'Reviewed',
        updatedBy: req.user.id,
        timestamp: new Date(),
        note: labReq.reviewNotes
      });

      await AuditLog.create({
        action: 'LAB_REPORT_REVIEWED',
        performedBy: req.user.id,
        role: req.user.role,
        targetEntity: 'LabResult',
        targetId: result._id.toString(),
        details: { requestId: labReq._id.toString(), notes: labReq.reviewNotes }
      });
    } else if (action === 'release') {
      labReq.status = 'Published';
      labReq.publishedBy = req.user.id;
      labReq.publishedAt = new Date();

      result.publishedBy = req.user.id;
      result.publishedAt = new Date();

      labReq.statusHistory.push({
        status: 'Published',
        updatedBy: req.user.id,
        timestamp: new Date(),
        note: 'Diagnostic report released to patient and physician.'
      });

      await AuditLog.create({
        action: 'LAB_REPORT_RELEASED',
        performedBy: req.user.id,
        role: req.user.role,
        targetEntity: 'LabResult',
        targetId: result._id.toString(),
        details: { requestId: labReq._id.toString() }
      });
    } else {
      return res.status(400).json({
        success: false,
        message: 'Invalid action specified. Must be "review" or "release".'
      });
    }

    await labReq.save();
    await result.save();

    if (action === 'release' && labReq.hospitalAdmin) {
      notifySafe({
        hospitalAdminId: labReq.hospitalAdmin,
        senderId: req.user.id,
        senderName: req.user.name || 'Pathology Lab',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [labReq.patient],
        title: 'Official Lab Report Released',
        message: 'Your verified pathology report has been released and is available to view & print.',
        priority: 'Important',
        actionUrl: '/patient/lab-reports'
      });
      if (labReq.doctor) {
        notifySafe({
          hospitalAdminId: labReq.hospitalAdmin,
          senderId: req.user.id,
          senderName: req.user.name || 'Pathology Lab',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [labReq.doctor],
          title: 'Lab Report Released',
          message: 'A lab report for your referred patient has been released.',
          priority: 'Important',
          actionUrl: '/doctor/lab-requests'
        });
      }
    }

    res.status(200).json({
      success: true,
      message: action === 'review' ? 'Diagnostic report reviewed and verified.' : 'Diagnostic report officially released.',
      result,
      labRequest: labReq
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get lab results for a request or patient
// @route   GET /api/lab/results/:requestId
// @access  Private
exports.getLabResult = async (req, res, next) => {
  try {
    const result = await LabResult.findOne({ labRequest: req.params.requestId })
      .populate('performedBy', 'name email role')
      .populate('reviewedBy', 'name email role')
      .populate('publishedBy', 'name email role')
      .populate('amendmentHistory.amendedBy', 'name email')
      .populate({
        path: 'labRequest',
        populate: [
          { path: 'labTest' },
          { path: 'doctor', select: 'name email phone' },
          { path: 'assignedStaff', select: 'name email' }
        ]
      })
      .populate('patient', 'name email phone');

    if (!result) {
      return res.status(404).json({
        success: false,
        message: 'No clinical results recorded yet for this request.'
      });
    }

    // Role security check
    if (req.user.role === 'patient') {
      if (result.patient._id.toString() !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Unauthorized access to report.' });
      }
      if (!result.publishedAt) {
        return res.status(403).json({
          success: false,
          message: 'Report is still undergoing clinical laboratory verification and has not been released yet.'
        });
      }
    }
    const staffAccessErr = ensureLabRequestStaffAccess(result.labRequest, req.user);
    if (staffAccessErr) {
      return res.status(403).json({ success: false, message: staffAccessErr });
    }

    res.status(200).json({
      success: true,
      result
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Securely download uploaded lab report file
// @route   GET /api/lab/reports/:requestId/download
// @access  Private
exports.downloadReportFile = async (req, res, next) => {
  try {
    const result = await LabResult.findOne({ labRequest: req.params.requestId })
      .populate('patient', 'name')
      .populate('labRequest');

    if (!result) {
      return res.status(404).json({ success: false, message: 'Report record not found.' });
    }

    // Role checks
    if (req.user.role === 'patient') {
      if (result.patient._id.toString() !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Access denied.' });
      }
      if (!result.publishedAt) {
        return res.status(403).json({
          success: false,
          message: 'Report is not yet released for download.'
        });
      }
    }
    const staffAccessErr = ensureLabRequestStaffAccess(result.labRequest, req.user);
    if (staffAccessErr) {
      return res.status(403).json({ success: false, message: staffAccessErr });
    }

    if (!result.reportFileUrl) {
      return res.status(404).json({
        success: false,
        message: 'No attached scanned/signed file for this report. Please use the electronic print certificate.'
      });
    }

    // Sanitize path against directory traversal
    const safeFilename = path.basename(result.reportFileUrl);
    const filePath = path.join(__dirname, '../uploads/lab-reports', safeFilename);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({
        success: false,
        message: 'Attached report file could not be located on the server.'
      });
    }

    await AuditLog.create({
      action: 'LAB_REPORT_DOWNLOADED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'LabResult',
      targetId: result._id.toString(),
      details: { requestId: req.params.requestId }
    });

    const downloadName = result.reportFileName || safeFilename;
    res.download(filePath, downloadName);
  } catch (error) {
    next(error);
  }
};

// @desc    Admin deletes a lab test request
// @route   DELETE /api/lab/requests/:id
// @access  Private/Admin
exports.deleteLabRequest = async (req, res, next) => {
  try {
    const request = await LabRequest.findById(req.params.id);
    if (!request) {
      return res.status(404).json({ success: false, message: 'Lab request order not found.' });
    }

    // Delete associated result and files if any
    await LabResult.deleteMany({ labRequest: req.params.id });
    await LabRequest.findByIdAndDelete(req.params.id);

    await AuditLog.create({
      action: 'ADMIN_DELETED_LAB_REQUEST',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'LabRequest',
      targetId: req.params.id,
      details: { patientId: String(request.patient), testId: String(request.labTest) }
    });

    res.status(200).json({
      success: true,
      message: 'Lab request order and associated findings deleted successfully.'
    });
  } catch (error) {
    next(error);
  }
};
