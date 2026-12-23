const Invoice = require('../models/Invoice');
const AccountEntry = require('../models/AccountEntry');
const User = require('../models/User');
const Appointment = require('../models/Appointment');
const DoctorProfile = require('../models/DoctorProfile');
const LabRequest = require('../models/LabRequest');
const RadiologyOrder = require('../models/RadiologyOrder');
const BloodUnit = require('../models/BloodUnit');
const BedAllocationHistory = require('../models/BedAllocationHistory');
const SurgerySchedule = require('../models/SurgerySchedule');
const AmbulanceTrip = require('../models/AmbulanceTrip');
const InsuranceClaim = require('../models/InsuranceClaim');
const AuditLog = require('../models/AuditLog');
const { sendPanelNotification } = require('../utils/pushNotification');
const mongoose = require('mongoose');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);
const escapeRegex = (value = '') => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const roundCurrency = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const isValidCurrency = (value) => {
  if (!Number.isFinite(value) || value < 0) return false;
  return Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;
};

const createLedgerEntry = async ({ tenantId, createdBy, type, category, amount, paymentMode, description }) => {
  if (amount <= 0) return;
  await AccountEntry.create({
    entryCode: `ACC-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`,
    type,
    category,
    amount: roundCurrency(amount),
    paymentMode,
    description,
    entryDate: new Date(),
    hospitalAdmin: tenantId,
    createdBy
  });
};

exports.getInvoices = async (req, res, next) => {
  try {
    const { category, status, search, patientId, page = 1, limit = 50 } = req.query;
    const query = {};

    if (req.user.role === 'admin' || req.user.role === 'staff') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
      }
      query.hospitalAdmin = tenantId;
    } else if (req.user.role === 'patient') {
      query.patient = req.user.id;
    }
    if (req.user.role === 'doctor' || req.user.role === 'lab' || req.user.role === 'radiologist') {
      return res.status(403).json({ success: false, message: 'Billing records are not available to this role.' });
    }

    if (patientId && mongoose.isValidObjectId(patientId) && req.user.role !== 'patient') {
      query.patient = patientId;
    }
    if (category && category !== 'All') query.category = category;
    if (status && status !== 'All') query.status = status;
    if (search) {
      query.$or = [
        { invoiceNumber: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } }
      ];
    }

    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(limit) || 50));
    const total = await Invoice.countDocuments(query);
    const invoices = await Invoice.find(query)
      .populate('patient', 'name email phone')
      .populate('createdBy', 'name role')
      .sort({ createdAt: -1 })
      .skip((pageNumber - 1) * pageSize)
      .limit(pageSize);

    res.status(200).json({
      success: true,
      count: total,
      page: pageNumber,
      totalPages: Math.ceil(total / pageSize),
      invoices
    });
  } catch (error) {
    next(error);
  }
};

