const BloodUnit = require('../models/BloodUnit');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { sendPanelNotification } = require('../utils/pushNotification');
const mongoose = require('mongoose');

const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const COMPONENT_TYPES = [
  'Whole Blood',
  'Packed RBC (PRBC)',
  'Fresh Frozen Plasma (FFP)',
  'Platelets (RDP)',
  'Single Donor Platelets (SDP)'
];
const SCREENING_STATUSES = ['Pending', 'Screened Safe', 'Reactive / Discarded'];
const CROSS_MATCH_STATUSES = ['Not Done', 'Compatible', 'Incompatible'];
const DONATION_DEFERRAL_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const getTenantAdminId = (user) => (user.role === 'admin' ? user.id : user.hospitalAdmin || user.createdBy || null);
const escapeRegex = (value = '') => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const syncTenantBloodInventoryLifecycle = async (tenantFilter = {}) => {
  const now = new Date();
  await Promise.all([
    BloodUnit.updateMany(
      { ...tenantFilter, status: { $in: ['Available', 'Reserved'] }, expiryDate: { $lte: now } },
      { $set: { status: 'Expired' } }
    ),
    BloodUnit.updateMany(
      { ...tenantFilter, screeningStatus: 'Reactive / Discarded', status: { $in: ['Available', 'Reserved'] } },
      {
        $set: {
          status: 'Discarded',
          issuedToPatient: null,
          issuedToPatientName: '',
          requestedByDoctor: null,
          requestedByDoctorName: '',
          crossMatchStatus: 'Not Done',
          issueNotes: 'Auto-discarded due to reactive screening result'
        }
      }
    )
  ]);
};

const evaluateDonorEligibility = async (tenantId, donorName, donorPhone) => {
  const cleanPhone = String(donorPhone || '').trim();
  const cleanName = String(donorName || '').trim();
  if (!cleanPhone && !cleanName) {
    return { eligible: true };
  }

  const donorMatch = cleanPhone
    ? { donorPhone: cleanPhone }
    : { donorName: new RegExp(`^${escapeRegex(cleanName)}$`, 'i') };

  const history = await BloodUnit.find({ hospitalAdmin: tenantId, ...donorMatch })
    .select('donorName donorPhone bloodGroup collectionDate createdAt screeningStatus bagNumber')
    .sort({ collectionDate: -1, createdAt: -1 })
    .lean();

  if (history.length === 0) {
    return { eligible: true };
  }

  const reactiveRecord = history.find((item) => item.screeningStatus === 'Reactive / Discarded');
  if (reactiveRecord) {
    return {
      eligible: false,
      isPermanent: true,
      lastDonationDate: reactiveRecord.collectionDate || reactiveRecord.createdAt,
      reason: `Donor permanently deferred: ${reactiveRecord.donorName} has a prior Reactive / Discarded screening record (${reactiveRecord.bagNumber}).`
    };
  }

  const latest = history[0];
  const lastDate = new Date(latest.collectionDate || latest.createdAt);
  const nextEligibleDate = new Date(lastDate.getTime() + DONATION_DEFERRAL_DAYS * DAY_MS);
  const now = new Date();
  if (now < nextEligibleDate) {
    const daysRemaining = Math.max(1, Math.ceil((nextEligibleDate.getTime() - now.getTime()) / DAY_MS));
    return {
      eligible: false,
      isPermanent: false,
      lastDonationDate: lastDate,
      nextEligibleDate,
      daysRemaining,
      reason: `Donor deferral active (${DONATION_DEFERRAL_DAYS}-day cooling period): ${latest.donorName} last donated on ${lastDate.toLocaleDateString('en-IN')}. Eligible again after ${nextEligibleDate.toLocaleDateString('en-IN')} (${daysRemaining} day(s) left).`
    };
  }

  return { eligible: true, lastDonationDate: lastDate };
};

