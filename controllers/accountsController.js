const AccountEntry = require('../models/AccountEntry');
const AuditLog = require('../models/AuditLog');
const User = require('../models/User');

const ALLOWED_MODES = ['Cash', 'Bank', 'Bank Transfer', 'UPI', 'Card', 'Insurance'];
const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);
const escapeRegex = (value = '') => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const roundCurrency = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

exports.getAccountEntries = async (req, res, next) => {
  try {
    const { type, paymentMode, search, fromDate, toDate } = req.query;
    const baseQuery = {};

    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
      }
      baseQuery.hospitalAdmin = tenantId;
    }

    if (fromDate || toDate) {
      baseQuery.entryDate = {};
      if (fromDate) {
        const start = new Date(fromDate);
        if (!Number.isNaN(start.getTime())) {
          start.setHours(0, 0, 0, 0);
          baseQuery.entryDate.$gte = start;
        }
      }
      if (toDate) {
        const end = new Date(toDate);
        if (!Number.isNaN(end.getTime())) {
          end.setHours(23, 59, 59, 999);
          baseQuery.entryDate.$lte = end;
        }
      }
      if (Object.keys(baseQuery.entryDate).length === 0) {
        delete baseQuery.entryDate;
      }
    }

    const query = { ...baseQuery };
    if (type && type !== 'All') query.type = type;
    if (paymentMode && paymentMode !== 'All') query.paymentMode = paymentMode;
    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      query.$or = [
        { entryCode: rx },
        { category: rx },
        { description: rx },
        { referenceNumber: rx }
      ];
    }

    const [entries, periodEntries] = await Promise.all([
      AccountEntry.find(query)
        .populate('createdBy', 'name role')
        .sort({ entryDate: -1, createdAt: -1 }),
      AccountEntry.find(baseQuery)
        .select('type amount paymentMode')
        .lean()
    ]);

    let totalIncome = 0;
    let totalExpense = 0;
    const modeSummary = {
      Cash: { income: 0, expense: 0, net: 0 },
      UPI: { income: 0, expense: 0, net: 0 },
      Card: { income: 0, expense: 0, net: 0 },
      Bank: { income: 0, expense: 0, net: 0 },
      Insurance: { income: 0, expense: 0, net: 0 }
    };

    periodEntries.forEach((e) => {
      const amt = Number(e.amount || 0);
      const bucketKey = e.paymentMode === 'Bank Transfer' ? 'Bank' : (modeSummary[e.paymentMode] ? e.paymentMode : 'Cash');
      if (e.type === 'Income') {
        totalIncome += amt;
        modeSummary[bucketKey].income += amt;
        modeSummary[bucketKey].net += amt;
      } else {
        totalExpense += amt;
        modeSummary[bucketKey].expense += amt;
        modeSummary[bucketKey].net -= amt;
      }
    });

    Object.keys(modeSummary).forEach((k) => {
      modeSummary[k].income = roundCurrency(modeSummary[k].income);
      modeSummary[k].expense = roundCurrency(modeSummary[k].expense);
      modeSummary[k].net = roundCurrency(modeSummary[k].net);
    });

    res.status(200).json({
      success: true,
      count: entries.length,
      summary: {
        totalIncome: roundCurrency(totalIncome),
        totalExpense: roundCurrency(totalExpense),
        netBalance: roundCurrency(totalIncome - totalExpense),
        modeSummary
      },
      entries
    });
  } catch (error) {
    next(error);
  }
};

