import { Router } from 'express';
import { db, withTransaction } from '../db/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { getAllSettings } from '../services/settingsService.js';
import { logAudit } from '../services/auditService.js';
import { createNotification } from '../services/notificationService.js';
import { BLOCKING_STATUSES, timeToMinutes } from '../services/schedulingService.js';

const router = Router();

router.get('/', authenticate, (req, res) => {
  let sql = `
    SELECT c.*,
           a.booking_code, a.appointment_date,
           s.name AS service_name, s.id AS service_id,
           cu.full_name AS customer_name, cu.phone AS customer_phone,
           ot.full_name AS original_technician_name,
           it.full_name AS inspector_technician_name,
           wa.booking_code AS warranty_booking_code
    FROM complaints c
    JOIN appointments a ON a.id = c.appointment_id
    JOIN services s ON s.id = a.service_id
    JOIN users cu ON cu.id = c.customer_id
    JOIN users ot ON ot.id = c.original_technician_id
    LEFT JOIN users it ON it.id = c.inspector_technician_id
    LEFT JOIN appointments wa ON wa.id = c.warranty_appointment_id
    WHERE 1=1
  `;
  const params = [];
  if (req.user.role === 'CUSTOMER') {
    sql += ' AND c.customer_id = ?';
    params.push(req.user.id);
  } else if (req.user.role === 'TECHNICIAN') {
    sql += ' AND c.inspector_technician_id = ?';
    params.push(req.user.id);
  }
  sql += ' ORDER BY c.id DESC';
  res.json({ complaints: db.prepare(sql).all(...params) });
});

router.post('/', authenticate, (req, res) => {
  const { appointmentId, description, severity = 'MEDIUM', photoUrl = '' } = req.body || {};
  if (!appointmentId || !description?.trim()) {
    return res.status(400).json({ error: 'Vui lòng chọn lịch hẹn gốc và mô tả nội dung khiếu nại' });
  }

  const appt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(Number(appointmentId));
  if (!appt) return res.status(404).json({ error: 'Không tìm thấy lịch hẹn gốc' });

  if (req.user.role === 'CUSTOMER' && appt.customer_id !== req.user.id) {
    return res.status(403).json({ error: 'Bạn không có quyền gửi khiếu nại cho lịch hẹn này' });
  }
  if (!['COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID'].includes(appt.status)) {
    return res.status(400).json({ error: 'Chỉ gửi khiếu nại cho lịch hẹn đã thực hiện xong' });
  }

  // BR-09: within 7 days of completed service
  const settings = getAllSettings();
  const maxDays = settings.complaint_window_days ?? 7;
  const refDate = appt.completed_at ? new Date(appt.completed_at.replace(' ', 'T')) : new Date(appt.appointment_date);
  const diffDays = (Date.now() - refDate.getTime()) / (1000 * 3600 * 24);
  if (diffDays > maxDays) {
    return res.status(400).json({ error: `Đã quá thời hạn ${maxDays} ngày kể từ ngày làm dịch vụ để gửi phiếu khiếu nại (BR-09)` });
  }

  const ticketCode = `KN-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  const info = db
    .prepare(
      `INSERT INTO complaints (
        ticket_code, appointment_id, customer_id, created_by, description, severity, photo_url,
        status, original_technician_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)`
    )
    .run(ticketCode, appt.id, appt.customer_id, req.user.id, description.trim(), severity, photoUrl, appt.technician_id);

  logAudit({
    actor: req.user,
    action: 'CREATE_COMPLAINT',
    entityType: 'COMPLAINT',
    entityId: ticketCode,
    detail: { bookingCode: appt.booking_code, severity }
  });

  createNotification({
    channel: 'INTERNAL',
    recipientRole: 'ADMIN',
    title: `Phiếu khiếu nại mới (${ticketCode})`,
    message: `Lịch ${appt.booking_code} vừa phát sinh khiếu nại mức ${severity}. Cần chỉ định KTV kiểm tra trong 24h.`,
    bookingCode: appt.booking_code,
    pushTelegram: true
  });

  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ complaint });
});

router.patch('/:id/assign-inspector', authenticate, requireRole('ADMIN', 'RECEPTIONIST'), (req, res) => {
  const id = Number(req.params.id);
  const { inspectorTechnicianId } = req.body || {};
  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });

  const inspectorId = Number(inspectorTechnicianId);
  if (!inspectorId) return res.status(400).json({ error: 'Vui lòng chọn KTV kiểm tra' });

  // BR-09: KTV kiểm tra khiếu nại phải khác KTV thực hiện buổi gốc!
  if (inspectorId === complaint.original_technician_id) {
    return res.status(400).json({
      error: 'KTV kiểm tra khiếu nại phải khác KTV đã thực hiện buổi làm gốc (BR-09)'
    });
  }

  const tech = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'TECHNICIAN' AND is_active = 1`).get(inspectorId);
  if (!tech) return res.status(404).json({ error: 'Không tìm thấy KTV kiểm tra hợp lệ' });

  db.prepare(`
    UPDATE complaints
    SET inspector_technician_id = ?, status = 'INSPECTING',
        first_responded_at = COALESCE(first_responded_at, datetime('now','localtime')),
        updated_at = datetime('now','localtime')
    WHERE id = ?
  `).run(inspectorId, id);

  logAudit({
    actor: req.user,
    action: 'ASSIGN_COMPLAINT_INSPECTOR',
    entityType: 'COMPLAINT',
    entityId: complaint.ticket_code,
    detail: { inspectorId, inspectorName: tech.full_name }
  });

  createNotification({
    channel: 'INTERNAL',
    recipientRole: 'TECHNICIAN',
    recipientUserId: inspectorId,
    title: `Phân công kiểm tra khiếu nại ${complaint.ticket_code}`,
    message: `Bạn được chỉ định kiểm tra phản hồi khách hàng cho phiếu ${complaint.ticket_code}.`,
    bookingCode: complaint.ticket_code
  });

  res.json({ complaint: db.prepare('SELECT * FROM complaints WHERE id = ?').get(id) });
});

