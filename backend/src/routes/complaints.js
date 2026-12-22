import { Router } from 'express';
import { db, withTransaction } from '../db/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { getAllSettings } from '../services/settingsService.js';
import { logAudit } from '../services/auditService.js';
import { createNotification } from '../services/notificationService.js';
import { BLOCKING_STATUSES, getTodayDateStr, timeToMinutes } from '../services/schedulingService.js';
import { createGiftSessionPackage } from '../services/packageService.js';

const router = Router();

function isValidIsoDate(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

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

router.post('/', authenticate, requireRole('CUSTOMER', 'RECEPTIONIST', 'ADMIN'), (req, res) => {
  const { appointmentId, description, severity = 'MEDIUM', photoUrl = '' } = req.body || {};
  if (!appointmentId || !description?.trim()) {
    return res.status(400).json({ error: 'Vui lòng chọn lịch hẹn gốc và mô tả nội dung khiếu nại' });
  }
  if (!['LOW', 'MEDIUM', 'HIGH'].includes(severity)) {
    return res.status(400).json({ error: 'Mức độ khiếu nại không hợp lệ' });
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

// Valid transition: OPEN -> INSPECTING
router.patch('/:id/assign-inspector', authenticate, requireRole('ADMIN', 'RECEPTIONIST'), (req, res) => {
  const id = Number(req.params.id);
  const { inspectorTechnicianId } = req.body || {};
  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });

  if (complaint.status !== 'OPEN') {
    return res.status(400).json({
      error: `Chỉ được phân công KTV kiểm tra khi phiếu ở trạng thái OPEN (hiện tại: ${complaint.status})`
    });
  }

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

// Valid state: INSPECTING (records inspection notes)
router.patch('/:id/inspect', authenticate, requireRole('TECHNICIAN', 'ADMIN'), (req, res) => {
  const id = Number(req.params.id);
  const { inspectionNotes } = req.body || {};
  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });

  if (complaint.status !== 'INSPECTING') {
    return res.status(400).json({
      error: `Chỉ được ghi nhận kết quả kiểm tra khi phiếu ở trạng thái INSPECTING (hiện tại: ${complaint.status})`
    });
  }
  if (req.user.role === 'TECHNICIAN' && complaint.inspector_technician_id !== req.user.id) {
    return res.status(403).json({ error: 'Bạn không phải KTV được chỉ định kiểm tra phiếu này' });
  }
  if (!inspectionNotes?.trim()) {
    return res.status(400).json({ error: 'Vui lòng nhập ghi chú kết quả kiểm tra' });
  }

  db.prepare(`
    UPDATE complaints
    SET inspection_notes = ?, updated_at = datetime('now','localtime')
    WHERE id = ?
  `).run(inspectionNotes.trim(), id);

  logAudit({
    actor: req.user,
    action: 'SUBMIT_COMPLAINT_INSPECTION',
    entityType: 'COMPLAINT',
    entityId: complaint.ticket_code,
    detail: { inspectionNotes: inspectionNotes.trim() }
  });

  res.json({ complaint: db.prepare('SELECT * FROM complaints WHERE id = ?').get(id) });
});

// Valid transition: INSPECTING (with inspection_notes) -> APPROVED | REJECTED
router.patch('/:id/approve', authenticate, requireRole('ADMIN'), (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { resolutionType, resolutionNote = '', extraCost = 0, refundAmount } = req.body || {};
    if (!['REDO_FREE', 'GIFT_SESSION', 'PARTIAL_REFUND', 'REJECT'].includes(resolutionType)) {
      return res.status(400).json({ error: 'Phương án xử lý không hợp lệ' });
    }
    const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
    if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });

    if (complaint.status !== 'INSPECTING') {
      return res.status(400).json({
        error: `Chỉ được duyệt phương án khi phiếu ở trạng thái INSPECTING (hiện tại: ${complaint.status})`
      });
    }
    if (!complaint.inspector_technician_id || !complaint.inspection_notes?.trim()) {
      return res.status(400).json({
        error: 'Phiếu khiếu nại cần có KTV kiểm tra và ghi nhận kết quả kiểm tra trước khi duyệt'
      });
    }

    const costNum = Number(refundAmount !== undefined ? refundAmount : extraCost || 0);
    if (!Number.isFinite(costNum) || costNum < 0) {
      return res.status(400).json({ error: 'Chi phí phát sinh / số tiền hoàn không hợp lệ' });
    }
    if (resolutionType === 'PARTIAL_REFUND' && costNum <= 0) {
      return res.status(400).json({ error: 'Phương án hoàn tiền một phần (PARTIAL_REFUND) bắt buộc nhập số tiền hoàn > 0' });
    }
    if (resolutionType === 'PARTIAL_REFUND') {
      const origAppt = db.prepare('SELECT total_amount FROM appointments WHERE id = ?').get(complaint.appointment_id);
      if (origAppt && origAppt.total_amount > 0 && costNum > origAppt.total_amount) {
        return res.status(400).json({
          error: `Số tiền hoàn (${Math.round(costNum).toLocaleString('vi-VN')}đ) không được vượt quá giá trị lịch hẹn gốc (${origAppt.total_amount.toLocaleString('vi-VN')}đ)`
        });
      }
    }
    if (resolutionType === 'REJECT' && !resolutionNote.trim()) {
      return res.status(400).json({ error: 'Khi từ chối khiếu nại, quản lý bắt buộc nhập lý do' });
    }

    const nextStatus = resolutionType === 'REJECT' ? 'REJECTED' : 'APPROVED';

    const result = withTransaction(() => {
      let giftPackage = null;
      let finalResolutionNote = resolutionNote.trim();

      if (resolutionType === 'GIFT_SESSION') {
        const origAppt = db.prepare('SELECT service_id FROM appointments WHERE id = ?').get(complaint.appointment_id);
        giftPackage = createGiftSessionPackage({
          customerId: complaint.customer_id,
          serviceId: origAppt.service_id,
          complaintTicketCode: complaint.ticket_code,
          actor: req.user
        });
        const giftLabel = `Đã cấp gói tặng 1 buổi 0đ: ${giftPackage.package_code} (hạn ${giftPackage.expires_at})`;
        finalResolutionNote = finalResolutionNote ? `${finalResolutionNote} — ${giftLabel}` : giftLabel;
      }

      db.prepare(`
        UPDATE complaints
        SET status = ?, resolution_type = ?, resolution_note = ?, extra_cost = ?,
            approved_by = ?, first_responded_at = COALESCE(first_responded_at, datetime('now','localtime')),
            updated_at = datetime('now','localtime')
        WHERE id = ?
      `).run(nextStatus, resolutionType, finalResolutionNote, Math.round(costNum), req.user.id, id);

      if (resolutionType === 'PARTIAL_REFUND') {
        db.prepare(`
          INSERT INTO payments (
            appointment_id, type, amount, method, reference_code, status, confirmed_by, confirmed_at, note
          ) VALUES (?, 'REFUND', ?, 'BANK_TRANSFER', ?, 'CONFIRMED', ?, datetime('now','localtime'), ?)
        `).run(
          complaint.appointment_id,
          Math.round(costNum),
          complaint.ticket_code,
          req.user.id,
          `Hoàn tiền một phần theo phiếu khiếu nại ${complaint.ticket_code}: ${finalResolutionNote || 'Đã duyệt'}`
        );
      }

      logAudit({
        actor: req.user,
        action: 'APPROVE_COMPLAINT_RESOLUTION',
        entityType: 'COMPLAINT',
        entityId: complaint.ticket_code,
        detail: {
          resolutionType,
          extraCost: Math.round(costNum),
          giftPackageCode: giftPackage ? giftPackage.package_code : null
        }
      });

      return {
        complaint: db.prepare('SELECT * FROM complaints WHERE id = ?').get(id),
        giftPackage
      };
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Valid transition: APPROVED (REDO_FREE) -> WARRANTY_BOOKED
router.post('/:id/warranty-booking', authenticate, requireRole('ADMIN', 'RECEPTIONIST'), (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { date, startMinute, technicianId } = req.body || {};
    const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
    if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });
    if (complaint.status !== 'APPROVED') {
      return res.status(400).json({ error: 'Phiếu khiếu nại cần được Quản lý duyệt phương án trước khi tạo lịch bảo hành' });
    }
    if (complaint.resolution_type !== 'REDO_FREE') {
      return res.status(400).json({
        error: `Phương án ${complaint.resolution_type} không áp dụng tạo lịch bảo hành trực tiếp (GIFT_SESSION đã cấp sẵn buổi tặng trong gói của khách)`
      });
    }
    if (!isValidIsoDate(date)) {
      return res.status(400).json({ error: 'Ngày đặt lịch bảo hành không hợp lệ (định dạng YYYY-MM-DD)' });
    }
    if (date < getTodayDateStr()) {
      return res.status(400).json({ error: 'Ngày đặt lịch bảo hành không được ở trong quá khứ' });
    }
    const start = Number(startMinute);
    if (!Number.isInteger(start) || start < 0 || start >= 24 * 60) {
      return res.status(400).json({ error: 'Khung giờ bắt đầu lịch bảo hành không hợp lệ' });
    }

    const origAppt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(complaint.appointment_id);
    const service = db.prepare('SELECT * FROM services WHERE id = ?').get(origAppt.service_id);
    const settings = getAllSettings();
    const cleanup = settings.cleanup_minutes ?? 15;
    const end = start + service.duration_minutes;
    const blockedEnd = end + cleanup;
    const [y, m, d] = date.split('-').map(Number);
    const dow = new Date(y, m - 1, d).getDay();

    const warrantyAppt = withTransaction(() => {
      const ktvId = Number(technicianId || complaint.inspector_technician_id || complaint.original_technician_id);
      const hasSkill = db
        .prepare('SELECT 1 FROM technician_skills WHERE technician_id = ? AND service_id = ?')
        .get(ktvId, service.id);
      if (!hasSkill) {
        const err = new Error('KTV được chọn không có kỹ năng thực hiện dịch vụ bảo hành này');
        err.status = 400;
        throw err;
      }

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

      const rooms = db
        .prepare(
          service.room_type === 'DOUBLE'
            ? `SELECT * FROM rooms WHERE is_active = 1 AND room_type = 'DOUBLE' ORDER BY id`
            : `SELECT * FROM rooms WHERE is_active = 1 ORDER BY CASE WHEN room_type = 'SINGLE' THEN 0 ELSE 1 END, id`
        )
        .all();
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
  } catch (err) {
    next(err);
  }
});

// Valid transition: WARRANTY_BOOKED | APPROVED (PARTIAL_REFUND) | REJECTED -> RESOLVED
// Only owning CUSTOMER or ADMIN
router.patch('/:id/customer-confirm', authenticate, requireRole('CUSTOMER', 'ADMIN'), (req, res) => {
  const id = Number(req.params.id);
  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });
  if (req.user.role === 'CUSTOMER' && complaint.customer_id !== req.user.id) {
    return res.status(403).json({ error: 'Không có quyền xác nhận phiếu này' });
  }

  const canClose =
    complaint.status === 'WARRANTY_BOOKED' ||
    complaint.status === 'REJECTED' ||
    (complaint.status === 'APPROVED' && ['PARTIAL_REFUND', 'GIFT_SESSION'].includes(complaint.resolution_type));

  if (!canClose) {
    return res.status(400).json({
      error: `Không thể xác nhận đóng phiếu ở trạng thái ${complaint.status}${
        complaint.status === 'APPROVED' ? ' (cần tạo lịch bảo hành trước)' : ''
      }`
    });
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