exports.getPatientCharges = async (req, res, next) => {
  try {
    const { patientId } = req.params;
    if (!patientId || !mongoose.isValidObjectId(patientId)) {
      return res.status(400).json({ success: false, message: 'A valid patient ID is required.' });
    }

    const tenantId = req.user.role === 'superadmin' ? null : getTenantAdminId(req.user);
    if (req.user.role !== 'superadmin' && !tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }

    const patientQuery = { _id: patientId, role: 'patient' };
    if (tenantId) {
      patientQuery.$or = [{ hospitalAdmin: tenantId }, { createdBy: tenantId }];
    }
    const patient = await User.findOne(patientQuery).select('name email phone').lean();
    if (!patient) {
      return res.status(403).json({ success: false, message: 'Patient does not belong to this hospital.' });
    }

    const scope = tenantId ? { patient: patientId, hospitalAdmin: tenantId } : { patient: patientId };

    const [appointments, labRequests, radiologyOrders, bloodUnits, bedHistories, surgeries, ambulanceTrips, insuranceClaims, existingInvoices] = await Promise.all([
      Appointment.find({ ...scope, status: { $nin: ['Cancelled', 'Rejected'] } })
        .populate('doctor', 'name')
        .sort({ appointmentDate: -1 })
        .lean(),
      LabRequest.find({ ...scope, status: { $nin: ['Cancelled', 'Rejected'] } })
        .populate('labTest', 'testName testCode price category')
        .sort({ createdAt: -1 })
        .lean(),
      RadiologyOrder.find({ ...scope, status: { $ne: 'Cancelled' } })
        .populate('radiologyTest', 'scanName scanCode price')
        .sort({ createdAt: -1 })
        .lean(),
      BloodUnit.find({
        issuedToPatient: patientId,
        ...(tenantId ? { hospitalAdmin: tenantId } : {}),
        status: 'Issued'
      })
        .sort({ issuedAt: -1, createdAt: -1 })
        .lean(),
      BedAllocationHistory.find(scope).sort({ checkInTime: -1 }).lean(),
      SurgerySchedule.find({ ...scope, status: { $ne: 'Cancelled' } })
        .sort({ scheduledDate: -1 })
        .lean(),
      AmbulanceTrip.find({
        ...(tenantId ? { hospitalAdmin: tenantId } : {}),
        $or: [
          { patient: patientId },
          ...(patient.name ? [{ patient: null, patientName: new RegExp(`^${escapeRegex(patient.name.trim())}$`, 'i') }] : [])
        ]
      })
        .sort({ createdAt: -1 })
        .lean(),
      InsuranceClaim.find({
        ...scope,
        status: { $in: ['Submitted', 'Under Review', 'Approved', 'Settled'] }
      })
        .select('claimNumber providerName tpaName policyNumber claimType claimAmount approvedAmount status invoice invoiceNumber settledWithBilling')
        .sort({ createdAt: -1 })
        .lean(),
      Invoice.find({ ...scope, status: { $ne: 'Refunded' } }).select('billedItems invoiceNumber').lean()
    ]);

    const doctorIds = [...new Set(appointments.map((a) => a.doctor?._id?.toString()).filter(Boolean))];
    const doctorProfiles = doctorIds.length
      ? await DoctorProfile.find({ user: { $in: doctorIds } }).select('user consultationFee').lean()
      : [];
    const feeMap = Object.fromEntries(doctorProfiles.map((dp) => [dp.user.toString(), Number(dp.consultationFee || 0)]));

    const billedSourceMap = new Map();
    existingInvoices.forEach((inv) => {
      (inv.billedItems || []).forEach((item) => {
        if (item.sourceId) {
          billedSourceMap.set(item.sourceId.toString(), inv.invoiceNumber);
        }
      });
    });

    const charges = [];

    appointments.forEach((appt) => {
      const docId = appt.doctor?._id?.toString();
      const fee = roundCurrency(docId ? feeMap[docId] || 0 : 0);
      if (fee > 0) {
        const sourceId = appt._id.toString();
        const docName = String(appt.doctor?.name || 'Physician').replace(/^Dr\.?\s+/i, '');
        charges.push({
          kind: 'OPD',
          sourceId,
          label: `OPD Consultation — Dr. ${docName} (${new Date(appt.appointmentDate).toLocaleDateString('en-IN')})`,
          date: appt.appointmentDate,
          amount: fee,
          alreadyBilled: billedSourceMap.has(sourceId),
          invoiceNumber: billedSourceMap.get(sourceId) || null
        });
      }
    });

    labRequests.forEach((lr) => {
      const price = roundCurrency(Number(lr.labTest?.price || 0));
      if (price > 0) {
        const sourceId = lr._id.toString();
        charges.push({
          kind: 'Lab',
          sourceId,
          label: `Lab Test: ${lr.labTest?.testName || 'Diagnostic Test'} (${lr.labTest?.testCode || 'LAB'})`,
          date: lr.createdAt,
          amount: price,
          alreadyBilled: billedSourceMap.has(sourceId),
          invoiceNumber: billedSourceMap.get(sourceId) || null
        });
      }
    });

    radiologyOrders.forEach((ro) => {
      const price = roundCurrency(Number(ro.price > 0 ? ro.price : ro.radiologyTest?.price || 0));
      if (price > 0) {
        const sourceId = ro._id.toString();
        const scanTitle = ro.scanName || ro.radiologyTest?.scanName || ro.modality;
        charges.push({
          kind: 'Radiology',
          sourceId,
          label: `Radiology (${ro.modality}): ${scanTitle} — ${ro.bodyPart} (${ro.orderNumber})`,
          date: ro.createdAt,
          amount: price,
          alreadyBilled: billedSourceMap.has(sourceId),
          invoiceNumber: billedSourceMap.get(sourceId) || null
        });
      }
    });

    bloodUnits.forEach((bu) => {
      const totalUnitCharge = roundCurrency(Number(bu.price || 0) * Math.max(1, Number(bu.units || 1)));
      if (totalUnitCharge > 0) {
        const sourceId = bu._id.toString();
        charges.push({
          kind: 'Blood Bank',
          sourceId,
          label: `Blood Bank (${bu.bloodGroup} ${bu.componentType}): ${bu.bagNumber}${bu.units > 1 ? ` × ${bu.units} units` : ''}`,
          date: bu.issuedAt || bu.updatedAt || bu.createdAt,
          amount: totalUnitCharge,
          alreadyBilled: billedSourceMap.has(sourceId),
          invoiceNumber: billedSourceMap.get(sourceId) || null
        });
      }
    });

    bedHistories.forEach((bh) => {
      const sourceId = bh._id.toString();
      const daily = Number(bh.dailyCharge || 0);
      const isActiveStay = bh.status === 'active';
      const days = isActiveStay
        ? Math.max(1, Math.ceil(Math.max(0, Date.now() - new Date(bh.checkInTime).getTime()) / (1000 * 60 * 60 * 24)))
        : Math.max(1, Number(bh.totalBilledDays || 1));
      const stayCharge = roundCurrency(!isActiveStay && bh.totalCharge > 0 ? Number(bh.totalCharge) : days * daily);

      if (stayCharge > 0) {
        charges.push({
          kind: 'IPD',
          sourceId,
          label: `IPD Bed Stay${isActiveStay ? ' (Active)' : ''}: Bed ${bh.bedNumber} (${days} day${days > 1 ? 's' : ''} × ₹${daily})`,
          date: bh.checkInTime,
          amount: stayCharge,
          alreadyBilled: billedSourceMap.has(sourceId),
          invoiceNumber: billedSourceMap.get(sourceId) || null
        });
      }
    });

    surgeries.forEach((ot) => {
      const sourceId = ot._id.toString();
      charges.push({
        kind: 'OT',
        sourceId,
        label: `OT Surgery: ${ot.surgeryName} (${ot.otRoom} • ${ot.anesthesiaType || 'General'})`,
        date: ot.scheduledDate,
        amount: roundCurrency(Number(ot.fee || 0)),
        editableAmount: true,
        alreadyBilled: billedSourceMap.has(sourceId),
        invoiceNumber: billedSourceMap.get(sourceId) || null
      });
    });

    ambulanceTrips.forEach((trip) => {
      const sourceId = trip._id.toString();
      charges.push({
        kind: 'Ambulance',
        sourceId,
        label: `Ambulance (${trip.vehicleNumber}): ${trip.pickupLocation} → ${trip.dropLocation || 'Hospital ER'} (${trip.tripCode})`,
        date: trip.createdAt,
        amount: roundCurrency(Number(trip.fare || 0)),
        editableAmount: true,
        alreadyBilled: billedSourceMap.has(sourceId),
        invoiceNumber: billedSourceMap.get(sourceId) || null
      });
    });

    const unbilledTotal = roundCurrency(
      charges.filter((c) => !c.alreadyBilled).reduce((sum, c) => sum + c.amount, 0)
    );
    const alreadyBilledTotal = roundCurrency(
      charges.filter((c) => c.alreadyBilled).reduce((sum, c) => sum + c.amount, 0)
    );

    res.status(200).json({
      success: true,
      patient,
      charges,
      insuranceClaims,
      unbilledTotal,
      alreadyBilledTotal
    });
  } catch (error) {
    next(error);
  }
};

