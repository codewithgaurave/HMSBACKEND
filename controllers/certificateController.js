const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const HospitalCertificate = require('../models/HospitalCertificate');
const PatientDocument = require('../models/PatientDocument');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { notifySafe } = require('../utils/pushNotification');

const TYPE_PREFIXES = {
  'Refer Letter': 'REF',
  'Birth Certificate': 'BIR',
  'Death Certificate': 'DTH',
  'Discharge Letter': 'DSC'
};

const VALID_CERTIFICATE_TYPES = Object.keys(TYPE_PREFIXES);

const VALID_DOC_TYPES = [
  'Lab Report',
  'Radiology / Scan',
  'Prescription',
  'Refer Letter',
  'Consent Form',
  'ID Proof',
  'Discharge Summary',
  'Other'
];

const getTenantAdminId = (user) => {
  if (!user) return null;
  if (user.role === 'admin') return user.id;
  return user.hospitalAdmin || user.createdBy || null;
};

const generateCertificateNumber = (certificateType) => {
  const prefix = TYPE_PREFIXES[certificateType] || 'CERT';
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = Math.floor(1000 + Math.random() * 9000);
  return `CERT-${prefix}-${datePart}-${randPart}`;
};

const cleanupUploadedFile = (file) => {
  if (file && file.path && fs.existsSync(file.path)) {
    fs.unlink(file.path, () => {});
  }
};

const verifyHospitalUser = async (userId, role, tenantId, label) => {
  if (!mongoose.isValidObjectId(userId)) {
    return { error: `Invalid ${label} ID.` };
  }
  const found = await User.findOne({
    _id: userId,
    role,
    $or: [{ hospitalAdmin: tenantId }, { createdBy: tenantId }]
  }).select('name email phone');
  if (!found) {
    return { error: `${label} does not belong to this hospital.` };
  }
  return { user: found };
};

const validateTypePayload = (certificateType, body) => {
  if (certificateType === 'Refer Letter') {
    const details = body.referDetails || {};
    if (!details.referredToHospital?.trim() || !details.reasonForReferral?.trim()) {
      return 'Referred hospital name and reason for referral are required for a Refer Letter.';
    }
  } else if (certificateType === 'Birth Certificate') {
    const details = body.birthDetails || {};
    if (!details.dateOfBirth || !details.motherName?.trim()) {
      return 'Date of birth and mother name are required for a Birth Certificate.';
    }
  } else if (certificateType === 'Death Certificate') {
    const details = body.deathDetails || {};
    if (!details.dateOfDeath || !details.causeOfDeath?.trim()) {
      return 'Date of death and cause of death are required for a Death Certificate.';
    }
  } else if (certificateType === 'Discharge Letter') {
    const details = body.dischargeDetails || {};
    if (!details.finalDiagnosis?.trim()) {
      return 'Final diagnosis is required for a Discharge Letter.';
    }
  }
  return null;
};

// @desc    Get hospital certificates (Refer, Birth, Death, Discharge)
// @route   GET /api/certificates
// @access  Private
exports.getCertificates = async (req, res, next) => {
  try {
    const { certificateType, status, patientId, search, page = 1, limit = 50 } = req.query;
    const query = {};

    if (req.user.role === 'patient') {
      query.patient = req.user.id;
    } else if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
      }
      query.hospitalAdmin = tenantId;
    }

    if (certificateType && certificateType !== 'All') {
      query.certificateType = certificateType;
    }
    if (status && status !== 'All') {
      query.status = status;
    }
    if (patientId && mongoose.isValidObjectId(patientId)) {
      query.patient = patientId;
    }
    if (search && search.trim()) {
      const s = search.trim();
      query.$or = [
        { certificateNumber: { $regex: s, $options: 'i' } },
        { patientName: { $regex: s, $options: 'i' } },
        { doctorName: { $regex: s, $options: 'i' } },
        { patientPhone: { $regex: s, $options: 'i' } }
      ];
    }

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.max(1, Number(limit) || 50);
    const skip = (pageNum - 1) * limitNum;

    const [total, certificates] = await Promise.all([
      HospitalCertificate.countDocuments(query),
      HospitalCertificate.find(query)
        .populate('patient', 'name email phone')
        .populate('doctor', 'name email')
        .populate('issuedBy', 'name role')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
    ]);

    res.status(200).json({
      success: true,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      certificates
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get single certificate by ID
// @route   GET /api/certificates/:id
// @access  Private
exports.getCertificateById = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid certificate ID.' });
    }

    const certificate = await HospitalCertificate.findById(req.params.id)
      .populate('patient', 'name email phone')
      .populate('doctor', 'name email')
      .populate('issuedBy', 'name role');

    if (!certificate) {
      return res.status(404).json({ success: false, message: 'Certificate not found.' });
    }

    if (req.user.role === 'patient') {
      if (!certificate.patient || certificate.patient._id.toString() !== req.user.id.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied.' });
      }
    } else if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId || certificate.hospitalAdmin.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied: Certificate belongs to another hospital.' });
      }
    }

    res.status(200).json({ success: true, certificate });
  } catch (error) {
    next(error);
  }
};

