const mongoose = require('mongoose');
const User = require('../models/User');
const Appointment = require('../models/Appointment');
const LabRequest = require('../models/LabRequest');
const LabTest = require('../models/LabTest');
const Prescription = require('../models/Prescription');
const AuditLog = require('../models/AuditLog');
const DoctorProfile = require('../models/DoctorProfile');
const Department = require('../models/Department');
const Bed = require('../models/Bed');
const Ambulance = require('../models/Ambulance');

// @desc    Get aggregated Admin Dashboard metrics & trends
// @route   GET /api/reports/admin-dashboard
// @access  Private (Admin)
exports.getAdminDashboardStats = async (req, res, next) => {
  try {
    const adminId = req.user.id;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    // Multi-tenant SaaS queries for this specific hospital admin
    const userScope = { $or: [{ hospitalAdmin: adminId }, { createdBy: adminId }] };
    const apptScope = { hospitalAdmin: adminId };
    const deptScope = { ...userScope, status: 'active' };
    const labScope = { hospitalAdmin: adminId };

    const [
      totalPatients,
      totalDoctors,
      totalLabStaff,
      totalAppointments,
      todayAppointments,
      pendingAppointments,
      completedAppointments,
      cancelledAppointments,
      pendingLabTests,
      completedLabTests,
      allDoctorProfiles,
      allDepartments,
      recentAppointments
    ] = await Promise.all([
      User.countDocuments({ role: 'patient', ...userScope }),
      User.countDocuments({ role: 'doctor', ...userScope }),
      User.countDocuments({ role: 'lab', ...userScope }),
      Appointment.countDocuments(apptScope),
      Appointment.countDocuments({ ...apptScope, appointmentDate: { $gte: todayStart, $lte: todayEnd } }),
      Appointment.countDocuments({ ...apptScope, status: { $in: ['Pending', 'Confirmed'] } }),
      Appointment.countDocuments({ ...apptScope, status: 'Completed' }),
      Appointment.countDocuments({ ...apptScope, status: { $in: ['Cancelled', 'Rejected'] } }),
      LabRequest.countDocuments({ ...labScope, status: { $in: ['Requested', 'Accepted', 'Sample Collected', 'Processing'] } }),
      LabRequest.countDocuments({ ...labScope, status: { $in: ['Completed', 'Published', 'Reviewed'] } }),
      DoctorProfile.find().populate({
        path: 'user',
        match: userScope,
        select: 'name status'
      }),
      Department.find(deptScope),
      Appointment.find(apptScope)
        .populate('doctor', 'name')
        .populate('patient', 'name')
        .sort({ createdAt: -1 })
        .limit(8)
    ]);

    // ==================== 1. DAILY 7-DAY TREND ==================== //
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

      // Compare across both appointmentDate and createdAt scoped to this tenant
      const [apptCount, compCount] = await Promise.all([
        Appointment.countDocuments({
          ...apptScope,
          $or: [
            { appointmentDate: { $gte: startOfDay, $lte: endOfDay } },
            { createdAt: { $gte: startOfDay, $lte: endOfDay } }
          ]
        }),
        Appointment.countDocuments({
          ...apptScope,
          status: 'Completed',
          updatedAt: { $gte: startOfDay, $lte: endOfDay }
        })
      ]);

      weekTotal += apptCount;

      daysTrend.push({
        day: dayName,
        date: startOfDay.toISOString().split('T')[0],
        appointments: apptCount,
        completed: compCount
      });
    }

    // Previous 7 days total for badge calculation scoped to this tenant
    const prevWeekStart = new Date();
    prevWeekStart.setDate(now.getDate() - 13);
    prevWeekStart.setHours(0, 0, 0, 0);
    const prevWeekEnd = new Date();
    prevWeekEnd.setDate(now.getDate() - 7);
    prevWeekEnd.setHours(23, 59, 59, 999);

    prevWeekTotal = await Appointment.countDocuments({
      ...apptScope,
      createdAt: { $gte: prevWeekStart, $lte: prevWeekEnd }
    });

    let badgeText = 'Live Sync Active';
    let badgePositive = true;
    if (weekTotal > prevWeekTotal && prevWeekTotal > 0) {
      const pct = Math.round(((weekTotal - prevWeekTotal) / prevWeekTotal) * 100);
      badgeText = `+${pct}% High Inflow`;
      badgePositive = true;
    } else if (weekTotal < prevWeekTotal && prevWeekTotal > 0) {
      const pct = Math.round(((prevWeekTotal - weekTotal) / prevWeekTotal) * 100);
      badgeText = `-${pct}% Patient Load`;
      badgePositive = false;
    }

    // ==================== 2. MONTHLY 6-MONTH ROLLING TIMELINE ==================== //
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthlyIntake = [];
    const monthlyAttendance = [];

    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const year = d.getFullYear();
      const month = d.getMonth();
      const label = monthNames[month];

      const startOfMonth = new Date(year, month, 1, 0, 0, 0, 0);
      const endOfMonth = new Date(year, month + 1, 0, 23, 59, 59, 999);

      const [mAppts, mCompleted, mLabs] = await Promise.all([
        Appointment.countDocuments({
          ...apptScope,
          $or: [
            { appointmentDate: { $gte: startOfMonth, $lte: endOfMonth } },
            { createdAt: { $gte: startOfMonth, $lte: endOfMonth } }
          ]
        }),
        Appointment.countDocuments({
          ...apptScope,
          status: 'Completed',
          appointmentDate: { $gte: startOfMonth, $lte: endOfMonth }
        }),
        LabRequest.countDocuments({
          ...labScope,
          createdAt: { $gte: startOfMonth, $lte: endOfMonth }
        })
      ]);

      monthlyIntake.push({
        label,
        encounters: mAppts + mLabs,
        appointments: mAppts,
        completed: mCompleted,
        labs: mLabs
      });

      monthlyAttendance.push({
        label,
        val1: mAppts,
        val2: mCompleted
      });
    }

    // ==================== 3. DEPARTMENT WORKLOAD DISTRIBUTION ==================== //
    const adminObjectId = mongoose.Types.ObjectId.isValid(adminId)
      ? new mongoose.Types.ObjectId(adminId)
      : adminId;

    const apptsByDoctor = await Appointment.aggregate([
      {
        $match: {
          hospitalAdmin: adminObjectId
        }
      },
      {
        $group: {
          _id: '$doctor',
          total: { $sum: 1 },
          completed: {
            $sum: { $cond: [{ $eq: ['$status', 'Completed'] }, 1, 0] }
          }
        }
      }
    ]);

    const deptAgg = {};
    allDepartments.forEach((d) => {
      deptAgg[d.name] = { scheduled: 0, completed: 0 };
    });

    allDoctorProfiles.forEach((dp) => {
      const dept = dp.department || dp.specialization || 'General OPD';
      if (!deptAgg[dept]) {
        deptAgg[dept] = { scheduled: 0, completed: 0 };
      }
    });

    apptsByDoctor.forEach((item) => {
      const docIdStr = item._id ? item._id.toString() : '';
      const dp = allDoctorProfiles.find((p) => p.user && p.user._id.toString() === docIdStr);
      const dept = dp ? dp.department || dp.specialization : 'General OPD';
      if (!deptAgg[dept]) {
        deptAgg[dept] = { scheduled: 0, completed: 0 };
      }
      deptAgg[dept].scheduled += item.total;
      deptAgg[dept].completed += item.completed;
    });

    const palette = ['#10B981', '#0E9FAD', '#6366F1', '#F59E0B', '#EC4899', '#8B5CF6', '#14B8A6', '#F43F5E'];

    const departmentMix = Object.keys(deptAgg).map((dept, i) => ({
      label: dept,
      value: deptAgg[dept].scheduled,
      color: palette[i % palette.length]
    }));

    const departmentThroughput = Object.keys(deptAgg).map((dept) => ({
      label: dept.length > 9 ? dept.substring(0, 8) + '…' : dept,
      fullName: dept,
      val1: deptAgg[dept].scheduled,
      val2: deptAgg[dept].completed
    }));

    // ==================== 4. APPOINTMENT STATUS RATIO ==================== //
    const confirmedAppts = await Appointment.countDocuments({ ...apptScope, status: { $in: ['Confirmed', 'In Progress'] } });
    const appointmentStatusMix = [
      { label: 'Completed Visits', value: completedAppointments, color: '#10B981' },
      { label: 'Confirmed / Active', value: confirmedAppts, color: '#0E9FAD' },
      { label: 'Pending Approval', value: pendingAppointments, color: '#F59E0B' },
      { label: 'Cancelled / Rejected', value: cancelledAppointments, color: '#F43F5E' }
    ];

    // ==================== 5. LAB REQUISITIONS STATUS ==================== //
    const processingLabs = await LabRequest.countDocuments({
      ...labScope,
      status: { $in: ['Processing', 'Sample Collected', 'Accepted'] }
    });
    const pendingLabs = await LabRequest.countDocuments({ ...labScope, status: 'Requested' });
    const cancelledLabs = await LabRequest.countDocuments({ ...labScope, status: { $in: ['Cancelled', 'Rejected'] } });

    const labStatusMix = [
      { label: 'Published / Ready', value: completedLabTests, color: '#10B981' },
      { label: 'Specimen Processing', value: processingLabs, color: '#0E9FAD' },
      { label: 'Pending Order', value: pendingLabs, color: '#F59E0B' },
      { label: 'Cancelled', value: cancelledLabs, color: '#F43F5E' }
    ];

    // ==================== 6. USER DEMOGRAPHICS ==================== //
    // MULTI-TENANT: Regular hospital admin should only see their clinical personnel and patients
    const userDemographics = [
      { label: 'Registered Patients', value: totalPatients, color: '#10B981' },
      { label: 'Attending Doctors', value: totalDoctors, color: '#0E9FAD' },
      { label: 'Laboratory Staff', value: totalLabStaff, color: '#8B5CF6' }
    ];

    // ==================== 7. ESTIMATED REVENUE MIS (TENANT-SCOPED) ==================== //
    let consultationRevenue = 0;
    apptsByDoctor.forEach((item) => {
      const docIdStr = item._id ? item._id.toString() : '';
      const dp = allDoctorProfiles.find((p) => p.user && p.user._id.toString() === docIdStr);
      const fee = dp ? Number(dp.consultationFee || 0) : 0;
      consultationRevenue += (item.completed || 0) * fee;
    });

    const completedLabDocs = await LabRequest.find({
      ...labScope,
      status: { $in: ['Completed', 'Published', 'Reviewed'] }
    }).populate('labTest', 'price');

    const labRevenue = completedLabDocs.reduce((sum, reqDoc) => {
      return sum + (reqDoc.labTest?.price ? Number(reqDoc.labTest.price) : 0);
    }, 0);

    const estimatedRevenue = consultationRevenue + labRevenue;

    res.status(200).json({
      success: true,
      stats: {
        totalPatients,
        totalDoctors,
        totalLabStaff,
        totalAppointments,
        todayAppointments,
        pendingAppointments,
        completedAppointments,
        cancelledAppointments,
        pendingLabTests,
        completedLabTests,
        consultationRevenue,
        labRevenue,
        estimatedRevenue
      },
      charts: {
        daysTrend,
        badgeText,
        badgePositive,
        monthlyIntake,
        monthlyAttendance,
        departmentMix,
        departmentThroughput,
        appointmentStatusMix,
        labStatusMix,
        userDemographics
      },
      recentAppointments
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Generate filtered report data
// @route   GET /api/reports/summary
// @access  Private (Admin)
exports.getReportsSummary = async (req, res, next) => {
  try {
    const { startDate, endDate, reportType } = req.query;

    const dateFilter = {};
    if (startDate && endDate) {
      dateFilter.createdAt = {
        $gte: new Date(startDate),
        $lte: new Date(new Date(endDate).setHours(23, 59, 59, 999))
      };
    }

    const isAdmin = req.user.role === 'admin';
    const tenantScope = isAdmin ? { hospitalAdmin: req.user.id } : {};
    const patientScope = isAdmin ? { $or: [{ hospitalAdmin: req.user.id }, { createdBy: req.user.id }] } : {};

    let reportData = {};

    if (reportType === 'appointments' || !reportType) {
      reportData.appointments = await Appointment.find({ ...dateFilter, ...tenantScope })
        .populate('doctor', 'name')
        .populate('patient', 'name phone')
        .sort({ appointmentDate: -1 });
    }

    if (reportType === 'lab' || !reportType) {
      reportData.labRequests = await LabRequest.find({ ...dateFilter, ...tenantScope })
        .populate('labTest')
        .populate('patient', 'name')
        .populate('doctor', 'name')
        .sort({ createdAt: -1 });
    }

    if (reportType === 'patients' || !reportType) {
      reportData.patients = await User.find({ role: 'patient', ...patientScope, ...dateFilter })
        .select('-password')
        .sort({ createdAt: -1 });
    }

    res.status(200).json({
      success: true,
      data: reportData
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get paginated audit logs with action & role filtering
// @route   GET /api/reports/audit-logs
// @access  Private (Admin)
exports.getAuditLogs = async (req, res, next) => {
  try {
    const { action, role, page = 1, limit = 20 } = req.query;

    const query = {};
    if (req.user.role === 'admin') {
      const tenantUserIds = await User.find({
        $or: [
          { _id: req.user.id },
          { hospitalAdmin: req.user.id },
          { createdBy: req.user.id }
        ]
      }).distinct('_id');
      query.performedBy = { $in: tenantUserIds };
    }
    if (action && action !== 'all') {
      query.action = action;
    }
    if (role && role !== 'all') {
      query.role = role;
    }

    const skip = (Number(page) - 1) * Number(limit);
    const total = await AuditLog.countDocuments(query);
    const logs = await AuditLog.find(query)
      .populate('performedBy', 'name email role')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit));

    res.status(200).json({
      success: true,
      total,
      page: Number(page),
      totalPages: Math.ceil(total / Number(limit)),
      logs
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get aggregated SuperAdmin Global Platform Stats, Trends & HighCharts analytics
// @route   GET /api/reports/superadmin-analytics
// @access  Private (SuperAdmin)
exports.getSuperAdminAnalytics = async (req, res, next) => {
  try {
    const [
      totalAdmins,
      activeAdmins,
      blockedAdmins,
      totalDoctors,
      totalStaff,
      totalPatients,
      totalDepartments,
      totalBeds,
      occupiedBeds,
      availableBeds,
      totalLabTests,
      totalAppointments,
      completedAppointments,
      cancelledAppointments
    ] = await Promise.all([
      User.countDocuments({ role: 'admin' }),
      User.countDocuments({ role: 'admin', status: 'active' }),
      User.countDocuments({ role: 'admin', status: 'blocked' }),
      User.countDocuments({ role: 'doctor' }),
      User.countDocuments({ role: { $in: ['staff', 'receptionist', 'nurse', 'radiologist'] } }),
      User.countDocuments({ role: 'patient' }),
      Department.countDocuments(),
      Bed.countDocuments(),
      Bed.countDocuments({ status: 'occupied' }),
      Bed.countDocuments({ status: 'available' }),
      LabTest.countDocuments(),
      Appointment.countDocuments(),
      Appointment.countDocuments({ status: 'Completed' }),
      Appointment.countDocuments({ status: { $in: ['Cancelled', 'Rejected'] } })
    ]);

    // 1. 7-Day Platform Activity Trend (Area / HighChart Line)
    const now = new Date();
    const platformTrend = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(now.getDate() - i);
      const startOfDay = new Date(d.setHours(0, 0, 0, 0));
      const endOfDay = new Date(d.setHours(23, 59, 59, 999));
      const dayName = startOfDay.toLocaleDateString('en-US', { weekday: 'short' });

      const [apptCount, patientCount, auditCount] = await Promise.all([
        Appointment.countDocuments({ createdAt: { $gte: startOfDay, $lte: endOfDay } }),
        User.countDocuments({ role: 'patient', createdAt: { $gte: startOfDay, $lte: endOfDay } }),
        AuditLog.countDocuments({ createdAt: { $gte: startOfDay, $lte: endOfDay } })
      ]);

      platformTrend.push({
        day: dayName,
        date: startOfDay.toISOString().split('T')[0],
        appointments: apptCount,
        newPatients: patientCount,
        auditActions: auditCount
      });
    }

    // 2. Admin Resource Allocation vs Capacity Quotas (HighChart Multi-Bar comparison)
    const admins = await User.find({ role: 'admin' }).select('name email quotas status createdAt').limit(10);
    const adminCapacityBreakdown = await Promise.all(
      admins.map(async (adm) => {
        const [docsCount, staffsCount, driversCount, ambulancesCount, bedsCount, deptsCount, labsCount] = await Promise.all([
          User.countDocuments({ role: 'doctor', createdBy: adm._id }),
          User.countDocuments({ role: { $in: ['staff', 'receptionist', 'nurse', 'radiologist'] }, createdBy: adm._id }),
          User.countDocuments({ role: 'driver', createdBy: adm._id }),
          Ambulance.countDocuments({ hospitalAdmin: adm._id }),
          Bed.countDocuments({ createdBy: adm._id }),
          Department.countDocuments({ createdBy: adm._id }),
          LabTest.countDocuments({ createdBy: adm._id })
        ]);

        return {
          adminId: adm._id,
          name: adm.name,
          email: adm.email,
          status: adm.status,
          quotas: adm.quotas || {
            maxDoctors: 50,
            maxStaffs: 50,
            maxBeds: 100,
            maxDepartments: 20,
            maxLabs: 50,
            maxDrivers: 5,
            maxAmbulances: 5
          },
          consumed: {
            doctors: docsCount,
            staffs: staffsCount,
            drivers: driversCount,
            ambulances: ambulancesCount,
            beds: bedsCount,
            departments: deptsCount,
            labs: labsCount
          }
        };
      })
    );

    // 3. User Role Distribution (Donut / Pie Chart)
    const roleDistribution = [
      { label: 'Administrators', value: totalAdmins, color: '#0D9488' },
      { label: 'Physicians/Doctors', value: totalDoctors, color: '#10B981' },
      { label: 'Clinical Staff & Lab', value: totalStaff, color: '#F59E0B' },
      { label: 'Patients', value: totalPatients, color: '#6366F1' }
    ];

    // 4. Hospital Bed Utilization (Donut)
    const bedUtilization = [
      { label: 'Occupied Beds', value: occupiedBeds, color: '#E11D48' },
      { label: 'Available Clean', value: availableBeds, color: '#10B981' },
      { label: 'Maintenance / Other', value: Math.max(0, totalBeds - (occupiedBeds + availableBeds)), color: '#94A3B8' }
    ];

    res.status(200).json({
      success: true,
      stats: {
        totalAdmins,
        activeAdmins,
        blockedAdmins,
        totalDoctors,
        totalStaff,
        totalPatients,
        totalDepartments,
        totalBeds,
        occupiedBeds,
        availableBeds,
        totalLabTests,
        totalAppointments,
        completedAppointments,
        cancelledAppointments
      },
      charts: {
        platformTrend,
        adminCapacityBreakdown,
        roleDistribution,
        bedUtilization
      }
    });
  } catch (error) {
    next(error);
  }
};