exports.createInvoice = async (req, res, next) => {
  try {
    const { patientId, category, description, amount, paidAmount, paymentMethod, billedItems, insuranceClaimId } = req.body;
    if (!patientId || !mongoose.isValidObjectId(patientId)) {
      return res.status(400).json({ success: false, message: 'A valid patient is required.' });
    }
    if (!description || typeof description !== 'string' || description.trim().length < 3 || description.trim().length > 1000) {
      return res.status(400).json({ success: false, message: 'Description must be between 3 and 1000 characters.' });
    }
    if (amount === undefined) {
      return res.status(400).json({ success: false, message: 'Patient, description, and amount are required.' });
    }

    const total = Number(amount);
    const paid = Number(paidAmount || 0);
    if (!isValidCurrency(total) || total < 0.01 || total > 10000000) {
      return res.status(400).json({ success: false, message: 'Amount must be between ₹0.01 and ₹1,00,00,000.' });
    }
    if (!isValidCurrency(paid) || paid < 0 || paid > total) {
      return res.status(400).json({ success: false, message: 'Paid amount cannot be negative or greater than the invoice amount.' });
    }
    const allowedCategories = ['OPD', 'IPD', 'Lab', 'Radiology', 'Blood Bank', 'OT', 'Ambulance', 'Consolidated', 'Other'];
    if (category && !allowedCategories.includes(category)) {
      return res.status(400).json({ success: false, message: 'Invalid billing category.' });
    }
    const allowedMethods = ['Cash', 'Card', 'UPI', 'Insurance', 'Bank Transfer'];
    if (paymentMethod && !allowedMethods.includes(paymentMethod)) {
      return res.status(400).json({ success: false, message: 'Invalid payment method.' });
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

    let invoiceNumber;
    let duplicate;
    do {
      const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const randomPart = Math.floor(1000 + Math.random() * 9000);
      invoiceNumber = `INV-${datePart}-${randomPart}`;
      duplicate = await Invoice.exists({ hospitalAdmin: tenantId, invoiceNumber });
    } while (duplicate);

    const cleanBilledItems = Array.isArray(billedItems)
      ? billedItems
          .filter((item) => item && item.label && Number(item.amount) > 0)
          .map((item) => ({
            kind: ['OPD', 'IPD', 'Lab', 'Radiology', 'Blood Bank', 'OT', 'Ambulance', 'Other'].includes(item.kind) ? item.kind : 'Other',
            sourceId: item.sourceId && mongoose.isValidObjectId(item.sourceId) ? item.sourceId : null,
            label: String(item.label).trim().slice(0, 200),
            amount: roundCurrency(Number(item.amount))
          }))
      : [];

    const actor = await User.findById(req.user.id).select('name role').lean();
    const actorName = actor?.name || req.user.name || 'Hospital Staff';
    const actorRole = actor?.role || req.user.role || 'admin';

    let approvedClaimToApply = null;
    let appliedInsuranceAmount = 0;
    if (insuranceClaimId) {
      if (!mongoose.isValidObjectId(insuranceClaimId)) {
        return res.status(400).json({ success: false, message: 'Invalid insurance claim selected.' });
      }
      approvedClaimToApply = await InsuranceClaim.findOne({
        _id: insuranceClaimId,
        patient: patientId,
        hospitalAdmin: tenantId,
        status: 'Approved',
        settledWithBilling: false
      });
      if (!approvedClaimToApply || Number(approvedClaimToApply.approvedAmount || 0) <= 0) {
        return res.status(400).json({
          success: false,
          message: 'Selected insurance claim is not eligible (must be Approved and unsettled).'
        });
      }
      const remainingAfterCash = roundCurrency(Math.max(0, roundCurrency(total) - roundCurrency(paid)));
      appliedInsuranceAmount = roundCurrency(Math.min(Number(approvedClaimToApply.approvedAmount), remainingAfterCash));
    }

    const totalPaid = roundCurrency(roundCurrency(paid) + appliedInsuranceAmount);
    const status = totalPaid >= total ? 'Paid' : totalPaid > 0 ? 'Partial' : 'Pending';

    const initialTransactions = [];
    if (paid > 0) {
      initialTransactions.push({
        type: 'Payment',
        amount: roundCurrency(paid),
        paymentMethod: paymentMethod || 'Cash',
        reference: '',
        note: 'Initial invoice payment',
        performedBy: req.user.id,
        performedByName: actorName,
        performedByRole: actorRole
      });
    }
    if (appliedInsuranceAmount > 0 && approvedClaimToApply) {
      initialTransactions.push({
        type: 'Payment',
        amount: appliedInsuranceAmount,
        paymentMethod: 'Insurance',
        reference: approvedClaimToApply.claimNumber,
        note: `Cashless TPA Settlement (${approvedClaimToApply.providerName})`,
        performedBy: req.user.id,
        performedByName: actorName,
        performedByRole: actorRole
      });
    }

    const invoice = await Invoice.create({
      invoiceNumber,
      patient: patientId,
      category: category || 'OPD',
      description: description.trim(),
      billedItems: cleanBilledItems,
      amount: roundCurrency(total),
      paidAmount: totalPaid,
      paymentMethod: appliedInsuranceAmount > 0 ? 'Insurance' : (paymentMethod || 'Cash'),
      status,
      hospitalAdmin: tenantId,
      createdBy: req.user.id,
      createdByName: actorName,
      createdByRole: actorRole,
      transactions: initialTransactions
    });

    if (approvedClaimToApply) {
      approvedClaimToApply.invoice = invoice._id;
      approvedClaimToApply.invoiceNumber = invoice.invoiceNumber;
      if (appliedInsuranceAmount > 0) {
        approvedClaimToApply.status = 'Settled';
        approvedClaimToApply.settledWithBilling = true;
        approvedClaimToApply.settledAt = new Date();
      }
      await approvedClaimToApply.save();
    }

    // Save back billed OT fee / Ambulance fare so source records reflect the entered charge
    await Promise.all(
      cleanBilledItems
        .filter((item) => item.sourceId && (item.kind === 'OT' || item.kind === 'Ambulance'))
        .map((item) =>
          item.kind === 'OT'
            ? SurgerySchedule.updateOne({ _id: item.sourceId, hospitalAdmin: tenantId }, { $set: { fee: item.amount } })
            : AmbulanceTrip.updateOne({ _id: item.sourceId, hospitalAdmin: tenantId }, { $set: { fare: item.amount, patient: patientId } })
        )
    );

    if (paid > 0) {
      await createLedgerEntry({
        tenantId,
        createdBy: req.user.id,
        type: 'Income',
        category: `Billing - ${invoice.category}`,
        amount: roundCurrency(paid),
        paymentMode: paymentMethod || 'Cash',
        description: `Initial payment for ${invoice.invoiceNumber}`
      });
    }
    if (appliedInsuranceAmount > 0 && approvedClaimToApply) {
      await createLedgerEntry({
        tenantId,
        createdBy: req.user.id,
        type: 'Income',
        category: `Billing - ${invoice.category}`,
        amount: appliedInsuranceAmount,
        paymentMode: 'Insurance',
        description: `Cashless TPA Settlement (${approvedClaimToApply.claimNumber}) for ${invoice.invoiceNumber}`
      });
    }

    await AuditLog.create({
      action: 'INVOICE_CREATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Invoice',
      targetId: invoice._id.toString(),
      details: { invoiceNumber, patient: patientId, amount: total, paidAmount: paid, category }
    });

    res.status(201).json({ success: true, message: 'Invoice generated.', invoice });
    sendPanelNotification({
      hospitalAdminId: tenantId,
      senderId: req.user.id,
      senderName: actorName,
      senderRole: actorRole,
      targetType: 'user',
      recipientIds: [patientId],
      title: `New Hospital Invoice (${invoice.invoiceNumber})`,
      message: `Invoice ${invoice.invoiceNumber} for ₹${invoice.amount.toLocaleString('en-IN')} (${invoice.category}) generated. Status: ${invoice.status}.`,
      priority: 'Normal',
      actionUrl: '/patient/billing'
    }).catch(() => {});
  } catch (error) {
    next(error);
  }
};

exports.updateInvoice = async (req, res, next) => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ success: false, message: 'Invoice not found.' });

    const tenantId = getTenantAdminId(req.user);
    if ((req.user.role === 'admin' || req.user.role === 'staff') && (!tenantId || invoice.hospitalAdmin.toString() !== tenantId.toString())) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ success: false, message: 'Super Administrators cannot modify tenant invoices.' });
    }
    if (invoice.status === 'Refunded') {
      return res.status(400).json({ success: false, message: 'Refunded invoices cannot be modified.' });
    }

    const { description, amount, paymentMethod } = req.body;
    if (description !== undefined) {
      if (typeof description !== 'string' || description.trim().length < 3 || description.trim().length > 500) {
        return res.status(400).json({ success: false, message: 'Description must be between 3 and 500 characters.' });
      }
      invoice.description = description.trim();
    }
    if (amount !== undefined) {
      const newAmount = Number(amount);
      if (!isValidCurrency(newAmount) || newAmount < 0.01 || newAmount < invoice.paidAmount) {
        return res.status(400).json({ success: false, message: 'Amount must cover the already paid amount.' });
      }
      invoice.amount = roundCurrency(newAmount);
    }
    if (paymentMethod !== undefined) {
      const allowedMethods = ['Cash', 'Card', 'UPI', 'Insurance', 'Bank Transfer'];
      if (!allowedMethods.includes(paymentMethod)) {
        return res.status(400).json({ success: false, message: 'Invalid payment method.' });
      }
      invoice.paymentMethod = paymentMethod;
    }

    if (invoice.paidAmount <= 0) invoice.status = 'Pending';
    else if (invoice.paidAmount < invoice.amount) invoice.status = 'Partial';
    else invoice.status = 'Paid';

    await invoice.save();
    await AuditLog.create({
      action: 'INVOICE_UPDATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Invoice',
      targetId: invoice._id.toString(),
      details: { description, amount, paymentMethod }
    });
    res.status(200).json({ success: true, message: 'Invoice updated.', invoice });
  } catch (error) {
    next(error);
  }
};

