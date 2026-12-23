const Ambulance = require('../models/Ambulance');
const AmbulanceTrip = require('../models/AmbulanceTrip');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const mongoose = require('mongoose');
const { notifySafe } = require('../utils/pushNotification');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);
const escapeRegex = (value = '') => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ensureAmbulancePermission = (req, res) => {
  if (req.user.role === 'admin' && req.user.permissions?.canManageAmbulances === false) {
    res.status(403).json({
      success: false,
      message: 'Permission denied. SuperAdmin has restricted Ambulance Fleet Management for your hospital.'
    });
    return false;
  }
  return true;
};

const resolveTenantDriver = async (driverId, tenantId) => {
  if (!driverId) return { driver: null };
  if (!mongoose.isValidObjectId(driverId)) {
    return { errorStatus: 400, errorMessage: 'Invalid driver identifier.' };
  }
  const driver = await User.findOne({
    _id: driverId,
    role: 'driver',
    status: 'active',
    $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
  });
  if (!driver) {
    return { errorStatus: 403, errorMessage: 'Selected driver is outside this hospital or inactive.' };
  }
  return { driver };
};

// @desc    Get registered ambulance fleet vehicles (tenant-isolated)
// @route   GET /api/ambulance/vehicles
// @access  Private (SuperAdmin, Admin, Driver)
exports.getAmbulances = async (req, res, next) => {
  try {
    if (!ensureAmbulancePermission(req, res)) return;

    const { status, search, hospitalAdmin } = req.query;
    const query = {};
    let tenantId = null;

    if (req.user.role === 'superadmin') {
      if (hospitalAdmin && mongoose.isValidObjectId(hospitalAdmin)) {
        query.hospitalAdmin = hospitalAdmin;
        tenantId = hospitalAdmin;
      }
    } else {
      tenantId = getTenantAdminId(req.user);
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
      }
      query.hospitalAdmin = tenantId;
    }

    if (status && status !== 'All') query.status = status;
    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      query.$or = [{ vehicleNumber: rx }, { vehicleName: rx }, { ambulanceType: rx }];
    }

    const vehicles = await Ambulance.find(query)
      .populate('defaultDriver', 'name phone email status')
      .sort({ createdAt: -1 });

    let quota = null;
    if (tenantId) {
      const [tenantAdmin, totalInTenant] = await Promise.all([
        User.findById(tenantId).select('quotas'),
        Ambulance.countDocuments({ hospitalAdmin: tenantId })
      ]);
      quota = {
        current: totalInTenant,
        max: tenantAdmin?.quotas?.maxAmbulances ?? 5
      };
    }

    res.status(200).json({ success: true, count: vehicles.length, vehicles, quota });
  } catch (error) {
    next(error);
  }
};

