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
const Invoice = require('../models/Invoice');

test('Billing Phase 2 isolation and concurrency', async (suite) => {
  let adminOne;
  let adminTwo;
  let patientOne;
  let patientTwo;
  let invoiceOne;
  let invoiceTwo;
  let invoiceConcurrent;

  await suite.test('Setup billing test users and invoices', async () => {
    for (let i = 0; i < 50; i++) {
      if (mongoose.connection.readyState === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.strictEqual(mongoose.connection.readyState, 1);

    const suffix = `${Date.now()}_${Math.random().toString(16).slice(2)}`;
    adminOne = await User.create({
      name: 'Billing Admin One',
      email: `billing_admin_one_${suffix}@example.com`,
      password: 'Password@123',
      role: 'admin',
      status: 'active'
    });
    adminTwo = await User.create({
      name: 'Billing Admin Two',
      email: `billing_admin_two_${suffix}@example.com`,
      password: 'Password@123',
      role: 'admin',
      status: 'active'
    });
    patientOne = await User.create({
      name: 'Billing Patient One',
      email: `billing_patient_one_${suffix}@example.com`,
      password: 'Password@123',
      role: 'patient',
      status: 'active',
      hospitalAdmin: adminOne._id,
      createdBy: adminOne._id
    });
    patientTwo = await User.create({
      name: 'Billing Patient Two',
      email: `billing_patient_two_${suffix}@example.com`,
      password: 'Password@123',
      role: 'patient',
      status: 'active',
      hospitalAdmin: adminTwo._id,
      createdBy: adminTwo._id
    });
    invoiceOne = await Invoice.create({
      invoiceNumber: `INV-TEST-${suffix}-1`,
      patient: patientOne._id,
      category: 'OPD',
      description: 'Isolation test invoice one',
      amount: 100,
      paidAmount: 0,
      paymentMethod: 'Cash',
      status: 'Pending',
      hospitalAdmin: adminOne._id,
      createdBy: adminOne._id
    });
    invoiceTwo = await Invoice.create({
      invoiceNumber: `INV-TEST-${suffix}-2`,
      patient: patientTwo._id,
      category: 'IPD',
      description: 'Isolation test invoice two',
      amount: 200,
      paidAmount: 0,
      paymentMethod: 'Cash',
      status: 'Pending',
      hospitalAdmin: adminTwo._id,
      createdBy: adminTwo._id
    });
  });

  await suite.test('Patient sees only own invoices', async () => {
    const res = await request(app)
      .get('/api/billing')
      .set('Authorization', `Bearer ${patientOne.generateSignedToken()}`);

    assert.strictEqual(res.statusCode, 200);
    assert.ok(res.body.invoices.every((invoice) => invoice.patient._id === patientOne._id.toString()));
    assert.ok(!res.body.invoices.some((invoice) => invoice._id === invoiceTwo._id.toString()));
  });

  await suite.test('Admin cannot create invoice for another hospital patient', async () => {
    const res = await request(app)
      .post('/api/billing')
      .set('Authorization', `Bearer ${adminOne.generateSignedToken()}`)
      .send({
        patientId: patientTwo._id,
        category: 'OPD',
        description: 'Cross tenant invoice attempt',
        amount: 50,
        paidAmount: 0,
        paymentMethod: 'Cash'
      });

    assert.strictEqual(res.statusCode, 403);
  });

  await suite.test('Admin cannot pay another hospital invoice', async () => {
    const res = await request(app)
      .post(`/api/billing/${invoiceTwo._id}/payment`)
      .set('Authorization', `Bearer ${adminOne.generateSignedToken()}`)
      .send({ amount: 50, paymentMethod: 'Cash', reference: 'CROSS-TENANT', note: 'Invalid' });

    assert.strictEqual(res.statusCode, 403);
  });

  await suite.test('Currency precision is rejected', async () => {
    const res = await request(app)
      .post(`/api/billing/${invoiceOne._id}/payment`)
      .set('Authorization', `Bearer ${adminOne.generateSignedToken()}`)
      .send({ amount: 10.001, paymentMethod: 'Cash', reference: 'PRECISION', note: 'Invalid precision' });

    assert.strictEqual(res.statusCode, 400);
  });

  await suite.test('Concurrent full payments cannot overpay', async () => {
    invoiceConcurrent = await Invoice.create({
      invoiceNumber: `INV-CONCURRENT-${Date.now()}`,
      patient: patientOne._id,
      category: 'OPD',
      description: 'Concurrent payment test',
      amount: 100,
      paidAmount: 0,
      paymentMethod: 'Cash',
      status: 'Pending',
      hospitalAdmin: adminOne._id,
      createdBy: adminOne._id
    });

    const token = adminOne.generateSignedToken();
    const responses = await Promise.all([
      request(app).post(`/api/billing/${invoiceConcurrent._id}/payment`).set('Authorization', `Bearer ${token}`).send({ amount: 100, paymentMethod: 'Cash' }),
      request(app).post(`/api/billing/${invoiceConcurrent._id}/payment`).set('Authorization', `Bearer ${token}`).send({ amount: 100, paymentMethod: 'Cash' })
    ]);

    const successCount = responses.filter((res) => res.statusCode === 200).length;
    const rejectionCount = responses.filter((res) => res.statusCode === 400).length;
    assert.strictEqual(successCount, 1);
    assert.strictEqual(rejectionCount, 1);

    const saved = await Invoice.findById(invoiceConcurrent._id);
    assert.strictEqual(saved.paidAmount, 100);
    assert.strictEqual(saved.status, 'Paid');
  });

  await suite.test('Cleanup billing test data', async () => {
    await Invoice.deleteMany({
      $or: [
        { _id: invoiceOne?._id },
        { _id: invoiceTwo?._id },
        { _id: invoiceConcurrent?._id }
      ]
    });
    await User.deleteMany({
      _id: { $in: [adminOne?._id, adminTwo?._id, patientOne?._id, patientTwo?._id].filter(Boolean) }
    });
  });
});
