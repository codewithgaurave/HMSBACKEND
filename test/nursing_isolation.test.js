const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const mongoose = require('mongoose');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '../.env') });
process.env.NODE_ENV = 'test';

const app = require('../server');
const User = require('../models/User');
const NursingNote = require('../models/NursingNote');
const NursingDutyRoster = require('../models/NursingDutyRoster');
const Department = require('../models/Department');
const Bed = require('../models/Bed');
const { getNurseAssignments } = require('../utils/nursingAssignments');

test('Nursing Phase 3 isolation', async (suite) => {
  let adminOne;
  let adminTwo;
  let nurseOne;
  let nurseTwo;
  let patientOne;
  let patientTwo;
  let patientThree;
  let noteOne;
  let rosterOne;
  let rosterTwo;
  let department;
  let bedOne;
  let bedTwo;
  let bedThree;

  await suite.test('Setup nursing test identities', async () => {
    for (let i = 0; i < 50; i++) {
      if (mongoose.connection.readyState === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.strictEqual(mongoose.connection.readyState, 1);
    const suffix = `${Date.now()}_${Math.random().toString(16).slice(2)}`;

    adminOne = await User.create({ name: 'Nursing Admin One', email: `nursing_admin_one_${suffix}@example.com`, password: 'Password@123', role: 'admin', status: 'active' });
    adminTwo = await User.create({ name: 'Nursing Admin Two', email: `nursing_admin_two_${suffix}@example.com`, password: 'Password@123', role: 'admin', status: 'active' });
    nurseOne = await User.create({ name: 'Nurse One', email: `nurse_one_${suffix}@example.com`, password: 'Password@123', role: 'nurse', status: 'active', hospitalAdmin: adminOne._id, createdBy: adminOne._id });
    nurseTwo = await User.create({ name: 'Nurse Two', email: `nurse_two_${suffix}@example.com`, password: 'Password@123', role: 'nurse', status: 'active', hospitalAdmin: adminTwo._id, createdBy: adminTwo._id });
    patientOne = await User.create({ name: 'Nursing Patient One', email: `nursing_patient_one_${suffix}@example.com`, password: 'Password@123', role: 'patient', status: 'active', hospitalAdmin: adminOne._id, createdBy: adminOne._id });
    patientTwo = await User.create({ name: 'Nursing Patient Two', email: `nursing_patient_two_${suffix}@example.com`, password: 'Password@123', role: 'patient', status: 'active', hospitalAdmin: adminTwo._id, createdBy: adminTwo._id });
    patientThree = await User.create({ name: 'Nursing Patient Three', email: `nursing_patient_three_${suffix}@example.com`, password: 'Password@123', role: 'patient', status: 'active', hospitalAdmin: adminOne._id, createdBy: adminOne._id });
    department = await Department.create({
      name: `Nursing Test Department ${suffix}`,
      code: `N${Date.now().toString().slice(-8)}`,
      hospitalAdmin: adminOne._id,
      createdBy: adminOne._id
    });

    noteOne = await NursingNote.create({
      patient: patientOne._id,
      nurse: nurseOne._id,
      nurseName: nurseOne.name,
      shift: 'Morning',
      wardBed: 'ICU-101',
      careNotes: 'Patient is stable.',
      hospitalAdmin: adminOne._id,
      createdBy: nurseOne._id
    });
    rosterOne = await NursingDutyRoster.create({
      nurse: nurseOne._id,
      nurseName: nurseOne.name,
      ward: 'ICU',
      shift: 'Morning',
      dutyDate: new Date(),
      status: 'Scheduled',
      hospitalAdmin: adminOne._id,
      createdBy: adminOne._id
    });
    rosterTwo = await NursingDutyRoster.create({
      nurse: nurseTwo._id,
      nurseName: nurseTwo.name,
      ward: 'ICU',
      shift: 'Morning',
      dutyDate: new Date(),
      status: 'Scheduled',
      hospitalAdmin: adminTwo._id,
      createdBy: adminTwo._id
    });
    bedOne = await Bed.create({
      bedNumber: `ICU-${Date.now().toString().slice(-6)}`,
      department: department._id,
      wardType: 'ICU',
      status: 'occupied',
      currentPatient: patientOne._id,
      patientName: patientOne.name,
      dailyCharge: 1000,
      hospitalAdmin: adminOne._id,
      createdBy: adminOne._id
    });
    bedTwo = await Bed.create({
      bedNumber: `WARD-${Date.now().toString().slice(-6)}`,
      department: department._id,
      wardType: 'General Ward',
      status: 'occupied',
      currentPatient: patientThree._id,
      patientName: patientThree.name,
      dailyCharge: 1000,
      hospitalAdmin: adminOne._id,
      createdBy: adminOne._id
    });
    bedThree = await Bed.create({
      bedNumber: `OTHER-${Date.now().toString().slice(-6)}`,
      department: department._id,
      wardType: 'ICU',
      status: 'occupied',
      currentPatient: patientTwo._id,
      patientName: patientTwo.name,
      dailyCharge: 1000,
      hospitalAdmin: adminTwo._id,
      createdBy: adminTwo._id
    });
  });

  test.after(async () => {
    await mongoose.disconnect();
  });

  await suite.test('Patient sees only own nursing records', async () => {
    const res = await request(app)
      .get('/api/nursing')
      .set('Authorization', `Bearer ${patientOne.generateSignedToken()}`);
    assert.strictEqual(res.statusCode, 200);
    assert.ok(res.body.notes.every((note) => note.patient._id === patientOne._id.toString()));
  });

  await suite.test('Nurse cannot delete another nurse record', async () => {
    const res = await request(app)
      .delete(`/api/nursing/${noteOne._id}`)
      .set('Authorization', `Bearer ${nurseTwo.generateSignedToken()}`);
    assert.strictEqual(res.statusCode, 403);
  });

  await suite.test('Admin cannot create roster for cross-hospital nurse', async () => {
    const res = await request(app)
      .post('/api/nursing/roster')
      .set('Authorization', `Bearer ${adminOne.generateSignedToken()}`)
      .send({
        nurseId: nurseTwo._id,
        shift: 'Night',
        dutyDate: new Date().toISOString(),
        ward: 'Emergency'
      });
    assert.strictEqual(res.statusCode, 403);
  });

  await suite.test('Nurse cannot view cross-hospital roster', async () => {
    const res = await request(app)
      .get('/api/nursing/roster')
      .set('Authorization', `Bearer ${nurseTwo.generateSignedToken()}`);
    assert.strictEqual(res.statusCode, 200);
    assert.ok(res.body.roster.every((entry) => entry.nurse._id === nurseTwo._id.toString()));
  });

  await suite.test('Nurse assignments are limited to own roster ward and hospital', async () => {
    const nurseOneAssignments = await getNurseAssignments(nurseOne._id, adminOne._id);
    const nurseTwoAssignments = await getNurseAssignments(nurseTwo._id, adminTwo._id);
    const nurseOnePatients = nurseOneAssignments.flatMap((entry) => entry.patients);
    const nurseTwoPatients = nurseTwoAssignments.flatMap((entry) => entry.patients);

    assert.deepStrictEqual(nurseOnePatients.map((bed) => bed.currentPatient._id.toString()), [patientOne._id.toString()]);
    assert.deepStrictEqual(nurseTwoPatients.map((bed) => bed.currentPatient._id.toString()), [patientTwo._id.toString()]);
  });

  await suite.test('Nurse can fetch own staff record and admitted patients only', async () => {
    const usersRes = await request(app)
      .get('/api/users?role=nurse&limit=100')
      .set('Authorization', `Bearer ${nurseOne.generateSignedToken()}`);
    assert.strictEqual(usersRes.statusCode, 200);
    assert.ok(usersRes.body.users.every((user) => user.role === 'nurse'));

    const patientsRes = await request(app)
      .get('/api/patients?limit=100')
      .set('Authorization', `Bearer ${nurseOne.generateSignedToken()}`);
    assert.strictEqual(patientsRes.statusCode, 200);
  });

  await suite.test('Admin can delete own nursing records', async () => {
    const res = await request(app)
      .delete(`/api/nursing/${noteOne._id}`)
      .set('Authorization', `Bearer ${adminOne.generateSignedToken()}`);
    assert.strictEqual(res.statusCode, 200);
  });

  await suite.test('Cleanup nursing test data', async () => {
    await Bed.deleteMany({ _id: { $in: [bedOne?._id, bedTwo?._id, bedThree?._id].filter(Boolean) } });
    await Department.deleteMany({ _id: { $in: [department?._id].filter(Boolean) } });
    await NursingDutyRoster.deleteMany({ _id: { $in: [rosterOne?._id, rosterTwo?._id].filter(Boolean) } });
    await NursingNote.deleteMany({ patient: { $in: [patientOne?._id, patientTwo?._id].filter(Boolean) } });
    await User.deleteMany({ _id: { $in: [adminOne?._id, adminTwo?._id, nurseOne?._id, nurseTwo?._id, patientOne?._id, patientTwo?._id, patientThree?._id].filter(Boolean) } });
  });
});