// @desc    Create / issue a hospital certificate or letter
// @route   POST /api/certificates
// @access  Private (admin, doctor, nurse, lab)
exports.createCertificate = async (req, res, next) => {
  try {
    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }

    const {
      certificateType,
      patientId,
      patientName,
      patientAge,
      patientGender,
      patientPhone,
      patientAddress,
      doctorId,
      doctorName,
      issuedDate,
      status,
      remarks,
      referDetails,
      birthDetails,
      deathDetails,
      dischargeDetails
    } = req.body;

    if (!certificateType || !VALID_CERTIFICATE_TYPES.includes(certificateType)) {
      return res.status(400).json({
        success: false,
        message: `Certificate type must be one of: ${VALID_CERTIFICATE_TYPES.join(', ')}`
      });
    }

    const typeError = validateTypePayload(certificateType, req.body);
    if (typeError) {
      return res.status(400).json({ success: false, message: typeError });
    }

    let resolvedPatient = null;
    if (patientId) {
      const check = await verifyHospitalUser(patientId, 'patient', tenantId, 'Patient');
      if (check.error) return res.status(403).json({ success: false, message: check.error });
      resolvedPatient = check.user;
    }

    let resolvedDoctor = null;
    if (doctorId) {
      const check = await verifyHospitalUser(doctorId, 'doctor', tenantId, 'Doctor');
      if (check.error) return res.status(403).json({ success: false, message: check.error });
      resolvedDoctor = check.user;
    } else if (req.user.role === 'doctor') {
      resolvedDoctor = { _id: req.user.id, name: req.user.name };
    }

    const finalPatientName = (patientName || resolvedPatient?.name || birthDetails?.childName || '').trim();
    if (!finalPatientName) {
      return res.status(400).json({ success: false, message: 'Patient or person name is required.' });
    }

    const certificate = await HospitalCertificate.create({
      certificateNumber: generateCertificateNumber(certificateType),
      certificateType,
      hospitalAdmin: tenantId,
      patient: resolvedPatient ? resolvedPatient._id : null,
      patientName: finalPatientName,
      patientAge: patientAge || '',
      patientGender: patientGender || '',
      patientPhone: patientPhone || resolvedPatient?.phone || '',
      patientAddress: patientAddress || '',
      doctor: resolvedDoctor ? resolvedDoctor._id : null,
      doctorName: (doctorName || resolvedDoctor?.name || '').trim(),
      issuedBy: req.user.id,
      issuedDate: issuedDate ? new Date(issuedDate) : new Date(),
      status: ['Issued', 'Draft', 'Cancelled'].includes(status) ? status : 'Issued',
      remarks: remarks || '',
      referDetails: referDetails || {},
      birthDetails: birthDetails || {},
      deathDetails: deathDetails || {},
      dischargeDetails: dischargeDetails || {}
    });

    await AuditLog.create({
      action: 'CERTIFICATE_ISSUED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'HospitalCertificate',
      targetId: certificate._id.toString(),
      details: {
        certificateNumber: certificate.certificateNumber,
        certificateType: certificate.certificateType,
        patientName: certificate.patientName
      }
    });

    const populated = await HospitalCertificate.findById(certificate._id)
      .populate('patient', 'name email phone')
      .populate('doctor', 'name email')
      .populate('issuedBy', 'name role');

    if (resolvedPatient && certificate.status === 'Issued') {
      notifySafe({
        hospitalAdminId: tenantId,
        senderId: req.user.id,
        senderName: req.user.name || 'Hospital Desk',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [resolvedPatient._id],
        title: `${certificate.certificateType} Issued`,
        message: `Your ${certificate.certificateType} (${certificate.certificateNumber}) has been generated.`,
        priority: 'Normal',
        actionUrl: '/patient/medical-records'
      });
    }

    res.status(201).json({
      success: true,
      message: `${certificateType} generated successfully.`,
      certificate: populated
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update hospital certificate
// @route   PUT /api/certificates/:id
// @access  Private (admin, doctor, nurse)
exports.updateCertificate = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid certificate ID.' });
    }

    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }

    const certificate = await HospitalCertificate.findById(req.params.id);
    if (!certificate) {
      return res.status(404).json({ success: false, message: 'Certificate not found.' });
    }
    if (certificate.hospitalAdmin.toString() !== tenantId.toString()) {
      return res.status(403).json({ success: false, message: 'Access denied: Certificate belongs to another hospital.' });
    }

    const updatableFields = [
      'patientName',
      'patientAge',
      'patientGender',
      'patientPhone',
      'patientAddress',
      'doctorName',
      'issuedDate',
      'status',
      'remarks',
      'referDetails',
      'birthDetails',
      'deathDetails',
      'dischargeDetails'
    ];

    updatableFields.forEach((field) => {
      if (req.body[field] !== undefined) {
        certificate[field] = req.body[field];
      }
    });

    await certificate.save();

    const populated = await HospitalCertificate.findById(certificate._id)
      .populate('patient', 'name email phone')
      .populate('doctor', 'name email')
      .populate('issuedBy', 'name role');

    res.status(200).json({
      success: true,
      message: 'Certificate updated successfully.',
      certificate: populated
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete hospital certificate
// @route   DELETE /api/certificates/:id
// @access  Private (admin)
exports.deleteCertificate = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid certificate ID.' });
    }

    const tenantId = getTenantAdminId(req.user);
    const certificate = await HospitalCertificate.findById(req.params.id);
    if (!certificate) {
      return res.status(404).json({ success: false, message: 'Certificate not found.' });
    }
    if (req.user.role !== 'superadmin' && certificate.hospitalAdmin.toString() !== String(tenantId)) {
      return res.status(403).json({ success: false, message: 'Access denied: Certificate belongs to another hospital.' });
    }

    await certificate.deleteOne();

    await AuditLog.create({
      action: 'CERTIFICATE_DELETED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'HospitalCertificate',
      targetId: req.params.id,
      details: {
        certificateNumber: certificate.certificateNumber,
        certificateType: certificate.certificateType
      }
    });

    res.status(200).json({ success: true, message: 'Certificate deleted permanently.' });
  } catch (error) {
    next(error);
  }
};

