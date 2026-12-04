const mongoose = require('mongoose');
const HREmployee = require('../models/HREmployee');
const HRAttendance = require('../models/HRAttendance');
const HRLeave = require('../models/HRLeave');
const HRPayroll = require('../models/HRPayroll');
const AuditLog = require('../models/AuditLog');

const isSuperAdmin = (user) => user.role === 'superadmin';
const tenantIdFor = (user, requestedTenantId) =>
  user.role === 'admin' ? user.id : requestedTenantId || user.hospitalAdmin || user.createdBy;

const tenantQuery = (user, requestedTenantId) => {
  if (user.role === 'admin') return { hospitalAdmin: user.id };
  if (requestedTenantId && mongoose.isValidObjectId(requestedTenantId)) {
    return { hospitalAdmin: requestedTenantId };
  }
  return {};
};

const parseDateOnly = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
};

const getEmployeeInTenant = async (employeeId, user, requestedTenantId) => {
  if (!mongoose.isValidObjectId(employeeId)) return null;
  const query = { _id: employeeId, ...tenantQuery(user, requestedTenantId) };
  return HREmployee.findOne(query);
};

const writeAudit = (req, action, entity, id, details = {}) =>
  AuditLog.create({
    action,
    performedBy: req.user.id,
    role: req.user.role,
    targetEntity: entity,
    targetId: id.toString(),
    details
  });

exports.getEmployees = async (req, res, next) => {
  try {
    const { attendanceStatus, payrollStatus, search, hospitalAdmin } = req.query;
    const query = tenantQuery(req.user, hospitalAdmin);
    if (attendanceStatus && attendanceStatus !== 'All') query.attendanceStatus = attendanceStatus;
    if (payrollStatus && payrollStatus !== 'All') query.payrollStatus = payrollStatus;
    if (search) query.$or = [
      { name: { $regex: search, $options: 'i' } },
      { empCode: { $regex: search, $options: 'i' } },
      { designation: { $regex: search, $options: 'i' } },
      { department: { $regex: search, $options: 'i' } }
    ];

    const employees = await HREmployee.find(query).sort({ name: 1 }).limit(500);
    res.status(200).json({ success: true, count: employees.length, employees });
  } catch (error) {
    next(error);
  }
};

exports.createEmployee = async (req, res, next) => {
  try {
    const { name, designation, department, phone, salary, hospitalAdmin } = req.body;
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanDesignation = typeof designation === 'string' ? designation.trim() : '';
    const numericSalary = Number(salary);
    const tenantId = tenantIdFor(req.user, hospitalAdmin);
    if (!cleanName || cleanName.length > 100 || !cleanDesignation || cleanDesignation.length > 100 ||
      salary === '' || salary === undefined || !Number.isFinite(numericSalary) || numericSalary < 0) {
      return res.status(400).json({ success: false, message: 'Valid name, designation, and non-negative salary are required.' });
    }
    if (!tenantId || !mongoose.isValidObjectId(tenantId)) {
      return res.status(400).json({ success: false, message: 'A valid hospital is required to create an employee.' });
    }

    const empCode = `EMP-${new mongoose.Types.ObjectId().toString().slice(-8).toUpperCase()}`;
    const employee = await HREmployee.create({
      empCode,
      name: cleanName,
      designation: cleanDesignation,
      department: typeof department === 'string' ? department.trim().slice(0, 100) : 'General',
      phone: typeof phone === 'string' ? phone.trim().slice(0, 30) : '',
      salary: numericSalary,
      hospitalAdmin: tenantId,
      createdBy: req.user.id
    });
    await writeAudit(req, 'HR_EMPLOYEE_CREATED', 'HREmployee', employee._id, { empCode });
    res.status(201).json({ success: true, message: 'Employee added.', employee });
  } catch (error) {
    next(error);
  }
};

