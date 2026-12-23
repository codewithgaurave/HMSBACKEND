const InventoryItem = require('../models/InventoryItem');
const InventoryTransaction = require('../models/InventoryTransaction');
const AccountEntry = require('../models/AccountEntry');
const AuditLog = require('../models/AuditLog');
const User = require('../models/User');
const { notifySafe } = require('../utils/pushNotification');

const CATEGORIES = ['Equipment', 'Furniture', 'Consumables', 'Medicine', 'Surgical', 'Reagents'];
const UNITS = ['Pcs', 'Box', 'Strip', 'Vial', 'Bottle', 'Pack', 'Set', 'Kit', 'Litre', 'Kg'];
const TRANSACTION_TYPES = ['Stock In', 'Stock Out', 'Adjustment', 'Write-Off'];
const ALLOWED_PAYMENT_MODES = ['Cash', 'Bank', 'Bank Transfer', 'UPI', 'Card'];
const DAY_MS = 24 * 60 * 60 * 1000;

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);
const escapeRegex = (value = '') => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const roundCurrency = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const createInventoryExpenseEntry = async ({
  tenantId,
  userId,
  actorName,
  item,
  qtyAdded,
  unitPrice,
  paymentMode,
  referenceNumber,
  notePrefix
}) => {
  const totalCost = roundCurrency(Number(qtyAdded || 0) * Number(unitPrice || 0));
  if (totalCost <= 0) return null;

  const resolvedMode = ALLOWED_PAYMENT_MODES.includes(paymentMode) ? paymentMode : 'Cash';
  const entryCode = `ACC-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;

  return AccountEntry.create({
    entryCode,
    type: 'Expense',
    category: `Inventory Purchase - ${item.category}`,
    amount: totalCost,
    paymentMode: resolvedMode,
    referenceNumber: String(referenceNumber || item.itemCode || '').trim().slice(0, 100),
    description: `${notePrefix}: ${item.name} (${qtyAdded} ${item.unit || 'Pcs'} × ₹${Number(unitPrice).toLocaleString('en-IN')})${item.supplierName ? ` • Vendor: ${item.supplierName}` : ''}`,
    entryDate: new Date(),
    hospitalAdmin: tenantId,
    createdBy: userId,
    createdByName: actorName || 'Admin'
  });
};

const computeItemStatus = (qty, reorderLevel, expiryDate) => {
  if (qty === 0) return 'Out of Stock';
  if (expiryDate && new Date(expiryDate) <= new Date()) return 'Expired';
  if (qty <= reorderLevel) return 'Low Stock';
  return 'In Stock';
};

const syncInventoryLifecycle = async (tenantFilter = {}) => {
  const now = new Date();
  await InventoryItem.updateMany(
    {
      ...tenantFilter,
      quantity: { $gt: 0 },
      expiryDate: { $ne: null, $lte: now },
      status: { $ne: 'Expired' }
    },
    { $set: { status: 'Expired' } }
  );
};

exports.getInventoryItems = async (req, res, next) => {
  try {
    const { category, status, search } = req.query;
    const baseQuery = {};
    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
      }
      baseQuery.hospitalAdmin = tenantId;
    }

    await syncInventoryLifecycle(baseQuery);

    const query = { ...baseQuery };
    if (category && category !== 'All') query.category = category;
    if (status && status !== 'All') query.status = status;
    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      query.$or = [
        { name: rx },
        { itemCode: rx },
        { batchNumber: rx },
        { supplierName: rx },
        { storageLocation: rx },
        { manufacturer: rx }
      ];
    }

    const [items, allTenantItems] = await Promise.all([
      InventoryItem.find(query).sort({ createdAt: -1 }),
      InventoryItem.find(baseQuery).select('quantity reorderLevel unitPrice expiryDate status').lean()
    ]);

    const now = new Date();
    const soonThreshold = new Date(now.getTime() + 30 * DAY_MS);

    let totalStockValue = 0;
    let totalUnits = 0;
    let inStockCount = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let expiredCount = 0;
    let expiringSoonCount = 0;

    allTenantItems.forEach((it) => {
      const qty = Number(it.quantity || 0);
      const val = qty * Number(it.unitPrice || 0);
      totalUnits += qty;
      totalStockValue += val;

      if (it.status === 'Expired') expiredCount += 1;
      else if (it.status === 'Out of Stock' || qty === 0) outOfStockCount += 1;
      else if (it.status === 'Low Stock') lowStockCount += 1;
      else inStockCount += 1;

      if (it.expiryDate && qty > 0) {
        const exp = new Date(it.expiryDate);
        if (exp > now && exp <= soonThreshold) {
          expiringSoonCount += 1;
        }
      }
    });

    res.status(200).json({
      success: true,
      count: items.length,
      items,
      summary: {
        totalItems: allTenantItems.length,
        totalUnits,
        totalStockValue: Math.round(totalStockValue),
        inStockCount,
        lowStockCount,
        outOfStockCount,
        expiringSoonCount,
        expiredCount
      }
    });
  } catch (error) {
    next(error);
  }
};

exports.getInventoryTransactions = async (req, res, next) => {
  try {
    const { type, itemId, search, limit = 100 } = req.query;
    const query = {};
    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
      }
      query.hospitalAdmin = tenantId;
    }
    if (type && type !== 'All') query.type = type;
    if (itemId) query.item = itemId;
    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      query.$or = [
        { itemName: rx },
        { itemCode: rx },
        { department: rx },
        { recipientName: rx },
        { referenceNumber: rx }
      ];
    }

    const cap = Math.min(250, Math.max(1, Number(limit) || 100));
    const transactions = await InventoryTransaction.find(query)
      .sort({ createdAt: -1 })
      .limit(cap);

    res.status(200).json({
      success: true,
      count: transactions.length,
      transactions
    });
  } catch (error) {
    next(error);
  }
};

exports.createInventoryItem = async (req, res, next) => {
  try {
    const {
      name,
      category,
      unit,
      quantity,
      reorderLevel,
      unitPrice,
      batchNumber,
      expiryDate,
      supplierName,
      supplierPhone,
      storageLocation,
      manufacturer,
      referenceNumber,
      paymentMode
    } = req.body;

    if (!name || quantity === undefined) {
      return res.status(400).json({ success: false, message: 'Item name and quantity are required.' });
    }
    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 150) {
      return res.status(400).json({ success: false, message: 'Item name must be between 2 and 150 characters.' });
    }
    const chosenCategory = category || 'Consumables';
    if (!CATEGORIES.includes(chosenCategory)) {
      return res.status(400).json({ success: false, message: 'Invalid inventory category.' });
    }
    const chosenUnit = unit || 'Pcs';
    if (!UNITS.includes(chosenUnit)) {
      return res.status(400).json({ success: false, message: 'Invalid measurement unit.' });
    }
    if (supplierPhone && !/^[6-9]\d{9}$/.test(String(supplierPhone).trim())) {
      return res.status(400).json({ success: false, message: 'Supplier phone must be a 10-digit Indian mobile number.' });
    }

    const qty = Number(quantity);
    const reorder = Number(reorderLevel ?? 10);
    const price = Number(unitPrice || 0);
    if (!Number.isInteger(qty) || qty < 0 || qty > 1000000) {
      return res.status(400).json({ success: false, message: 'Quantity must be a whole number from 0 to 1,000,000.' });
    }
    if (!Number.isInteger(reorder) || reorder < 0 || reorder > 1000000) {
      return res.status(400).json({ success: false, message: 'Reorder level must be a whole number from 0 to 1,000,000.' });
    }
    if (!Number.isFinite(price) || price < 0 || price > 10000000) {
      return res.status(400).json({ success: false, message: 'Unit price must be from 0 to 1 crore.' });
    }

    let parsedExpiry = null;
    if (expiryDate) {
      parsedExpiry = new Date(expiryDate);
      if (Number.isNaN(parsedExpiry.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid expiry date format.' });
      }
    }

    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });

    const status = computeItemStatus(qty, reorder, parsedExpiry);
    const itemCode = `INV-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;

    const item = await InventoryItem.create({
      itemCode,
      name: name.trim(),
      category: chosenCategory,
      unit: chosenUnit,
      quantity: qty,
      reorderLevel: reorder,
      unitPrice: price,
      batchNumber: String(batchNumber || '').trim(),
      expiryDate: parsedExpiry,
      supplierName: String(supplierName || '').trim(),
      supplierPhone: String(supplierPhone || '').trim(),
      storageLocation: String(storageLocation || '').trim() || 'Central Store',
      manufacturer: String(manufacturer || '').trim(),
      status,
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    const actor = await User.findById(req.user.id).select('name');
    let expenseEntry = null;
    if (qty > 0) {
      await InventoryTransaction.create({
        item: item._id,
        itemCode: item.itemCode,
        itemName: item.name,
        category: item.category,
        unit: item.unit,
        type: 'Stock In',
        quantityChanged: qty,
        previousQuantity: 0,
        newQuantity: qty,
        department: item.storageLocation,
        recipientName: item.supplierName || 'Opening Stock',
        referenceNumber: String(referenceNumber || '').trim(),
        notes: item.batchNumber ? `Initial intake (Batch: ${item.batchNumber})` : 'Initial stock intake',
        performedBy: req.user.id,
        performedByName: actor?.name || 'Admin',
        hospitalAdmin: tenantId
      });

      expenseEntry = await createInventoryExpenseEntry({
        tenantId,
        userId: req.user.id,
        actorName: actor?.name || 'Admin',
        item,
        qtyAdded: qty,
        unitPrice: price,
        paymentMode,
        referenceNumber,
        notePrefix: 'Store Stock Purchase'
      });
    }

    await AuditLog.create({
      action: 'INVENTORY_ITEM_CREATED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'InventoryItem',
      targetId: item._id.toString(),
      details: {
        itemCode: item.itemCode,
        name: item.name,
        category: item.category,
        quantity: qty,
        unit: chosenUnit,
        expenseRecorded: expenseEntry ? expenseEntry.amount : 0
      }
    });

    res.status(201).json({
      success: true,
      message: expenseEntry
        ? `Inventory item added & ₹${expenseEntry.amount.toLocaleString('en-IN')} Expense recorded in Accounts.`
        : 'Inventory item added.',
      item,
      expenseSynced: Boolean(expenseEntry)
    });
  } catch (error) {
    next(error);
  }
};

exports.recordStockTransaction = async (req, res, next) => {
  try {
    const item = await InventoryItem.findById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: 'Inventory item not found.' });
    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId || item.hospitalAdmin.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
      }
    }

    const {
      type,
      quantity,
      department,
      recipientName,
      referenceNumber,
      notes,
      batchNumber,
      expiryDate,
      unitPrice,
      supplierName,
      paymentMode
    } = req.body;

    if (!['Stock In', 'Stock Out', 'Write-Off'].includes(type)) {
      return res.status(400).json({ success: false, message: 'Transaction type must be Stock In, Stock Out, or Write-Off.' });
    }

    const qtyDelta = Number(quantity);
    if (!Number.isInteger(qtyDelta) || qtyDelta < 1 || qtyDelta > 1000000) {
      return res.status(400).json({ success: false, message: 'Quantity must be a positive whole number.' });
    }

    if (type === 'Stock Out') {
      if (item.expiryDate && new Date(item.expiryDate) <= new Date()) {
        return res.status(400).json({
          success: false,
          message: 'Cannot issue an expired item to a department. Use Write-Off to dispose of expired stock.'
        });
      }
      if (!department || !String(department).trim()) {
        return res.status(400).json({ success: false, message: 'Please specify the receiving department or ward.' });
      }
      if (qtyDelta > item.quantity) {
        return res.status(400).json({
          success: false,
          message: `Insufficient stock. Only ${item.quantity} ${item.unit || 'Pcs'} available.`
        });
      }
    }

    if (type === 'Write-Off' && qtyDelta > item.quantity) {
      return res.status(400).json({
        success: false,
        message: `Cannot write off more than available stock (${item.quantity} ${item.unit || 'Pcs'}).`
      });
    }

    const previousQuantity = item.quantity;
    const signedChange = type === 'Stock In' ? qtyDelta : -qtyDelta;
    const newQuantity = previousQuantity + signedChange;
    item.quantity = newQuantity;

    if (type === 'Stock In') {
      if (batchNumber !== undefined && String(batchNumber).trim()) {
        item.batchNumber = String(batchNumber).trim();
      }
      if (expiryDate) {
        const parsedExp = new Date(expiryDate);
        if (Number.isNaN(parsedExp.getTime())) {
          return res.status(400).json({ success: false, message: 'Invalid expiry date format.' });
        }
        item.expiryDate = parsedExp;
      }
      if (unitPrice !== undefined && unitPrice !== '') {
        const numPrice = Number(unitPrice);
        if (!Number.isFinite(numPrice) || numPrice < 0) {
          return res.status(400).json({ success: false, message: 'Unit price cannot be negative.' });
        }
        item.unitPrice = numPrice;
      }
      if (supplierName !== undefined && String(supplierName).trim()) {
        item.supplierName = String(supplierName).trim();
      }
    }

    item.status = computeItemStatus(item.quantity, item.reorderLevel, item.expiryDate);
    await item.save();

    const actor = await User.findById(req.user.id).select('name');
    const transaction = await InventoryTransaction.create({
      item: item._id,
      itemCode: item.itemCode,
      itemName: item.name,
      category: item.category,
      unit: item.unit || 'Pcs',
      type,
      quantityChanged: signedChange,
      previousQuantity,
      newQuantity,
      department: String(department || '').trim() || (type === 'Stock In' ? item.storageLocation : 'Store Write-Off'),
      recipientName: String(recipientName || '').trim() || (type === 'Stock In' ? item.supplierName : ''),
      referenceNumber: String(referenceNumber || '').trim(),
      notes: String(notes || '').trim().slice(0, 500),
      performedBy: req.user.id,
      performedByName: actor?.name || 'Admin',
      hospitalAdmin: item.hospitalAdmin
    });

    let expenseEntry = null;
    if (type === 'Stock In') {
      expenseEntry = await createInventoryExpenseEntry({
        tenantId: item.hospitalAdmin,
        userId: req.user.id,
        actorName: actor?.name || 'Admin',
        item,
        qtyAdded: qtyDelta,
        unitPrice: item.unitPrice,
        paymentMode,
        referenceNumber,
        notePrefix: 'Store Restock Purchase'
      });
    }

    await AuditLog.create({
      action: `INVENTORY_${type.toUpperCase().replace(/[^A-Z]/g, '_')}`,
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'InventoryItem',
      targetId: item._id.toString(),
      details: {
        itemCode: item.itemCode,
        type,
        quantityChanged: signedChange,
        previousQuantity,
        newQuantity,
        department: transaction.department,
        expenseRecorded: expenseEntry ? expenseEntry.amount : 0
      }
    });

    if (item.hospitalAdmin && ['Low Stock', 'Out of Stock', 'Expired'].includes(item.status)) {
      notifySafe({
        hospitalAdminId: item.hospitalAdmin,
        senderId: req.user.id,
        senderName: actor?.name || 'Store System',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [item.hospitalAdmin],
        title: `Inventory Alert: ${item.status} — ${item.name}`,
        message: `${item.name} (${item.itemCode}) is now "${item.status}" with ${item.quantity} ${item.unit || 'Pcs'} remaining (Reorder level: ${item.reorderLevel}).`,
        priority: item.status === 'Out of Stock' ? 'Urgent' : 'Important',
        actionUrl: '/admin/inventory'
      });
    }

    res.status(200).json({
      success: true,
      message:
        type === 'Stock In'
          ? `Restocked +${qtyDelta} ${item.unit || 'Pcs'} (New balance: ${newQuantity})${expenseEntry ? ` & ₹${expenseEntry.amount.toLocaleString('en-IN')} Expense recorded in Accounts.` : '.'}`
          : type === 'Stock Out'
            ? `Issued ${qtyDelta} ${item.unit || 'Pcs'} to ${transaction.department} (Remaining: ${newQuantity}).`
            : `Wrote off ${qtyDelta} ${item.unit || 'Pcs'} (Remaining: ${newQuantity}).`,
      item,
      transaction,
      expenseSynced: Boolean(expenseEntry)
    });
  } catch (error) {
    next(error);
  }
};

