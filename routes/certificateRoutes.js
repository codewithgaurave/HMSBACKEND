const express = require('express');
const router = express.Router();
const {
  getCertificates,
  getCertificateById,
  createCertificate,
  updateCertificate,
  deleteCertificate,
  getPatientDocuments,
  uploadPatientDocument,
  downloadPatientDocument,
  deletePatientDocument
} = require('../controllers/certificateController');
const { protect, authorize } = require('../middleware/authMiddleware');
const { uploadPatientDoc } = require('../middleware/uploadMiddleware');

router.use(protect);

// ==================== PATIENT DOCUMENTS VAULT ==================== //
// Placed before /:id routes so '/documents' is never matched as an :id parameter
router
  .route('/documents')
  .get(authorize('superadmin', 'admin', 'doctor', 'nurse', 'lab', 'staff', 'patient'), getPatientDocuments)
  .post(
    authorize('superadmin', 'admin', 'doctor', 'nurse', 'lab', 'staff'),
    uploadPatientDoc.single('documentFile'),
    uploadPatientDocument
  );

router.get(
  '/documents/:id/download',
  authorize('superadmin', 'admin', 'doctor', 'nurse', 'lab', 'staff', 'patient'),
  downloadPatientDocument
);
router.delete('/documents/:id', authorize('superadmin', 'admin'), deletePatientDocument);

// ==================== CERTIFICATES & LETTERS ==================== //
router
  .route('/')
  .get(authorize('superadmin', 'admin', 'doctor', 'nurse', 'lab', 'staff', 'patient'), getCertificates)
  .post(authorize('superadmin', 'admin', 'doctor', 'nurse', 'lab', 'staff'), createCertificate);

router
  .route('/:id')
  .get(authorize('superadmin', 'admin', 'doctor', 'nurse', 'lab', 'staff', 'patient'), getCertificateById)
  .put(authorize('superadmin', 'admin', 'doctor', 'nurse', 'staff'), updateCertificate)
  .delete(authorize('superadmin', 'admin'), deleteCertificate);

module.exports = router;
