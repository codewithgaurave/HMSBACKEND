const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const User = require('../models/User');
const DoctorProfile = require('../models/DoctorProfile');
const PatientProfile = require('../models/PatientProfile');
const LabTest = require('../models/LabTest');
const AuditLog = require('../models/AuditLog');
const { notifySafe } = require('../utils/pushNotification');

const resolveLabScopeForTenant = async ({ categories, testIds, tenantId }) => {
  const cleanCategories = Array.isArray(categories)
    ? [...new Set(categories.map((c) => String(c).trim()).filter(Boolean))]
    : [];

  let cleanTestIds = [];
  if (Array.isArray(testIds) && testIds.length > 0) {
    const validIds = [...new Set(testIds.map((id) => String(id).trim()).filter((id) => mongoose.isValidObjectId(id)))];
    if (validIds.length > 0) {
      const testQuery = { _id: { $in: validIds } };
      if (tenantId) {
        testQuery.$or = [{ hospitalAdmin: tenantId }, { createdBy: tenantId }];
      }
      const matchedTests = await LabTest.find(testQuery).select('_id').lean();
      cleanTestIds = matchedTests.map((t) => t._id);
    }
  }

  return { cleanCategories, cleanTestIds };
};

// @desc    Get all users with search, role filter & pagination
// @route   GET /api/users
// @access  Private/Admin/Superadmin
exports.getUsers = async (req, res, next) => {
  try {
    const { search, role, status, page = 1, limit = 10 } = req.query;

    const query = {};

    // If request is from superadmin, they manage admin accounts
    if (req.user.role === 'superadmin') {
      if (role && role !== 'all') {
        query.role = role;
      } else if (req.user.role === 'nurse') {
        const tenantId = req.user.hospitalAdmin || req.user.createdBy;
        query.role = 'nurse';
        query.status = 'active';
        query._id = req.user.id;
        if (tenantId) {
          query.$or = [
            { hospitalAdmin: tenantId },
            { createdBy: tenantId }
          ];
        }
      } else {
        query.role = 'admin';
      }
    } else {
      // Regular admin / staff shouldn't see superadmin or ANY admin accounts in User Management
      // MULTI-TENANT SAAS: Scoped strictly to their own hospital administration
      const tenantId = req.user.role === 'admin' ? req.user.id : (req.user.hospitalAdmin || req.user.createdBy);
      query.role = { $nin: ['superadmin', 'admin'] };
      query.$and = [
        {
          $or: [
            { hospitalAdmin: tenantId },
            { createdBy: tenantId }
          ]
        }
      ];

      // If a specific sub-role filter was requested (doctor, patient, lab), apply it safely
      if (role && role !== 'all' && role !== 'admin' && role !== 'superadmin') {
        query.role = role;
      }
    }

    if (search) {
      const searchCondition = {
        $or: [
          { name: { $regex: search, $options: 'i' } },
          { email: { $regex: search, $options: 'i' } },
          { phone: { $regex: search, $options: 'i' } }
        ]
      };
      if (query.$and) {
        query.$and.push(searchCondition);
      } else {
        query.$or = searchCondition.$or;
      }
    }

    if (status && status !== 'all') {
      query.status = status;
    }

    const skip = (Number(page) - 1) * Number(limit);
    const totalUsers = await User.countDocuments(query);
    const users = await User.find(query)
      .select('-password')
      .populate('assignedLabTests', 'testName testCode category')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit));

    res.status(200).json({
      success: true,
      total: totalUsers,
      page: Number(page),
      totalPages: Math.ceil(totalUsers / Number(limit)),
      users
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get single user by ID
// @route   GET /api/users/:id
// @access  Private (Admin, Superadmin or Self)
exports.getUserById = async (req, res, next) => {
  try {
    // Only superadmin, admin or the user themselves can view their full user record
    if (!['superadmin', 'admin'].includes(req.user.role) && req.user.id !== req.params.id) {
      return res.status(403).json({ success: false, message: 'Unauthorized access to user profile.' });
    }

    const user = await User.findById(req.params.id)
      .select('-password')
      .populate('assignedLabTests', 'testName testCode category');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }
    if (req.user.role === 'admin' && req.user.id !== user._id.toString()) {
      const belongsToAdmin =
        user.hospitalAdmin?.toString() === req.user.id ||
        user.createdBy?.toString() === req.user.id;
      if (!belongsToAdmin) {
        return res.status(403).json({ success: false, message: 'Access denied: User belongs to another hospital.' });
      }
    }

    let profile = null;
    if (user.role === 'doctor') {
      profile = await DoctorProfile.findOne({ user: user._id });
    } else if (user.role === 'patient') {
      profile = await PatientProfile.findOne({ user: user._id });
    }

    res.status(200).json({
      success: true,
      user,
      profile
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Admin creates new user (Doctor, Lab staff, Admin, Patient)
// @route   POST /api/users
// @access  Private/Admin
exports.createUser = async (req, res, next) => {
  try {
    const {
      name,
      email,
      password,
      role,
      phone,
      specialization,
      qualifications,
      experienceYears,
      consultationFee,
      department,
      roomNumber,
      gender,
      bloodGroup,
      dateOfBirth,
      address,
      emergencyContact,
      emergencyName,
      emergencyPhone,
      emergencyRel,
      assignedLabCategories,
      assignedLabTests
    } = req.body;

    if (!name || !email || !password || !role) {
      return res.status(400).json({
        success: false,
        message: 'Name, email, password, and role are required fields.'
      });
    }

    // Superadmin is only allowed to create Admin users
    if (req.user.role === 'superadmin' && role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Superadmin is only authorized to create and manage Admin accounts.'
      });
    }

    // Regular admin cannot create a superadmin
    if (req.user.role === 'admin' && role === 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Admin cannot create a Superadmin account.'
      });
    }

    // Counter/Reception staff can only register patient accounts inside their hospital
    if (req.user.role === 'staff' && role !== 'patient') {
      return res.status(403).json({
        success: false,
        message: 'Hospital staff can only register patient accounts.'
      });
    }

    const staffTenantId = req.user.role === 'staff' ? (req.user.hospitalAdmin || req.user.createdBy || null) : null;
    if (req.user.role === 'staff' && !staffTenantId) {
      return res.status(403).json({
        success: false,
        message: 'Hospital tenant could not be determined for this staff account.'
      });
    }

    // Enforcement of SuperAdmin Quotas & Permissions for Admin
    if (req.user.role === 'admin') {
      const adminUser = await User.findById(req.user.id);
      if (adminUser) {
        if (role === 'doctor') {
          if (adminUser.permissions?.canManageDoctors === false) {
            return res.status(403).json({
              success: false,
              message: 'Permission denied: Super Administrator has restricted your permission to add doctors.'
            });
          }
          const maxDoctors = adminUser.quotas?.maxDoctors ?? 50;
          const currentDoctorsCount = await User.countDocuments({ role: 'doctor', createdBy: adminUser._id });
          if (maxDoctors > 0 && currentDoctorsCount >= maxDoctors) {
            return res.status(403).json({
              success: false,
              quotaExceeded: true,
              resourceType: 'doctors',
              resourceLabel: 'Doctors',
              currentUsage: currentDoctorsCount,
              currentLimit: maxDoctors,
              message: `Doctor quota limit reached (${currentDoctorsCount}/${maxDoctors}). Please submit a quota extension request to the Super Administrator.`
            });
          }
        }

        if (role === 'lab' || role === 'radiologist' || role === 'staff' || role === 'nurse') {
          if (adminUser.permissions?.canManageStaffs === false) {
            return res.status(403).json({
              success: false,
              message: 'Permission denied: Super Administrator has restricted your permission to add laboratory, radiology, or staff accounts.'
            });
          }
          const maxStaffs = adminUser.quotas?.maxStaffs ?? 50;
          const currentStaffsCount = await User.countDocuments({ role: { $in: ['lab', 'radiologist', 'staff', 'nurse'] }, createdBy: adminUser._id });
          if (maxStaffs > 0 && currentStaffsCount >= maxStaffs) {
            return res.status(403).json({
              success: false,
              quotaExceeded: true,
              resourceType: 'staffs',
              resourceLabel: 'Staff & Lab Accounts',
              currentUsage: currentStaffsCount,
              currentLimit: maxStaffs,
              message: `Staff quota limit reached (${currentStaffsCount}/${maxStaffs}). Please submit a quota extension request to the Super Administrator.`
            });
          }
        }

        if (role === 'patient' && adminUser.permissions?.canManagePatients === false) {
          return res.status(403).json({
            success: false,
            message: 'Permission denied: Super Administrator has restricted your permission to add patients.'
          });
        }

        if (role === 'driver') {
          if (adminUser.permissions?.canManageDrivers === false) {
            return res.status(403).json({
              success: false,
              message: 'Permission denied: Super Administrator has restricted your permission to add drivers.'
            });
          }
          const maxDrivers = adminUser.quotas?.maxDrivers ?? 5;
          const currentDriversCount = await User.countDocuments({ role: 'driver', createdBy: adminUser._id });
          if (maxDrivers > 0 && currentDriversCount >= maxDrivers) {
            return res.status(403).json({
              success: false,
              quotaExceeded: true,
              resourceType: 'drivers',
              resourceLabel: 'Drivers',
              currentUsage: currentDriversCount,
              currentLimit: maxDrivers,
              message: `Driver quota limit reached (${currentDriversCount}/${maxDrivers}). Please submit a quota extension request to the Super Administrator.`
            });
          }
        }
      }
    }

    const existingUser = await User.findOne({ email: email.toLowerCase() });
    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: 'An account with this email address already exists.'
      });
    }

    if (phone && !/^[6-9]\d{9}$/.test(String(phone).trim())) {
      return res.status(400).json({
        success: false,
        message: 'Phone number must be exactly 10 digits and start with 6, 7, 8, or 9.'
      });
    }

    // Capture quotas and permissions if superadmin is provisioning an admin
    const adminQuotas = req.body.quotas ? {
      maxDoctors: Number(req.body.quotas.maxDoctors) >= 0 ? Number(req.body.quotas.maxDoctors) : 50,
      maxStaffs: Number(req.body.quotas.maxStaffs) >= 0 ? Number(req.body.quotas.maxStaffs) : 50,
      maxBeds: Number(req.body.quotas.maxBeds) >= 0 ? Number(req.body.quotas.maxBeds) : 100,
      maxDepartments: Number(req.body.quotas.maxDepartments) >= 0 ? Number(req.body.quotas.maxDepartments) : 20,
      maxLabs: Number(req.body.quotas.maxLabs) >= 0 ? Number(req.body.quotas.maxLabs) : 50,
      maxDrivers: Number(req.body.quotas.maxDrivers) >= 0 ? Number(req.body.quotas.maxDrivers) : 5,
      maxAmbulances: Number(req.body.quotas.maxAmbulances) >= 0 ? Number(req.body.quotas.maxAmbulances) : 5
    } : undefined;

    const adminPermissions = req.body.permissions ? {
      canManageDoctors: req.body.permissions.canManageDoctors !== false,
      canManageStaffs: req.body.permissions.canManageStaffs !== false,
      canManageBeds: req.body.permissions.canManageBeds !== false,
      canManageDepartments: req.body.permissions.canManageDepartments !== false,
      canManageLabs: req.body.permissions.canManageLabs !== false,
      canManagePatients: req.body.permissions.canManagePatients !== false,
      canManageAppointments: req.body.permissions.canManageAppointments !== false,
      canManageSettings: req.body.permissions.canManageSettings !== false,
      canManageDrivers: req.body.permissions.canManageDrivers !== false,
      canManageAmbulances: req.body.permissions.canManageAmbulances !== false
    } : undefined;

    let labScopeData = { cleanCategories: [], cleanTestIds: [] };
    if (role === 'lab') {
      const scopeTenant = req.user.role === 'admin' ? req.user.id : (req.body.hospitalAdmin || null);
      labScopeData = await resolveLabScopeForTenant({
        categories: assignedLabCategories,
        testIds: assignedLabTests,
        tenantId: scopeTenant
      });
    }

    const user = await User.create({
      name,
      email: email.toLowerCase(),
      password,
      role,
      phone: phone ? String(phone).trim() : '',
      status: 'active',
      createdBy: req.user.id,
      hospitalAdmin: req.user.role === 'admin' ? req.user.id : (req.user.role === 'staff' ? staffTenantId : (req.body.hospitalAdmin || null)),
      quotas: adminQuotas,
      permissions: adminPermissions,
      assignedLabCategories: role === 'lab' ? labScopeData.cleanCategories : [],
      assignedLabTests: role === 'lab' ? labScopeData.cleanTestIds : []
    });

    // Automatically create profile corresponding to role
    if (role === 'doctor') {
      await DoctorProfile.create({
        user: user._id,
        specialization: specialization || 'General Medicine',
        qualifications: qualifications || 'MBBS',
        experienceYears: experienceYears || 1,
        consultationFee: consultationFee || 500,
        department: department || 'General OPD',
        roomNumber: roomNumber || 'OPD-101'
      });
    } else if (role === 'patient') {
      const emContact = emergencyContact || {
        name: emergencyName || '',
        relationship: emergencyRel || '',
        phone: emergencyPhone || ''
      };
      await PatientProfile.create({
        user: user._id,
        gender: gender || 'Not Specified',
        bloodGroup: bloodGroup || 'Unknown',
        dateOfBirth: dateOfBirth || null,
        address: address || '',
        emergencyContact: emContact
      });
    }

    await AuditLog.create({
      action: 'ADMIN_CREATED_USER',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'User',
      targetId: user._id.toString(),
      details: { role: user.role, email: user.email }
    });

    const resolvedTenantId = user.hospitalAdmin || (user.role === 'admin' ? user._id : (req.user.role === 'admin' ? req.user.id : null));
    if (resolvedTenantId) {
      const roleDashboardMap = {
        admin: '/admin/dashboard',
        doctor: '/doctor/dashboard',
        patient: '/patient/dashboard',
        nurse: '/nurse/dashboard',
        lab: '/lab/dashboard',
        radiologist: '/radiology/dashboard',
        driver: '/driver/dashboard',
        staff: '/staff/dashboard'
      };
      notifySafe({
        hospitalAdminId: resolvedTenantId,
        senderId: req.user.id,
        senderName: req.user.name || 'Hospital Admin',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [user._id],
        title: `Welcome! ${role.charAt(0).toUpperCase() + role.slice(1)} Account Activated`,
        message: `Your HMS ${role} account (${user.email}) has been created and is ready to use.`,
        priority: 'Normal',
        actionUrl: roleDashboardMap[role] || '/'
      });

      if (req.user.role === 'staff' && role === 'patient') {
        notifySafe({
          hospitalAdminId: resolvedTenantId,
          senderId: req.user.id,
          senderName: req.user.name || 'Counter Staff',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [resolvedTenantId],
          title: 'New Patient Registered',
          message: `${req.user.name || 'Staff'} registered a new patient: ${user.name}.`,
          priority: 'Normal',
          actionUrl: '/admin/patients'
        });
      } else if (req.user.role === 'admin' && ['patient', 'driver'].includes(role)) {
        notifySafe({
          hospitalAdminId: resolvedTenantId,
          senderId: req.user.id,
          senderName: req.user.name || 'Hospital Admin',
          senderRole: req.user.role,
          targetType: 'role',
          targetRole: 'staff',
          title: role === 'driver' ? 'New Ambulance Driver Added' : 'New Patient Registered',
          message: `${user.name} (${role}) has been registered in your hospital.`,
          priority: 'Normal',
          actionUrl: role === 'driver' ? '/staff/dashboard' : '/staff/patients'
        });
      }
    }

    res.status(201).json({
      success: true,
      message: `User with role '${role}' created successfully.`,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        status: user.status
      }
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update user details & status
// @route   PUT /api/users/:id
// @access  Private/Admin
exports.updateUser = async (req, res, next) => {
  try {
    const { name, phone, status, role, password } = req.body;

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    // Prevent updating accounts outside superadmin boundary
    if (req.user.role === 'superadmin' && user.role !== 'admin' && req.user.id !== user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Superadmin can only manage Admin accounts.'
      });
    }

    // Regular admin cannot modify superadmin
    if (req.user.role === 'admin' && user.role === 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Admin cannot modify Superadmin accounts.'
      });
    }

    // Prevent admin from deactivating or demoting themselves
    if (req.user.role === 'superadmin' && user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Superadmin can only toggle status for Admin accounts.' });
    }
    if (req.user.role === 'admin' && user.role === 'superadmin') {
      return res.status(403).json({ success: false, message: 'Admin cannot modify Superadmin status.' });
    }
    if (req.user.role === 'admin') {
      const belongsToAdmin =
        user.hospitalAdmin?.toString() === req.user.id ||
        user.createdBy?.toString() === req.user.id;
      if (!belongsToAdmin) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: User belongs to another hospital.'
        });
      }
    }

    if (req.user.id === user._id.toString()) {
      if (status && status !== 'active') {
        return res.status(400).json({
          success: false,
          message: 'You cannot deactivate your own administrative account.'
        });
      }
      if (role && role !== user.role) {
        return res.status(400).json({
          success: false,
          message: 'You cannot change your own role.'
        });
      }
    }

    if (phone !== undefined && phone !== '') {
      if (!/^[6-9]\d{9}$/.test(String(phone).trim())) {
        return res.status(400).json({
          success: false,
          message: 'Phone number must be exactly 10 digits and start with 6, 7, 8, or 9.'
        });
      }
      user.phone = String(phone).trim();
    } else if (phone === '') {
      user.phone = '';
    }

    if (name) user.name = name;
    if (status) {
      user.status = status;
      if (status === 'blocked') {
        user.blockedAt = new Date();
        user.blockReason = req.body.blockReason || 'Blocked by Super Administrator';
      } else if (status === 'active') {
        user.blockedAt = null;
        user.blockReason = '';
      }
    }
    if (role) user.role = role;

    // Update specialized lab assignments when managing a Lab Specialist
    if (user.role === 'lab' && (req.body.assignedLabCategories !== undefined || req.body.assignedLabTests !== undefined)) {
      const scopeTenant = req.user.role === 'admin' ? req.user.id : (user.hospitalAdmin || user.createdBy || null);
      const labScopeData = await resolveLabScopeForTenant({
        categories: req.body.assignedLabCategories ?? user.assignedLabCategories,
        testIds: req.body.assignedLabTests ?? user.assignedLabTests,
        tenantId: scopeTenant
      });
      user.assignedLabCategories = labScopeData.cleanCategories;
      user.assignedLabTests = labScopeData.cleanTestIds;
    } else if (role && user.role !== 'lab') {
      user.assignedLabCategories = [];
      user.assignedLabTests = [];
    }

    // SuperAdmin can update Quotas and Permissions for Admin
    if (req.user.role === 'superadmin' && user.role === 'admin') {
      if (req.body.quotas) {
        user.quotas = {
          maxDoctors: Number(req.body.quotas.maxDoctors) >= 0 ? Number(req.body.quotas.maxDoctors) : (user.quotas?.maxDoctors ?? 50),
          maxStaffs: Number(req.body.quotas.maxStaffs) >= 0 ? Number(req.body.quotas.maxStaffs) : (user.quotas?.maxStaffs ?? 50),
          maxBeds: Number(req.body.quotas.maxBeds) >= 0 ? Number(req.body.quotas.maxBeds) : (user.quotas?.maxBeds ?? 100),
          maxDepartments: Number(req.body.quotas.maxDepartments) >= 0 ? Number(req.body.quotas.maxDepartments) : (user.quotas?.maxDepartments ?? 20),
          maxLabs: Number(req.body.quotas.maxLabs) >= 0 ? Number(req.body.quotas.maxLabs) : (user.quotas?.maxLabs ?? 50),
          maxDrivers: Number(req.body.quotas.maxDrivers) >= 0 ? Number(req.body.quotas.maxDrivers) : (user.quotas?.maxDrivers ?? 5),
          maxAmbulances: Number(req.body.quotas.maxAmbulances) >= 0 ? Number(req.body.quotas.maxAmbulances) : (user.quotas?.maxAmbulances ?? 5)
        };
      }
      if (req.body.permissions) {
        user.permissions = {
          canManageDoctors: req.body.permissions.canManageDoctors !== false,
          canManageStaffs: req.body.permissions.canManageStaffs !== false,
          canManageBeds: req.body.permissions.canManageBeds !== false,
          canManageDepartments: req.body.permissions.canManageDepartments !== false,
          canManageLabs: req.body.permissions.canManageLabs !== false,
          canManagePatients: req.body.permissions.canManagePatients !== false,
          canManageAppointments: req.body.permissions.canManageAppointments !== false,
          canManageSettings: req.body.permissions.canManageSettings !== false,
          canManageDrivers: req.body.permissions.canManageDrivers !== false,
          canManageAmbulances: req.body.permissions.canManageAmbulances !== false
        };
      }
    }

    if (password) {
      if (password.length < 6) {
        return res.status(400).json({ success: false, message: 'Password must be at least 6 characters long.' });
      }
      user.password = password;
    }

    await user.save();

    await AuditLog.create({
      action: 'USER_UPDATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'User',
      targetId: user._id.toString(),
      details: { updatedFields: { name, phone, status, role, passwordChanged: !!password } }
    });

    res.status(200).json({
      success: true,
      message: 'User updated successfully.',
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        status: user.status
      }
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Admin resets user password directly
// @route   PATCH /api/users/:id/reset-password
// @access  Private/Admin
exports.adminResetPassword = async (req, res, next) => {
  try {
    const { newPassword } = req.body;
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters long.'
      });
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    if (req.user.role === 'superadmin' && user.role !== 'admin' && req.user.id !== user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Superadmin can only reset passwords for Admin accounts.' });
    }
    if (req.user.role === 'admin' && user.role === 'superadmin') {
      return res.status(403).json({ success: false, message: 'Admin cannot reset password for Superadmin.' });
    }
    if (req.user.role === 'admin') {
      const belongsToAdmin =
        user._id.toString() === req.user.id ||
        user.hospitalAdmin?.toString() === req.user.id ||
        user.createdBy?.toString() === req.user.id;
      if (!belongsToAdmin) {
        return res.status(403).json({ success: false, message: 'Access denied: User belongs to another hospital.' });
      }
    }

    user.password = newPassword;
    await user.save();

    await AuditLog.create({
      action: 'ADMIN_RESET_PASSWORD',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'User',
      targetId: user._id.toString(),
      details: { email: user.email, name: user.name, role: user.role }
    });

    const resetTenantId = user.hospitalAdmin || (user.role === 'admin' ? user._id : (req.user.role === 'admin' ? req.user.id : null));
    if (resetTenantId && user.role !== 'superadmin' && user._id.toString() !== req.user.id) {
      notifySafe({
        hospitalAdminId: resetTenantId,
        senderId: req.user.id,
        senderName: req.user.name || 'Administrator',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [user._id],
        title: 'Account Password Reset',
        message: `Your account password was reset by ${req.user.name || 'Administrator'}. Please use your new password on next login.`,
        priority: 'Important',
        actionUrl: `/${user.role === 'radiologist' ? 'radiology' : user.role}/profile`
      });
    }

    res.status(200).json({
      success: true,
      message: `Password for ${user.name} (${user.role}) has been reset successfully.`
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Toggle user status (active/inactive)
// @route   PATCH /api/users/:id/toggle-status
// @access  Private/Admin
exports.toggleUserStatus = async (req, res, next) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    if (req.user.role === 'superadmin' && user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Superadmin can only toggle status for Admin accounts.' });
    }
    if (req.user.role === 'admin' && user.role === 'superadmin') {
      return res.status(403).json({ success: false, message: 'Admin cannot modify Superadmin status.' });
    }
    if (req.user.role === 'admin') {
      const belongsToAdmin =
        user.hospitalAdmin?.toString() === req.user.id ||
        user.createdBy?.toString() === req.user.id;
      if (!belongsToAdmin) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: User belongs to another hospital.'
        });
      }
    }

    if (req.user.id === user._id.toString()) {
      return res.status(400).json({
        success: false,
        message: 'You cannot toggle status on your own administrator account.'
      });
    }

    // Toggle between active and inactive
    user.status = user.status === 'active' ? 'inactive' : 'active';
    if (user.status === 'active') {
      user.blockReason = '';
      user.blockedAt = null;
    }
    await user.save();

    if (user.status === 'active') {
      const toggleTenantId = user.hospitalAdmin || (user.role === 'admin' ? user._id : (req.user.role === 'admin' ? req.user.id : null));
      if (toggleTenantId) {
        notifySafe({
          hospitalAdminId: toggleTenantId,
          senderId: req.user.id,
          senderName: req.user.name || 'Administrator',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [user._id],
          title: 'Account Reactivated',
          message: `Your HMS ${user.role} account has been reactivated.`,
          priority: 'Important',
          actionUrl: '/login'
        });
      }
    }

    res.status(200).json({
      success: true,
      message: `User status changed to ${user.status}.`,
      status: user.status
    });
  } catch (error) {
    next(error);
  }
};

