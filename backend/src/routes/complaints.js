import { Router } from 'express';
import { db, withTransaction } from '../db/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { getAllSettings } from '../services/settingsService.js';
import { logAudit } from '../services/auditService.js';
import { createNotification } from '../services/notificationService.js';
import { createGiftSessionPackage } from '../services/packageService.js';
import {
  BLOCKING_STATUSES,
  CONTRAINDICATION_LABELS,
  findMatchedContraindications,
  timeToMinutes
} from '../services/schedulingService.js';

const router = Router();

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function parseValidDate(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    return null;
  }
  const clean = dateStr.trim();
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
    return null;
  }
  return { clean, dow: dt.getDay() };
}

// S-05: Chỉ cho phép photoUrl rỗng hoặc URL hợp lệ có giao thức http:// hoặc https:// (chặn javascript: XSS)
function validateSafePhotoUrl(photoUrl) {
  const raw = String(photoUrl ?? '').trim();
  if (!raw) return '';
  if (raw.length > 1000) {
    throw httpError(400, 'Đường dẫn ảnh minh họa quá dài (tối đa 1000 ký tự)');
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw httpError(400, 'Đường dẫn ảnh minh họa chỉ chấp nhận giao thức http:// hoặc https://');
    }
    return parsed.toString();
  } catch (err) {
    if (err.status) throw err;
    throw httpError(400, 'Đường dẫn ảnh minh họa không hợp lệ (chỉ chấp nhận URL http:// hoặc https://)');
  }
}

