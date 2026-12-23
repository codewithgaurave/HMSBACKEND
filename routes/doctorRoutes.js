const express = require('express');
const router = express.Router();
const {
  getAllDoctors,
  getDoctorById,
  updateDoctorProfile,
  getDoctorAvailableSlots,
  getDoctorDashboard,
  getDoctorPatients,
  getDoctorPatientDetails,
  deleteDoctor
} = require('../controllers/doctorController');
const { protect, authorize, optionalProtect } = require('../middleware/authMiddleware');

// Specific doctor console routes (must be mounted before /:id)
router.get('/dashboard', protect, authorize('doctor', 'superadmin', 'admin'), getDoctorDashboard);
router.get('/patients', protect, authorize('doctor', 'superadmin', 'admin'), getDoctorPatients);
router.get('/patients/:patientId', protect, authorize('doctor', 'superadmin', 'admin'), getDoctorPatientDetails);

// Public / Protected: uses optionalProtect so logged-in Admin only gets their own doctors!
router.get('/', optionalProtect, getAllDoctors);
router.get('/:id', optionalProtect, getDoctorById);
router.get('/:id/available-slots', getDoctorAvailableSlots);

// Protected routes to update and delete doctor profile
router.put('/:id', protect, authorize('doctor', 'superadmin', 'admin'), updateDoctorProfile);
router.delete('/:id', protect, authorize('superadmin', 'admin'), deleteDoctor);

module.exports = router;