exports.createAccountEntry = async (req, res, next) => {
  try {
    const { type, category, amount, paymentMode, description, referenceNumber, entryDate } = req.body;
    if (!type || !category || amount === undefined) {
      return res.status(400).json({ success: false, message: 'Type, category, and amount are required.' });
    }
    if (!['Income', 'Expense'].includes(type)) {
      return res.status(400).json({ success: false, message: 'Invalid account entry type.' });
    }
    if (typeof category !== 'string' || category.trim().length < 2 || category.trim().length > 100) {
      return res.status(400).json({ success: false, message: 'Category must be between 2 and 100 characters.' });
    }
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount < 0.01 || numericAmount > 100000000) {
      return res.status(400).json({ success: false, message: 'Amount must be between ₹0.01 and ₹10 crore.' });
    }
    if (Math.abs(numericAmount * 100 - Math.round(numericAmount * 100)) >= 0.000001) {
      return res.status(400).json({ success: false, message: 'Amount cannot have more than 2 decimal places.' });
    }
    if (!ALLOWED_MODES.includes(paymentMode || 'Cash')) {
      return res.status(400).json({ success: false, message: 'Invalid payment mode.' });
    }
    if (entryDate && Number.isNaN(new Date(entryDate).getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid entry date.' });
    }

    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }

    const actor = await User.findById(req.user.id).select('name').lean();
    const entryCode = `ACC-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
    const roundedAmount = roundCurrency(numericAmount);
    const entry = await AccountEntry.create({
      entryCode,
      type,
      category: category.trim(),
      amount: roundedAmount,
      paymentMode: paymentMode || 'Cash',
      description: typeof description === 'string' ? description.trim().slice(0, 500) : '',
      referenceNumber: typeof referenceNumber === 'string' ? referenceNumber.trim().slice(0, 100) : '',
      entryDate: entryDate || new Date(),
      hospitalAdmin: tenantId,
      createdBy: req.user.id,
      createdByName: actor?.name || 'Admin'
    });

    await AuditLog.create({
      action: 'ACCOUNT_ENTRY_CREATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'AccountEntry',
      targetId: entry._id.toString(),
      details: { entryCode, type, category: entry.category, amount: roundedAmount, paymentMode: entry.paymentMode }
    });

    res.status(201).json({ success: true, message: 'Account entry recorded.', entry });
  } catch (error) {
    next(error);
  }
};

exports.updateAccountEntry = async (req, res, next) => {
  try {
    const entry = await AccountEntry.findById(req.params.id);
    if (!entry) return res.status(404).json({ success: false, message: 'Entry not found.' });

    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId || entry.hospitalAdmin.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
      }
    }

    const { type, category, amount, paymentMode, description, referenceNumber, entryDate } = req.body;
    if (type !== undefined) {
      if (!['Income', 'Expense'].includes(type)) {
        return res.status(400).json({ success: false, message: 'Invalid account entry type.' });
      }
      entry.type = type;
    }
    if (category !== undefined) {
      if (typeof category !== 'string' || category.trim().length < 2 || category.trim().length > 100) {
        return res.status(400).json({ success: false, message: 'Category must be between 2 and 100 characters.' });
      }
      entry.category = category.trim();
    }
    if (amount !== undefined) {
      const numericAmount = Number(amount);
      if (!Number.isFinite(numericAmount) || numericAmount < 0.01 || numericAmount > 100000000) {
        return res.status(400).json({ success: false, message: 'Amount must be between ₹0.01 and ₹10 crore.' });
      }
      if (Math.abs(numericAmount * 100 - Math.round(numericAmount * 100)) >= 0.000001) {
        return res.status(400).json({ success: false, message: 'Amount cannot have more than 2 decimal places.' });
      }
      entry.amount = roundCurrency(numericAmount);
    }
    if (paymentMode !== undefined) {
      if (!ALLOWED_MODES.includes(paymentMode)) {
        return res.status(400).json({ success: false, message: 'Invalid payment mode.' });
      }
      entry.paymentMode = paymentMode;
    }
    if (description !== undefined) {
      entry.description = String(description || '').trim().slice(0, 500);
    }
    if (referenceNumber !== undefined) {
      entry.referenceNumber = String(referenceNumber || '').trim().slice(0, 100);
    }
    if (entryDate !== undefined) {
      if (!entryDate || Number.isNaN(new Date(entryDate).getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid entry date.' });
      }
      entry.entryDate = new Date(entryDate);
    }

    await entry.save();
    await AuditLog.create({
      action: 'ACCOUNT_ENTRY_UPDATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'AccountEntry',
      targetId: entry._id.toString(),
      details: { entryCode: entry.entryCode, type: entry.type, amount: entry.amount }
    });

    res.status(200).json({ success: true, message: 'Account entry updated.', entry });
  } catch (error) {
    next(error);
  }
};

exports.deleteAccountEntry = async (req, res, next) => {
  try {
    const entry = await AccountEntry.findById(req.params.id);
    if (!entry) return res.status(404).json({ success: false, message: 'Entry not found.' });

    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId || entry.hospitalAdmin.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
      }
    }

    await entry.deleteOne();
    await AuditLog.create({
      action: 'ACCOUNT_ENTRY_DELETED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'AccountEntry',
      targetId: entry._id.toString(),
      details: { entryCode: entry.entryCode, category: entry.category, amount: entry.amount }
    });
    res.status(200).json({ success: true, message: 'Entry deleted.' });
  } catch (error) {
    next(error);
  }
};