exports.updateInventoryItem = async (req, res, next) => {
  try {
    const item = await InventoryItem.findById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: 'Item not found.' });
    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId || item.hospitalAdmin.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
      }
    }

    const {
      name,
      category,
      unit,
      quantity,
      reorderLevel,
      unitPrice,
      batchNumber,
      expiryDate,
      supplierName,
      supplierPhone,
      storageLocation,
      manufacturer
    } = req.body;

    if (name !== undefined) {
      if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 150) {
        return res.status(400).json({ success: false, message: 'Item name must be between 2 and 150 characters.' });
      }
      item.name = name.trim();
    }
    if (category !== undefined) {
      if (!CATEGORIES.includes(category)) {
        return res.status(400).json({ success: false, message: 'Invalid inventory category.' });
      }
      item.category = category;
    }
    if (unit !== undefined) {
      if (!UNITS.includes(unit)) {
        return res.status(400).json({ success: false, message: 'Invalid measurement unit.' });
      }
      item.unit = unit;
    }
    if (reorderLevel !== undefined) {
      const reorder = Number(reorderLevel);
      if (!Number.isInteger(reorder) || reorder < 0 || reorder > 1000000) {
        return res.status(400).json({ success: false, message: 'Reorder level must be a valid whole number.' });
      }
      item.reorderLevel = reorder;
    }
    if (unitPrice !== undefined) {
      const price = Number(unitPrice);
      if (!Number.isFinite(price) || price < 0 || price > 10000000) {
        return res.status(400).json({ success: false, message: 'Unit price must be valid.' });
      }
      item.unitPrice = price;
    }
    if (batchNumber !== undefined) item.batchNumber = String(batchNumber).trim();
    if (supplierName !== undefined) item.supplierName = String(supplierName).trim();
    if (supplierPhone !== undefined) {
      if (supplierPhone && !/^[6-9]\d{9}$/.test(String(supplierPhone).trim())) {
        return res.status(400).json({ success: false, message: 'Supplier phone must be a 10-digit Indian mobile number.' });
      }
      item.supplierPhone = String(supplierPhone).trim();
    }
    if (storageLocation !== undefined) item.storageLocation = String(storageLocation).trim() || 'Central Store';
    if (manufacturer !== undefined) item.manufacturer = String(manufacturer).trim();

    if (expiryDate !== undefined) {
      if (!expiryDate) {
        item.expiryDate = null;
      } else {
        const parsedExp = new Date(expiryDate);
        if (Number.isNaN(parsedExp.getTime())) {
          return res.status(400).json({ success: false, message: 'Invalid expiry date format.' });
        }
        item.expiryDate = parsedExp;
      }
    }

    let qtyDiff = 0;
    const prevQty = item.quantity;
    if (quantity !== undefined) {
      const newQty = Number(quantity);
      if (!Number.isInteger(newQty) || newQty < 0 || newQty > 1000000) {
        return res.status(400).json({ success: false, message: 'Quantity must be a whole number from 0 to 1,000,000.' });
      }
      qtyDiff = newQty - prevQty;
      item.quantity = newQty;
    }

    item.status = computeItemStatus(item.quantity, item.reorderLevel, item.expiryDate);
    await item.save();

    if (qtyDiff !== 0) {
      const actor = await User.findById(req.user.id).select('name');
      await InventoryTransaction.create({
        item: item._id,
        itemCode: item.itemCode,
        itemName: item.name,
        category: item.category,
        unit: item.unit || 'Pcs',
        type: 'Adjustment',
        quantityChanged: qtyDiff,
        previousQuantity: prevQty,
        newQuantity: item.quantity,
        department: item.storageLocation || 'Central Store',
        notes: 'Manual quantity adjustment via Edit Item',
        performedBy: req.user.id,
        performedByName: actor?.name || 'Admin',
        hospitalAdmin: item.hospitalAdmin
      });
    }

    res.status(200).json({ success: true, message: 'Inventory item updated.', item });
  } catch (error) {
    next(error);
  }
};

exports.deleteInventoryItem = async (req, res, next) => {
  try {
    const item = await InventoryItem.findById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: 'Item not found.' });
    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId || item.hospitalAdmin.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
      }
    }
    await item.deleteOne();
    await AuditLog.create({
      action: 'INVENTORY_ITEM_DELETED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'InventoryItem',
      targetId: item._id.toString(),
      details: { itemCode: item.itemCode, name: item.name }
    });
    res.status(200).json({ success: true, message: 'Inventory item deleted.' });
  } catch (error) {
    next(error);
  }
};