router.patch('/:id/inspect', authenticate, requireRole('TECHNICIAN', 'ADMIN'), (req, res) => {
  const id = Number(req.params.id);
  const { inspectionNotes } = req.body || {};
  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });
  if (req.user.role === 'TECHNICIAN' && complaint.inspector_technician_id !== req.user.id) {
    return res.status(403).json({ error: 'Bạn không phải KTV được chỉ định kiểm tra phiếu này' });
  }

  db.prepare(`
    UPDATE complaints
    SET inspection_notes = ?, updated_at = datetime('now','localtime')
    WHERE id = ?
  `).run(inspectionNotes || '', id);

  logAudit({
    actor: req.user,
    action: 'SUBMIT_COMPLAINT_INSPECTION',
    entityType: 'COMPLAINT',
    entityId: complaint.ticket_code,
    detail: { inspectionNotes }
  });

  res.json({ complaint: db.prepare('SELECT * FROM complaints WHERE id = ?').get(id) });
});

router.patch('/:id/approve', authenticate, requireRole('ADMIN'), (req, res) => {
  const id = Number(req.params.id);
  const { resolutionType, resolutionNote = '', extraCost = 0 } = req.body || {};
  if (!['REDO_FREE', 'GIFT_SESSION', 'PARTIAL_REFUND', 'REJECT'].includes(resolutionType)) {
    return res.status(400).json({ error: 'Phương án xử lý không hợp lệ' });
  }
  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });

  const nextStatus = resolutionType === 'REJECT' ? 'REJECTED' : 'APPROVED';
  db.prepare(`
    UPDATE complaints
    SET status = ?, resolution_type = ?, resolution_note = ?, extra_cost = ?,
        approved_by = ?, first_responded_at = COALESCE(first_responded_at, datetime('now','localtime')),
        updated_at = datetime('now','localtime')
    WHERE id = ?
  `).run(nextStatus, resolutionType, resolutionNote, Number(extraCost || 0), req.user.id, id);

  logAudit({
    actor: req.user,
    action: 'APPROVE_COMPLAINT_RESOLUTION',
    entityType: 'COMPLAINT',
    entityId: complaint.ticket_code,
    detail: { resolutionType, extraCost }
  });

  res.json({ complaint: db.prepare('SELECT * FROM complaints WHERE id = ?').get(id) });
});