exports.updateEmployee = async (req, res, next) => {
  try {
    const employee = await getEmployeeInTenant(req.params.id, req.user, req.body.hospitalAdmin);
    if (!employee) return res.status(404).json({ success: false, message: 'Employee not found.' });

    if (req.body.name !== undefined) {
      if (typeof req.body.name !== 'string' || !req.body.name.trim() || req.body.name.trim().length > 100) {
        return res.status(400).json({ success: false, message: 'Employee name must be between 1 and 100 characters.' });
      }
      employee.name = req.body.name.trim();
    }
    if (req.body.designation !== undefined) {
      if (typeof req.body.designation !== 'string' || !req.body.designation.trim() || req.body.designation.trim().length > 100) {
        return res.status(400).json({ success: false, message: 'Designation must be between 1 and 100 characters.' });
      }
      employee.designation = req.body.designation.trim();
    }
    if (req.body.department !== undefined) employee.department = String(req.body.department).trim().slice(0, 100);
    if (req.body.phone !== undefined) employee.phone = String(req.body.phone).trim().slice(0, 30);
    if (req.body.salary !== undefined) {
      const salary = Number(req.body.salary);
      if (req.body.salary === '' || !Number.isFinite(salary) || salary < 0) {
        return res.status(400).json({ success: false, message: 'Salary must be a non-negative number.' });
      }
      employee.salary = salary;
    }
    await employee.save();
    await writeAudit(req, 'HR_EMPLOYEE_UPDATED', 'HREmployee', employee._id);
    res.status(200).json({ success: true, message: 'Employee updated.', employee });
  } catch (error) {
    next(error);
  }
};

exports.deleteEmployee = async (req, res, next) => {
  try {
    const employee = await getEmployeeInTenant(req.params.id, req.user, req.query.hospitalAdmin);
    if (!employee) return res.status(404).json({ success: false, message: 'Employee not found.' });
    const employeeId = employee._id;
    await employee.deleteOne();
    await writeAudit(req, 'HR_EMPLOYEE_DELETED', 'HREmployee', employeeId, { empCode: employee.empCode });
    res.status(200).json({ success: true, message: 'Employee removed. Historical attendance, leave, and payroll records are retained.' });
  } catch (error) {
    next(error);
  }
};

exports.getAttendance = async (req, res, next) => {
  try {
    const query = tenantQuery(req.user, req.query.hospitalAdmin);
    if (req.query.employeeId) query.employee = req.query.employeeId;
    if (req.query.date) {
      const date = parseDateOnly(req.query.date);
      if (!date) return res.status(400).json({ success: false, message: 'Date must be a valid YYYY-MM-DD value.' });
      query.date = date;
    } else if (req.query.month) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month)) {
        return res.status(400).json({ success: false, message: 'Month must be a valid YYYY-MM value.' });
      }
      const start = new Date(`${req.query.month}-01T00:00:00.000Z`);
      const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
      query.date = { $gte: start, $lt: end };
    }
    if (req.query.status && req.query.status !== 'All') query.status = req.query.status;
    const attendance = await HRAttendance.find(query).sort({ date: -1, employeeName: 1 }).limit(1000);
    res.status(200).json({ success: true, count: attendance.length, attendance });
  } catch (error) {
    next(error);
  }
};

exports.recordAttendance = async (req, res, next) => {
  try {
    const { employeeId, date: dateValue, status, checkIn, checkOut, notes, hospitalAdmin } = req.body;
    const date = parseDateOnly(dateValue);
    if (!date) return res.status(400).json({ success: false, message: 'A valid attendance date (YYYY-MM-DD) is required.' });
    if (!['Present', 'Absent', 'On Leave'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Attendance status must be Present, Absent, or On Leave.' });
    }
    const employee = await getEmployeeInTenant(employeeId, req.user, hospitalAdmin);
    if (!employee) return res.status(404).json({ success: false, message: 'Employee not found in this hospital.' });
    const parseTimestamp = (value) => {
      if (!value) return null;
      if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?/.test(value)) {
        const match = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)/.exec(value);
        if (!match) return null;
        const parsed = new Date(`${match[1]}T${match[2]}:${match[3]}:00.000Z`);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
      }
      if (typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
        const parsed = new Date(`${dateValue}T${value}:00.000Z`);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
      }
      return null;
    };
    const checkInDate = parseTimestamp(checkIn);
    const checkOutDate = parseTimestamp(checkOut);
    if ((checkIn && !checkInDate) || (checkOut && !checkOutDate) ||
      (checkInDate && checkOutDate && checkOutDate <= checkInDate)) {
      return res.status(400).json({ success: false, message: 'Attendance check-in/out times are invalid.' });
    }
    const attendance = await HRAttendance.findOneAndUpdate(
      { employee: employee._id, date, hospitalAdmin: employee.hospitalAdmin },
      {
        $set: {
          employeeName: employee.name,
          status,
          checkIn: checkInDate,
          checkOut: checkOutDate,
          notes: typeof notes === 'string' ? notes.trim().slice(0, 500) : '',
          recordedBy: req.user.id
        },
        $setOnInsert: { employee: employee._id, date, hospitalAdmin: employee.hospitalAdmin }
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );
    employee.attendanceStatus = status;
    await employee.save();
    await writeAudit(req, 'HR_ATTENDANCE_RECORDED', 'HRAttendance', attendance._id, { employee: employee._id, date, status });
    res.status(200).json({ success: true, message: 'Attendance saved.', attendance });
  } catch (error) {
    next(error);
  }
};