// @desc    Add a new ambulance vehicle to hospital fleet (quota & permission enforced)
// @route   POST /api/ambulance/vehicles
// @access  Private (SuperAdmin, Admin)
exports.createAmbulance = async (req, res, next) => {
  try {
    if (!ensureAmbulancePermission(req, res)) return;

    const tenantId = req.user.role === 'superadmin'
      ? req.body.hospitalAdmin
      : getTenantAdminId(req.user);

    if (!tenantId || !mongoose.isValidObjectId(tenantId)) {
      return res.status(400).json({ success: false, message: 'Valid hospitalAdmin tenant is required.' });
    }

    const tenantAdmin = await User.findOne({ _id: tenantId, role: 'admin' }).select('quotas');
    if (!tenantAdmin) {
      return res.status(404).json({ success: false, message: 'Hospital administrator not found.' });
    }

    const currentUsage = await Ambulance.countDocuments({ hospitalAdmin: tenantId });
    const currentLimit = tenantAdmin.quotas?.maxAmbulances ?? 5;

    if (req.user.role === 'admin' && currentUsage >= currentLimit) {
      return res.status(403).json({
        success: false,
        quotaExceeded: true,
        resourceType: 'ambulances',
        resourceLabel: 'Ambulances',
        currentUsage,
        currentLimit,
        message: `Ambulance quota limit reached (${currentUsage}/${currentLimit}). Please request additional capacity from SuperAdmin.`
      });
    }

    const { vehicleNumber, vehicleName, ambulanceType, defaultDriver, status, notes } = req.body;
    const normalizedNumber = typeof vehicleNumber === 'string' ? vehicleNumber.trim().toUpperCase() : '';
    if (normalizedNumber.length < 2 || normalizedNumber.length > 30) {
      return res.status(400).json({ success: false, message: 'Vehicle number must be between 2 and 30 characters.' });
    }

    const { driver, errorStatus, errorMessage } = await resolveTenantDriver(defaultDriver, tenantId);
    if (errorStatus) {
      return res.status(errorStatus).json({ success: false, message: errorMessage });
    }

    const created = await Ambulance.create({
      vehicleNumber: normalizedNumber,
      vehicleName: typeof vehicleName === 'string' && vehicleName.trim() ? vehicleName.trim() : 'Emergency Ambulance',
      ambulanceType: ambulanceType || 'BLS (Basic Life Support)',
      defaultDriver: driver ? driver._id : null,
      status: status || 'Available',
      notes: typeof notes === 'string' ? notes.trim() : '',
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    await AuditLog.create({
      action: 'AMBULANCE_CREATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Ambulance',
      targetId: created._id.toString(),
      details: {
        vehicleNumber: created.vehicleNumber,
        ambulanceType: created.ambulanceType,
        hospitalAdmin: tenantId
      }
    });

    const vehicle = await Ambulance.findById(created._id).populate('defaultDriver', 'name phone email status');
    if (driver && tenantId) {
      notifySafe({
        hospitalAdminId: tenantId,
        senderId: req.user.id,
        senderName: req.user.name || 'Fleet Manager',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [driver._id],
        title: `Ambulance Assigned: ${created.vehicleNumber}`,
        message: `You have been assigned to ${created.vehicleName} (${created.ambulanceType}).`,
        priority: 'Normal',
        actionUrl: '/driver/vehicle'
      });
    }
    res.status(201).json({ success: true, message: 'Ambulance added to fleet.', vehicle });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'An ambulance with this vehicle number already exists in your hospital.'
      });
    }
    next(error);
  }
};

// @desc    Update ambulance vehicle details or status
// @route   PUT /api/ambulance/vehicles/:id
// @access  Private (SuperAdmin, Admin)
exports.updateAmbulance = async (req, res, next) => {
  try {
    if (!ensureAmbulancePermission(req, res)) return;

    const vehicle = await Ambulance.findById(req.params.id);
    if (!vehicle) {
      return res.status(404).json({ success: false, message: 'Ambulance vehicle not found.' });
    }

    if (req.user.role === 'admin' && vehicle.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    const { vehicleNumber, vehicleName, ambulanceType, defaultDriver, status, notes } = req.body;

    if (vehicleNumber !== undefined) {
      const normalizedNumber = String(vehicleNumber).trim().toUpperCase();
      if (normalizedNumber.length < 2 || normalizedNumber.length > 30) {
        return res.status(400).json({ success: false, message: 'Vehicle number must be between 2 and 30 characters.' });
      }
      vehicle.vehicleNumber = normalizedNumber;
    }

    if (vehicleName !== undefined) {
      vehicle.vehicleName = String(vehicleName).trim() || 'Emergency Ambulance';
    }
    if (ambulanceType !== undefined) {
      vehicle.ambulanceType = ambulanceType;
    }
    if (status !== undefined) {
      vehicle.status = status;
    }
    if (notes !== undefined) {
      vehicle.notes = String(notes).trim();
    }
    if (defaultDriver !== undefined) {
      if (!defaultDriver) {
        vehicle.defaultDriver = null;
      } else {
        const { driver, errorStatus, errorMessage } = await resolveTenantDriver(defaultDriver, vehicle.hospitalAdmin);
        if (errorStatus) {
          return res.status(errorStatus).json({ success: false, message: errorMessage });
        }
        vehicle.defaultDriver = driver._id;
      }
    }

    await vehicle.save();

    await AuditLog.create({
      action: 'AMBULANCE_UPDATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Ambulance',
      targetId: vehicle._id.toString(),
      details: { vehicleNumber: vehicle.vehicleNumber, status: vehicle.status }
    });

    const populated = await Ambulance.findById(vehicle._id).populate('defaultDriver', 'name phone email status');
    res.status(200).json({ success: true, message: 'Ambulance updated.', vehicle: populated });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'An ambulance with this vehicle number already exists in your hospital.'
      });
    }
    next(error);
  }
};

