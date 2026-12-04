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
const HREmployee = require('../models/HREmployee');
const HRAttendance = require('../models/HRAttendance');
const HRLeave = require('../models/HRLeave');
const HRPayroll = require('../models/HRPayroll');

test('HR workflows enforce hospital tenant isolation', async (suite) => {
  let adminOne;
  let adminTwo;
  let employeeOne;
  let employeeTwo;
  let attendanceOne;
  let leaveOne;
  let payrollOne;

  await suite.test('Create isolated test admins and employees', async () => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (mongoose.connection.readyState === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.strictEqual(mongoose.connection.readyState, 1);
    const suffix = `${Date.now()}_${Math.random().toString(16).slice(2)}`;
    adminOne = await User.create({
      name: 'HR Admin One',
      email: `hr_admin_one_${suffix}@example.com`,
      password: 'Password@123',
      role: 'admin',
      status: 'active'
    });
    adminTwo = await User.create({
      name: 'HR Admin Two',
      email: `hr_admin_two_${suffix}@example.com`,
      password: 'Password@123',
      role: 'admin',
      status: 'active'
    });
    employeeOne = await HREmployee.create({
      empCode: `HR-${suffix}-1`,
      name: 'HR Employee One',
      designation: 'Nurse',
      salary: 50000,
      hospitalAdmin: adminOne._id,
      createdBy: adminOne._id
    });
    employeeTwo = await HREmployee.create({
      empCode: `HR-${suffix}-2`,
      name: 'HR Employee Two',
      designation: 'Technician',
      salary: 40000,
      hospitalAdmin: adminTwo._id,
      createdBy: adminTwo._id
    });
  });

  await suite.test('Employee directory is tenant-scoped', async () => {
    const res = await request(app)
      .get('/api/hr')
      .set('Authorization', `Bearer ${adminOne.generateSignedToken()}`);
    assert.strictEqual(res.statusCode, 200);
    assert.ok(res.body.employees.every((employee) => employee.hospitalAdmin === adminOne._id.toString()));
    assert.ok(!res.body.employees.some((employee) => employee._id === employeeTwo._id.toString()));
  });

  await suite.test('Cross-hospital attendance and leave cannot be created', async () => {
    const token = adminOne.generateSignedToken();
    const attendanceRes = await request(app)
      .post('/api/hr/attendance')
      .set('Authorization', `Bearer ${token}`)
      .send({ employeeId: employeeTwo._id, date: '2099-01-03', status: 'Present' });
    assert.strictEqual(attendanceRes.statusCode, 404);

    const leaveRes = await request(app)
      .post('/api/hr/leaves')
      .set('Authorization', `Bearer ${token}`)
      .send({
        employeeId: employeeTwo._id,
        leaveType: 'Casual',
        startDate: '2099-01-03',
        endDate: '2099-01-03',
        reason: 'Annual family event'
      });
    assert.strictEqual(leaveRes.statusCode, 404);
  });

  await suite.test('Attendance is recorded once per employee and date', async () => {
    const token = adminOne.generateSignedToken();
    const payload = {
      employeeId: employeeOne._id,
      date: '2099-01-03',
      status: 'Present',
      checkIn: '2099-01-03T09:00:00',
      checkOut: '2099-01-03T17:00:00',
      notes: 'Regular shift'
    };
    const first = await request(app).post('/api/hr/attendance').set('Authorization', `Bearer ${token}`).send(payload);
    const second = await request(app).post('/api/hr/attendance').set('Authorization', `Bearer ${token}`).send({ ...payload, status: 'Absent' });
    assert.strictEqual(first.statusCode, 200);
    assert.strictEqual(second.statusCode, 200);
    assert.strictEqual(second.body.attendance.status, 'Absent');
    attendanceOne = second.body.attendance;

    const list = await request(app)
      .get('/api/hr/attendance?date=2099-01-03')
      .set('Authorization', `Bearer ${token}`);
    assert.strictEqual(list.statusCode, 200);
    assert.strictEqual(list.body.count, 1);
    assert.strictEqual(list.body.attendance[0].employee.toString(), employeeOne._id.toString());
  });

  await suite.test('Leave approval has pending-only state transitions', async () => {
    const token = adminOne.generateSignedToken();
    const created = await request(app)
      .post('/api/hr/leaves')
      .set('Authorization', `Bearer ${token}`)
      .send({
        employeeId: employeeOne._id,
        leaveType: 'Sick',
        startDate: '2099-01-05',
        endDate: '2099-01-06',
        reason: 'Medical appointment'
      });
    assert.strictEqual(created.statusCode, 201);
    leaveOne = created.body.leave;

    const review = await request(app)
      .patch(`/api/hr/leaves/${leaveOne._id}/review`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'Approved' });
    assert.strictEqual(review.statusCode, 200);
    assert.strictEqual(review.body.leave.status, 'Approved');

    const repeatedReview = await request(app)
      .patch(`/api/hr/leaves/${leaveOne._id}/review`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'Rejected' });
    assert.strictEqual(repeatedReview.statusCode, 409);

    const foreignReview = await request(app)
      .patch(`/api/hr/leaves/${leaveOne._id}/review`)
      .set('Authorization', `Bearer ${adminTwo.generateSignedToken()}`)
      .send({ status: 'Approved' });
    assert.strictEqual(foreignReview.statusCode, 404);
  });

  await suite.test('Payroll generation is idempotent and pay records stay tenant-scoped', async () => {
    const token = adminOne.generateSignedToken();
    const first = await request(app)
      .post('/api/hr/payroll/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ month: '2099-01' });
    const repeated = await request(app)
      .post('/api/hr/payroll/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ month: '2099-01' });
    assert.strictEqual(first.statusCode, 201);
    assert.strictEqual(repeated.statusCode, 201);
    assert.strictEqual(first.body.count, repeated.body.count);
    payrollOne = first.body.payroll.find((record) => record.employee.toString() === employeeOne._id.toString());
    assert.ok(payrollOne);
    assert.strictEqual(payrollOne.netPay, 50000);

    const adjust = await request(app)
      .patch(`/api/hr/payroll/${payrollOne._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ action: 'adjust', bonus: 5000, deductions: 1000 });
    assert.strictEqual(adjust.statusCode, 200);
    assert.strictEqual(adjust.body.payroll.netPay, 54000);

    const excessiveDeduction = await request(app)
      .patch(`/api/hr/payroll/${payrollOne._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ action: 'adjust', bonus: 0, deductions: 60000 });
    assert.strictEqual(excessiveDeduction.statusCode, 400);

    const foreignRead = await request(app)
      .get('/api/hr/payroll?month=2099-01')
      .set('Authorization', `Bearer ${adminTwo.generateSignedToken()}`);
    assert.strictEqual(foreignRead.statusCode, 200);
    assert.ok(!foreignRead.body.payroll.some((record) => record._id === payrollOne._id.toString()));

    const paid = await request(app)
      .patch(`/api/hr/payroll/${payrollOne._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ action: 'pay' });
    assert.strictEqual(paid.statusCode, 200);
    assert.strictEqual(paid.body.payroll.status, 'Paid');

    const locked = await request(app)
      .patch(`/api/hr/payroll/${payrollOne._id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ action: 'adjust', bonus: 0, deductions: 0 });
    assert.strictEqual(locked.statusCode, 409);
  });

  await suite.test('Reject invalid dates and reversed leave periods', async () => {
    const token = adminOne.generateSignedToken();
    const badAttendance = await request(app)
      .post('/api/hr/attendance')
      .set('Authorization', `Bearer ${token}`)
      .send({ employeeId: employeeOne._id, date: '2099-02-30', status: 'Present' });
    assert.strictEqual(badAttendance.statusCode, 400);

    const reversedLeave = await request(app)
      .post('/api/hr/leaves')
      .set('Authorization', `Bearer ${token}`)
      .send({
        employeeId: employeeOne._id,
        leaveType: 'Annual',
        startDate: '2099-01-10',
        endDate: '2099-01-09',
        reason: 'Invalid date range'
      });
    assert.strictEqual(reversedLeave.statusCode, 400);

  });

  await suite.test('Cleanup HR test records', async () => {
    await Promise.all([
      HRAttendance.deleteMany({ _id: { $in: [attendanceOne?._id].filter(Boolean) } }),
      HRLeave.deleteMany({ _id: { $in: [leaveOne?._id].filter(Boolean) } }),
      HRPayroll.deleteMany({ _id: { $in: [payrollOne?._id].filter(Boolean) } }),
      HREmployee.deleteMany({ _id: { $in: [employeeOne?._id, employeeTwo?._id].filter(Boolean) } }),
      User.deleteMany({ _id: { $in: [adminOne?._id, adminTwo?._id].filter(Boolean) } })
    ]);
  });
});

test.after(async () => {
  await mongoose.disconnect();
});
