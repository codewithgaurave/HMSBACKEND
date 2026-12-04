const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '../.env') });

const User = require('../models/User');
const DoctorProfile = require('../models/DoctorProfile');
const PatientProfile = require('../models/PatientProfile');

const upsertUser = async ({ name, email, password, role, phone, hospitalAdmin = null, createdBy = null }) => {
  const normalizedEmail = email.toLowerCase();
  let user = await User.findOne({ email: normalizedEmail }).select('+password');

  if (!user) {
    user = new User({
      name,
      email: normalizedEmail,
      password,
      role,
      phone,
      status: 'active',
      hospitalAdmin,
      createdBy
    });
    await user.save();
    console.log(`[Created] ${role}: ${name} (${normalizedEmail})`);
  } else {
    user.name = name;
    user.password = password;
    user.role = role;
    user.phone = phone || user.phone;
    user.status = 'active';
    user.hospitalAdmin = hospitalAdmin;
    if (createdBy) user.createdBy = createdBy;
    await user.save();
    console.log(`[Updated] ${role}: ${name} (${normalizedEmail})`);
  }

  return user;
};

const run = async () => {
  try {
    const mongoUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/hospital_management_db';
    await mongoose.connect(mongoUri);
    console.log('[SeedDemoRoles] Connected to MongoDB...');

    const superAdmin = await User.findOne({ role: 'superadmin' });

    // 1. Admin
    const admin = await upsertUser({
      name: 'Dr. Arthur Mitchell',
      email: 'admin@hospital.com',
      password: 'Admin@123',
      role: 'admin',
      phone: '9876543210',
      hospitalAdmin: null,
      createdBy: superAdmin ? superAdmin._id : null
    });

    // 2. Doctor
    const doctor = await upsertUser({
      name: 'Dr. Sarah Jenkins',
      email: 'doctor@hospital.com',
      password: 'Doctor@123',
      role: 'doctor',
      phone: '9876543211',
      hospitalAdmin: admin._id,
      createdBy: admin._id
    });

    await DoctorProfile.findOneAndUpdate(
      { user: doctor._id },
      {
        user: doctor._id,
        specialization: 'Cardiology',
        qualifications: 'MD, FACC',
        experienceYears: 14,
        consultationFee: 900,
        department: 'Cardiology & Vascular Care',
        roomNumber: 'Cardio Suite 302',
        availableDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
        workingHours: { start: '09:00', end: '17:00' },
        maxAppointmentsPerDay: 20,
        isAvailable: true
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    console.log('[Profile] DoctorProfile verified for Dr. Sarah Jenkins');

    // 3. Patient
    const patient = await upsertUser({
      name: 'John Doe',
      email: 'patient@hospital.com',
      password: 'Patient@123',
      role: 'patient',
      phone: '9876543212',
      hospitalAdmin: admin._id,
      createdBy: admin._id
    });

    await PatientProfile.findOneAndUpdate(
      { user: patient._id },
      {
        user: patient._id,
        gender: 'Male',
        bloodGroup: 'O+',
        dateOfBirth: new Date('1989-04-12'),
        address: '742 Evergreen Terrace',
        emergencyContact: {
          name: 'Jane Doe',
          relationship: 'Spouse',
          phone: '9876543214'
        }
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    console.log('[Profile] PatientProfile verified for John Doe');

    // 4. Lab Staff
    await upsertUser({
      name: 'Marcus Bell',
      email: 'lab@hospital.com',
      password: 'Lab@123',
      role: 'lab',
      phone: '9876543213',
      hospitalAdmin: admin._id,
      createdBy: admin._id
    });

    // Verify password checks
    const checks = [
      { email: 'admin@hospital.com', pass: 'Admin@123' },
      { email: 'doctor@hospital.com', pass: 'Doctor@123' },
      { email: 'patient@hospital.com', pass: 'Patient@123' },
      { email: 'lab@hospital.com', pass: 'Lab@123' }
    ];

    for (const item of checks) {
      const u = await User.findOne({ email: item.email }).select('+password');
      const ok = u ? await u.matchPassword(item.pass) : false;
      console.log(`[Verify] ${item.email} | role=${u?.role} | status=${u?.status} | passwordMatch=${ok}`);
    }

    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error('[SeedDemoRoles] Error:', err);
    process.exit(1);
  }
};

run();