exports.getLeaves = async (req, res, next) => {
  try {
    const query = tenantQuery(req.user, req.query.hospitalAdmin);
    if (req.query.employeeId) query.employee = req.query.employeeId;
    if (req.query.status && req.query.status !== 'All') query.status = req.query.status;
    const leaves = await HRLeave.find(query).sort({ startDate: -1 }).limit(1000);
    res.status(200).json({ success: true, count: leaves.length, leaves });
  } catch (error) {
    next(error);
  }
};

exports.createLeave = async (req, res, next) => {
  try {
    const { employeeId, leaveType, startDate: startValue, endDate: endValue, reason, hospitalAdmin } = req.body;
    const startDate = parseDateOnly(startValue);
    const endDate = parseDateOnly(endValue);
    if (!['Casual', 'Sick', 'Annual', 'Unpaid', 'Other'].includes(leaveType)) {
      return res.status(400).json({ success: false, message: 'Select a valid leave type.' });
    }
    if (!startDate || !endDate || endDate < startDate) {
      return res.status(400).json({ success: false, message: 'Leave dates must be valid and end on or after the start date.' });
    }
    if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 1000) {
      return res.status(400).json({ success: false, message: 'Leave reason must be between 3 and 1000 characters.' });
    }
    const employee = await getEmployeeInTenant(employeeId, req.user, hospitalAdmin);
    if (!employee) return res.status(404).json({ success: false, message: 'Employee not found in this hospital.' });
    const leave = await HRLeave.create({
      employee: employee._id,
      employeeName: employee.name,
      leaveType,
      startDate,
      endDate,
      reason: reason.trim(),
      hospitalAdmin: employee.hospitalAdmin,
      createdBy: req.user.id
    });
    await writeAudit(req, 'HR_LEAVE_CREATED', 'HRLeave', leave._id, { employee: employee._id, leaveType });
    res.status(201).json({ success: true, message: 'Leave request submitted.', leave });
  } catch (error) {
    next(error);
  }
};

exports.reviewLeave = async (req, res, next) => {
  try {
    if (!['Approved', 'Rejected'].includes(req.body.status)) {
      return res.status(400).json({ success: false, message: 'Leave status must be Approved or Rejected.' });
    }
    const query = { _id: req.params.id, ...tenantQuery(req.user, req.body.hospitalAdmin) };
    const leave = await HRLeave.findOne(query);
    if (!leave) return res.status(404).json({ success: false, message: 'Leave request not found.' });
    if (leave.status !== 'Pending') {
      return res.status(409).json({ success: false, message: 'Only pending leave requests can be reviewed.' });
    }
    leave.status = req.body.status;
    leave.reviewedBy = req.user.id;
    leave.reviewedAt = new Date();
    await leave.save();
    await writeAudit(req, 'HR_LEAVE_REVIEWED', 'HRLeave', leave._id, { status: leave.status });
    res.status(200).json({ success: true, message: `Leave ${leave.status.toLowerCase()}.`, leave });
  } catch (error) {
    next(error);
  }
};

