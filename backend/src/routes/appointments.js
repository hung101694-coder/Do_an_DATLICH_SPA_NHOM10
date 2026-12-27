import { Router } from 'express';
import { db } from '../db/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { reportDepositTransfer } from '../services/appointmentService.js';
import {
  buildPaymentQrData,
  createAppointmentHold,
  expireOverdueHolds,
  getAvailableSlots
} from '../services/schedulingService.js';
import {
  calculateRefund,
  cancelAppointment,
  checkInAppointment,
  collectRemainingPayment,
  confirmDeposit,
  customerConfirmCompletion,
  getAppointmentById,
  ktvCompleteSession,
  ktvStartSession,
  markNoShow,
  rescheduleAppointment
} from '../services/appointmentService.js';
import { getAllSettings } from '../services/settingsService.js';

function canViewHealthDeclaration(user, appt) {
  if (!user || !appt) return false;
  if (user.role === 'CUSTOMER') return appt.customer_id === user.id;
  if (user.role === 'TECHNICIAN') {
    if (appt.technician_id !== user.id) return false;
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    if (['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS'].includes(appt.status)) {
      return appt.appointment_date >= todayStr;
    }
    if (['COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID'].includes(appt.status) && appt.completed_at) {
      const completedMs = new Date(appt.completed_at.replace(' ', 'T')).getTime();
      return !Number.isNaN(completedMs) && Date.now() - completedMs <= 24 * 3600 * 1000;
    }
    return false;
  }
  // RECEPTIONIST & ADMIN không xem dữ liệu sức khỏe chi tiết theo cam kết form đặt lịch (FR-07 / NFR-02)
  return false;
}

const router = Router();

// Lớp chặn chung (FR-07 / NFR-02): mọi phản hồi có `appointment` đều phải lọc hồ sơ sức khỏe
// nếu người gọi không có quyền xem. Áp dụng cho cả API thao tác (tạo, xác nhận cọc, check-in...).
router.use((req, res, next) => {
  const sendJson = res.json.bind(res);
  res.json = (body) => {
    const appt = body?.appointment;
    if (!appt || canViewHealthDeclaration(req.user, appt)) return sendJson(body);
    const { health_declaration_json, health_declaration, ...safeAppt } = appt;
    return sendJson({ ...body, appointment: safeAppt });
  };
  next();
});

