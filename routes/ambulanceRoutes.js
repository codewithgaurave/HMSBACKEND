const express = require('express');
const router = express.Router();
const {
  getAmbulances,
  createAmbulance,
  updateAmbulance,
  updateDriverVehicleStatus,
  deleteAmbulance,
  getAmbulanceTrips,
  createAmbulanceTrip,
  updateAmbulanceTrip,
  deleteAmbulanceTrip
} = require('../controllers/ambulanceController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);

// Fleet vehicle management (SuperAdmin & Admin; drivers can view & update their own assigned vehicle status)
router.route('/vehicles')
  .get(authorize('superadmin', 'admin', 'driver'), getAmbulances)
  .post(authorize('superadmin', 'admin'), createAmbulance);

router.patch('/vehicles/:id/driver-status', authorize('driver'), updateDriverVehicleStatus);

router.route('/vehicles/:id')
  .put(authorize('superadmin', 'admin'), updateAmbulance)
  .patch(authorize('superadmin', 'admin'), updateAmbulance)
  .delete(authorize('superadmin', 'admin'), deleteAmbulance);

// Dispatch & trip logs
router.route('/').get(authorize('superadmin', 'admin', 'driver'), getAmbulanceTrips).post(authorize('superadmin', 'admin'), createAmbulanceTrip);
router.route('/:id').patch(authorize('superadmin', 'admin', 'driver'), updateAmbulanceTrip).delete(authorize('superadmin', 'admin'), deleteAmbulanceTrip);

module.exports = router;