exports.getPayroll = async (req, res, next) => {
  try {
    const query = tenantQuery(req.user, req.query.hospitalAdmin);
    if (req.query.month) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month)) {
        return res.status(400).json({ success: false, message: 'Month must be a valid YYYY-MM value.' });
      }
      query.month = req.query.month;
    }
    if (req.query.status && req.query.status !== 'All') query.status = req.query.status;
    const payroll = await HRPayroll.find(query).sort({ month: -1, employeeName: 1 }).limit(1000);
    res.status(200).json({ success: true, count: payroll.length, payroll });
  } catch (error) {
    next(error);
  }
};

exports.generatePayroll = async (req, res, next) => {
  try {
    const { month, hospitalAdmin } = req.body;
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return res.status(400).json({ success: false, message: 'Payroll month must be a valid YYYY-MM value.' });
    }
    const tenant = tenantQuery(req.user, hospitalAdmin);
    if (!tenant.hospitalAdmin) {
      return res.status(400).json({ success: false, message: 'A hospital must be selected to generate payroll.' });
    }
    const employees = await HREmployee.find(tenant).sort({ name: 1 });
    if (!employees.length) {
      return res.status(400).json({ success: false, message: 'No employees found for this hospital.' });
    }

    const payroll = [];
    for (const employee of employees) {
      const existing = await HRPayroll.findOne({ employee: employee._id, month, hospitalAdmin: employee.hospitalAdmin });
      if (existing) {
        payroll.push(existing);
        continue;
      }
      const record = await HRPayroll.create({
        employee: employee._id,
        employeeName: employee.name,
        month,
        basicSalary: employee.salary,
        bonus: 0,
        deductions: 0,
        netPay: employee.salary,
        hospitalAdmin: employee.hospitalAdmin,
        createdBy: req.user.id
      });
      payroll.push(record);
    }
    await writeAudit(req, 'HR_PAYROLL_GENERATED', 'HRPayroll', month, { count: payroll.length, hospitalAdmin: tenant.hospitalAdmin });
    res.status(201).json({ success: true, message: 'Monthly payroll generated.', count: payroll.length, payroll });
  } catch (error) {
    next(error);
  }
};

exports.updatePayroll = async (req, res, next) => {
  try {
    const query = { _id: req.params.id, ...tenantQuery(req.user, req.body.hospitalAdmin) };
    const payroll = await HRPayroll.findOne(query);
    if (!payroll) return res.status(404).json({ success: false, message: 'Payroll record not found.' });
    if (payroll.status === 'Paid') {
      return res.status(409).json({ success: false, message: 'Paid payroll records cannot be changed.' });
    }
    const bonus = req.body.bonus === undefined ? payroll.bonus : Number(req.body.bonus);
    const deductions = req.body.deductions === undefined ? payroll.deductions : Number(req.body.deductions);
    if (!Number.isFinite(bonus) || bonus < 0 || !Number.isFinite(deductions) || deductions < 0) {
      return res.status(400).json({ success: false, message: 'Bonus and deductions must be non-negative amounts.' });
    }
    if (req.body.action === 'pay') {
      payroll.status = 'Paid';
      payroll.paidAt = new Date();
      payroll.paidBy = req.user.id;
      const employee = await HREmployee.findOne({ _id: payroll.employee, hospitalAdmin: payroll.hospitalAdmin });
      if (employee) {
        employee.payrollStatus = 'Paid';
        await employee.save();
      }
    } else if (req.body.action === 'adjust') {
      if (bonus + payroll.basicSalary < deductions) {
        return res.status(400).json({ success: false, message: 'Deductions cannot exceed salary plus bonus.' });
      }
      payroll.bonus = bonus;
      payroll.deductions = deductions;
      payroll.netPay = payroll.basicSalary + bonus - deductions;
    } else {
      return res.status(400).json({ success: false, message: 'Payroll action must be adjust or pay.' });
    }
    await payroll.save();
    await writeAudit(req, payroll.status === 'Paid' ? 'HR_PAYROLL_PAID' : 'HR_PAYROLL_ADJUSTED', 'HRPayroll', payroll._id, {
      month: payroll.month, status: payroll.status, netPay: payroll.netPay
    });
    res.status(200).json({ success: true, message: payroll.status === 'Paid' ? 'Payroll marked paid.' : 'Payroll adjusted.', payroll });
  } catch (error) {
    next(error);
  }
};