exports.recordPayment = async (req, res, next) => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ success: false, message: 'Invoice not found.' });
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId || invoice.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (invoice.status === 'Refunded') {
      return res.status(400).json({ success: false, message: 'Cannot receive payment on a refunded invoice.' });
    }

    const { amount, paymentMethod, reference, note } = req.body;
    const paymentAmount = Number(amount);
    const allowedMethods = ['Cash', 'Card', 'UPI', 'Insurance', 'Bank Transfer'];
    if (!isValidCurrency(paymentAmount) || paymentAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Payment amount must be greater than zero and use at most 2 decimal places.' });
    }
    if (!allowedMethods.includes(paymentMethod)) {
      return res.status(400).json({ success: false, message: 'Invalid payment method.' });
    }
    const actor = await User.findById(req.user.id).select('name role').lean();
    const roundedPayment = roundCurrency(paymentAmount);
    const transaction = {
      type: 'Payment',
      amount: roundedPayment,
      paymentMethod,
      reference: typeof reference === 'string' ? reference.trim().slice(0, 100) : '',
      note: typeof note === 'string' ? note.trim().slice(0, 300) : '',
      performedBy: req.user.id,
      performedByName: actor?.name || 'Hospital Staff',
      performedByRole: actor?.role || req.user.role || 'admin'
    };

    const updated = await Invoice.findOneAndUpdate(
      {
        _id: invoice._id,
        hospitalAdmin: tenantId,
        status: { $ne: 'Refunded' },
        $expr: {
          $lte: [
            { $add: ['$paidAmount', roundedPayment] },
            '$amount'
          ]
        }
      },
      {
        $inc: { paidAmount: roundedPayment },
        $set: { paymentMethod, status: 'Partial' },
        $push: { transactions: transaction }
      },
      { new: true }
    );
    if (!updated) {
      const current = await Invoice.findById(invoice._id).select('paidAmount amount status');
      const outstanding = current ? Math.max(0, roundCurrency(current.amount - current.paidAmount)) : 0;
      return res.status(400).json({
        success: false,
        message: outstanding > 0
          ? `Payment cannot exceed outstanding amount of ₹${outstanding}.`
          : 'Invoice is already fully paid or refunded.'
      });
    }

    if (updated.paidAmount >= updated.amount) {
      await Invoice.updateOne({ _id: updated._id }, { $set: { status: 'Paid' } });
      updated.status = 'Paid';
    }

    await createLedgerEntry({
      tenantId: updated.hospitalAdmin,
      createdBy: req.user.id,
      type: 'Income',
      category: `Billing - ${updated.category}`,
      amount: roundedPayment,
      paymentMode: paymentMethod,
      description: `Payment received for ${updated.invoiceNumber}`
    });

    await AuditLog.create({
      action: 'INVOICE_PAYMENT_RECORDED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Invoice',
      targetId: invoice._id.toString(),
      details: { invoiceNumber: invoice.invoiceNumber, amount: roundedPayment, paymentMethod, reference }
    });

    res.status(200).json({ success: true, message: 'Payment recorded.', invoice: updated });
    sendPanelNotification({
      hospitalAdminId: updated.hospitalAdmin,
      senderId: req.user.id,
      senderName: actor?.name || 'Billing Desk',
      senderRole: actor?.role || req.user.role,
      targetType: 'user',
      recipientIds: [updated.patient],
      title: `Payment Received (${updated.invoiceNumber})`,
      message: `₹${roundedPayment.toLocaleString('en-IN')} payment via ${paymentMethod} recorded for Invoice ${updated.invoiceNumber}. Status: ${updated.status}.`,
      priority: 'Normal',
      actionUrl: '/patient/billing'
    }).catch(() => {});
  } catch (error) {
    next(error);
  }
};