router.get('/', authenticate, (req, res) => {
  let sql = `
    SELECT c.*,
           a.booking_code, a.appointment_date,
           s.name AS service_name, s.id AS service_id,
           cu.full_name AS customer_name, cu.phone AS customer_phone,
           ot.full_name AS original_technician_name,
           it.full_name AS inspector_technician_name,
           wa.booking_code AS warranty_booking_code,
           (SELECT p.amount FROM payments p
            WHERE p.appointment_id = c.appointment_id
              AND p.type = 'REFUND'
              AND p.reference_code = 'REFUND-' || c.ticket_code
            ORDER BY p.id DESC LIMIT 1) AS refund_payment_amount,
           (SELECT cp.package_code FROM customer_packages cp
            WHERE cp.package_code = 'GIFT-' || c.ticket_code
            LIMIT 1) AS gift_package_code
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

router.post('/', authenticate, requireRole('CUSTOMER'), (req, res, next) => {
  try {
    const { appointmentId, description, severity = 'MEDIUM', photoUrl = '' } = req.body || {};
    if (!appointmentId || !description?.trim()) {
      return res.status(400).json({ error: 'Vui lòng chọn lịch hẹn gốc và mô tả nội dung khiếu nại' });
    }
    if (!['LOW', 'MEDIUM', 'HIGH'].includes(severity)) {
      return res.status(400).json({ error: 'Mức độ khiếu nại không hợp lệ (LOW, MEDIUM, HIGH)' });
    }

    const safePhotoUrl = validateSafePhotoUrl(photoUrl);

    const appt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(Number(appointmentId));
    if (!appt) return res.status(404).json({ error: 'Không tìm thấy lịch hẹn gốc' });

    if (appt.customer_id !== req.user.id) {
      return res.status(403).json({ error: 'Bạn không có quyền gửi khiếu nại cho lịch hẹn này' });
    }
    if (!['COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID'].includes(appt.status)) {
      return res.status(400).json({ error: 'Chỉ gửi khiếu nại cho lịch hẹn đã thực hiện xong' });
    }

    // B-02: Chặn tạo phiếu khiếu nại trùng trên cùng 1 lịch hẹn nếu đã có phiếu chưa bị từ chối
    const existingActiveOrResolved = db
      .prepare(
        `SELECT id, ticket_code, status FROM complaints
         WHERE appointment_id = ? AND status != 'REJECTED'
         ORDER BY id DESC LIMIT 1`
      )
      .get(appt.id);
    if (existingActiveOrResolved) {
      return res.status(409).json({
        error: `Lịch hẹn này đã có phiếu khiếu nại (${existingActiveOrResolved.ticket_code} — ${existingActiveOrResolved.status}), không thể gửi trùng`
      });
    }

    // BR-09: within 7 days of completed service
    const settings = getAllSettings();
    const maxDays = settings.complaint_window_days ?? 7;
    const refDate = appt.completed_at ? new Date(appt.completed_at.replace(' ', 'T')) : new Date(appt.appointment_date);
    const diffDays = (Date.now() - refDate.getTime()) / (1000 * 3600 * 24);
    if (diffDays > maxDays) {
      return res.status(400).json({
        error: `Đã quá thời hạn ${maxDays} ngày kể từ ngày làm dịch vụ để gửi phiếu khiếu nại (BR-09)`
      });
    }

    let ticketCode = `KN-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    while (db.prepare('SELECT 1 FROM complaints WHERE ticket_code = ?').get(ticketCode)) {
      ticketCode = `KN-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    }

    const info = db
      .prepare(
        `INSERT INTO complaints (
          ticket_code, appointment_id, customer_id, created_by, description, severity, photo_url,
          status, original_technician_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)`
      )
      .run(ticketCode, appt.id, appt.customer_id, req.user.id, description.trim(), severity, safePhotoUrl, appt.technician_id);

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
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/assign-inspector', authenticate, requireRole('ADMIN', 'RECEPTIONIST'), (req, res) => {
  const id = Number(req.params.id);
  const { inspectorTechnicianId } = req.body || {};
  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });

  if (!['OPEN', 'INSPECTING'].includes(complaint.status)) {
    return res.status(400).json({
      error: `Không thể phân công KTV kiểm tra khi phiếu khiếu nại đang ở trạng thái ${complaint.status}`
    });
  }

  const inspectorId = Number(inspectorTechnicianId);
  if (!Number.isInteger(inspectorId) || inspectorId <= 0) {
    return res.status(400).json({ error: 'Vui lòng chọn KTV kiểm tra' });
  }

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
    SET inspection_notes = CASE WHEN inspector_technician_id = ? THEN inspection_notes ELSE '' END,
        inspector_technician_id = ?, status = 'INSPECTING',
        first_responded_at = COALESCE(first_responded_at, datetime('now','localtime')),
        updated_at = datetime('now','localtime')
    WHERE id = ?
  `).run(inspectorId, inspectorId, id);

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

  if (complaint.status !== 'INSPECTING') {
    return res.status(400).json({
      error: `Chỉ có thể cập nhật kết quả kiểm tra khi phiếu đang ở trạng thái INSPECTING (hiện tại: ${complaint.status})`
    });
  }

  if (req.user.role === 'TECHNICIAN' && complaint.inspector_technician_id !== req.user.id) {
    return res.status(403).json({ error: 'Bạn không phải KTV được chỉ định kiểm tra phiếu này' });
  }
  if (!String(inspectionNotes || '').trim()) {
    return res.status(400).json({ error: 'Vui lòng nhập kết quả kiểm tra' });
  }

  db.prepare(`
    UPDATE complaints
    SET inspection_notes = ?, updated_at = datetime('now','localtime')
    WHERE id = ?
  `).run(String(inspectionNotes).trim(), id);

  logAudit({
    actor: req.user,
    action: 'SUBMIT_COMPLAINT_INSPECTION',
    entityType: 'COMPLAINT',
    entityId: complaint.ticket_code,
    detail: { hasNotes: true }
  });

  res.json({ complaint: db.prepare('SELECT * FROM complaints WHERE id = ?').get(id) });
});

