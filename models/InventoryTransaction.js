const mongoose = require('mongoose');

const inventoryTransactionSchema = new mongoose.Schema(
  {
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryItem', required: true },
    itemCode: { type: String, required: true, trim: true },
    itemName: { type: String, required: true, trim: true },
    category: { type: String, trim: true, default: 'Consumables' },
    unit: { type: String, trim: true, default: 'Pcs' },
    type: {
      type: String,
      enum: ['Stock In', 'Stock Out', 'Adjustment', 'Write-Off'],
      required: true
    },
    quantityChanged: { type: Number, required: true },
    previousQuantity: { type: Number, required: true, min: 0 },
    newQuantity: { type: Number, required: true, min: 0 },
    department: { type: String, trim: true, default: '' },
    recipientName: { type: String, trim: true, default: '' },
    referenceNumber: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '', maxlength: 500 },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    performedByName: { type: String, trim: true, default: '' },
    hospitalAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

inventoryTransactionSchema.index({ hospitalAdmin: 1, createdAt: -1 });
inventoryTransactionSchema.index({ hospitalAdmin: 1, item: 1, createdAt: -1 });

module.exports = mongoose.model('InventoryTransaction', inventoryTransactionSchema);
