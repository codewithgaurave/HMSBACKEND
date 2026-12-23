const jwt = require('jsonwebtoken');
const User = require('../models/User');

// Protect routes - JWT verification & user state
const protect = async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Access denied. No authentication token provided.'
    });
  }

  try {
    const decoded = jwt.verify(
      token,
      process.env.JWT_SECRET || 'hospital_management_jwt_secret'
    );

    const user = await User.findById(decoded.id).select('-password');

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'The user belonging to this token no longer exists.'
      });
    }

    if (user.status === 'blocked') {
      return res.status(403).json({
        success: false,
        message: user.blockReason
          ? `Your account has been blocked by Super Administrator: ${user.blockReason}`
          : 'Your account has been blocked by Super Administrator. Please contact management.'
      });
    }

    if (user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Account is deactivated. Please contact administrator.'
      });
    }

    if (user.hospitalAdmin && !['superadmin', 'admin'].includes(user.role)) {
      const parentAdmin = await User.findById(user.hospitalAdmin).select('status blockReason').lean();
      if (parentAdmin && parentAdmin.status === 'blocked') {
        return res.status(403).json({
          success: false,
          message: parentAdmin.blockReason
            ? `Your hospital account has been suspended by Super Administrator: ${parentAdmin.blockReason}`
            : 'Your hospital account has been suspended by Super Administrator.'
        });
      }
      if (parentAdmin && parentAdmin.status !== 'active') {
        return res.status(403).json({
          success: false,
          message: 'Your hospital account is currently deactivated.'
        });
      }
    }

    req.user = user;
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired authentication token.'
    });
  }
};

// Grant access to specific roles
const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Forbidden: User role '${req.user ? req.user.role : 'unauthenticated'}' is not authorized to access this route.`
      });
    }
    next();
  };
};

// Optional protect middleware: Attaches req.user if token is present, but doesn't block if absent
const optionalProtect = async (req, res, next) => {
  let token;
  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(
      token,
      process.env.JWT_SECRET || 'hospital_management_jwt_secret'
    );
    const user = await User.findById(decoded.id).select('-password');
    if (user && user.status === 'active') {
      req.user = user;
    }
  } catch (err) {
    // Ignore invalid token on public routes
  }
  next();
};

module.exports = { protect, authorize, optionalProtect };
