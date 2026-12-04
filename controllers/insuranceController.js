const InsuranceClaim = require('../models/InsuranceClaim');
const User = require('../models/User');
const mongoose = require('mongoose');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);

exports.getClaims = async (req, res, next) => {
  try {
    const { status, search } = req.query;
    const query = {};

    if (req.user.role === 'admin') {
      query.hospitalAdmin = req.user.id;
    } else if (req.user.role === 'patient') {
      query.patient = req.user.id;
    }

    if (status && status !== 'All') query.status = status;
    if (search) {
      query.$or = [
        { claimNumber: { $regex: search, $options: 'i' } },
        { providerName: { $regex: search, $options: 'i' } },
        { policyNumber: { $regex: search, $options: 'i' } }
      ];
    }

    const claims = await InsuranceClaim.find(query)
      .populate('patient', 'name email phone')
      .sort({ createdAt: -1 });

    res.status(200).json({ success: true, count: claims.length, claims });
  } catch (error) {
    next(error);
  }
};

exports.createClaim = async (req, res, next) => {
  try {
    const { patientId, providerName, tpaName, policyNumber, claimType, claimAmount, remarks } = req.body;
    if (!patientId || !providerName || !policyNumber || claimAmount === undefined) {
      return res.status(400).json({ success: false, message: 'Patient, provider, policy number, and claim amount are required.' });
    }
    if (!mongoose.isValidObjectId(patientId)) {
      return res.status(400).json({ success: false, message: 'A valid patient is required.' });
    }
    if (!['Cashless', 'Reimbursement'].includes(claimType || 'Cashless')) {
      return res.status(400).json({ success: false, message: 'Invalid claim type.' });
    }
    const numericAmount = Number(claimAmount);
    if (!Number.isFinite(numericAmount) || numericAmount < 0.01 || numericAmount > 100000000) {
      return res.status(400).json({ success: false, message: 'Claim amount must be between ₹0.01 and ₹10 crore.' });
    }
    if (Math.abs(numericAmount * 100 - Math.round(numericAmount * 100)) >= 0.000001) {
      return res.status(400).json({ success: false, message: 'Claim amount cannot have more than 2 decimal places.' });
    }
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }
    const patient = await User.findOne({
      _id: patientId,
      role: 'patient',
      status: 'active',
      $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
    });
    if (!patient) {
      return res.status(403).json({ success: false, message: 'Patient does not belong to this hospital or is inactive.' });
    }

    let claimNumber;
    do {
      claimNumber = `CLM-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
    } while (await InsuranceClaim.exists({ hospitalAdmin: tenantId, claimNumber }));
    const roundedAmount = Math.round((numericAmount + Number.EPSILON) * 100) / 100;
    const claim = await InsuranceClaim.create({
      claimNumber,
      patient: patientId,
      providerName: providerName.trim(),
      tpaName: tpaName || '',
      policyNumber: policyNumber.trim(),
      claimType: claimType || 'Cashless',
      claimAmount: roundedAmount,
      remarks: typeof remarks === 'string' ? remarks.trim().slice(0, 500) : '',
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    res.status(201).json({ success: true, message: 'Insurance claim submitted.', claim });
  } catch (error) {
    next(error);
  }
};

exports.updateClaim = async (req, res, next) => {
  try {
    const claim = await InsuranceClaim.findById(req.params.id);
    if (!claim) return res.status(404).json({ success: false, message: 'Claim not found.' });

    if (req.user.role === 'admin' && claim.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    const { status, approvedAmount, remarks } = req.body;
    const allowedStatuses = ['Submitted', 'Under Review', 'Approved', 'Rejected', 'Settled'];
    if (status && !allowedStatuses.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid insurance claim status.' });
    }
    if (status) {
      const allowedTransitions = {
        Submitted: ['Under Review', 'Approved', 'Rejected'],
        'Under Review': ['Approved', 'Rejected'],
        Approved: ['Settled', 'Rejected'],
        Rejected: [],
        Settled: []
      };
      if (status !== claim.status && !allowedTransitions[claim.status].includes(status)) {
        return res.status(400).json({
          success: false,
          message: `Claim cannot transition from ${claim.status} to ${status}.`
        });
      }
      claim.status = status;
    }
    if (approvedAmount !== undefined) {
      const numericApproved = Number(approvedAmount);
      if (!Number.isFinite(numericApproved) || numericApproved < 0 || numericApproved > claim.claimAmount) {
        return res.status(400).json({ success: false, message: 'Approved amount cannot exceed the claimed amount or be negative.' });
      }
      if (Math.abs(numericApproved * 100 - Math.round(numericApproved * 100)) >= 0.000001) {
        return res.status(400).json({ success: false, message: 'Approved amount cannot have more than 2 decimal places.' });
      }
      claim.approvedAmount = Math.round((numericApproved + Number.EPSILON) * 100) / 100;
    }
    if (remarks !== undefined) {
      if (typeof remarks !== 'string' || remarks.length > 500) {
        return res.status(400).json({ success: false, message: 'Remarks cannot exceed 500 characters.' });
      }
      claim.remarks = remarks.trim();
    }

    if (claim.status === 'Approved' || claim.status === 'Settled') {
      if (claim.approvedAmount <= 0) {
        return res.status(400).json({ success: false, message: 'Approved or settled claims require an approved amount greater than zero.' });
      }
    }

    await claim.save();
    res.status(200).json({ success: true, message: 'Insurance claim updated.', claim });
  } catch (error) {
    next(error);
  }
};

exports.deleteClaim = async (req, res, next) => {
  try {
    const claim = await InsuranceClaim.findById(req.params.id);
    if (!claim) return res.status(404).json({ success: false, message: 'Claim not found.' });

    if (req.user.role === 'admin' && claim.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (['Approved', 'Settled'].includes(claim.status)) {
      return res.status(400).json({ success: false, message: 'Approved or settled insurance claims cannot be deleted.' });
    }

    await claim.deleteOne();
    res.status(200).json({ success: true, message: 'Insurance claim deleted.' });
  } catch (error) {
    next(error);
  }
};
