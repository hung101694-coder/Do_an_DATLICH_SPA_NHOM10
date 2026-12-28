import { Router } from 'express';
import { db } from '../db/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/security.js';
import { reportDepositTransfer } from '../services/appointmentService.js';
import {
  buildPaymentQrData,
  createAppointmentHold,
  expireOverdueHolds,
  getAvailabilitySummary,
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

function maskPhone(phone) {
  const s = String(phone || '').trim();
  if (s.length <= 4) return '***';
  return `${s.slice(0, 3)}***${s.slice(-3)}`;
}

/**
 * S-04: Lọc dữ liệu sức khỏe trực tiếp & gián tiếp theo đúng vai trò:
 * - Xóa health_declaration_json / health_declaration nếu không có quyền xem.
 * - Ẩn ktv_safety_note, ktv_session_notes đối với RECEPTIONIST và ADMIN (chỉ Khách & KTV phụ trách thấy).
 * - Trên Cổng KTV: với lịch đã đóng quá 24 giờ / đã hủy, che SĐT & email khách cũ.
 */
function sanitizeAppointmentRow(user, row) {
  if (!row) return row;
  const allowHealth = canViewHealthDeclaration(user, row);
  const copy = { ...row };

  if (!allowHealth) {
    delete copy.health_declaration_json;
    delete copy.health_declaration;
  }

  if (user?.role === 'RECEPTIONIST' || user?.role === 'ADMIN') {
    copy.ktv_safety_note = '';
    copy.ktv_session_notes = '';
  }

  if (user?.role === 'TECHNICIAN' && !allowHealth) {
    if (copy.customer_phone) copy.customer_phone = maskPhone(copy.customer_phone);
    if (copy.customer_email) copy.customer_email = '***';
  }

  return copy;
}

const router = Router();

// Lớp chặn chung (FR-07 / NFR-02): mọi phản hồi có `appointment` đều phải lọc hồ sơ sức khỏe
router.use((req, res, next) => {
  const sendJson = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body === 'object' && body.appointment) {
      return sendJson({ ...body, appointment: sanitizeAppointmentRow(req.user, body.appointment) });
    }
    return sendJson(body);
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

router.get('/availability-summary', (req, res, next) => {
  try {
    const { serviceId, days = 7, technicianId } = req.query;
    if (!serviceId) {
      return res.status(400).json({ error: 'Thiếu tham số serviceId' });
    }
    const result = getAvailabilitySummary({
      serviceId,
      days,
      technicianId: technicianId || null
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
  const limit = Math.min(500, Math.max(1, Number(req.query.limit || 200)));
  const offset = Math.max(0, Number(req.query.offset || 0));

  let whereSql = ' WHERE 1=1';
  const params = [];

  if (req.user.role === 'CUSTOMER') {
    whereSql += ' AND a.customer_id = ?';
    params.push(req.user.id);
  } else if (req.user.role === 'TECHNICIAN') {
    whereSql += ' AND a.technician_id = ?';
    params.push(req.user.id);
  }

  if (status && status !== 'ALL') {
    whereSql += ' AND a.status = ?';
    params.push(status);
  }
  if (date) {
    whereSql += ' AND a.appointment_date = ?';
    params.push(date);
  }
  if (search?.trim()) {
    whereSql += ' AND (a.booking_code LIKE ? OR c.full_name LIKE ? OR c.phone LIKE ? OR s.name LIKE ?)';
    const like = `%${search.trim()}%`;
    params.push(like, like, like, like);
  }

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       JOIN users c ON c.id = a.customer_id
       ${whereSql}`
    )
    .get(...params);

  // U-01: Lấy đầy đủ t.full_name AS technician_name để hiển thị tên KTV trên Cổng Khách hàng & Lễ tân
  const sql = `
    SELECT a.*,
           s.name AS service_name, s.code AS service_code, s.duration_minutes, s.category AS service_category,
           s.contraindications AS service_contraindications,
           c.full_name AS customer_name, c.phone AS customer_phone, c.email AS customer_email,
           t.full_name AS technician_name,
           r.name AS room_name, r.code AS room_code,
           (SELECT id FROM reviews rv WHERE rv.appointment_id = a.id LIMIT 1) AS review_id
    FROM appointments a
    JOIN services s ON s.id = a.service_id
    JOIN users c ON c.id = a.customer_id
    JOIN users t ON t.id = a.technician_id
    JOIN rooms r ON r.id = a.room_id
    ${whereSql}
    ORDER BY a.appointment_date DESC, a.start_minute DESC, a.id DESC
    LIMIT ? OFFSET ?
  `;

  const rows = db
    .prepare(sql)
    .all(...params, limit, offset)
    .map((row) => sanitizeAppointmentRow(req.user, row));

  res.json({
    appointments: rows,
    total: totalRow.cnt,
    limit,
    offset
  });
});

router.get(
  '/:id',
  authenticate,
  asyncHandler(async (req, res) => {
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
        ? await buildPaymentQrData({
            bookingCode: appt.booking_code,
            amount: appt.deposit_required,
            holdExpiresAt: appt.hold_expires_at
          })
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
    const appointmentPayload = allowHealth
      ? {
          ...appt,
          health_declaration: JSON.parse(appt.health_declaration_json || '{}')
        }
      : appt;

    res.json({
      appointment: sanitizeAppointmentRow(req.user, appointmentPayload),
      payments,
      review,
      complaint,
      qrData,
      refundPreview,
      canReview
    });
  })
);

router.post(
  '/',
  authenticate,
  requireRole('CUSTOMER', 'RECEPTIONIST', 'ADMIN'),
  asyncHandler(async (req, res) => {
    const result = await createAppointmentHold(req.body || {}, req.user);
    res.status(201).json(result);
  })
);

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