exports.refundInvoice = async (req, res, next) => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ success: false, message: 'Invoice not found.' });
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId || invoice.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (!['Paid', 'Partial'].includes(invoice.status)) {
      return res.status(400).json({ success: false, message: 'Only a paid or partially paid invoice can be refunded.' });
    }

    const { amount, paymentMethod, reference, reason } = req.body;
    const refundAmount = amount === undefined ? invoice.paidAmount - invoice.refundedAmount : Number(amount);
    const allowedMethods = ['Cash', 'Card', 'UPI', 'Insurance', 'Bank Transfer'];
    if (!isValidCurrency(refundAmount) || refundAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Refund amount must be greater than zero and use at most 2 decimal places.' });
    }
    if (!allowedMethods.includes(paymentMethod)) {
      return res.status(400).json({ success: false, message: 'Invalid refund method.' });
    }
    if (!reason || typeof reason !== 'string' || reason.trim().length < 3) {
      return res.status(400).json({ success: false, message: 'Refund reason is required.' });
    }

    const actor = await User.findById(req.user.id).select('name role').lean();
    const roundedRefund = roundCurrency(refundAmount);
    const transaction = {
      type: 'Refund',
      amount: roundedRefund,
      paymentMethod,
      reference: typeof reference === 'string' ? reference.trim().slice(0, 100) : '',
      note: reason.trim().slice(0, 300),
      performedBy: req.user.id,
      performedByName: actor?.name || 'Hospital Staff',
      performedByRole: actor?.role || req.user.role || 'admin'
    };

    const updated = await Invoice.findOneAndUpdate(
      {
        _id: invoice._id,
        hospitalAdmin: tenantId,
        status: { $in: ['Paid', 'Partial'] },
        $expr: {
          $lte: [
            { $add: ['$refundedAmount', roundedRefund] },
            '$paidAmount'
          ]
        }
      },
      {
        $inc: { refundedAmount: roundedRefund },
        $set: { status: 'Partial' },
        $push: { transactions: transaction }
      },
      { new: true }
    );
    if (!updated) {
      const current = await Invoice.findById(invoice._id).select('paidAmount refundedAmount status');
      const refundable = current ? Math.max(0, roundCurrency(current.paidAmount - current.refundedAmount)) : 0;
      return res.status(400).json({
        success: false,
        message: refundable > 0
          ? `Refund cannot exceed refundable amount of ₹${refundable}.`
          : 'Invoice has no refundable balance.'
      });
    }

    if (roundCurrency(updated.refundedAmount) >= roundCurrency(updated.paidAmount)) {
      await Invoice.updateOne({ _id: updated._id }, { $set: { status: 'Refunded' } });
      updated.status = 'Refunded';
    }

    await createLedgerEntry({
      tenantId: updated.hospitalAdmin,
      createdBy: req.user.id,
      type: 'Expense',
      category: `Billing Refund - ${updated.category}`,
      amount: roundedRefund,
      paymentMode: paymentMethod,
      description: `Refund for ${updated.invoiceNumber}: ${reason.trim()}`
    });

    await AuditLog.create({
      action: 'INVOICE_REFUND_RECORDED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Invoice',
      targetId: invoice._id.toString(),
      details: { invoiceNumber: invoice.invoiceNumber, amount: roundedRefund, paymentMethod, reason }
    });

    sendPanelNotification({
      hospitalAdminId: updated.hospitalAdmin,
      senderId: req.user.id,
      senderName: actor?.name || 'Billing Desk',
      senderRole: actor?.role || req.user.role,
      targetType: 'user',
      recipientIds: [updated.patient],
      title: 'Billing Refund Processed',
      message: `A refund of ₹${roundedRefund.toLocaleString('en-IN')} (${paymentMethod}) has been processed for invoice ${updated.invoiceNumber}.`,
      priority: 'Important',
      actionUrl: '/patient/billing'
    }).catch(() => {});

    res.status(200).json({ success: true, message: 'Refund recorded.', invoice: updated });
  } catch (error) {
    next(error);
  }
};

exports.deleteInvoice = async (req, res, next) => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ success: false, message: 'Invoice not found.' });

    const tenantId = getTenantAdminId(req.user);
    if ((req.user.role === 'admin' || req.user.role === 'staff') && (!tenantId || invoice.hospitalAdmin.toString() !== tenantId.toString())) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (invoice.paidAmount > 0 || invoice.transactions.length > 0) {
      return res.status(400).json({ success: false, message: 'Invoices with payments or refunds cannot be deleted. Issue a refund or void workflow instead.' });
    }

    await invoice.deleteOne();
    await AuditLog.create({
      action: 'INVOICE_DELETED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'Invoice',
      targetId: invoice._id.toString(),
      details: { invoiceNumber: invoice.invoiceNumber }
    });
    res.status(200).json({ success: true, message: 'Invoice deleted.' });
  } catch (error) {
    next(error);
  }
};