// @desc    Driver updates readiness status (Available / Maintenance) or inspection notes for assigned vehicle
// @route   PATCH /api/ambulance/vehicles/:id/driver-status
// @access  Private (Driver only)
exports.updateDriverVehicleStatus = async (req, res, next) => {
  try {
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }

    const vehicle = await Ambulance.findById(req.params.id);
    if (!vehicle) {
      return res.status(404).json({ success: false, message: 'Ambulance vehicle not found.' });
    }
    if (vehicle.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (!vehicle.defaultDriver || vehicle.defaultDriver.toString() !== req.user.id) {
      return res.status(403).json({
        success: false,
        message: 'You can only update status or notes for your assigned ambulance.'
      });
    }

    const { status, notes } = req.body;
    if (status !== undefined) {
      if (!['Available', 'Maintenance'].includes(status)) {
        return res.status(400).json({
          success: false,
          message: 'Drivers can only toggle status between Available and Maintenance.'
        });
      }
      if (vehicle.status === 'On Trip') {
        return res.status(409).json({
          success: false,
          message: 'Complete your active dispatched trip before changing vehicle readiness status.'
        });
      }
      vehicle.status = status;
    }

    if (notes !== undefined) {
      vehicle.notes = String(notes).trim().slice(0, 300);
    }

    await vehicle.save();

    await AuditLog.create({
      action: 'DRIVER_VEHICLE_STATUS_UPDATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Ambulance',
      targetId: vehicle._id.toString(),
      details: { vehicleNumber: vehicle.vehicleNumber, status: vehicle.status }
    });

    const populated = await Ambulance.findById(vehicle._id).populate('defaultDriver', 'name phone email status');
    if (status !== undefined) {
      notifySafe({
        hospitalAdminId: tenantId,
        senderId: req.user.id,
        senderName: req.user.name || 'Ambulance Driver',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [tenantId],
        title: `Ambulance Status: ${vehicle.vehicleNumber} (${vehicle.status})`,
        message: `Driver ${req.user.name || ''} marked ${vehicle.vehicleNumber} as ${vehicle.status}.${vehicle.notes ? ` Note: ${vehicle.notes}` : ''}`,
        priority: vehicle.status === 'Maintenance' ? 'Important' : 'Normal',
        actionUrl: '/admin/ambulance'
      });
    }
    res.status(200).json({ success: true, message: 'Assigned ambulance updated.', vehicle: populated });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete ambulance vehicle from hospital fleet
// @route   DELETE /api/ambulance/vehicles/:id
// @access  Private (SuperAdmin, Admin)
exports.deleteAmbulance = async (req, res, next) => {
  try {
    if (!ensureAmbulancePermission(req, res)) return;

    const vehicle = await Ambulance.findById(req.params.id);
    if (!vehicle) {
      return res.status(404).json({ success: false, message: 'Ambulance vehicle not found.' });
    }

    if (req.user.role === 'admin' && vehicle.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    await vehicle.deleteOne();

    await AuditLog.create({
      action: 'AMBULANCE_DELETED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Ambulance',
      targetId: vehicle._id.toString(),
      details: { vehicleNumber: vehicle.vehicleNumber }
    });

    res.status(200).json({ success: true, message: 'Ambulance removed from fleet.' });
  } catch (error) {
    next(error);
  }
};

exports.getAmbulanceTrips = async (req, res, next) => {
  try {
    if (!ensureAmbulancePermission(req, res)) return;

    const { status } = req.query;
    const query = {};
    if (req.user.role === 'admin') {
      query.hospitalAdmin = req.user.id;
    } else if (req.user.role === 'driver') {
      const tenantId = getTenantAdminId(req.user);
      if (tenantId) query.hospitalAdmin = tenantId;
      query.$or = [
        { driver: req.user.id },
        { driver: null, driverName: { $regex: `^${escapeRegex(req.user.name || '')}$`, $options: 'i' } }
      ];
    }
    if (status && status !== 'All') query.status = status;

    const trips = await AmbulanceTrip.find(query)
      .populate('driver', 'name phone email')
      .sort({ createdAt: -1 });
    res.status(200).json({ success: true, count: trips.length, trips });
  } catch (error) {
    next(error);
  }
};

exports.createAmbulanceTrip = async (req, res, next) => {
  try {
    if (!ensureAmbulancePermission(req, res)) return;

    const { ambulanceId, vehicleNumber, driverId, driverName, driverPhone, patientId, patientName, pickupLocation, dropLocation } = req.body;
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });

    let resolvedPatientId = null;
    let resolvedPatientName = typeof patientName === 'string' ? patientName.trim() : '';
    if (patientId) {
      if (!mongoose.isValidObjectId(patientId)) {
        return res.status(400).json({ success: false, message: 'Invalid patient identifier.' });
      }
      const linkedPatient = await User.findOne({
        _id: patientId,
        role: 'patient',
        $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
      }).select('name');
      if (!linkedPatient) {
        return res.status(403).json({ success: false, message: 'Selected patient is outside this hospital.' });
      }
      resolvedPatientId = linkedPatient._id;
      if (!resolvedPatientName) resolvedPatientName = linkedPatient.name;
    }

    let resolvedVehicleNumber = typeof vehicleNumber === 'string' ? vehicleNumber.trim().toUpperCase() : '';
    let fleetVehicle = null;
    if (ambulanceId) {
      if (!mongoose.isValidObjectId(ambulanceId)) {
        return res.status(400).json({ success: false, message: 'Invalid ambulance identifier.' });
      }
      fleetVehicle = await Ambulance.findOne({ _id: ambulanceId, hospitalAdmin: tenantId });
      if (!fleetVehicle) {
        return res.status(403).json({ success: false, message: 'Selected ambulance is outside this hospital.' });
      }
      resolvedVehicleNumber = fleetVehicle.vehicleNumber;
    }

    const effectiveDriverId = driverId || fleetVehicle?.defaultDriver || null;
    const { driver: assignedDriver, errorStatus, errorMessage } = await resolveTenantDriver(effectiveDriverId, tenantId);
    if (errorStatus) {
      return res.status(errorStatus).json({ success: false, message: errorMessage });
    }

    let resolvedDriverName = typeof driverName === 'string' ? driverName.trim() : '';
    let resolvedDriverPhone = typeof driverPhone === 'string' ? driverPhone.trim() : '';
    if (assignedDriver) {
      resolvedDriverName = assignedDriver.name;
      if (!resolvedDriverPhone && assignedDriver.phone) {
        resolvedDriverPhone = assignedDriver.phone;
      }
    }

    if (!resolvedVehicleNumber || !resolvedDriverName || !pickupLocation) {
      return res.status(400).json({ success: false, message: 'Vehicle number, driver name, and pickup location are required.' });
    }
    if (resolvedVehicleNumber.length < 2 || resolvedVehicleNumber.length > 30) {
      return res.status(400).json({ success: false, message: 'Vehicle number must be between 2 and 30 characters.' });
    }
    if (resolvedDriverName.length < 2 || resolvedDriverName.length > 100) {
      return res.status(400).json({ success: false, message: 'Driver name must be between 2 and 100 characters.' });
    }
    if (resolvedDriverPhone && !/^[6-9]\d{9}$/.test(resolvedDriverPhone)) {
      return res.status(400).json({ success: false, message: 'Driver phone must be a 10-digit Indian mobile number.' });
    }

    const tripCode = `AMB-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
    const trip = await AmbulanceTrip.create({
      tripCode,
      vehicleNumber: resolvedVehicleNumber,
      driver: assignedDriver ? assignedDriver._id : null,
      driverName: resolvedDriverName,
      driverPhone: resolvedDriverPhone,
      patient: resolvedPatientId,
      patientName: resolvedPatientName,
      pickupLocation: pickupLocation.trim(),
      dropLocation: dropLocation || 'Hospital ER',
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    await Ambulance.updateOne(
      { hospitalAdmin: tenantId, vehicleNumber: resolvedVehicleNumber, status: 'Available' },
      { $set: { status: 'On Trip' } }
    );

    if (assignedDriver) {
      notifySafe({
        hospitalAdminId: tenantId,
        senderId: req.user.id,
        senderName: req.user.name || 'Ambulance Dispatch',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [assignedDriver._id],
        title: `Ambulance Dispatched: ${resolvedVehicleNumber}`,
        message: `${trip.tripCode}: Pickup from ${trip.pickupLocation} -> Drop: ${trip.dropLocation}${resolvedPatientName ? ` (Patient: ${resolvedPatientName})` : ''}.`,
        priority: 'Urgent',
        actionUrl: '/driver/trips'
      });
    }
    if (resolvedPatientId) {
      notifySafe({
        hospitalAdminId: tenantId,
        senderId: req.user.id,
        senderName: req.user.name || 'Ambulance Dispatch',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [resolvedPatientId],
        title: `Ambulance Dispatched (${resolvedVehicleNumber})`,
        message: `Driver ${resolvedDriverName}${resolvedDriverPhone ? ` (${resolvedDriverPhone})` : ''} is on the way to ${trip.pickupLocation}.`,
        priority: 'Urgent',
        actionUrl: '/patient/notifications'
      });
    }

    res.status(201).json({ success: true, message: 'Ambulance dispatched.', trip });
  } catch (error) {
    next(error);
  }
};

exports.updateAmbulanceTrip = async (req, res, next) => {
  try {
    if (!ensureAmbulancePermission(req, res)) return;

    const trip = await AmbulanceTrip.findById(req.params.id);
    if (!trip) return res.status(404).json({ success: false, message: 'Trip not found.' });
    if (req.user.role === 'admin' && trip.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (req.user.role === 'driver') {
      const tenantId = getTenantAdminId(req.user);
      if (tenantId && trip.hospitalAdmin.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
      }
      const assignedToDriver =
        (trip.driver && trip.driver.toString() === req.user.id) ||
        (!trip.driver && trip.driverName?.trim().toLowerCase() === (req.user.name || '').trim().toLowerCase());
      if (!assignedToDriver) {
        return res.status(403).json({ success: false, message: 'You can only update trips assigned to you.' });
      }
    }
    if (req.body.status) {
      const allowedStatuses = ['Available', 'Dispatched', 'Completed'];
      if (!allowedStatuses.includes(req.body.status)) {
        return res.status(400).json({ success: false, message: 'Invalid ambulance trip status.' });
      }
      const allowedTransitions = {
        Available: ['Dispatched', 'Completed'],
        Dispatched: ['Completed', 'Available'],
        Completed: []
      };
      if (req.body.status !== trip.status && !allowedTransitions[trip.status].includes(req.body.status)) {
        return res.status(409).json({
          success: false,
          message: `Trip cannot transition from ${trip.status} to ${req.body.status}.`
        });
      }
      trip.status = req.body.status;
    }
    await trip.save();

    if (trip.status === 'Completed' || trip.status === 'Available') {
      await Ambulance.updateOne(
        {
          hospitalAdmin: trip.hospitalAdmin,
          vehicleNumber: String(trip.vehicleNumber || '').trim().toUpperCase(),
          status: 'On Trip'
        },
        { $set: { status: 'Available' } }
      );
    } else if (trip.status === 'Dispatched') {
      await Ambulance.updateOne(
        {
          hospitalAdmin: trip.hospitalAdmin,
          vehicleNumber: String(trip.vehicleNumber || '').trim().toUpperCase(),
          status: 'Available'
        },
        { $set: { status: 'On Trip' } }
      );
    }

    if (req.body.status && trip.hospitalAdmin) {
      if (trip.status === 'Completed') {
        notifySafe({
          hospitalAdminId: trip.hospitalAdmin,
          senderId: req.user.id,
          senderName: req.user.name || trip.driverName || 'Driver',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [trip.hospitalAdmin],
          title: `Ambulance Trip Completed (${trip.tripCode})`,
          message: `${trip.vehicleNumber} (${trip.driverName}) completed trip to ${trip.dropLocation}.`,
          priority: 'Normal',
          actionUrl: '/admin/ambulance'
        });
      }
      if (trip.patient) {
        notifySafe({
          hospitalAdminId: trip.hospitalAdmin,
          senderId: req.user.id,
          senderName: trip.driverName || 'Ambulance Team',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [trip.patient],
          title: `Ambulance Trip ${trip.status}`,
          message: `Trip ${trip.tripCode} (${trip.vehicleNumber}) is now ${trip.status}.`,
          priority: 'Normal',
          actionUrl: '/patient/notifications'
        });
      }
    }

    res.status(200).json({ success: true, message: 'Trip updated.', trip });
  } catch (error) {
    next(error);
  }
};

exports.deleteAmbulanceTrip = async (req, res, next) => {
  try {
    if (!ensureAmbulancePermission(req, res)) return;

    const trip = await AmbulanceTrip.findById(req.params.id);
    if (!trip) return res.status(404).json({ success: false, message: 'Trip not found.' });
    if (req.user.role === 'admin' && trip.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    await trip.deleteOne();
    res.status(200).json({ success: true, message: 'Trip removed.' });
  } catch (error) {
    next(error);
  }
};