router.patch('/:id/approve', authenticate, requireRole('ADMIN'), (req, res, next) => {
  const id = Number(req.params.id);
  const {
    resolutionType,
    resolutionNote = '',
    extraCost = 0,
    refundAmount,
    refundMethod = 'VIETQR',
    giftSessions = 1
  } = req.body || {};

  if (!['REDO_FREE', 'GIFT_SESSION', 'PARTIAL_REFUND', 'REJECT'].includes(resolutionType)) {
    return res.status(400).json({ error: 'Phương án xử lý không hợp lệ' });
  }
  if (resolutionType === 'REJECT' && !String(resolutionNote || '').trim()) {
    return res.status(400).json({ error: 'Khi từ chối khiếu nại, quản lý bắt buộc nhập lý do' });
  }

  try {
    const result = withTransaction(() => {
      const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
      if (!complaint) throw httpError(404, 'Không tìm thấy phiếu khiếu nại');

      if (complaint.status !== 'INSPECTING') {
        throw httpError(
          400,
          `Chỉ được duyệt khiếu nại sau khi KTV kiểm tra (trạng thái hiện tại: ${complaint.status})`
        );
      }
      if (!String(complaint.inspection_notes || '').trim()) {
        throw httpError(400, 'KTV phải gửi kết quả kiểm tra trước khi Admin duyệt phương án xử lý');
      }

      const origAppt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(complaint.appointment_id);
      if (!origAppt) throw httpError(404, 'Không tìm thấy lịch hẹn gốc của phiếu khiếu nại');
      const service = db.prepare('SELECT * FROM services WHERE id = ?').get(origAppt.service_id);
      if (!service) throw httpError(404, 'Không tìm thấy dịch vụ của lịch hẹn gốc');

      const nextStatus = resolutionType === 'REJECT' ? 'REJECTED' : 'APPROVED';
      let recordedExtraCost = Number(extraCost || 0);
      if (!Number.isFinite(recordedExtraCost) || recordedExtraCost < 0) {
        throw httpError(400, 'Chi phí phát sinh / số tiền hoàn không hợp lệ');
      }

      let refundPayment = null;
      let giftPackage = null;

      if (resolutionType === 'PARTIAL_REFUND') {
        const rawRefund = refundAmount !== undefined && refundAmount !== '' ? refundAmount : extraCost;
        const refundAmt = Math.round(Number(rawRefund));
        if (!Number.isFinite(refundAmt) || refundAmt <= 0) {
          throw httpError(400, 'Phương án hoàn tiền một phần (PARTIAL_REFUND) yêu cầu nhập số tiền hoàn lớn hơn 0');
        }

        // B-02: Trần hoàn tiền chỉ dựa trên tổng tiền THỰC THU đã CONFIRMED trừ tổng tiền đã REFUND của chính lịch hẹn gốc
        const payStats = db
          .prepare(
            `SELECT
               COALESCE(SUM(CASE WHEN type != 'REFUND' THEN amount ELSE 0 END), 0) AS total_paid,
               COALESCE(SUM(CASE WHEN type = 'REFUND' THEN amount ELSE 0 END), 0) AS total_refunded
             FROM payments
             WHERE appointment_id = ? AND status = 'CONFIRMED'`
          )
          .get(origAppt.id);

        const maxRefundable = Math.max(0, payStats.total_paid - payStats.total_refunded);
        if (maxRefundable <= 0) {
          throw httpError(
            400,
            'Lịch hẹn gốc chưa phát sinh khoản thu thực tế nào (0đ / gói / bảo hành) nên không thể hoàn tiền'
          );
        }
        if (refundAmt > maxRefundable) {
          throw httpError(
            400,
            `Số tiền hoàn (${refundAmt.toLocaleString('vi-VN')}đ) vượt quá số tiền thực thu còn có thể hoàn (${maxRefundable.toLocaleString('vi-VN')}đ)`
          );
        }

        // B-07: Nếu lịch gốc thanh toán bằng mô phỏng BANK_AUTO_PHASE2 thì khoản hoàn cũng gắn BANK_AUTO_PHASE2 để không lệch âm doanh thu thật
        const demoDeposit = db
          .prepare(
            `SELECT 1 FROM payments
             WHERE appointment_id = ?
               AND type != 'REFUND'
               AND status = 'CONFIRMED'
               AND method = 'BANK_AUTO_PHASE2'
             LIMIT 1`
          )
          .get(origAppt.id);
        const effectiveMethod = demoDeposit
          ? 'BANK_AUTO_PHASE2'
          : String(refundMethod || 'VIETQR').trim() || 'VIETQR';

        const refCode = `REFUND-${complaint.ticket_code}`;
        const payInfo = db
          .prepare(
            `INSERT INTO payments (
              appointment_id, customer_package_id, type, amount, method,
              reference_code, status, confirmed_by, confirmed_at, note
            ) VALUES (?, ?, 'REFUND', ?, ?, ?, 'CONFIRMED', ?, datetime('now','localtime'), ?)`
          )
          .run(
            origAppt.id,
            origAppt.customer_package_id || null,
            refundAmt,
            effectiveMethod,
            refCode,
            req.user.id,
            `Hoàn tiền một phần theo khiếu nại ${complaint.ticket_code}${resolutionNote ? `: ${resolutionNote}` : ''}`
          );

        db.prepare(
          `UPDATE appointments
           SET refund_amount = COALESCE(refund_amount, 0) + ?,
               updated_at = datetime('now','localtime')
           WHERE id = ?`
        ).run(refundAmt, origAppt.id);

        recordedExtraCost = refundAmt;
        refundPayment = db.prepare('SELECT * FROM payments WHERE id = ?').get(payInfo.lastInsertRowid);
      } else if (resolutionType === 'GIFT_SESSION') {
        // C-01: Gọi hàm dùng chung createGiftSessionPackage trong packageService.js (khử trùng lặp SQL)
        giftPackage = createGiftSessionPackage({
          customerId: complaint.customer_id,
          serviceId: service.id,
          complaintTicketCode: complaint.ticket_code,
          giftSessions,
          actor: req.user
        });
      }

      db.prepare(`
        UPDATE complaints
        SET status = ?, resolution_type = ?, resolution_note = ?, extra_cost = ?,
            approved_by = ?, first_responded_at = COALESCE(first_responded_at, datetime('now','localtime')),
            updated_at = datetime('now','localtime')
        WHERE id = ?
      `).run(nextStatus, resolutionType, String(resolutionNote || '').trim(), recordedExtraCost, req.user.id, id);

      logAudit({
        actor: req.user,
        action: 'APPROVE_COMPLAINT_RESOLUTION',
        entityType: 'COMPLAINT',
        entityId: complaint.ticket_code,
        detail: {
          resolutionType,
          extraCost: recordedExtraCost,
          refundPaymentId: refundPayment?.id || null,
          giftPackageCode: giftPackage?.package_code || null
        }
      });

      if (resolutionType === 'PARTIAL_REFUND' && refundPayment) {
        createNotification({
          channel: 'INTERNAL',
          recipientRole: 'CUSTOMER',
          recipientUserId: complaint.customer_id,
          title: `Đã duyệt hoàn tiền cho khiếu nại ${complaint.ticket_code}`,
          message: `Sen Việt Spa đã tạo giao dịch hoàn tiền ${refundPayment.amount.toLocaleString('vi-VN')}đ (mã ${refundPayment.reference_code}).`,
          bookingCode: origAppt.booking_code
        });
      } else if (resolutionType === 'REJECT') {
        createNotification({
          channel: 'INTERNAL',
          recipientRole: 'CUSTOMER',
          recipientUserId: complaint.customer_id,
          title: `Kết quả phản hồi phiếu khiếu nại ${complaint.ticket_code}`,
          message: `Phiếu ${complaint.ticket_code} đã được phản hồi: ${String(resolutionNote || '').trim()}`,
          bookingCode: origAppt.booking_code
        });
      }

      return {
        complaint: db.prepare('SELECT * FROM complaints WHERE id = ?').get(id),
        ...(refundPayment ? { refundPayment } : {}),
        ...(giftPackage ? { giftPackage } : {})
      };
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/warranty-booking', authenticate, requireRole('ADMIN', 'RECEPTIONIST'), (req, res, next) => {
  const id = Number(req.params.id);
  const { date, startMinute, technicianId } = req.body || {};

  const parsedDate = parseValidDate(date);
  if (!parsedDate) {
    return res.status(400).json({ error: 'Vui lòng cung cấp ngày hẹn bảo hành hợp lệ (định dạng YYYY-MM-DD)' });
  }
  if (startMinute === undefined || startMinute === null || startMinute === '') {
    return res.status(400).json({ error: 'Vui lòng chọn khung giờ bắt đầu (startMinute)' });
  }
  const start = Number(startMinute);
  if (!Number.isInteger(start) || start < 0 || start >= 24 * 60) {
    return res.status(400).json({ error: 'Khung giờ bắt đầu (startMinute) không hợp lệ' });
  }

  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });
  if (complaint.status !== 'APPROVED') {
    return res.status(400).json({ error: 'Phiếu khiếu nại cần được Quản lý duyệt phương án trước khi tạo lịch bảo hành' });
  }
  if (complaint.resolution_type !== 'REDO_FREE') {
    return res.status(400).json({
      error: 'Chỉ phiếu khiếu nại được duyệt phương án làm lại miễn phí (REDO_FREE) mới được tạo lịch bảo hành'
    });
  }

  const origAppt = db.prepare('SELECT * FROM appointments WHERE id = ?').get(complaint.appointment_id);
  if (!origAppt) return res.status(404).json({ error: 'Không tìm thấy lịch hẹn gốc' });
  const service = db.prepare('SELECT * FROM services WHERE id = ?').get(origAppt.service_id);
  if (!service) return res.status(404).json({ error: 'Không tìm thấy dịch vụ của lịch hẹn gốc' });

  // B-06: Kiểm tra lại chống chỉ định (BR-06) trên cả bản khai cũ lẫn hồ sơ sức khỏe hiện tại của khách
  let origHealth = {};
  try {
    origHealth = JSON.parse(origAppt.health_declaration_json || '{}');
  } catch {
    origHealth = {};
  }
  const latestProfile = db
    .prepare('SELECT skin_type, is_pregnant, medications, allergies FROM customer_profiles WHERE user_id = ?')
    .get(complaint.customer_id);
  const mergedHealth = {
    ...origHealth,
    skinType: latestProfile?.skin_type || origHealth.skinType || 'normal',
    isPregnant: Boolean(origHealth.isPregnant) || Boolean(latestProfile?.is_pregnant),
    medications: [origHealth.medications, latestProfile?.medications].filter(Boolean).join('; ')
  };
  const matchedContra = findMatchedContraindications(service.contraindications, mergedHealth);
  if (matchedContra.length > 0) {
    const labels = matchedContra.map((c) => CONTRAINDICATION_LABELS[c] || c).join(', ');
    return res.status(400).json({
      error: `Khách hàng hiện có tình trạng chống chỉ định với dịch vụ bảo hành này (${labels} — BR-06). Vui lòng xử lý hoàn tiền thay vì làm lại.`
    });
  }

  const settings = getAllSettings();
  const cleanup = settings.cleanup_minutes ?? 15;
  const end = start + service.duration_minutes;
  const blockedEnd = end + cleanup;
  const { clean: cleanDate, dow } = parsedDate;
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const currentMinute = today.getHours() * 60 + today.getMinutes();
  if (cleanDate < todayStr || (cleanDate === todayStr && start <= currentMinute)) {
    return res.status(400).json({ error: 'Ngày và giờ bảo hành phải nằm trong tương lai' });
  }

  try {
    const warrantyAppt = withTransaction(() => {
      const ktvId = Number(technicianId || complaint.inspector_technician_id || complaint.original_technician_id);
      if (!Number.isInteger(ktvId) || ktvId <= 0) {
        throw httpError(400, 'Kỹ thuật viên bảo hành không hợp lệ');
      }

      const tech = db
        .prepare(`SELECT id, full_name FROM users WHERE id = ? AND role = 'TECHNICIAN' AND is_active = 1`)
        .get(ktvId);
      if (!tech) {
        throw httpError(404, 'Không tìm thấy KTV bảo hành hợp lệ hoặc KTV đã ngừng hoạt động');
      }

      const hasSkill = db
        .prepare('SELECT 1 FROM technician_skills WHERE technician_id = ? AND service_id = ?')
        .get(ktvId, service.id);
      if (!hasSkill) {
        throw httpError(400, `KTV ${tech.full_name} chưa có kỹ năng thực hiện dịch vụ "${service.name}"`);
      }

      const shift = db
        .prepare('SELECT * FROM technician_shifts WHERE technician_id = ? AND day_of_week = ? AND is_active = 1')
        .get(ktvId, dow);
      if (!shift || start < timeToMinutes(shift.start_time) || blockedEnd > timeToMinutes(shift.end_time)) {
        throw httpError(400, 'KTV không có ca làm ở khung giờ bảo hành đã chọn');
      }

      const placeholders = BLOCKING_STATUSES.map(() => '?').join(',');
      const busyTech = db
        .prepare(
          `SELECT 1 FROM appointments
           WHERE technician_id = ? AND appointment_date = ? AND status IN (${placeholders})
             AND start_minute < ? AND blocked_end_minute > ?`
        )
        .get(ktvId, cleanDate, ...BLOCKING_STATUSES, blockedEnd, start);
      if (busyTech) {
        throw httpError(409, 'KTV đã có lịch trùng trong khung giờ này');
      }

      const busyCustomer = db
        .prepare(
          `SELECT 1 FROM appointments
           WHERE customer_id = ? AND appointment_date = ? AND status IN (${placeholders})
             AND start_minute < ? AND blocked_end_minute > ?`
        )
        .get(complaint.customer_id, cleanDate, ...BLOCKING_STATUSES, blockedEnd, start);
      if (busyCustomer) {
        throw httpError(409, 'Khách hàng đã có lịch khác trùng khung giờ bảo hành này');
      }

      const rooms = db
        .prepare(
          `SELECT * FROM rooms
           WHERE is_active = 1 AND (? = 'SINGLE' OR room_type = ?)
           ORDER BY CASE WHEN room_type = ? THEN 0 ELSE 1 END, id ASC`
        )
        .all(service.room_type, service.room_type, service.room_type);

      const room = rooms.find(
        (r) =>
          !db
            .prepare(
              `SELECT 1 FROM appointments
               WHERE room_id = ? AND appointment_date = ? AND status IN (${placeholders})
                 AND start_minute < ? AND blocked_end_minute > ?`
            )
            .get(r.id, cleanDate, ...BLOCKING_STATUSES, blockedEnd, start)
      );
      if (!room) {
        throw httpError(409, 'Không còn phòng phù hợp trống trong khung giờ này');
      }

      let bookingCode = `BH-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      while (db.prepare('SELECT 1 FROM appointments WHERE booking_code = ?').get(bookingCode)) {
        bookingCode = `BH-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      }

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
          cleanDate,
          start,
          end,
          blockedEnd,
          complaint.id,
          JSON.stringify(mergedHealth)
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
        detail: { warrantyBookingCode: bookingCode, date: cleanDate, start, technicianId: ktvId }
      });

      return db.prepare('SELECT * FROM appointments WHERE id = ?').get(info.lastInsertRowid);
    });

    // Chỉ Admin/Lễ tân gọi được API này nên không trả hồ sơ sức khỏe về (FR-07 / NFR-02).
    const { health_declaration_json, ...safeWarrantyAppt } = warrantyAppt;
    res.status(201).json({ warrantyAppointment: safeWarrantyAppt });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/customer-confirm', authenticate, requireRole('CUSTOMER'), (req, res) => {
  const id = Number(req.params.id);
  const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
  if (!complaint) return res.status(404).json({ error: 'Không tìm thấy phiếu khiếu nại' });

  if (complaint.customer_id !== req.user.id) {
    return res.status(403).json({ error: 'Không có quyền xác nhận phiếu này' });
  }

  const canClose =
    complaint.status === 'WARRANTY_BOOKED' ||
    (complaint.status === 'APPROVED' && ['PARTIAL_REFUND', 'GIFT_SESSION'].includes(complaint.resolution_type));

  if (!canClose) {
    if (complaint.status === 'APPROVED' && complaint.resolution_type === 'REDO_FREE') {
      return res.status(400).json({
        error: 'Phiếu làm lại miễn phí (REDO_FREE) cần được tạo lịch bảo hành trước khi khách xác nhận hoàn tất'
      });
    }
    return res.status(400).json({
      error: `Không thể xác nhận hoàn tất khi phiếu đang ở trạng thái ${complaint.status}`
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
