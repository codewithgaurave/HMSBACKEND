const express = require('express');
const router = express.Router();
const {
  getNursingNotes,
  createNursingNote,
  updateNursingNote,
  deleteNursingNote,
  getMyAssignments,
  getDutyRoster,
  createDutyRoster,
  updateDutyRoster,
  deleteDutyRoster
} = require('../controllers/nursingController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.route('/').get(authorize('admin', 'doctor', 'nurse', 'patient'), getNursingNotes).post(authorize('admin', 'doctor', 'nurse'), createNursingNote);
router.route('/:id').patch(authorize('admin', 'doctor', 'nurse'), updateNursingNote).delete(authorize('admin', 'nurse'), deleteNursingNote);
router.get('/assignments', authorize('nurse'), getMyAssignments);
router.route('/roster').get(authorize('admin', 'nurse'), getDutyRoster).post(authorize('admin'), createDutyRoster);
router.route('/roster/:id').patch(authorize('admin', 'nurse'), updateDutyRoster).delete(authorize('admin'), deleteDutyRoster);

module.exports = router;
