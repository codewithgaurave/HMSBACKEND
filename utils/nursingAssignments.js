const NursingDutyRoster = require('../models/NursingDutyRoster');
const Bed = require('../models/Bed');

const normalizeWard = (value) => String(value || '').trim().toLocaleLowerCase();

exports.getNurseAssignments = async (nurseId, tenantId, dutyDate) => {
  if (!tenantId) return [];

  const start = dutyDate ? new Date(`${String(dutyDate).slice(0, 10)}T00:00:00`) : new Date();
  if (Number.isNaN(start.getTime())) {
    const error = new Error('Invalid duty date.');
    error.statusCode = 400;
    throw error;
  }
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);

  const roster = await NursingDutyRoster.find({
    nurse: nurseId,
    hospitalAdmin: tenantId,
    dutyDate: { $gte: start, $lt: end },
    status: { $in: ['Scheduled', 'Present'] }
  })
    .populate('department', 'name code')
    .sort({ shift: 1 });
  if (!roster.length) return [];

  const beds = await Bed.find({
    status: 'occupied',
    $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
  })
    .populate('department', 'name code')
    .populate('currentPatient', 'name email phone status hospitalAdmin createdBy')
    .populate('attendingDoctor', 'name')
    .sort({ wardType: 1, roomNumber: 1, bedNumber: 1 });

  return roster.map((entry) => {
    const assignedWard = normalizeWard(entry.ward);
    const assignedDepartmentId = entry.department?._id?.toString() || entry.department?.toString() || null;
    const patients = assignedWard
      ? beds.filter((bed) => {
          const patient = bed.currentPatient;
          if (!patient || patient.status !== 'active') return false;
          const patientTenant = patient.hospitalAdmin || patient.createdBy;
          if (patientTenant && patientTenant.toString() !== tenantId.toString()) return false;
          if (assignedDepartmentId && bed.department?._id && bed.department._id.toString() !== assignedDepartmentId) {
            return false;
          }

          return [
            bed.wardType,
            bed.department?.name,
            bed.department?.code,
            bed.roomNumber
          ].some((value) => normalizeWard(value) === assignedWard);
        })
      : [];

    return { ...entry.toObject(), patients };
  });
};
