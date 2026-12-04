const BloodUnit = require('../models/BloodUnit');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);

exports.getBloodUnits = async (req, res, next) => {
  try {
    const { bloodGroup, status } = req.query;
    const query = {};
    if (req.user.role === 'admin' || req.user.role === 'doctor' || req.user.role === 'lab') {
      query.hospitalAdmin = getTenantAdminId(req.user);
    }
    if (bloodGroup && bloodGroup !== 'All') query.bloodGroup = bloodGroup;
    if (status && status !== 'All') query.status = status;

    const units = await BloodUnit.find(query).sort({ createdAt: -1 });
    res.status(200).json({ success: true, count: units.length, units });
  } catch (error) {
    next(error);
  }
};

exports.createBloodUnit = async (req, res, next) => {
  try {
    const { donorName, donorPhone, bloodGroup, units, expiryDate } = req.body;
    if (!donorName || !bloodGroup || !expiryDate) {
      return res.status(400).json({ success: false, message: 'Donor name, blood group, and expiry date are required.' });
    }
    if (String(donorName).trim().length < 2 || String(donorName).trim().length > 100) {
      return res.status(400).json({ success: false, message: 'Donor name must be between 2 and 100 characters.' });
    }
    if (!['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].includes(bloodGroup)) {
      return res.status(400).json({ success: false, message: 'Invalid blood group.' });
    }
    if (donorPhone && !/^[6-9]\d{9}$/.test(String(donorPhone).trim())) {
      return res.status(400).json({ success: false, message: 'Donor phone must be a 10-digit Indian mobile number.' });
    }
    const quantity = Number(units ?? 1);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      return res.status(400).json({ success: false, message: 'Units must be a whole number from 1 to 100.' });
    }
    const expiry = new Date(expiryDate);
    if (Number.isNaN(expiry.getTime()) || expiry <= new Date()) {
      return res.status(400).json({ success: false, message: 'Expiry date must be in the future.' });
    }
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    const bagNumber = `BLD-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
    const unit = await BloodUnit.create({
      bagNumber,
      donorName: donorName.trim(),
      donorPhone: donorPhone || '',
      bloodGroup,
      units: quantity,
      expiryDate: expiry,
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    res.status(201).json({ success: true, message: 'Blood unit added to bank.', unit });
  } catch (error) {
    next(error);
  }
};

exports.updateBloodUnit = async (req, res, next) => {
  try {
    const unit = await BloodUnit.findById(req.params.id);
    if (!unit) return res.status(404).json({ success: false, message: 'Blood unit not found.' });
    if (req.user.role === 'admin' && unit.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (req.body.status) {
      const allowedStatuses = ['Available', 'Reserved', 'Issued', 'Expired'];
      if (!allowedStatuses.includes(req.body.status)) {
        return res.status(400).json({ success: false, message: 'Invalid blood unit status.' });
      }
      const allowedTransitions = {
        Available: ['Reserved', 'Issued', 'Expired'],
        Reserved: ['Available', 'Issued', 'Expired'],
        Issued: [],
        Expired: []
      };
      if (req.body.status !== unit.status && !allowedTransitions[unit.status].includes(req.body.status)) {
        return res.status(409).json({
          success: false,
          message: `Blood unit cannot transition from ${unit.status} to ${req.body.status}.`
        });
      }
      unit.status = req.body.status;
    }
    await unit.save();
    res.status(200).json({ success: true, message: 'Blood unit updated.', unit });
  } catch (error) {
    next(error);
  }
};

exports.deleteBloodUnit = async (req, res, next) => {
  try {
    const unit = await BloodUnit.findById(req.params.id);
    if (!unit) return res.status(404).json({ success: false, message: 'Blood unit not found.' });
    if (req.user.role === 'admin' && unit.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    await unit.deleteOne();
    res.status(200).json({ success: true, message: 'Blood unit removed.' });
  } catch (error) {
    next(error);
  }
};
