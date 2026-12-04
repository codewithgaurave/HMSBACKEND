const AmbulanceTrip = require('../models/AmbulanceTrip');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);

exports.getAmbulanceTrips = async (req, res, next) => {
  try {
    const { status } = req.query;
    const query = {};
    if (req.user.role === 'admin') query.hospitalAdmin = req.user.id;
    if (status && status !== 'All') query.status = status;

    const trips = await AmbulanceTrip.find(query).sort({ createdAt: -1 });
    res.status(200).json({ success: true, count: trips.length, trips });
  } catch (error) {
    next(error);
  }
};

exports.createAmbulanceTrip = async (req, res, next) => {
  try {
    const { vehicleNumber, driverName, driverPhone, patientName, pickupLocation, dropLocation } = req.body;
    if (!vehicleNumber || !driverName || !pickupLocation) {
      return res.status(400).json({ success: false, message: 'Vehicle number, driver name, and pickup location are required.' });
    }
    if (String(vehicleNumber).trim().length < 2 || String(vehicleNumber).trim().length > 30) {
      return res.status(400).json({ success: false, message: 'Vehicle number must be between 2 and 30 characters.' });
    }
    if (String(driverName).trim().length < 2 || String(driverName).trim().length > 100) {
      return res.status(400).json({ success: false, message: 'Driver name must be between 2 and 100 characters.' });
    }
    if (driverPhone && !/^[6-9]\d{9}$/.test(String(driverPhone).trim())) {
      return res.status(400).json({ success: false, message: 'Driver phone must be a 10-digit Indian mobile number.' });
    }
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    const tripCode = `AMB-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
    const trip = await AmbulanceTrip.create({
      tripCode,
      vehicleNumber: vehicleNumber.trim(),
      driverName: driverName.trim(),
      driverPhone: driverPhone || '',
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
