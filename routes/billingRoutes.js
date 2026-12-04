const express = require('express');
const router = express.Router();
const {
  getInvoices,
  createInvoice,
  updateInvoice,
  recordPayment,
  refundInvoice,
  deleteInvoice
} = require('../controllers/billingController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.route('/').get(authorize('superadmin', 'admin', 'patient'), getInvoices).post(authorize('admin'), createInvoice);
router.route('/:id').patch(authorize('admin'), updateInvoice).delete(authorize('admin'), deleteInvoice);
router.post('/:id/payment', authorize('admin'), recordPayment);
router.post('/:id/refund', authorize('admin'), refundInvoice);

module.exports = router;
