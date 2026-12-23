const InsuranceClaim = require('../models/InsuranceClaim');
const Invoice = require('../models/Invoice');
const AccountEntry = require('../models/AccountEntry');
const AuditLog = require('../models/AuditLog');
const User = require('../models/User');
const { sendPanelNotification } = require('../utils/pushNotification');
const mongoose = require('mongoose');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);
const roundCurrency = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const syncClaimSettlementToBilling = async ({ claim, actorId, actorRole }) => {
  if (!claim.invoice || claim.settledWithBilling || Number(claim.approvedAmount || 0) <= 0) {
    return { synced: false, appliedAmount: 0 };
  }

  const invoice = await Invoice.findOne({ _id: claim.invoice, hospitalAdmin: claim.hospitalAdmin });
  if (!invoice || invoice.status === 'Refunded') {
    return { synced: false, appliedAmount: 0 };
  }

  const outstanding = roundCurrency(Math.max(0, Number(invoice.amount || 0) - Number(invoice.paidAmount || 0)));
  const applyAmount = roundCurrency(Math.min(Number(claim.approvedAmount || 0), outstanding));

  if (applyAmount <= 0) {
    claim.settledWithBilling = true;
    claim.settledAt = new Date();
    return { synced: false, appliedAmount: 0, invoiceNumber: invoice.invoiceNumber };
  }

  const actor = await User.findById(actorId).select('name role').lean();
  const actorName = actor?.name || 'Hospital Admin';
  const resolvedRole = actor?.role || actorRole || 'admin';

  invoice.transactions.push({
    type: 'Payment',
    amount: applyAmount,
    paymentMethod: 'Insurance',
    reference: claim.claimNumber,
    note: `Insurance TPA Settlement (${claim.providerName}${claim.tpaName ? ` / ${claim.tpaName}` : ''})`,
    performedBy: actorId,
    performedByName: actorName,
    performedByRole: resolvedRole
  });

  invoice.paidAmount = roundCurrency(Number(invoice.paidAmount || 0) + applyAmount);
  invoice.paymentMethod = 'Insurance';
  invoice.status = invoice.paidAmount >= invoice.amount ? 'Paid' : 'Partial';
  await invoice.save();

  await AccountEntry.create({
    entryCode: `ACC-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`,
    type: 'Income',
    category: `Billing - ${invoice.category}`,
    amount: applyAmount,
    paymentMode: 'Insurance',
    description: `Insurance Settlement (${claim.claimNumber}) for ${invoice.invoiceNumber}`,
    entryDate: new Date(),
    hospitalAdmin: claim.hospitalAdmin,
    createdBy: actorId
  });

  await AuditLog.create({
    action: 'INSURANCE_BILLING_SETTLED',
    performedBy: actorId,
    role: resolvedRole,
    targetEntity: 'Invoice',
    targetId: invoice._id.toString(),
    details: {
      claimNumber: claim.claimNumber,
      invoiceNumber: invoice.invoiceNumber,
      appliedAmount: applyAmount
    }
  });

  claim.settledWithBilling = true;
  claim.settledAt = new Date();
  claim.invoiceNumber = invoice.invoiceNumber;

  return { synced: true, appliedAmount: applyAmount, invoiceNumber: invoice.invoiceNumber };
};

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
        { policyNumber: { $regex: search, $options: 'i' } },
        { invoiceNumber: { $regex: search, $options: 'i' } }
      ];
    }

    const claims = await InsuranceClaim.find(query)
      .populate('patient', 'name email phone')
      .populate('invoice', 'invoiceNumber amount paidAmount status category')
      .sort({ createdAt: -1 });

    res.status(200).json({ success: true, count: claims.length, claims });
  } catch (error) {
    next(error);
  }
};

