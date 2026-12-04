const Invoice = require('../models/Invoice');
const AccountEntry = require('../models/AccountEntry');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const mongoose = require('mongoose');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);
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
    const { category, status, search, page = 1, limit = 50 } = req.query;
    const query = {};

    if (req.user.role === 'admin') {
      query.hospitalAdmin = req.user.id;
    } else if (req.user.role === 'patient') {
      query.patient = req.user.id;
    }
    if (req.user.role === 'doctor' || req.user.role === 'lab') {
      return res.status(403).json({ success: false, message: 'Billing records are not available to this role.' });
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

exports.createInvoice = async (req, res, next) => {
  try {
    const { patientId, category, description, amount, paidAmount, paymentMethod } = req.body;
    if (!patientId || !mongoose.isValidObjectId(patientId)) {
      return res.status(400).json({ success: false, message: 'A valid patient is required.' });
    }
    if (!description || typeof description !== 'string' || description.trim().length < 3 || description.trim().length > 500) {
      return res.status(400).json({ success: false, message: 'Description must be between 3 and 500 characters.' });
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
    const allowedCategories = ['OPD', 'IPD', 'Lab', 'Radiology', 'OT', 'Other'];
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

    const status = paid >= total ? 'Paid' : paid > 0 ? 'Partial' : 'Pending';

    const invoice = await Invoice.create({
      invoiceNumber,
      patient: patientId,
      category: category || 'OPD',
      description: description.trim(),
      amount: roundCurrency(total),
      paidAmount: roundCurrency(paid),
      paymentMethod: paymentMethod || 'Cash',
      status,
      hospitalAdmin: tenantId,
      createdBy: req.user.id,
      transactions: paid > 0 ? [{
        type: 'Payment',
        amount: paid,
        paymentMethod: paymentMethod || 'Cash',
        reference: '',
        note: 'Initial invoice payment',
        performedBy: req.user.id
      }] : []
    });

    if (paid > 0) {
      await createLedgerEntry({
        tenantId,
        createdBy: req.user.id,
        type: 'Income',
        category: `Billing - ${invoice.category}`,
        amount: paid,
        paymentMode: paymentMethod || 'Cash',
        description: `Initial payment for ${invoice.invoiceNumber}`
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
  } catch (error) {
    next(error);
  }
};

exports.updateInvoice = async (req, res, next) => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ success: false, message: 'Invoice not found.' });

    if (req.user.role === 'admin' && invoice.hospitalAdmin.toString() !== req.user.id) {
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
    if (invoice.hospitalAdmin.toString() !== req.user.id) {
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
    const roundedPayment = roundCurrency(paymentAmount);
    const transaction = {
      type: 'Payment',
      amount: roundedPayment,
      paymentMethod,
      reference: typeof reference === 'string' ? reference.trim().slice(0, 100) : '',
      note: typeof note === 'string' ? note.trim().slice(0, 300) : '',
      performedBy: req.user.id
    };

    const updated = await Invoice.findOneAndUpdate(
      {
        _id: invoice._id,
        hospitalAdmin: req.user.id,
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
  } catch (error) {
    next(error);
  }
};

exports.refundInvoice = async (req, res, next) => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ success: false, message: 'Invoice not found.' });
    if (invoice.hospitalAdmin.toString() !== req.user.id) {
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

    const roundedRefund = roundCurrency(refundAmount);
    const transaction = {
      type: 'Refund',
      amount: roundedRefund,
      paymentMethod,
      reference: typeof reference === 'string' ? reference.trim().slice(0, 100) : '',
      note: reason.trim().slice(0, 300),
      performedBy: req.user.id
    };

    const updated = await Invoice.findOneAndUpdate(
      {
        _id: invoice._id,
        hospitalAdmin: req.user.id,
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

    res.status(200).json({ success: true, message: 'Refund recorded.', invoice: updated });
  } catch (error) {
    next(error);
  }
};

exports.deleteInvoice = async (req, res, next) => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ success: false, message: 'Invoice not found.' });

    if (req.user.role === 'admin' && invoice.hospitalAdmin.toString() !== req.user.id) {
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
