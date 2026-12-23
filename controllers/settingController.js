const HospitalSetting = require('../models/HospitalSetting');
const AuditLog = require('../models/AuditLog');
const Branch = require('../models/Branch');

const ensureSettingsPermission = (req, res) => {
  if (req.user.role === 'admin' && req.user.permissions?.canManageSettings === false) {
    res.status(403).json({
      success: false,
      message: 'Permission denied: Super Administrator has restricted your permission to manage hospital settings.'
    });
    return false;
  }
  return true;
};

// @desc    Get active hospital configurations and appointment policies
// @route   GET /api/settings
// @access  Public / Protected
exports.getHospitalSettings = async (req, res, next) => {
  try {
    const tenantId = req.user
      ? (req.user.role === 'admin' ? req.user.id : (req.user.hospitalAdmin || req.user.createdBy || null))
      : null;

    let settings = null;
    if (tenantId) {
      settings = await HospitalSetting.findOne({ hospitalAdmin: tenantId }).sort({ updatedAt: -1 });
      if (!settings) {
        const User = require('../models/User');
        const adminUser = await User.findById(tenantId).select('name email phone').lean();
        settings = await HospitalSetting.create({
          hospitalAdmin: tenantId,
          hospitalName: adminUser?.name ? `${adminUser.name} Hospital` : (process.env.HOSPITAL_NAME || 'Hospital Management System'),
          contactNumber: adminUser?.phone || '+91 800-467-7482',
          emergencyContact: '+91 800-467-9999',
          email: adminUser?.email || 'contact@hospitalmanagement.com',
          address: '742 Healthcare Boulevard, Medical Enclave, New Delhi, 110001',
          timezone: process.env.HOSPITAL_TIMEZONE || 'Asia/Kolkata',
          appointmentSettings: {
            slotDurationMinutes: 30,
            maxAppointmentsPerDay: 50,
            workingHoursStart: '09:00',
            workingHoursEnd: '18:00',
            advanceBookingDays: 30,
            allowPatientCancellation: true
          }
        });
      }
    } else {
      settings = await HospitalSetting.findOne({ hospitalAdmin: null }).sort({ updatedAt: -1 })
        || await HospitalSetting.findOne().sort({ updatedAt: -1 });

      if (!settings) {
        settings = await HospitalSetting.create({
          hospitalAdmin: null,
          hospitalName: process.env.HOSPITAL_NAME || 'Hospital Management System',
          contactNumber: '+91 800-467-7482',
          emergencyContact: '+91 800-467-9999',
          email: 'contact@hospitalmanagement.com',
          address: '742 Healthcare Boulevard, Medical Enclave, New Delhi, 110001',
          timezone: process.env.HOSPITAL_TIMEZONE || 'Asia/Kolkata',
          appointmentSettings: {
            slotDurationMinutes: 30,
            maxAppointmentsPerDay: 50,
            workingHoursStart: '09:00',
            workingHoursEnd: '18:00',
            advanceBookingDays: 30,
            allowPatientCancellation: true
          }
        });
      }
    }

    res.status(200).json({
      success: true,
      settings
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update hospital settings & appointment policies
// @route   PUT /api/settings
// @access  Private (Admin only)
exports.updateHospitalSettings = async (req, res, next) => {
  try {
    if (!ensureSettingsPermission(req, res)) return;
    const {
      hospitalName,
      contactNumber,
      emergencyContact,
      email,
      address,
      timezone,
      appointmentSettings
    } = req.body;

    if (!hospitalName || hospitalName.trim() === '') {
      return res.status(400).json({ success: false, message: 'Hospital name is required.' });
    }

    if (email && !/^\w+([.-]?\w+)*@\w+([.-]?\w+)*(\.\w{2,3})+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Please provide a valid hospital email address.' });
    }

    const tenantId = req.user.role === 'admin'
      ? req.user.id
      : (req.user.hospitalAdmin || req.user.createdBy || null);

    let settings = tenantId
      ? await HospitalSetting.findOne({ hospitalAdmin: tenantId }).sort({ updatedAt: -1 })
      : await HospitalSetting.findOne({ hospitalAdmin: null }).sort({ updatedAt: -1 });

    if (!settings) {
      settings = new HospitalSetting({ hospitalAdmin: tenantId || null });
    }

    if (hospitalName) settings.hospitalName = hospitalName.trim();
    if (contactNumber !== undefined) settings.contactNumber = contactNumber.trim();
    if (emergencyContact !== undefined) settings.emergencyContact = emergencyContact.trim();
    if (email !== undefined) settings.email = email.trim().toLowerCase();
    if (address !== undefined) settings.address = address.trim();
    if (timezone !== undefined) settings.timezone = timezone.trim();

    if (appointmentSettings) {
      if (appointmentSettings.slotDurationMinutes) {
        const slot = Number(appointmentSettings.slotDurationMinutes);
        if (slot < 10 || slot > 180) {
          return res.status(400).json({ success: false, message: 'Slot duration must be between 10 and 180 minutes.' });
        }
        settings.appointmentSettings.slotDurationMinutes = slot;
      }
      if (appointmentSettings.maxAppointmentsPerDay) {
        settings.appointmentSettings.maxAppointmentsPerDay = Number(appointmentSettings.maxAppointmentsPerDay);
      }
      if (appointmentSettings.workingHoursStart) {
        settings.appointmentSettings.workingHoursStart = appointmentSettings.workingHoursStart;
      }
      if (appointmentSettings.workingHoursEnd) {
        settings.appointmentSettings.workingHoursEnd = appointmentSettings.workingHoursEnd;
      }
      if (appointmentSettings.advanceBookingDays) {
        settings.appointmentSettings.advanceBookingDays = Number(appointmentSettings.advanceBookingDays);
      }
      if (appointmentSettings.allowPatientCancellation !== undefined) {
        settings.appointmentSettings.allowPatientCancellation = Boolean(appointmentSettings.allowPatientCancellation);
      }
    }

    settings.updatedBy = req.user.id;
    await settings.save();

    await AuditLog.create({
      action: 'HOSPITAL_SETTINGS_UPDATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'HospitalSetting',
      targetId: settings._id.toString(),
      details: { hospitalName: settings.hospitalName }
    });

    res.status(200).json({
      success: true,
      message: 'Hospital settings successfully updated.',
      settings
    });
  } catch (error) {
    next(error);
  }
};

const getSettingsTenantId = (user) =>
  user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null;

exports.getBranches = async (req, res, next) => {
  try {
    if (!ensureSettingsPermission(req, res)) return;
    const tenantId = getSettingsTenantId(req.user);
    const query = tenantId ? { hospitalAdmin: tenantId } : {};
    if (req.query.activeOnly === 'true') query.isActive = true;
    const branches = await Branch.find(query).sort({ isMain: -1, name: 1 });
    res.status(200).json({ success: true, count: branches.length, branches });
  } catch (error) {
    next(error);
  }
};

exports.createBranch = async (req, res, next) => {
  try {
    if (!ensureSettingsPermission(req, res)) return;
    const { name, code, address, phone, email, timezone, isMain } = req.body;
    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 150) {
      return res.status(400).json({ success: false, message: 'Branch name must be between 2 and 150 characters.' });
    }
    if (typeof code !== 'string' || !/^[A-Z0-9-]{2,30}$/i.test(code.trim())) {
      return res.status(400).json({ success: false, message: 'Branch code must contain 2-30 letters, numbers, or hyphens.' });
    }
    if (typeof address !== 'string' || address.trim().length < 5 || address.trim().length > 500) {
      return res.status(400).json({ success: false, message: 'Branch address must be between 5 and 500 characters.' });
    }
    if (phone && !/^[6-9]\d{9}$/.test(String(phone).trim())) {
      return res.status(400).json({ success: false, message: 'Branch phone must be a 10-digit Indian mobile number.' });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return res.status(400).json({ success: false, message: 'A valid branch email is required.' });
    }
    const tenantId = getSettingsTenantId(req.user);
    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }
    if (isMain) {
      await Branch.updateMany({ hospitalAdmin: tenantId }, { $set: { isMain: false } });
    }
    const branch = await Branch.create({
      name: name.trim(),
      code: code.trim().toUpperCase(),
      address: address.trim(),
      phone: phone ? String(phone).trim() : '',
      email: email ? email.trim().toLowerCase() : '',
      timezone: timezone || 'Asia/Kolkata',
      isActive: true,
      isMain: Boolean(isMain),
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });
    await AuditLog.create({
      action: 'BRANCH_CREATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Branch',
      targetId: branch._id.toString(),
      details: { name: branch.name, code: branch.code }
    });
    res.status(201).json({ success: true, message: 'Branch created.', branch });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({ success: false, message: 'A branch with this code already exists.' });
    }
    next(error);
  }
};

exports.updateBranch = async (req, res, next) => {
  try {
    if (!ensureSettingsPermission(req, res)) return;
    const tenantId = getSettingsTenantId(req.user);
    const branch = await Branch.findOne({ _id: req.params.id, ...(tenantId ? { hospitalAdmin: tenantId } : {}) });
    if (!branch) return res.status(404).json({ success: false, message: 'Branch not found.' });

    if (req.body.name !== undefined) {
      if (typeof req.body.name !== 'string' || req.body.name.trim().length < 2) {
        return res.status(400).json({ success: false, message: 'Invalid branch name.' });
      }
      branch.name = req.body.name.trim();
    }
    if (req.body.address !== undefined) branch.address = String(req.body.address).trim();
    if (req.body.phone !== undefined) branch.phone = String(req.body.phone).trim();
    if (req.body.email !== undefined) branch.email = String(req.body.email).trim().toLowerCase();
    if (req.body.timezone !== undefined) branch.timezone = String(req.body.timezone).trim();
    if (req.body.isActive !== undefined) branch.isActive = Boolean(req.body.isActive);
    if (req.body.isMain === true) {
      await Branch.updateMany({ hospitalAdmin: tenantId, _id: { $ne: branch._id } }, { $set: { isMain: false } });
      branch.isMain = true;
    }
    await branch.save();
    await AuditLog.create({
      action: 'BRANCH_UPDATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Branch',
      targetId: branch._id.toString(),
      details: { name: branch.name, isActive: branch.isActive }
    });
    res.status(200).json({ success: true, message: 'Branch updated.', branch });
  } catch (error) {
    next(error);
  }
};

exports.deleteBranch = async (req, res, next) => {
  try {
    if (!ensureSettingsPermission(req, res)) return;
    const tenantId = getSettingsTenantId(req.user);
    const branch = await Branch.findOne({ _id: req.params.id, ...(tenantId ? { hospitalAdmin: tenantId } : {}) });
    if (!branch) return res.status(404).json({ success: false, message: 'Branch not found.' });
    if (branch.isMain) {
      return res.status(400).json({ success: false, message: 'The main branch cannot be deleted.' });
    }
    await branch.deleteOne();
    res.status(200).json({ success: true, message: 'Branch deleted.' });
  } catch (error) {
    next(error);
  }
};