exports.getDonorHistory = async (req, res, next) => {
  try {
    const baseQuery = {};
    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
      }
      baseQuery.hospitalAdmin = tenantId;
    }

    await syncTenantBloodInventoryLifecycle(baseQuery);

    const { donorPhone, donorName, search } = req.query;
    if ((donorPhone || donorName) && req.user.role !== 'superadmin') {
      const check = await evaluateDonorEligibility(baseQuery.hospitalAdmin, donorName, donorPhone);
      return res.status(200).json({ success: true, eligibility: check });
    }

    const query = { ...baseQuery };
    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      query.$or = [{ donorName: rx }, { donorPhone: rx }, { bagNumber: rx }];
    }

    const records = await BloodUnit.find(query)
      .select('donorName donorPhone bloodGroup componentType screeningStatus status bagNumber collectionDate createdAt')
      .sort({ collectionDate: -1, createdAt: -1 })
      .lean();

    const now = new Date();
    const donorMap = new Map();

    records.forEach((rec) => {
      const key = rec.donorPhone?.trim()
        ? `ph:${rec.donorPhone.trim()}`
        : `nm:${(rec.donorName || '').trim().toLowerCase()}`;
      const recDate = new Date(rec.collectionDate || rec.createdAt);
      const isReactive = rec.screeningStatus === 'Reactive / Discarded';

      if (!donorMap.has(key)) {
        const nextEligibleDate = new Date(recDate.getTime() + DONATION_DEFERRAL_DAYS * DAY_MS);
        const daysRemaining = now < nextEligibleDate ? Math.max(1, Math.ceil((nextEligibleDate.getTime() - now.getTime()) / DAY_MS)) : 0;
        donorMap.set(key, {
          key,
          donorName: rec.donorName,
          donorPhone: rec.donorPhone || '',
          bloodGroup: rec.bloodGroup,
          totalBags: 1,
          lastDonationDate: recDate,
          lastBagNumber: rec.bagNumber,
          lastScreeningStatus: rec.screeningStatus,
          hasReactiveHistory: isReactive,
          nextEligibleDate: isReactive ? null : nextEligibleDate,
          daysRemaining: isReactive ? null : daysRemaining,
          isDeferred: isReactive || daysRemaining > 0,
          deferralStatus: isReactive
            ? 'Permanently Deferred (Reactive)'
            : daysRemaining > 0
              ? `Cooling (${daysRemaining}d left)`
              : 'Eligible'
        });
      } else {
        const existing = donorMap.get(key);
        existing.totalBags += 1;
        if (isReactive) {
          existing.hasReactiveHistory = true;
          existing.isDeferred = true;
          existing.nextEligibleDate = null;
          existing.daysRemaining = null;
          existing.deferralStatus = 'Permanently Deferred (Reactive)';
        }
      }
    });

    res.status(200).json({
      success: true,
      deferralDays: DONATION_DEFERRAL_DAYS,
      donors: Array.from(donorMap.values())
    });
  } catch (error) {
    next(error);
  }
};

