const express = require('express');
const router = express.Router();
const { getAmbulanceTrips, createAmbulanceTrip, updateAmbulanceTrip, deleteAmbulanceTrip } = require('../controllers/ambulanceController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.route('/').get(authorize('superadmin', 'admin', 'driver'), getAmbulanceTrips).post(authorize('superadmin', 'admin'), createAmbulanceTrip);
router.route('/:id').patch(authorize('superadmin', 'admin', 'driver'), updateAmbulanceTrip).delete(authorize('superadmin', 'admin'), deleteAmbulanceTrip);

module.exports = router;
