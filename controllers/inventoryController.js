const InventoryItem = require('../models/InventoryItem');

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);

exports.getInventoryItems = async (req, res, next) => {
  try {
    const { category, status } = req.query;
    const query = {};
    if (req.user.role === 'admin') query.hospitalAdmin = req.user.id;
    if (category && category !== 'All') query.category = category;
    if (status && status !== 'All') query.status = status;

    const items = await InventoryItem.find(query).sort({ createdAt: -1 });
    res.status(200).json({ success: true, count: items.length, items });
  } catch (error) {
    next(error);
  }
};

exports.createInventoryItem = async (req, res, next) => {
  try {
    const { name, category, quantity, reorderLevel, unitPrice } = req.body;
    if (!name || quantity === undefined) {
      return res.status(400).json({ success: false, message: 'Item name and quantity are required.' });
    }
    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 150) {
      return res.status(400).json({ success: false, message: 'Item name must be between 2 and 150 characters.' });
    }
    if (!['Equipment', 'Furniture', 'Consumables', 'Medicine'].includes(category || 'Consumables')) {
      return res.status(400).json({ success: false, message: 'Invalid inventory category.' });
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
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    const status = qty === 0 ? 'Out of Stock' : qty <= reorder ? 'Low Stock' : 'In Stock';
    const itemCode = `INV-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;

    const item = await InventoryItem.create({
      itemCode,
      name: name.trim(),
      category: category || 'Consumables',
      quantity: qty,
      reorderLevel: reorder,
      unitPrice: price,
      status,
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });

    res.status(201).json({ success: true, message: 'Inventory item added.', item });
  } catch (error) {
    next(error);
  }
};

exports.updateInventoryItem = async (req, res, next) => {
  try {
    const item = await InventoryItem.findById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: 'Item not found.' });
    if (req.user.role === 'admin' && item.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    if (req.body.quantity !== undefined) {
      const quantity = Number(req.body.quantity);
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > 1000000) {
        return res.status(400).json({ success: false, message: 'Quantity must be a whole number from 0 to 1,000,000.' });
      }
      item.quantity = quantity;
      item.status = item.quantity === 0 ? 'Out of Stock' : item.quantity <= item.reorderLevel ? 'Low Stock' : 'In Stock';
    }

    await item.save();
    res.status(200).json({ success: true, message: 'Inventory updated.', item });
  } catch (error) {
    next(error);
  }
};

exports.deleteInventoryItem = async (req, res, next) => {
  try {
    const item = await InventoryItem.findById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: 'Item not found.' });
    if (req.user.role === 'admin' && item.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    await item.deleteOne();
    res.status(200).json({ success: true, message: 'Inventory item deleted.' });
  } catch (error) {
    next(error);
  }
};
