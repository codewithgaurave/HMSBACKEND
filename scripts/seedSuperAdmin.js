const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '../.env') });

const User = require('../models/User');

const seedSuperAdmin = async () => {
  try {
    const mongoUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/hospital_management_db';
    await mongoose.connect(mongoUri);
    console.log('[Seed] Connected to MongoDB...');

    const superAdminEmail = 'superadmin@hospital.com';
    let superAdmin = await User.findOne({ email: superAdminEmail });

    if (!superAdmin) {
      superAdmin = await User.create({
        name: 'Executive Super Administrator',
        email: superAdminEmail,
        password: 'SuperAdmin@123',
        role: 'superadmin',
        phone: '9876543210',
        status: 'active'
      });
      console.log('✅ Super Admin account created successfully:');
    } else {
      superAdmin.role = 'superadmin';
      superAdmin.password = 'SuperAdmin@123';
      superAdmin.status = 'active';
      await superAdmin.save();
      console.log('✅ Super Admin account updated successfully:');
    }

    console.log(`Email: ${superAdmin.email}`);
    console.log(`Password: SuperAdmin@123`);
    console.log(`Role: ${superAdmin.role}`);

    process.exit(0);
  } catch (error) {
    console.error('❌ Failed to seed Super Admin:', error);
    process.exit(1);
  }
};

seedSuperAdmin();
