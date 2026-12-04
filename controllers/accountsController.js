const AccountEntry = require('../models/AccountEntry');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);

exports.getAccountEntries = async (req, res, next) => {
  try {
    const { type, search } = req.query;
    const query = {};

    if (req.user.role === 'admin') {
      query.hospitalAdmin = req.user.id;
    }

    if (type && type !== 'All') query.type = type;
    if (search) {
      query.$or = [
        { entryCode: { $regex: search, $options: 'i' } },
        { category: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } }
      ];
    }

    const entries = await AccountEntry.find(query).sort({ entryDate: -1 });
    const totalIncome = entries.filter((e) => e.type === 'Income').reduce((s, e) => s + e.amount, 0);
    const totalExpense = entries.filter((e) => e.type === 'Expense').reduce((s, e) => s + e.amount, 0);

    res.status(200).json({
      success: true,
      count: entries.length,
      summary: { totalIncome, totalExpense, netBalance: totalIncome - totalExpense },
      entries
    });
  } catch (error) {
    next(error);
  }
};

exports.createAccountEntry = async (req, res, next) => {
  try {
    const { type, category, amount, paymentMode, description, entryDate } = req.body;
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
    if (!['Cash', 'Bank', 'UPI', 'Card'].includes(paymentMode || 'Cash')) {
      return res.status(400).json({ success: false, message: 'Invalid payment mode.' });
    }
    if (entryDate && Number.isNaN(new Date(entryDate).getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid entry date.' });
    }

    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }

    const entryCode = `ACC-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
    const roundedAmount = Math.round((numericAmount + Number.EPSILON) * 100) / 100;
    const entry = await AccountEntry.create({
      entryCode,
      type,
      category: category.trim(),
      amount: roundedAmount,
      paymentMode: paymentMode || 'Cash',
      description: typeof description === 'string' ? description.trim().slice(0, 500) : '',
      entryDate: entryDate || new Date(),
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    res.status(201).json({ success: true, message: 'Account entry recorded.', entry });
  } catch (error) {
    next(error);
  }
};

exports.deleteAccountEntry = async (req, res, next) => {
  try {
    const entry = await AccountEntry.findById(req.params.id);
    if (!entry) return res.status(404).json({ success: false, message: 'Entry not found.' });

    if (req.user.role === 'admin' && entry.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    await entry.deleteOne();
    res.status(200).json({ success: true, message: 'Entry deleted.' });
  } catch (error) {
    next(error);
  }
};