exports.createClaim = async (req, res, next) => {
  try {
    const { patientId, invoiceId, providerName, tpaName, policyNumber, claimType, claimAmount, remarks } = req.body;
    const isPatientSelfSubmit = req.user.role === 'patient';
    const targetPatientId = isPatientSelfSubmit ? req.user.id : patientId;

    if (!targetPatientId || !providerName || !policyNumber || claimAmount === undefined) {
      return res.status(400).json({ success: false, message: 'Patient, provider, policy number, and claim amount are required.' });
    }
    if (!mongoose.isValidObjectId(targetPatientId)) {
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
      _id: targetPatientId,
      role: 'patient',
      status: 'active',
      $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
    });
    if (!patient) {
      return res.status(403).json({ success: false, message: 'Patient does not belong to this hospital or is inactive.' });
    }

    let linkedInvoice = null;
    if (invoiceId) {
      if (!mongoose.isValidObjectId(invoiceId)) {
        return res.status(400).json({ success: false, message: 'Invalid linked invoice.' });
      }
      linkedInvoice = await Invoice.findOne({
        _id: invoiceId,
        patient: targetPatientId,
        hospitalAdmin: tenantId,
        status: { $ne: 'Refunded' }
      });
      if (!linkedInvoice) {
        return res.status(400).json({ success: false, message: 'Selected invoice does not belong to this patient or is refunded.' });
      }
    }

    let claimNumber;
    do {
      claimNumber = `CLM-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
    } while (await InsuranceClaim.exists({ hospitalAdmin: tenantId, claimNumber }));

    const roundedAmount = roundCurrency(numericAmount);
    const claim = await InsuranceClaim.create({
      claimNumber,
      patient: targetPatientId,
      invoice: linkedInvoice ? linkedInvoice._id : null,
      invoiceNumber: linkedInvoice ? linkedInvoice.invoiceNumber : '',
      providerName: providerName.trim(),
      tpaName: tpaName || '',
      policyNumber: policyNumber.trim(),
      claimType: claimType || 'Cashless',
      claimAmount: roundedAmount,
      remarks: typeof remarks === 'string' ? remarks.trim().slice(0, 500) : '',
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    if (req.user.role === 'patient') {
      sendPanelNotification({
        hospitalAdminId: tenantId,
        senderId: req.user.id,
        senderName: patient.name || 'Patient',
        senderRole: 'patient',
        targetType: 'role',
        targetRole: 'admin',
        title: `New Insurance Claim Submitted (${claim.claimNumber})`,
        message: `${patient.name} submitted a ${claim.claimType} claim for ₹${claim.claimAmount.toLocaleString('en-IN')} (${claim.providerName}).`,
        priority: 'Important',
        actionUrl: '/admin/insurance'
      }).catch(() => {});
    }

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

    const { status, approvedAmount, remarks, invoiceId } = req.body;
    const allowedStatuses = ['Submitted', 'Under Review', 'Approved', 'Rejected', 'Settled'];
    if (status && !allowedStatuses.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid insurance claim status.' });
    }

    if (invoiceId !== undefined && !claim.settledWithBilling) {
      if (!invoiceId) {
        claim.invoice = null;
        claim.invoiceNumber = '';
      } else {
        if (!mongoose.isValidObjectId(invoiceId)) {
          return res.status(400).json({ success: false, message: 'Invalid linked invoice.' });
        }
        const linkedInvoice = await Invoice.findOne({
          _id: invoiceId,
          patient: claim.patient,
          hospitalAdmin: claim.hospitalAdmin,
          status: { $ne: 'Refunded' }
        });
        if (!linkedInvoice) {
          return res.status(400).json({ success: false, message: 'Selected invoice is invalid for this patient.' });
        }
        claim.invoice = linkedInvoice._id;
        claim.invoiceNumber = linkedInvoice.invoiceNumber;
      }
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
      claim.approvedAmount = roundCurrency(numericApproved);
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

    let billingSync = { synced: false, appliedAmount: 0 };
    if (claim.status === 'Settled') {
      billingSync = await syncClaimSettlementToBilling({
        claim,
        actorId: req.user.id,
        actorRole: req.user.role
      });
    }

    await claim.save();

    if (status && ['Under Review', 'Approved', 'Rejected', 'Settled'].includes(status)) {
      sendPanelNotification({
        hospitalAdminId: claim.hospitalAdmin,
        senderId: req.user.id,
        senderName: 'Insurance & TPA Desk',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [claim.patient],
        title: `Insurance Claim ${status} (${claim.claimNumber})`,
        message:
          status === 'Settled'
            ? `Your ${claim.providerName} claim (${claim.claimNumber}) for ₹${Number(claim.approvedAmount || claim.claimAmount).toLocaleString('en-IN')} has been settled${billingSync.synced ? ` and credited to Invoice ${billingSync.invoiceNumber}` : ''}.`
            : status === 'Approved'
              ? `Your ${claim.providerName} claim (${claim.claimNumber}) is approved for ₹${Number(claim.approvedAmount || 0).toLocaleString('en-IN')}.`
              : `Your ${claim.providerName} claim (${claim.claimNumber}) status updated to ${status}.`,
        priority: status === 'Rejected' ? 'Urgent' : 'Important',
        actionUrl: '/patient/insurance'
      }).catch(() => {});
    }

    res.status(200).json({
      success: true,
      message: billingSync.synced
        ? `Claim settled & ₹${billingSync.appliedAmount.toLocaleString('en-IN')} credited to Invoice ${billingSync.invoiceNumber}.`
        : 'Insurance claim updated.',
      claim,
      billingSync
    });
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
