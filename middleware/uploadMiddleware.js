const multer = require('multer');
const path = require('path');
const fs = require('fs');

// Ensure destination directory exists
const uploadDir = path.join(__dirname, '../uploads/lab-reports');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Storage engine configuration
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, `report-${uniqueSuffix}${ext}`);
  }
});

// File filter (PDF, PNG, JPG, JPEG)
const fileFilter = (req, file, cb) => {
  const allowedTypes = /jpeg|jpg|png|pdf/;
  const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
  const mimetype = allowedTypes.test(file.mimetype);

  if (extname && mimetype) {
    return cb(null, true);
  } else {
    cb(new Error('Only .png, .jpg, .jpeg, and .pdf documents are allowed.'));
  }
};

const upload = multer({
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max
  fileFilter: fileFilter
});

// User Avatar Storage
const avatarUploadDir = path.join(__dirname, '../uploads/avatars');
if (!fs.existsSync(avatarUploadDir)) {
  fs.mkdirSync(avatarUploadDir, { recursive: true });
}

const avatarStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, avatarUploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, `avatar-${uniqueSuffix}${ext}`);
  }
});

const avatarFileFilter = (req, file, cb) => {
  const allowedTypes = /jpeg|jpg|png|webp/;
  const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
  const mimetype = allowedTypes.test(file.mimetype);

  if (extname && mimetype) {
    return cb(null, true);
  } else {
    cb(new Error('Only image files (.png, .jpg, .jpeg, .webp) are allowed.'));
  }
};

const uploadAvatar = multer({
  storage: avatarStorage,
  limits: { fileSize: 3 * 1024 * 1024 }, // 3 MB max
  fileFilter: avatarFileFilter
});

// Patient Document Storage (external reports, referral letters, consent forms, etc.)
const patientDocUploadDir = path.join(__dirname, '../uploads/patient-documents');
if (!fs.existsSync(patientDocUploadDir)) {
  fs.mkdirSync(patientDocUploadDir, { recursive: true });
}

const patientDocStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, patientDocUploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, `patient-doc-${uniqueSuffix}${ext}`);
  }
});

const patientDocFileFilter = (req, file, cb) => {
  const allowedTypes = /jpeg|jpg|png|webp|pdf/;
  const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
  const mimetype = allowedTypes.test(file.mimetype);

  if (extname && mimetype) {
    return cb(null, true);
  } else {
    cb(new Error('Only .png, .jpg, .jpeg, .webp, and .pdf documents are allowed.'));
  }
};

const uploadPatientDoc = multer({
  storage: patientDocStorage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB max
  fileFilter: patientDocFileFilter
});

// Radiology Scan / Report Upload Storage (X-Ray / MRI / CT / Ultrasound images & PDFs)
const radiologyUploadDir = path.join(__dirname, '../uploads/radiology-reports');
if (!fs.existsSync(radiologyUploadDir)) {
  fs.mkdirSync(radiologyUploadDir, { recursive: true });
}

const radiologyStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, radiologyUploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, `radiology-report-${uniqueSuffix}${ext}`);
  }
});

const uploadRadiologyReport = multer({
  storage: radiologyStorage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB max
  fileFilter: patientDocFileFilter
});

module.exports = upload;
module.exports.uploadAvatar = uploadAvatar;
module.exports.uploadPatientDoc = uploadPatientDoc;
module.exports.uploadRadiologyReport = uploadRadiologyReport;