router.get('/slots', (req, res, next) => {
  try {
    const { serviceId, date, technicianId, ignorePast } = req.query;
    if (!serviceId || !date) {
      return res.status(400).json({ error: 'Thiếu tham số serviceId hoặc date' });
    }
    const result = getAvailableSlots({
      serviceId,
      date,
      technicianId: technicianId || null,
      ignorePast: ignorePast === 'true'
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/technicians', (_req, res) => {
  const list = db
    .prepare(`SELECT id, full_name, specialty, avatar_color FROM users WHERE role = 'TECHNICIAN' AND is_active = 1 ORDER BY id`)
    .all();
  res.json({ technicians: list });
});

router.get('/', authenticate, (req, res) => {
  expireOverdueHolds();
  const { status, date, search } = req.query;

  let sql = `
    SELECT a.*,
           s.name AS service_name, s.code AS service_code, s.duration_minutes, s.category AS service_category,
           s.contraindications AS service_contraindications,
           c.full_name AS customer_name, c.phone AS customer_phone, c.email AS customer_email,
           r.name AS room_name, r.code AS room_code,
           (SELECT id FROM reviews rv WHERE rv.appointment_id = a.id LIMIT 1) AS review_id
    FROM appointments a
    JOIN services s ON s.id = a.service_id
    JOIN users c ON c.id = a.customer_id
    JOIN users t ON t.id = a.technician_id
    JOIN rooms r ON r.id = a.room_id
    WHERE 1=1
  `;
  const params = [];

  if (req.user.role === 'CUSTOMER') {
    sql += ' AND a.customer_id = ?';
    params.push(req.user.id);
  } else if (req.user.role === 'TECHNICIAN') {
    sql += ' AND a.technician_id = ?';
    params.push(req.user.id);
  }

  if (status && status !== 'ALL') {
    sql += ' AND a.status = ?';
    params.push(status);
  }
  if (date) {
    sql += ' AND a.appointment_date = ?';
    params.push(date);
  }
  if (search?.trim()) {
    sql += ' AND (a.booking_code LIKE ? OR c.full_name LIKE ? OR c.phone LIKE ? OR s.name LIKE ?)';
    const like = `%${search.trim()}%`;
    params.push(like, like, like, like);
  }

  sql += ' ORDER BY a.appointment_date DESC, a.start_minute DESC, a.id DESC';
  const rows = db.prepare(sql).all(...params).map((row) => {
    if (canViewHealthDeclaration(req.user, row)) return row;
    const { health_declaration_json, ...safeRow } = row;
    return safeRow;
  });
  res.json({ appointments: rows });
});

router.get('/:id', authenticate, async (req, res) => {
  expireOverdueHolds();
  const appt = getAppointmentById(req.params.id);
  if (!appt) {
    return res.status(404).json({ error: 'Không tìm thấy lịch hẹn' });
  }
  if (req.user.role === 'CUSTOMER' && appt.customer_id !== req.user.id) {
    return res.status(403).json({ error: 'Bạn không có quyền xem lịch hẹn này' });
  }
  if (req.user.role === 'TECHNICIAN' && appt.technician_id !== req.user.id) {
    return res.status(403).json({ error: 'Bạn chỉ được xem lịch hẹn được phân công' });
  }

  const payments = db
    .prepare(
      `SELECT p.*, u.full_name AS confirmed_by_name
       FROM payments p
       LEFT JOIN users u ON u.id = p.confirmed_by
       WHERE p.appointment_id = ?
       ORDER BY p.created_at ASC`
    )
    .all(appt.id);

  const review = db.prepare('SELECT * FROM reviews WHERE appointment_id = ?').get(appt.id);
  const complaint = db.prepare('SELECT id, ticket_code, status FROM complaints WHERE appointment_id = ?').get(appt.id);
  const qrData =
    appt.deposit_required > 0 && appt.status === 'HOLD'
      ? await buildPaymentQrData({ bookingCode: appt.booking_code, amount: appt.deposit_required })
      : null;

  const refundPreview = ['HOLD', 'CONFIRMED', 'CHECKED_IN'].includes(appt.status)
    ? calculateRefund(appt)
    : null;

  const settings = getAllSettings();
  const reviewWindowDays = settings.review_window_days ?? 14;
  let canReview = false;
  if (
    req.user.role === 'CUSTOMER' &&
    !review &&
    ['COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID'].includes(appt.status)
  ) {
    const refDate = appt.completed_at ? new Date(appt.completed_at.replace(' ', 'T')) : new Date();
    const diffDays = (Date.now() - refDate.getTime()) / (1000 * 3600 * 24);
    canReview = diffDays <= reviewWindowDays;
  }

  const allowHealth = canViewHealthDeclaration(req.user, appt);
  const { health_declaration_json, ...safeAppt } = appt;

  res.json({
    appointment: allowHealth
      ? {
          ...appt,
          health_declaration: JSON.parse(appt.health_declaration_json || '{}')
        }
      : safeAppt,
    payments,
    review,
    complaint,
    qrData,
    refundPreview,
    canReview
  });
});

router.post('/', authenticate, requireRole('CUSTOMER', 'RECEPTIONIST', 'ADMIN'), async (req, res, next) => {
  try {
    const result = await createAppointmentHold(req.body || {}, req.user);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/confirm-deposit', authenticate, requireRole('RECEPTIONIST', 'ADMIN'), (req, res, next) => {
  try {
    const body = req.body || {};
    if (String(body.method || '').trim().toUpperCase() === 'BANK_AUTO_PHASE2') {
      return res.status(400).json({ error: 'Phương thức thanh toán không hợp lệ' });
    }
    const appointment = confirmDeposit(req.params.id, req.user, body);
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});
router.post('/:id/report-deposit', authenticate, (req, res, next) => {
  try {
    const appointment = reportDepositTransfer(req.params.id, req.user);
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

// Phase 2 Demo helper: simulates automatic bank webhook confirmation
// Phase 2 Demo helper: simulates automatic bank webhook confirmation
router.post('/:id/simulate-bank-confirm', authenticate, (req, res, next) => {
  try {
    if (String(process.env.DEMO_MODE || '').trim().toLowerCase() !== 'true') {
      return res.status(403).json({
        error: 'Chức năng mô phỏng xác nhận cọc đã tắt (chỉ hoạt động khi DEMO_MODE=true)'
      });
    }

    if (!['RECEPTIONIST', 'ADMIN'].includes(req.user.role)) {
      return res.status(403).json({
        error: 'Chỉ lễ tân hoặc quản trị viên mới được phép xác nhận cọc mô phỏng'
      });
    }

    const existing = getAppointmentById(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Không tìm thấy lịch hẹn' });
    }

    const appointment = confirmDeposit(req.params.id, req.user, {
      method: 'BANK_AUTO_PHASE2',
      note: 'Xác nhận cọc tự động từ cổng ngân hàng (DEMO - Phase 2)'
    });
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/reschedule', authenticate, requireRole('CUSTOMER', 'RECEPTIONIST', 'ADMIN'), (req, res, next) => {
  try {
    const appointment = rescheduleAppointment(req.params.id, req.body || {}, req.user);
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/cancel', authenticate, requireRole('CUSTOMER', 'RECEPTIONIST', 'ADMIN'), (req, res, next) => {
  try {
    const { reason, nowOverride } = req.body || {};
    const parsedOverride =
      process.env.NODE_ENV === 'test' && nowOverride ? new Date(nowOverride) : null;
    const validOverride =
      parsedOverride && !Number.isNaN(parsedOverride.getTime()) ? parsedOverride : null;
    const result = cancelAppointment(req.params.id, reason, req.user, {
      nowOverride: validOverride
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/check-in', authenticate, requireRole('RECEPTIONIST', 'ADMIN'), (req, res, next) => {
  try {
    const appointment = checkInAppointment(req.params.id, req.user);
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/no-show', authenticate, requireRole('RECEPTIONIST', 'ADMIN'), (req, res, next) => {
  try {
    const appointment = markNoShow(req.params.id, req.user);
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/start', authenticate, requireRole('TECHNICIAN', 'ADMIN'), (req, res, next) => {
  try {
    const appointment = ktvStartSession(req.params.id, req.body || {}, req.user);
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/safety-reject', authenticate, requireRole('TECHNICIAN', 'ADMIN'), (req, res, next) => {
  try {
    const existing = getAppointmentById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy lịch hẹn' });
    if (req.user.role === 'TECHNICIAN' && existing.technician_id !== req.user.id) {
      return res.status(403).json({ error: 'Lịch hẹn này không thuộc phân công của bạn' });
    }
    const { reason } = req.body || {};
    const result = cancelAppointment(
      req.params.id,
      reason || 'KTV từ chối thực hiện vì chống chỉ định an toàn (BR-06)',
      req.user,
      { safetyRejection: true }
    );
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/complete', authenticate, requireRole('TECHNICIAN', 'ADMIN'), (req, res, next) => {
  try {
    const appointment = ktvCompleteSession(req.params.id, req.body || {}, req.user);
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/customer-confirm', authenticate, requireRole('CUSTOMER', 'ADMIN'), (req, res, next) => {
  try {
    const appointment = customerConfirmCompletion(req.params.id, req.user);
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/collect-payment', authenticate, requireRole('RECEPTIONIST', 'ADMIN'), (req, res, next) => {
  try {
    const body = req.body || {};
    if (String(body.method || '').trim().toUpperCase() === 'BANK_AUTO_PHASE2') {
      return res.status(400).json({ error: 'Phương thức thanh toán không hợp lệ' });
    }
    const appointment = collectRemainingPayment(req.params.id, body, req.user);
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

export default router;
