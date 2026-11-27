const readline = require('readline');
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '../.env') });

const User = require('../models/User');

const askQuestion = (query) => {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  return new Promise((resolve) => {
    rl.question(query, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
};

const createSuperAdminInteractive = async () => {
  console.log('\n==================================================');
  console.log('🏥 HOSPITAL MANAGEMENT SYSTEM - CREATE SUPER ADMIN');
  console.log('==================================================\n');

  try {
    const mongoUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/hospital_management_db';
    console.log('⏳ Connecting to Database...');
    await mongoose.connect(mongoUri);
    console.log('✅ Connected to MongoDB successfully.\n');

    // 1. Full Name
    let name = '';
    while (!name) {
      name = await askQuestion('👉 Enter Super Admin Full Name (e.g. Master Admin): ');
      if (!name) {
        console.log('❌ Name cannot be empty. Please enter a valid name.');
      }
    }

    // 2. Email Address
    let email = '';
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    while (!email) {
      const inputEmail = await askQuestion('👉 Enter Super Admin Email (e.g. superadmin@hospital.com): ');
      if (!emailRegex.test(inputEmail)) {
        console.log('❌ Please enter a valid email address.');
      } else {
        email = inputEmail.toLowerCase();
      }
    }

    // 3. Password
    let password = '';
    while (!password) {
      const inputPass = await askQuestion('👉 Enter Super Admin Password (min 6 characters): ');
      if (!inputPass || inputPass.length < 6) {
        console.log('❌ Password must be at least 6 characters long.');
      } else {
        password = inputPass;
      }
    }

    // 4. Phone Number (Optional)
    let phone = await askQuestion('👉 Enter Contact Phone (optional, 10 digits starting with 6-9, press Enter to skip): ');
    if (phone && !/^[6-9]\d{9}$/.test(phone)) {
      console.log('⚠️ Invalid phone format provided. Skipping phone number.');
      phone = '';
    }

    console.log('\n⏳ Processing Super Admin account...');

    let existingUser = await User.findOne({ email });

    if (existingUser) {
      console.log(`\n⚠️ An account with email "${email}" already exists with role: "${existingUser.role}".`);
      const overwrite = await askQuestion('👉 Do you want to update this existing user to Super Admin and set the new password? (y/n): ');
      
      if (overwrite.toLowerCase() !== 'y' && overwrite.toLowerCase() !== 'yes') {
        console.log('\n🚫 Operation cancelled by user. No changes were made.\n');
        process.exit(0);
      }

      existingUser.name = name;
      existingUser.password = password;
      existingUser.role = 'superadmin';
      existingUser.status = 'active';
      if (phone) existingUser.phone = phone;
      await existingUser.save();

      console.log('\n==================================================');
      console.log('🎉 Super Admin account UPDATED successfully!');
    } else {
      const newUser = await User.create({
        name,
        email,
        password,
        role: 'superadmin',
        phone: phone || '',
        status: 'active'
      });

      console.log('\n==================================================');
      console.log('🎉 Super Admin account CREATED successfully!');
    }

    console.log('==================================================');
    console.log(`👤 Name    : ${name}`);
    console.log(`📧 Email   : ${email}`);
    console.log(`🔑 Role    : superadmin`);
    console.log(`📱 Phone   : ${phone || 'Not provided'}`);
    console.log('==================================================');
    console.log('👉 You can now log in at: http://localhost:5173/login\n');

    process.exit(0);
  } catch (error) {
    console.error('\n❌ Error creating Super Admin:', error.message);
    process.exit(1);
  }
};

createSuperAdminInteractive();
