import { Router } from 'express';
import { db } from '../db/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { logAudit } from '../services/auditService.js';

const router = Router();

router.get('/me', authenticate, (req, res) => {
  let profile = db.prepare('SELECT * FROM customer_profiles WHERE user_id = ?').get(req.user.id);
  if (!profile) {
    db.prepare('INSERT INTO customer_profiles (user_id) VALUES (?)').run(req.user.id);
    profile = db.prepare('SELECT * FROM customer_profiles WHERE user_id = ?').get(req.user.id);
  }
  res.json({ profile });
});

router.put('/me', authenticate, (req, res) => {
  const { skin_type, allergies, is_pregnant, medications, health_notes, consent_given } = req.body || {};
  if (!consent_given) {
    return res.status(400).json({ error: 'Vui lòng xác nhận đồng ý lưu thông tin hồ sơ sức khỏe để phục vụ dịch vụ' });
  }

  db.prepare(`
    INSERT INTO customer_profiles (user_id, skin_type, allergies, is_pregnant, medications, health_notes, consent_given, consent_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
    ON CONFLICT(user_id) DO UPDATE SET
      skin_type = excluded.skin_type,
      allergies = excluded.allergies,
      is_pregnant = excluded.is_pregnant,
      medications = excluded.medications,
      health_notes = excluded.health_notes,
      consent_given = 1,
      consent_at = COALESCE(customer_profiles.consent_at, datetime('now', 'localtime')),
      updated_at = datetime('now', 'localtime')
  `).run(
    req.user.id,
    skin_type || 'normal',
    allergies || '',
    is_pregnant ? 1 : 0,
    medications || '',
    health_notes || ''
  );

  const profile = db.prepare('SELECT * FROM customer_profiles WHERE user_id = ?').get(req.user.id);
  // S-04: Không ghi dữ liệu sức khỏe nhạy cảm (skin_type, is_pregnant) vào audit_logs hiển thị cho Admin
  logAudit({ actor: req.user, action: 'UPDATE_HEALTH_PROFILE', entityType: 'CUSTOMER_PROFILE', entityId: req.user.id, detail: { consentGiven: true } });
  res.json({ profile });
});

/**
 * NFR-02 & FR-07: Chỉ KTV được phân công lịch hẹn đang hoạt động (sắp diễn ra / đang làm /
 * vừa hoàn thành trong 24 giờ) hoặc đang kiểm tra khiếu nại mới được xem hồ sơ sức khỏe khách.
 * Lễ tân và Admin KHÔNG được truy cập hồ sơ sức khỏe chi tiết này theo đúng cam kết form đặt lịch.
 */
router.get('/customer/:customerId', authenticate, requireRole('TECHNICIAN'), (req, res) => {
  const customerId = Number(req.params.customerId);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return res.status(400).json({ error: 'Mã khách hàng không hợp lệ' });
  }

  const activeAppointment = db
    .prepare(
      `SELECT 1 FROM appointments
       WHERE customer_id = ?
         AND technician_id = ?
         AND (
           (status IN ('CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS') AND appointment_date >= date('now', 'localtime'))
           OR (status IN ('COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID')
               AND completed_at IS NOT NULL
               AND completed_at >= datetime('now', 'localtime', '-24 hours'))
         )
       LIMIT 1`
    )
    .get(customerId, req.user.id);

  const activeComplaintInspection = db
    .prepare(
      `SELECT 1 FROM complaints
       WHERE customer_id = ?
         AND inspector_technician_id = ?
         AND status = 'INSPECTING'
       LIMIT 1`
    )
    .get(customerId, req.user.id);

  if (!activeAppointment && !activeComplaintInspection) {
    return res.status(403).json({
      error:
        'Chỉ KTV đang được phân công lịch hẹn sắp tới/đang thực hiện (hoặc trong vòng 24 giờ sau buổi làm / đang kiểm tra khiếu nại) mới được xem hồ sơ sức khỏe khách (NFR-02)'
    });
  }

  const customer = db
    .prepare('SELECT id, full_name, email, phone, created_at FROM users WHERE id = ? AND role = ?')
    .get(customerId, 'CUSTOMER');
  if (!customer) {
    return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
  }

  const profile = db.prepare('SELECT * FROM customer_profiles WHERE user_id = ?').get(customerId) || null;
  const recentAppointments = db
    .prepare(
      `SELECT a.id, a.booking_code, a.appointment_date, a.start_minute, a.status, s.name AS service_name, a.ktv_safety_note, a.ktv_session_notes
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       WHERE a.customer_id = ? AND a.technician_id = ?
       ORDER BY a.appointment_date DESC LIMIT 10`
    )
    .all(customerId, req.user.id);

  logAudit({
    actor: req.user,
    action: 'VIEW_CUSTOMER_PROFILE',
    entityType: 'CUSTOMER_PROFILE',
    entityId: customerId,
    detail: { customerName: customer.full_name }
  });

  res.json({ customer, profile, recentAppointments });
});

export default router;