// @desc    SuperAdmin block/unblock admin account
// @route   PATCH /api/users/:id/block
// @access  Private (SuperAdmin only)
exports.blockAdmin = async (req, res, next) => {
  try {
    const { blockReason, unblock } = req.body;
    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({ success: false, message: 'Admin account not found.' });
    }

    if (user.role !== 'admin') {
      return res.status(400).json({ success: false, message: 'Only Admin accounts can be managed via this policy.' });
    }

    if (unblock) {
      user.status = 'active';
      user.blockReason = '';
      user.blockedAt = null;
    } else {
      user.status = 'blocked';
      user.blockReason = blockReason?.trim() || 'Access suspended by Super Administrator';
      user.blockedAt = new Date();
    }

    await user.save();

    if (unblock) {
      notifySafe({
        hospitalAdminId: user._id,
        senderId: req.user.id,
        senderName: req.user.name || 'Super Administrator',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [user._id],
        title: 'Hospital Admin Account Unblocked',
        message: 'Your hospital administrator account has been unblocked and restored by Super Administrator.',
        priority: 'Important',
        actionUrl: '/admin/dashboard'
      });
    }

    await AuditLog.create({
      action: unblock ? 'SUPERADMIN_UNBLOCKED_ADMIN' : 'SUPERADMIN_BLOCKED_ADMIN',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'User',
      targetId: user._id.toString(),
      details: {
        adminEmail: user.email,
        adminName: user.name,
        status: user.status,
        blockReason: user.blockReason
      }
    });

    res.status(200).json({
      success: true,
      message: unblock
        ? `Administrator "${user.name}" has been unblocked and re-activated.`
        : `Administrator "${user.name}" has been blocked and access suspended.`,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        status: user.status,
        blockReason: user.blockReason,
        blockedAt: user.blockedAt
      }
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Upload user profile avatar
// @route   POST /api/users/avatar
// @access  Private
exports.uploadUserAvatar = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Please select an image file to upload.' });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    // Delete previous avatar file from disk if it was an uploaded file
    if (user.avatar && user.avatar.startsWith('/uploads/avatars/')) {
      const oldFilename = path.basename(user.avatar);
      const oldFilePath = path.join(__dirname, '../uploads/avatars', oldFilename);
      if (fs.existsSync(oldFilePath)) {
        try {
          fs.unlinkSync(oldFilePath);
        } catch (unlinkErr) {
          console.warn('Failed to delete old avatar file:', unlinkErr.message);
        }
      }
    }

    const avatarUrl = `/uploads/avatars/${req.file.filename}`;
    user.avatar = avatarUrl;
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Avatar image uploaded successfully.',
      avatar: avatarUrl
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Remove user profile avatar
// @route   DELETE /api/users/avatar
// @access  Private
exports.removeUserAvatar = async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    if (user.avatar && user.avatar.startsWith('/uploads/avatars/')) {
      const oldFilename = path.basename(user.avatar);
      const oldFilePath = path.join(__dirname, '../uploads/avatars', oldFilename);
      if (fs.existsSync(oldFilePath)) {
        try {
          fs.unlinkSync(oldFilePath);
        } catch (unlinkErr) {
          console.warn('Failed to delete old avatar file:', unlinkErr.message);
        }
      }
    }

    user.avatar = '';
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Profile photo removed successfully.',
      avatar: ''
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete user and associated profile
// @route   DELETE /api/users/:id
// @access  Private/Admin
exports.deleteUser = async (req, res, next) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    if (req.user.role === 'superadmin' && user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Superadmin can only delete Admin accounts.' });
    }
    if (req.user.role === 'admin' && user.role === 'superadmin') {
      return res.status(403).json({ success: false, message: 'Admin cannot delete Superadmin accounts.' });
    }
    if (req.user.role === 'admin') {
      const belongsToAdmin =
        user.hospitalAdmin?.toString() === req.user.id ||
        user.createdBy?.toString() === req.user.id;
      if (!belongsToAdmin) {
        return res.status(403).json({ success: false, message: 'Access denied: User belongs to another hospital.' });
      }
    }

    if (user._id.toString() === req.user.id.toString()) {
      return res.status(400).json({ success: false, message: 'Admin cannot delete their own account.' });
    }

    // Delete corresponding profile
    if (user.role === 'patient') {
      await PatientProfile.deleteMany({ user: user._id });
    } else if (user.role === 'doctor') {
      await DoctorProfile.deleteMany({ user: user._id });
    }

    await User.findByIdAndDelete(req.params.id);

    await AuditLog.create({
      action: 'ADMIN_DELETED_USER',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'User',
      targetId: user._id.toString(),
      details: { role: user.role, email: user.email, name: user.name }
    });

    res.status(200).json({
      success: true,
      message: `${user.role ? user.role.charAt(0).toUpperCase() + user.role.slice(1) : 'User'} deleted successfully.`
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update current authenticated user's profile (name, email, phone, avatar)
// @route   PUT /api/users/profile
// @access  Private (All authenticated users)
exports.updateUserProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    const { name, email, phone, avatar } = req.body;
    let emailChanged = false;

    // Email update check
    if (email && email.toLowerCase() !== user.email.toLowerCase()) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
      }

      const existingUser = await User.findOne({
        email: email.toLowerCase(),
        _id: { $ne: user._id }
      });
      if (existingUser) {
        return res.status(400).json({
          success: false,
          message: 'An account with this email address already exists.'
        });
      }

      user.email = email.toLowerCase();
      emailChanged = true;
    }

    if (name) user.name = name.trim();
    if (phone !== undefined && phone !== '') {
      if (!/^[6-9]\d{9}$/.test(String(phone).trim())) {
        return res.status(400).json({
          success: false,
          message: 'Phone number must be exactly 10 digits and start with 6, 7, 8, or 9.'
        });
      }
      user.phone = String(phone).trim();
    } else if (phone === '') {
      user.phone = '';
    }

    // Avatar update & file removal
    if (avatar !== undefined) {
      if (user.avatar && user.avatar !== avatar && user.avatar.startsWith('/uploads/avatars/')) {
        const oldFilePath = path.join(__dirname, '..', user.avatar.replace(/^\//, ''));
        if (fs.existsSync(oldFilePath)) {
          try {
            fs.unlinkSync(oldFilePath);
          } catch (unlinkErr) {
            console.warn('Failed to delete old avatar file:', unlinkErr.message);
          }
        }
      }
      user.avatar = avatar;
    }

    await user.save();

    await AuditLog.create({
      action: 'USER_PROFILE_UPDATED',
      performedBy: user._id.toString(),
      role: user.role,
      targetEntity: 'User',
      targetId: user._id.toString(),
      details: {
        emailChanged,
        name: user.name,
        email: user.email,
        phone: user.phone,
        hasAvatar: !!user.avatar
      }
    });

    res.status(200).json({
      success: true,
      message: emailChanged
        ? 'Email address changed. Please log in again with your new credentials.'
        : 'Profile details updated successfully.',
      emailChanged,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        avatar: user.avatar,
        status: user.status
      }
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get complete tracking and governance overview of an Admin
// @route   GET /api/users/:id/admin-stats
// @access  Private (SuperAdmin only)
exports.getAdminOverview = async (req, res, next) => {
  try {
    const admin = await User.findById(req.params.id);
    if (!admin || admin.role !== 'admin') {
      return res.status(404).json({ success: false, message: 'Administrator account not found.' });
    }

    const Bed = require('../models/Bed');
    const Department = require('../models/Department');
    const LabTest = require('../models/LabTest');
    const Ambulance = require('../models/Ambulance');

    // Aggregate real-time counts created specifically by this admin
    const [
      doctorsCount,
      staffsCount,
      driversCount,
      ambulancesCount,
      patientsCount,
      departmentsCount,
      bedsCount,
      labsCount,
      recentAuditLogs
    ] = await Promise.all([
      User.countDocuments({ role: 'doctor', createdBy: admin._id }),
      User.countDocuments({ role: { $in: ['lab', 'radiologist', 'staff', 'receptionist', 'nurse'] }, createdBy: admin._id }),
      User.countDocuments({ role: 'driver', createdBy: admin._id }),
      Ambulance.countDocuments({ hospitalAdmin: admin._id }),
      User.countDocuments({ role: 'patient', createdBy: admin._id }),
      Department.countDocuments({ createdBy: admin._id }),
      Bed.countDocuments({ createdBy: admin._id }),
      LabTest.countDocuments({ createdBy: admin._id }),
      AuditLog.find({ performedBy: admin._id }).sort({ createdAt: -1 }).limit(10)
    ]);

    const quotas = admin.quotas || {
      maxDoctors: 50,
      maxStaffs: 50,
      maxBeds: 100,
      maxDepartments: 20,
      maxLabs: 50,
      maxDrivers: 5,
      maxAmbulances: 5
    };

    const permissions = admin.permissions || {
      canManageDoctors: true,
      canManageStaffs: true,
      canManageBeds: true,
      canManageDepartments: true,
      canManageLabs: true,
      canManagePatients: true,
      canManageAppointments: true,
      canManageSettings: true,
      canManageDrivers: true,
      canManageAmbulances: true
    };

    res.status(200).json({
      success: true,
      admin: {
        id: admin._id,
        name: admin.name,
        email: admin.email,
        phone: admin.phone,
        status: admin.status,
        blockReason: admin.blockReason,
        blockedAt: admin.blockedAt,
        createdAt: admin.createdAt,
        lastLogin: admin.lastLogin
      },
      quotas,
      permissions,
      usage: {
        doctors: { current: doctorsCount, max: quotas.maxDoctors },
        staffs: { current: staffsCount, max: quotas.maxStaffs },
        drivers: { current: driversCount, max: quotas.maxDrivers ?? 5 },
        ambulances: { current: ambulancesCount, max: quotas.maxAmbulances ?? 5 },
        beds: { current: bedsCount, max: quotas.maxBeds },
        departments: { current: departmentsCount, max: quotas.maxDepartments },
        labs: { current: labsCount, max: quotas.maxLabs },
        patients: { current: patientsCount }
      },
      recentLogs: recentAuditLogs
    });
  } catch (error) {
    next(error);
  }
};
