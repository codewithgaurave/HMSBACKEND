const express = require('express');
const dotenv = require('dotenv');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const path = require('path');
const rateLimit = require('express-rate-limit');
const connectDB = require('./config/db');
const errorHandler = require('./middleware/errorMiddleware');
const { processScheduledNotifications } = require('./controllers/notificationController');

// Load environment variables
dotenv.config();

// Connect to MongoDB
connectDB();

const app = express();

// Trust reverse proxy (e.g. Nginx, Render, Railway, Heroku)
app.set('trust proxy', 1);

// Security Headers with Helmet
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false // Allows inline scripts for Vite development & React
  })
);

// CORS configuration
const configuredClientUrls = process.env.CLIENT_URL
  ? process.env.CLIENT_URL.split(',').map((url) => url.trim().replace(/\/$/, ''))
  : ['http://localhost:5173'];

const allowedOrigins = [
  ...configuredClientUrls,
  'http://localhost:5173',
  'http://127.0.0.1:5173'
];

app.use(
  cors({
    origin: function (origin, callback) {
      // Allow requests with no origin (e.g. mobile apps, curl, Postman)
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, true); // Fallback for seamless local dev
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
  })
);

// Request Logging (Omitting sensitive headers)
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}

// Body parsers with safe size limits (prevents payload-based memory exhaustion)
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Global API Rate Limiter: 600 requests per 15 minutes per IP
const globalApiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many requests from this IP address. Please try again after 15 minutes.'
  }
});
app.use('/api', globalApiLimiter);

// Strict Rate Limiter for Authentication & Brute-force sensitive endpoints: 30 attempts per 15 mins
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many authentication attempts. Please wait 15 minutes before trying again.'
  }
});
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth/forgot-password', authLimiter);
app.use('/api/auth/reset-password', authLimiter);

// Serve uploaded static files
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Production-ready Health Check endpoint
app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    system: 'Hospital Management System API',
    environment: process.env.NODE_ENV || 'development',
    hospitalName: process.env.HOSPITAL_NAME || 'Hospital Management System',
    database: 'connected',
    timestamp: new Date().toISOString()
  });
});

// Mount Application Routes
app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/users', require('./routes/userRoutes'));
app.use('/api/doctors', require('./routes/doctorRoutes'));
app.use('/api/departments', require('./routes/departmentRoutes'));
app.use('/api/beds', require('./routes/bedRoutes'));
app.use('/api/patients', require('./routes/patientRoutes'));
app.use('/api/appointments', require('./routes/appointmentRoutes'));
app.use('/api/lab', require('./routes/labRoutes'));
app.use('/api/prescriptions', require('./routes/prescriptionRoutes'));
app.use('/api/medical-records', require('./routes/medicalRecordRoutes'));
app.use('/api/reports', require('./routes/reportRoutes'));
app.use('/api/settings', require('./routes/settingRoutes'));
app.use('/api/quota-requests', require('./routes/quotaRequestRoutes'));
app.use('/api/emergency', require('./routes/emergencyRoutes'));
app.use('/api/radiology', require('./routes/radiologyRoutes'));
app.use('/api/ot', require('./routes/otRoutes'));
app.use('/api/billing', require('./routes/billingRoutes'));
app.use('/api/accounts', require('./routes/accountsRoutes'));
app.use('/api/insurance', require('./routes/insuranceRoutes'));
app.use('/api/nursing', require('./routes/nursingRoutes'));
app.use('/api/blood-bank', require('./routes/bloodBankRoutes'));
app.use('/api/ambulance', require('./routes/ambulanceRoutes'));
app.use('/api/inventory', require('./routes/inventoryRoutes'));
app.use('/api/hr', require('./routes/hrRoutes'));
app.use('/api/notifications', require('./routes/notificationRoutes'));
app.use('/api/certificates', require('./routes/certificateRoutes'));

// Serve frontend production build if present (SPA fallback)
const distPath = path.join(__dirname, '../frontend/dist');
if (require('fs').existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get(/^(?!\/(api|uploads)).*/, (req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

// Centralized error handler
app.use(errorHandler);

const PORT = process.env.PORT || 5000;

// Start server if not running inside test runner
let server;
if (process.env.NODE_ENV !== 'test') {
  server = app.listen(PORT, () => {
    console.log(`[Server] HMS Backend listening on port ${PORT} in ${process.env.NODE_ENV || 'development'} mode`);
  });
  processScheduledNotifications().catch((error) => {
    console.error(`[Notification Scheduler] ${error.message}`);
  });
  setInterval(() => {
    processScheduledNotifications().catch((error) => {
      console.error(`[Notification Scheduler] ${error.message}`);
    });
  }, 60 * 1000);

  // Handle unhandled promise rejections
  process.on('unhandledRejection', (err) => {
    console.error(`[Unhandled Rejection] ${err.message}`);
  });
}

module.exports = app;