// @desc    Get uploaded patient documents
// @route   GET /api/certificates/documents
// @access  Private
exports.getPatientDocuments = async (req, res, next) => {
  try {
    const { patientId, documentType, search, page = 1, limit = 50 } = req.query;
    const query = {};

    if (req.user.role === 'patient') {
      query.patient = req.user.id;
    } else if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
      }
      query.hospitalAdmin = tenantId;
    }

    if (patientId && mongoose.isValidObjectId(patientId)) {
      query.patient = patientId;
    }
    if (documentType && documentType !== 'All') {
      query.documentType = documentType;
    }
    if (search && search.trim()) {
      const s = search.trim();
      const matchedPatients = await User.find({
        role: 'patient',
        $or: [
          { name: { $regex: s, $options: 'i' } },
          { phone: { $regex: s, $options: 'i' } }
        ]
      }).select('_id');

      query.$or = [
        { documentTitle: { $regex: s, $options: 'i' } },
        { fileName: { $regex: s, $options: 'i' } },
        { patient: { $in: matchedPatients.map((p) => p._id) } }
      ];
    }

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.max(1, Number(limit) || 50);
    const skip = (pageNum - 1) * limitNum;

    const [total, documents] = await Promise.all([
      PatientDocument.countDocuments(query),
      PatientDocument.find(query)
        .populate('patient', 'name email phone')
        .populate('uploadedBy', 'name role')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
    ]);

    res.status(200).json({
      success: true,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      documents
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Upload a patient document (report, referral letter, consent form, etc.)
// @route   POST /api/certificates/documents
// @access  Private (admin, doctor, nurse, lab)
exports.uploadPatientDocument = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Please attach a document file (PDF or Image).' });
    }

    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) {
      cleanupUploadedFile(req.file);
      return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
    }

    const { patientId, documentTitle, documentType, notes, recordDate } = req.body;
    if (!patientId || !documentTitle?.trim()) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({ success: false, message: 'Patient and document title are required.' });
    }

    const check = await verifyHospitalUser(patientId, 'patient', tenantId, 'Patient');
    if (check.error) {
      cleanupUploadedFile(req.file);
      return res.status(403).json({ success: false, message: check.error });
    }

    const doc = await PatientDocument.create({
      hospitalAdmin: tenantId,
      patient: check.user._id,
      uploadedBy: req.user.id,
      documentTitle: documentTitle.trim(),
      documentType: VALID_DOC_TYPES.includes(documentType) ? documentType : 'Other',
      notes: notes ? notes.trim() : '',
      fileUrl: `/uploads/patient-documents/${req.file.filename}`,
      fileName: req.file.originalname,
      fileSize: req.file.size,
      mimeType: req.file.mimetype,
      recordDate: recordDate ? new Date(recordDate) : new Date()
    });

    await AuditLog.create({
      action: 'PATIENT_DOCUMENT_UPLOADED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'PatientDocument',
      targetId: doc._id.toString(),
      details: {
        patientId: check.user._id.toString(),
        documentTitle: doc.documentTitle,
        documentType: doc.documentType
      }
    });

    const populated = await PatientDocument.findById(doc._id)
      .populate('patient', 'name email phone')
      .populate('uploadedBy', 'name role');

    notifySafe({
      hospitalAdminId: tenantId,
      senderId: req.user.id,
      senderName: req.user.name || 'Hospital Desk',
      senderRole: req.user.role,
      targetType: 'user',
      recipientIds: [check.user._id],
      title: 'New Medical Document Uploaded',
      message: `"${doc.documentTitle}" (${doc.documentType}) has been uploaded to your patient vault.`,
      priority: 'Normal',
      actionUrl: '/patient/medical-records'
    });

    res.status(201).json({
      success: true,
      message: 'Patient document uploaded successfully.',
      document: populated
    });
  } catch (error) {
    cleanupUploadedFile(req.file);
    next(error);
  }
};