exports.getBloodUnits = async (req, res, next) => {
  try {
    const { bloodGroup, status, componentType, search } = req.query;
    const baseQuery = {};
    if (req.user.role !== 'superadmin') {
      const tenantId = getTenantAdminId(req.user);
      if (!tenantId) {
        return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });
      }
      baseQuery.hospitalAdmin = tenantId;
    }

    await syncTenantBloodInventoryLifecycle(baseQuery);

    const query = { ...baseQuery };
    if (req.user.role === 'patient') {
      query.issuedToPatient = req.user.id;
      query.status = { $in: ['Reserved', 'Issued'] };
    }
    if (bloodGroup && bloodGroup !== 'All') query.bloodGroup = bloodGroup;
    if (status && status !== 'All' && req.user.role !== 'patient') query.status = status;
    if (componentType && componentType !== 'All') query.componentType = componentType;
    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      query.$or = [
        { bagNumber: rx },
        ...(req.user.role !== 'patient' ? [{ donorName: rx }] : []),
        { issuedToPatientName: rx },
        { requestedByDoctorName: rx }
      ];
    }

    let unitsQuery = BloodUnit.find(query)
      .populate('issuedToPatient', 'name email phone')
      .populate('requestedByDoctor', 'name email')
      .sort({ createdAt: -1 });
    if (req.user.role === 'patient') {
      unitsQuery = unitsQuery.select('-donorPhone -donorName');
    }

    const [units, allTenantUnits] = await Promise.all([
      unitsQuery,
      req.user.role === 'patient'
        ? Promise.resolve([])
        : BloodUnit.find(baseQuery).select('bloodGroup units status expiryDate screeningStatus').lean()
    ]);

    const now = new Date();
    const soonThreshold = new Date(now.getTime() + 7 * DAY_MS);
    const byGroup = Object.fromEntries(BLOOD_GROUPS.map((g) => [g, 0]));
    let totalAvailableUnits = 0;
    let expiringSoonCount = 0;
    let expiredCount = 0;
    let discardedCount = 0;

    allTenantUnits.forEach((u) => {
      const exp = u.expiryDate ? new Date(u.expiryDate) : null;
      if (u.status === 'Discarded' || u.screeningStatus === 'Reactive / Discarded') {
        discardedCount += 1;
      } else if (u.status === 'Expired' || (exp && exp <= now && u.status === 'Available')) {
        expiredCount += 1;
      } else if (u.status === 'Available') {
        const qty = Number(u.units || 1);
        byGroup[u.bloodGroup] = (byGroup[u.bloodGroup] || 0) + qty;
        totalAvailableUnits += qty;
        if (exp && exp <= soonThreshold) {
          expiringSoonCount += 1;
        }
      }
    });

    res.status(200).json({
      success: true,
      count: units.length,
      units,
      summary: {
        byGroup,
        totalAvailableUnits,
        expiringSoonCount,
        expiredCount,
        discardedCount
      }
    });
  } catch (error) {
    next(error);
  }
};

exports.createBloodUnit = async (req, res, next) => {
  try {
    const {
      donorName,
      donorPhone,
      bloodGroup,
      componentType,
      volumeMl,
      screeningStatus,
      price,
      units,
      expiryDate
    } = req.body;

    if (!donorName || !bloodGroup || !expiryDate) {
      return res.status(400).json({ success: false, message: 'Donor name, blood group, and expiry date are required.' });
    }
    if (String(donorName).trim().length < 2 || String(donorName).trim().length > 100) {
      return res.status(400).json({ success: false, message: 'Donor name must be between 2 and 100 characters.' });
    }
    if (!BLOOD_GROUPS.includes(bloodGroup)) {
      return res.status(400).json({ success: false, message: 'Invalid blood group.' });
    }
    if (componentType && !COMPONENT_TYPES.includes(componentType)) {
      return res.status(400).json({ success: false, message: 'Invalid blood component type.' });
    }
    if (screeningStatus && !SCREENING_STATUSES.includes(screeningStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid donor screening status.' });
    }
    if (donorPhone && !/^[6-9]\d{9}$/.test(String(donorPhone).trim())) {
      return res.status(400).json({ success: false, message: 'Donor phone must be a 10-digit Indian mobile number.' });
    }
    const quantity = Number(units ?? 1);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      return res.status(400).json({ success: false, message: 'Units must be a whole number from 1 to 100.' });
    }
    const volume = Number(volumeMl ?? 350);
    if (!Number.isFinite(volume) || volume < 50 || volume > 1000) {
      return res.status(400).json({ success: false, message: 'Volume (ml) must be between 50 and 1000.' });
    }
    const unitPrice = price !== undefined && price !== '' ? Number(price) : 1500;
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      return res.status(400).json({ success: false, message: 'Processing fee cannot be negative.' });
    }
    const expiry = new Date(expiryDate);
    if (Number.isNaN(expiry.getTime()) || expiry <= new Date()) {
      return res.status(400).json({ success: false, message: 'Expiry date must be in the future.' });
    }

    const tenantId = getTenantAdminId(req.user);
    if (!tenantId) return res.status(403).json({ success: false, message: 'Hospital tenant could not be determined.' });

    // Enforce 90-day donor cooling period & reactive screening deferral
    const deferral = await evaluateDonorEligibility(tenantId, donorName, donorPhone);
    if (!deferral.eligible) {
      return res.status(409).json({
        success: false,
        message: deferral.reason,
        deferral
      });
    }

    const effectiveScreening = screeningStatus || 'Screened Safe';
    const initialStatus = effectiveScreening === 'Reactive / Discarded' ? 'Discarded' : 'Available';
    const batchBase = `BLD-${Date.now().toString().slice(-8)}-${Math.floor(100 + Math.random() * 900)}`;
    const collectedAt = new Date();

    // 1 Bag = 1 Unit physical bag tracking (creating `quantity` distinct bags)
    const docsToCreate = Array.from({ length: quantity }, (_, idx) => ({
      bagNumber: quantity === 1 ? batchBase : `${batchBase}-${String(idx + 1).padStart(2, '0')}`,
      donorName: donorName.trim(),
      donorPhone: donorPhone || '',
      bloodGroup,
      componentType: componentType || 'Whole Blood',
      volumeMl: volume,
      screeningStatus: effectiveScreening,
      status: initialStatus,
      price: unitPrice,
      units: 1,
      collectionDate: collectedAt,
      expiryDate: expiry,
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    }));

    const createdUnits = await BloodUnit.insertMany(docsToCreate);

    await AuditLog.create({
      action: 'BLOOD_UNIT_ADDED',
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'BloodUnit',
      targetId: createdUnits[0]._id.toString(),
      details: {
        bagNumbers: createdUnits.map((u) => u.bagNumber),
        bloodGroup,
        componentType: componentType || 'Whole Blood',
        bagsCreated: createdUnits.length,
        initialStatus
      }
    });

    if (initialStatus === 'Discarded' && req.user.role !== 'admin') {
      sendPanelNotification({
        hospitalAdminId: tenantId,
        senderId: req.user.id,
        senderName: req.user.name || 'Blood Bank Lab',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [tenantId],
        title: `Reactive Blood Unit Auto-Discarded (${bloodGroup})`,
        message: `${createdUnits.length} unit(s) from donor ${donorName.trim()} marked Reactive / Discarded automatically.`,
        priority: 'Urgent',
        actionUrl: '/admin/blood-bank'
      }).catch(() => {});
    }

    res.status(201).json({
      success: true,
      message:
        initialStatus === 'Discarded'
          ? `${createdUnits.length} reactive bag(s) logged and automatically marked Discarded.`
          : createdUnits.length > 1
            ? `${createdUnits.length} individual blood bags (1 unit each) added to bank.`
            : 'Blood bag (1 unit) added to bank.',
      count: createdUnits.length,
      unit: createdUnits[0],
      units: createdUnits
    });
  } catch (error) {
    next(error);
  }
};

