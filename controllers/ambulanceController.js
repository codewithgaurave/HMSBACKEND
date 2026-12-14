const AmbulanceTrip = require('../models/AmbulanceTrip');
const User = require('../models/User');
const mongoose = require('mongoose');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);
const escapeRegex = (value = '') => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

exports.getAmbulanceTrips = async (req, res, next) => {
  try {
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
    const { vehicleNumber, driverId, driverName, driverPhone, patientName, pickupLocation, dropLocation } = req.body;
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });

    let assignedDriver = null;
    let resolvedDriverName = typeof driverName === 'string' ? driverName.trim() : '';
    let resolvedDriverPhone = typeof driverPhone === 'string' ? driverPhone.trim() : '';

    if (driverId) {
      if (!mongoose.isValidObjectId(driverId)) {
        return res.status(400).json({ success: false, message: 'Invalid driver identifier.' });
      }
      assignedDriver = await User.findOne({
        _id: driverId,
        role: 'driver',
        status: 'active',
        $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
      });
      if (!assignedDriver) {
        return res.status(403).json({ success: false, message: 'Selected driver is outside this hospital or inactive.' });
      }
      resolvedDriverName = assignedDriver.name;
      if (!resolvedDriverPhone && assignedDriver.phone) {
        resolvedDriverPhone = assignedDriver.phone;
      }
    }

    if (!vehicleNumber || !resolvedDriverName || !pickupLocation) {
      return res.status(400).json({ success: false, message: 'Vehicle number, driver name, and pickup location are required.' });
    }
    if (String(vehicleNumber).trim().length < 2 || String(vehicleNumber).trim().length > 30) {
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
      vehicleNumber: vehicleNumber.trim(),
      driver: assignedDriver ? assignedDriver._id : null,
      driverName: resolvedDriverName,
      driverPhone: resolvedDriverPhone,
      patientName: patientName || '',
      pickupLocation: pickupLocation.trim(),
      dropLocation: dropLocation || 'Hospital ER',
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    res.status(201).json({ success: true, message: 'Ambulance dispatched.', trip });
  } catch (error) {
    next(error);
  }
};

exports.updateAmbulanceTrip = async (req, res, next) => {
  try {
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
    res.status(200).json({ success: true, message: 'Trip updated.', trip });
  } catch (error) {
    next(error);
  }
};

exports.deleteAmbulanceTrip = async (req, res, next) => {
  try {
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
