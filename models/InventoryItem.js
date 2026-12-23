const mongoose = require('mongoose');

const inventoryItemSchema = new mongoose.Schema(
  {
    itemCode: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    category: {
      type: String,
      enum: ['Equipment', 'Furniture', 'Consumables', 'Medicine', 'Surgical', 'Reagents'],
      default: 'Consumables'
    },
    unit: {
      type: String,
      enum: ['Pcs', 'Box', 'Strip', 'Vial', 'Bottle', 'Pack', 'Set', 'Kit', 'Litre', 'Kg'],
      default: 'Pcs'
    },
    quantity: { type: Number, required: true, min: 0 },
    reorderLevel: { type: Number, default: 10, min: 0 },
    unitPrice: { type: Number, default: 0, min: 0 },
    batchNumber: { type: String, trim: true, default: '' },
    expiryDate: { type: Date, default: null },
    supplierName: { type: String, trim: true, default: '' },
    supplierPhone: { type: String, trim: true, default: '' },
    storageLocation: { type: String, trim: true, default: 'Central Store' },
    manufacturer: { type: String, trim: true, default: '' },
    status: {
      type: String,
      enum: ['In Stock', 'Low Stock', 'Out of Stock', 'Expired'],
      default: 'In Stock'
    },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

inventoryItemSchema.index({ hospitalAdmin: 1, category: 1, status: 1 });
inventoryItemSchema.index({ hospitalAdmin: 1, itemCode: 1 }, { unique: true });
module.exports = mongoose.model('InventoryItem', inventoryItemSchema);