exports.updateBloodUnit = async (req, res, next) => {
  try {
    const unit = await BloodUnit.findById(req.params.id);
    if (!unit) return res.status(404).json({ success: false, message: 'Blood unit not found.' });

    const tenantId = getTenantAdminId(req.user);
    if (req.user.role !== 'superadmin' && (!tenantId || unit.hospitalAdmin.toString() !== tenantId.toString())) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }

    const {
      status,
      screeningStatus,
      price,
      issuedToPatientId,
      requestedByDoctorId,
      crossMatchStatus,
      issueNotes
    } = req.body;

    if (req.user.role === 'doctor') {
      if (status && !['Reserved', 'Available'].includes(status)) {
        return res.status(403).json({
          success: false,
          message: 'Doctors can only reserve available blood units or release their own reservation.'
        });
      }
      if (price !== undefined || screeningStatus !== undefined) {
        return res.status(403).json({
          success: false,
          message: 'Only Blood Bank Admin or Lab staff can edit blood unit pricing or screening status.'
        });
      }
      if (status === 'Available' && unit.requestedByDoctor && unit.requestedByDoctor.toString() !== req.user.id) {
        return res.status(403).json({
          success: false,
          message: 'You can only release reservations requested by you.'
        });
      }
    }

    if (screeningStatus !== undefined) {
      if (!SCREENING_STATUSES.includes(screeningStatus)) {
        return res.status(400).json({ success: false, message: 'Invalid screening status.' });
      }
      if (screeningStatus === 'Reactive / Discarded' && unit.status === 'Issued') {
        return res.status(400).json({
          success: false,
          message: 'Cannot mark an already issued blood bag as Reactive / Discarded.'
        });
      }
      unit.screeningStatus = screeningStatus;
    }

    if (price !== undefined && price !== '') {
      const numPrice = Number(price);
      if (!Number.isFinite(numPrice) || numPrice < 0) {
        return res.status(400).json({ success: false, message: 'Processing fee cannot be negative.' });
      }
      unit.price = numPrice;
    }

    if (crossMatchStatus !== undefined) {
      if (!CROSS_MATCH_STATUSES.includes(crossMatchStatus)) {
        return res.status(400).json({ success: false, message: 'Invalid cross-match status.' });
      }
      unit.crossMatchStatus = crossMatchStatus;
    }

    if (issueNotes !== undefined) {
      unit.issueNotes = String(issueNotes).trim().slice(0, 500);
    }

    if (issuedToPatientId !== undefined) {
      if (!issuedToPatientId) {
        unit.issuedToPatient = null;
        unit.issuedToPatientName = '';
      } else {
        if (!mongoose.isValidObjectId(issuedToPatientId)) {
          return res.status(400).json({ success: false, message: 'Invalid patient selected.' });
        }
        const patient = await User.findOne({
          _id: issuedToPatientId,
          role: 'patient',
          status: 'active',
          $or: [{ hospitalAdmin: unit.hospitalAdmin }, { createdBy: unit.hospitalAdmin }]
        });
        if (!patient) {
          return res.status(403).json({ success: false, message: 'Selected patient is outside this hospital or inactive.' });
        }
        unit.issuedToPatient = patient._id;
        unit.issuedToPatientName = patient.name;
      }
    }

    if (req.user.role === 'doctor' && (status === 'Reserved' || !status)) {
      const doctorUser = await User.findById(req.user.id).select('name');
      unit.requestedByDoctor = req.user.id;
      unit.requestedByDoctorName = doctorUser?.name || req.user.name || 'Attending Physician';
    } else if (requestedByDoctorId !== undefined) {
      if (!requestedByDoctorId) {
        unit.requestedByDoctor = null;
        unit.requestedByDoctorName = '';
      } else {
        if (!mongoose.isValidObjectId(requestedByDoctorId)) {
          return res.status(400).json({ success: false, message: 'Invalid requesting doctor selected.' });
        }
        const doctor = await User.findOne({
          _id: requestedByDoctorId,
          role: 'doctor',
          status: 'active',
          $or: [{ hospitalAdmin: unit.hospitalAdmin }, { createdBy: unit.hospitalAdmin }]
        });
        if (!doctor) {
          return res.status(403).json({ success: false, message: 'Selected doctor is outside this hospital or inactive.' });
        }
        unit.requestedByDoctor = doctor._id;
        unit.requestedByDoctorName = doctor.name;
      }
    }

    // Backward compatibility: if an older multi-unit bag (units > 1) is Reserved or Issued,
    // split off 1 unit cleanly into its own tracked bag instead of locking the entire bulk stock.
    if (
      Number(unit.units || 1) > 1 &&
      unit.status === 'Available' &&
      (status === 'Reserved' || status === 'Issued') &&
      unit.screeningStatus !== 'Reactive / Discarded'
    ) {
      if (status === 'Issued') {
        if (unit.expiryDate && new Date(unit.expiryDate) <= new Date()) {
          return res.status(400).json({ success: false, message: 'Cannot issue an expired blood bag.' });
        }
        if (unit.crossMatchStatus === 'Incompatible') {
          return res.status(400).json({ success: false, message: 'Cannot issue blood marked Incompatible in cross-match.' });
        }
      }

      const splitAllocation = {
        issuedToPatient: unit.issuedToPatient,
        issuedToPatientName: unit.issuedToPatientName,
        requestedByDoctor: unit.requestedByDoctor,
        requestedByDoctorName: unit.requestedByDoctorName,
        crossMatchStatus: unit.crossMatchStatus,
        issueNotes: unit.issueNotes
      };

      // Reset remaining bulk stock so it stays cleanly Available
      unit.units = Number(unit.units) - 1;
      unit.issuedToPatient = null;
      unit.issuedToPatientName = '';
      unit.requestedByDoctor = null;
      unit.requestedByDoctorName = '';
      unit.crossMatchStatus = 'Not Done';
      unit.issuedAt = null;
      unit.issueNotes = '';
      await unit.save();

      const splitBagNumber = `${unit.bagNumber}-S${Date.now().toString().slice(-4)}`;
      const splitUnit = await BloodUnit.create({
        bagNumber: splitBagNumber,
        donorName: unit.donorName,
        donorPhone: unit.donorPhone,
        bloodGroup: unit.bloodGroup,
        componentType: unit.componentType,
        volumeMl: unit.volumeMl,
        screeningStatus: unit.screeningStatus,
        price: price !== undefined && price !== '' ? Number(price) : unit.price,
        units: 1,
        collectionDate: unit.collectionDate,
        expiryDate: unit.expiryDate,
        status,
        ...splitAllocation,
        issuedAt: status === 'Issued' ? new Date() : null,
        hospitalAdmin: unit.hospitalAdmin,
        createdBy: req.user.id
      });

      await AuditLog.create({
        action: `BLOOD_UNIT_${splitUnit.status.toUpperCase()}`,
        performedBy: req.user.id,
        role: req.user.role,
        targetEntity: 'BloodUnit',
        targetId: splitUnit._id.toString(),
        details: {
          bagNumber: splitUnit.bagNumber,
          splitFromBag: unit.bagNumber,
          remainingUnits: unit.units,
          status: splitUnit.status,
          patientName: splitUnit.issuedToPatientName || undefined
        }
      });

      const populatedSplit = await BloodUnit.findById(splitUnit._id)
        .populate('issuedToPatient', 'name email phone')
        .populate('requestedByDoctor', 'name email');

      if (splitUnit.issuedToPatient && ['Reserved', 'Issued'].includes(splitUnit.status)) {
        sendPanelNotification({
          hospitalAdminId: splitUnit.hospitalAdmin,
          senderId: req.user.id,
          senderName: req.user.name || 'Hospital Blood Bank',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [splitUnit.issuedToPatient],
          title: `Blood Unit ${splitUnit.status} (${splitUnit.bloodGroup})`,
          message: `Blood bag ${splitUnit.bagNumber} (${splitUnit.bloodGroup} ${splitUnit.componentType}) has been ${splitUnit.status.toLowerCase()} for your treatment.`,
          priority: 'Important',
          actionUrl: '/patient/blood-bank'
        }).catch(() => {});
      }
      if (splitUnit.requestedByDoctor && ['Reserved', 'Issued'].includes(splitUnit.status)) {
        sendPanelNotification({
          hospitalAdminId: splitUnit.hospitalAdmin,
          senderId: req.user.id,
          senderName: req.user.name || 'Hospital Blood Bank',
          senderRole: req.user.role,
          targetType: 'user',
          recipientIds: [splitUnit.requestedByDoctor],
          title: `Blood Unit ${splitUnit.status}: ${splitUnit.bloodGroup}`,
          message: `Bag ${splitUnit.bagNumber} ${splitUnit.status.toLowerCase()} for ${splitUnit.issuedToPatientName || 'patient'}.`,
          priority: 'Normal',
          actionUrl: '/doctor/blood-bank'
        }).catch(() => {});
      }

      return res.status(200).json({
        success: true,
        message: `1 unit split from bulk bag ${unit.bagNumber} (${unit.units} unit(s) remaining) and marked ${splitUnit.status}.`,
        unit: populatedSplit
      });
    }

    if (unit.screeningStatus === 'Reactive / Discarded') {
      unit.status = 'Discarded';
      unit.issuedToPatient = null;
      unit.issuedToPatientName = '';
      unit.requestedByDoctor = null;
      unit.requestedByDoctorName = '';
      unit.crossMatchStatus = 'Not Done';
      if (status && status !== 'Discarded') {
        return res.status(400).json({
          success: false,
          message: 'Reactive / Discarded blood bags are automatically Discarded and cannot be moved back to stock.'
        });
      }
    } else if (status) {
      const allowedStatuses = ['Available', 'Reserved', 'Issued', 'Expired', 'Discarded'];
      if (!allowedStatuses.includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid blood unit status.' });
      }
      const allowedTransitions = {
        Available: ['Reserved', 'Issued', 'Expired', 'Discarded'],
        Reserved: ['Available', 'Issued', 'Expired', 'Discarded'],
        Issued: [],
        Expired: [],
        Discarded: []
      };
      if (status !== unit.status && !allowedTransitions[unit.status].includes(status)) {
        return res.status(409).json({
          success: false,
          message: `Blood unit cannot transition from ${unit.status} to ${status}.`
        });
      }
      if (status === 'Issued') {
        if (unit.expiryDate && new Date(unit.expiryDate) <= new Date()) {
          return res.status(400).json({ success: false, message: 'Cannot issue an expired blood bag.' });
        }
        if (unit.screeningStatus === 'Reactive / Discarded') {
          return res.status(400).json({ success: false, message: 'Cannot issue a Reactive / Discarded blood bag.' });
        }
        if (unit.crossMatchStatus === 'Incompatible') {
          return res.status(400).json({ success: false, message: 'Cannot issue blood marked Incompatible in cross-match.' });
        }
        unit.issuedAt = new Date();
      }
      if (status === 'Available' || status === 'Discarded') {
        unit.issuedToPatient = null;
        unit.issuedToPatientName = '';
        unit.requestedByDoctor = null;
        unit.requestedByDoctorName = '';
        unit.crossMatchStatus = 'Not Done';
        unit.issuedAt = null;
        if (status === 'Available') {
          unit.issueNotes = '';
        }
      }
      unit.status = status;
    }

    await unit.save();

    if (unit.issuedToPatient && ['Reserved', 'Issued'].includes(unit.status)) {
      sendPanelNotification({
        hospitalAdminId: unit.hospitalAdmin,
        senderId: req.user.id,
        senderName: 'Hospital Blood Bank',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [unit.issuedToPatient],
        title: `Blood Unit ${unit.status} (${unit.bloodGroup})`,
        message: `Blood bag ${unit.bagNumber} (${unit.bloodGroup} ${unit.componentType}) has been ${unit.status.toLowerCase()} for your treatment.`,
        priority: 'Important',
        actionUrl: '/patient/blood-bank'
      }).catch(() => {});
    }
    if (unit.requestedByDoctor && ['Reserved', 'Issued'].includes(unit.status)) {
      sendPanelNotification({
        hospitalAdminId: unit.hospitalAdmin,
        senderId: req.user.id,
        senderName: 'Hospital Blood Bank',
        senderRole: req.user.role,
        targetType: 'user',
        recipientIds: [unit.requestedByDoctor],
        title: `Blood Unit ${unit.status} (${unit.bloodGroup})`,
        message: `Bag ${unit.bagNumber} (${unit.bloodGroup} ${unit.componentType}) ${unit.status.toLowerCase()} for ${unit.issuedToPatientName || 'patient'}.`,
        priority: 'Normal',
        actionUrl: '/doctor/blood-bank'
      }).catch(() => {});
    }

    await AuditLog.create({
      action: `BLOOD_UNIT_${unit.status.toUpperCase()}`,
      performedBy: req.user.id,
      role: req.user.role,
      targetEntity: 'BloodUnit',
      targetId: unit._id.toString(),
      details: {
        bagNumber: unit.bagNumber,
        status: unit.status,
        patientName: unit.issuedToPatientName || undefined
      }
    });

    const populated = await BloodUnit.findById(unit._id)
      .populate('issuedToPatient', 'name email phone')
      .populate('requestedByDoctor', 'name email');

    res.status(200).json({ success: true, message: 'Blood unit updated.', unit: populated });
  } catch (error) {
    next(error);
  }
};

exports.deleteBloodUnit = async (req, res, next) => {
  try {
    const unit = await BloodUnit.findById(req.params.id);
    if (!unit) return res.status(404).json({ success: false, message: 'Blood unit not found.' });
    if (req.user.role === 'admin' && unit.hospitalAdmin.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Access denied for this hospital tenant.' });
    }
    if (unit.status === 'Issued') {
      return res.status(400).json({ success: false, message: 'Issued blood units cannot be deleted for audit compliance.' });
    }
    await unit.deleteOne();
    res.status(200).json({ success: true, message: 'Blood unit removed.' });
  } catch (error) {
    next(error);
  }
};