router.post('/:id/warranty-booking', authenticate, requireRole('ADMIN', 'RECEPTIONIST'), (req, res) => {
  const id = Number(req.params.id);
  const { date, startMinute, technicianId } = req.body || {};
  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });
  if (complaint.status !== 'APPROVED') {
    return res.status(400).json({ error: 'Phiếu khiếu nại cần được Quản lý duyệt phương án trước khi tạo lịch bảo hành' });
  }

  const origAppt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(complaint.appointment_id);
  const service = db.prepare('SELECT * FROM services WHERE id = ?').get(origAppt.service_id);
  const settings = getAllSettings();
  const cleanup = settings.cleanup_minutes ?? 15;
  const start = Number(startMinute);
  const end = start + service.duration_minutes;
  const blockedEnd = end + cleanup;
  const [y, m, d] = date.split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay();

  const warrantyAppt = withTransaction(() => {
    const ktvId = Number(technicianId || complaint.inspector_technician_id || complaint.original_technician_id);
    const shift = db
      .prepare('SELECT * FROM technician_shifts WHERE technician_id = ? AND day_of_week = ? AND is_active = 1')
      .get(ktvId, dow);
    if (!shift || start < timeToMinutes(shift.start_time) || blockedEnd > timeToMinutes(shift.end_time)) {
      const err = new Error('KTV không có ca làm ở khung giờ bảo hành đã chọn');
      err.status = 400;
      throw err;
    }

    const placeholders = BLOCKING_STATUSES.map(() => '?').join(',');
    const busyTech = db
      .prepare(
        `SELECT 1 FROM appointments WHERE technician_id = ? AND appointment_date = ? AND status IN (${placeholders}) AND start_minute < ? AND blocked_end_minute > ?`
      )
      .get(ktvId, date, ...BLOCKING_STATUSES, blockedEnd, start);
    if (busyTech) {
      const err = new Error('KTV đã có lịch trùng trong khung giờ này');
      err.status = 409;
      throw err;
    }

    const rooms = db.prepare('SELECT * FROM rooms WHERE is_active = 1 ORDER BY id').all();
    const room = rooms.find(
      (r) =>
        !db
          .prepare(
            `SELECT 1 FROM appointments WHERE room_id = ? AND appointment_date = ? AND status IN (${placeholders}) AND start_minute < ? AND blocked_end_minute > ?`
          )
          .get(r.id, date, ...BLOCKING_STATUSES, blockedEnd, start)
    );
    if (!room) {
      const err = new Error('Không còn phòng trống trong khung giờ này');
      err.status = 409;
      throw err;
    }

    const bookingCode = `BH-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const info = db
      .prepare(
        `INSERT INTO appointments (
          booking_code, customer_id, service_id, technician_id, room_id,
          appointment_date, start_minute, end_minute, blocked_end_minute, status,
          appointment_type, complaint_id, total_amount, deposit_required, deposit_paid,
          remaining_amount, payment_mode, health_declaration_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', 'WARRANTY', ?, 0, 0, 0, 0, 'WARRANTY', ?)`
      )
      .run(
        bookingCode,
        complaint.customer_id,
        service.id,
        ktvId,
        room.id,
        date,
        start,
        end,
        blockedEnd,
        complaint.id,
        origAppt.health_declaration_json
      );

    db.prepare(`
      UPDATE complaints
      SET status = 'WARRANTY_BOOKED', warranty_appointment_id = ?, updated_at = datetime('now','localtime')
      WHERE id = ?
    `).run(info.lastInsertRowid, complaint.id);

    logAudit({
      actor: req.user,
      action: 'CREATE_WARRANTY_APPOINTMENT',
      entityType: 'COMPLAINT',
      entityId: complaint.ticket_code,
      detail: { warrantyBookingCode: bookingCode, date, start }
    });

    return db.prepare('SELECT * FROM appointments WHERE id = ?').get(info.lastInsertRowid);
  });

  res.status(201).json({ warrantyAppointment: warrantyAppt });
});

router.patch('/:id/customer-confirm', authenticate, (req, res) => {
  const id = Number(req.params.id);
  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });
  if (req.user.role === 'CUSTOMER' && complaint.customer_id !== req.user.id) {
    return res.status(403).json({ error: 'Không có quyền xác nhận phiếu này' });
  }

  db.prepare(`
    UPDATE complaints
    SET status = 'RESOLVED', customer_confirmed = 1, customer_confirmed_at = datetime('now','localtime'),
        updated_at = datetime('now','localtime')
    WHERE id = ?
  `).run(id);

  logAudit({
    actor: req.user,
    action: 'CLOSE_COMPLAINT',
    entityType: 'COMPLAINT',
    entityId: complaint.ticket_code,
    detail: {}
  });

  res.json({ complaint: db.prepare('SELECT * FROM complaints WHERE id = ?').get(id) });
});

export default router;
