const express = require('express');
const router = express.Router();
const {
  getInvoices,
  getPatientCharges,
  createInvoice,
  updateInvoice,
  recordPayment,
  refundInvoice,
  deleteInvoice
} = require('../controllers/billingController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.get('/patient-charges/:patientId', authorize('superadmin', 'admin', 'staff'), getPatientCharges);
router.route('/').get(authorize('superadmin', 'admin', 'staff', 'patient'), getInvoices).post(authorize('admin', 'staff'), createInvoice);
router.route('/:id').patch(authorize('admin', 'staff'), updateInvoice).delete(authorize('admin'), deleteInvoice);
router.post('/:id/payment', authorize('admin', 'staff'), recordPayment);
router.post('/:id/refund', authorize('admin', 'staff'), refundInvoice);

module.exports = router;