// @desc    Download uploaded patient document with tenant check
// @route   GET /api/certificates/documents/:id/download
// @access  Private
exports.downloadPatientDocument = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid document ID.' });
    }

    const doc = await PatientDocument.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }

    if (req.user.role === 'patient') {
      if (doc.patient.toString() !== req.user.id.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied.' });
      }
    } else if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId || doc.hospitalAdmin.toString() !== tenantId.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied: Document belongs to another hospital.' });
      }
    }

    const safeFileName = path.basename(doc.fileUrl);
    const filePath = path.join(__dirname, '../uploads/patient-documents', safeFileName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ success: false, message: 'Document file is missing on server.' });
    }

    return res.download(filePath, doc.fileName || safeFileName);
  } catch (error) {
    next(error);
  }
};

// @desc    Delete uploaded patient document
// @route   DELETE /api/certificates/documents/:id
// @access  Private (admin)
exports.deletePatientDocument = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid document ID.' });
    }

    const tenantId = getTenantAdminId(req.user);
    const doc = await PatientDocument.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }
    if (req.user.role !== 'superadmin' && doc.hospitalAdmin.toString() !== String(tenantId)) {
      return res.status(403).json({ success: false, message: 'Access denied: Document belongs to another hospital.' });
    }

    const safeFileName = path.basename(doc.fileUrl);
    const filePath = path.join(__dirname, '../uploads/patient-documents', safeFileName);
    if (fs.existsSync(filePath)) {
      fs.unlink(filePath, () => {});
    }

    await doc.deleteOne();

    await AuditLog.create({
      action: 'PATIENT_DOCUMENT_DELETED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'PatientDocument',
      targetId: req.params.id,
      details: { documentTitle: doc.documentTitle }
    });

    res.status(200).json({ success: true, message: 'Patient document deleted successfully.' });
  } catch (error) {
    next(error);
  }
};
