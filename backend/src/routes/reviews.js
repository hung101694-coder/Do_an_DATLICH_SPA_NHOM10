import { Router } from 'express';
import { db, withTransaction } from '../db/index.js';
import { authenticate, optionalAuth, requireRole } from '../middleware/auth.js';
import { getAllSettings } from '../services/settingsService.js';
import { logAudit } from '../services/auditService.js';
import { createNotification } from '../services/notificationService.js';

const router = Router();

export function maskCustomerName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Khách hàng';
  if (parts.length === 1) {
    return `${parts[0][0]}***`;
  }
  if (parts.length === 2) {
    return `${parts[0]} ${parts[1][0]}***`;
  }
  return `${parts[0]} *** ${parts[parts.length - 1]}`;
}

function recalculateServiceRating(serviceId) {
  const stats = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(ROUND(AVG(rating), 2), 0) AS avg
       FROM reviews
       WHERE service_id = ? AND is_hidden = 0`
    )
    .get(serviceId);
  db.prepare('UPDATE services SET review_count = ?, avg_rating = ? WHERE id = ?').run(
    stats.cnt,
    stats.avg,
    serviceId
  );
}

router.get('/', optionalAuth, (req, res) => {
  const { serviceId, onlyLow } = req.query;
  const isAdmin = req.user?.role === 'ADMIN';

  let sql = `
    SELECT r.*, u.full_name AS customer_name, s.name AS service_name, t.full_name AS technician_name,
           a.booking_code
    FROM reviews r
    JOIN users u ON u.id = r.customer_id
    JOIN services s ON s.id = r.service_id
    JOIN users t ON t.id = r.technician_id
    JOIN appointments a ON a.id = r.appointment_id
    WHERE 1=1
  `;
  const params = [];
  if (!isAdmin) {
    sql += ' AND r.is_hidden = 0';
  }
  if (serviceId) {
    sql += ' AND r.service_id = ?';
    params.push(Number(serviceId));
  }
  if (onlyLow === 'true' && isAdmin) {
    sql += ' AND r.rating < 3';
  }
  sql += ' ORDER BY r.created_at DESC';

  const rows = db.prepare(sql).all(...params);
  if (isAdmin) {
    return res.json({ reviews: rows });
  }

  const publicReviews = rows.map((r) => ({
    id: r.id,
    service_id: r.service_id,
    service_name: r.service_name,
    technician_id: r.technician_id,
    technician_name: r.technician_name,
    customer_name: maskCustomerName(r.customer_name),
    rating: r.rating,
    comment: r.comment,
    created_at: r.created_at
  }));
  res.json({ reviews: publicReviews });
});

router.post('/', authenticate, requireRole('CUSTOMER'), (req, res) => {
  const { appointmentId, rating, comment = '' } = req.body || {};
  const numericRating = Number(rating);
  if (!appointmentId || !Number.isInteger(numericRating) || numericRating < 1 || numericRating > 5) {
    return res.status(400).json({ error: 'Vui lòng chọn số sao hợp lệ từ 1 đến 5' });
  }

  const appt = db
    .prepare(
      `SELECT a.*, s.name AS service_name
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       WHERE a.id = ?`
    )
    .get(Number(appointmentId));

  if (!appt) {
    return res.status(404).json({ error: 'Không tìm thấy lịch hẹn' });
  }
  if (appt.customer_id !== req.user.id) {
    return res.status(403).json({ error: 'Chỉ khách hàng chủ lịch hẹn mới được gửi đánh giá (BR-07)' });
  }
  if (!['COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID'].includes(appt.status)) {
    return res.status(400).json({ error: 'Chỉ lịch hẹn đã Hoàn thành mới được phép đánh giá (BR-07)' });
  }

  const existing = db.prepare('SELECT id FROM reviews WHERE appointment_id = ?').get(appt.id);
  if (existing) {
    return res.status(409).json({ error: 'Mỗi lịch hẹn chỉ được đánh giá một lần (BR-07)' });
  }

  const settings = getAllSettings();
  const windowDays = settings.review_window_days ?? 14;
  if (appt.completed_at) {
    const completedDate = new Date(appt.completed_at.replace(' ', 'T'));
    const diffDays = (Date.now() - completedDate.getTime()) / (1000 * 3600 * 24);
    if (diffDays > windowDays) {
      return res.status(400).json({ error: `Đã quá thời hạn ${windowDays} ngày để đánh giá lịch hẹn này (BR-07)` });
    }
  }

  const review = withTransaction(() => {
    const info = db
      .prepare(
        `INSERT INTO reviews (appointment_id, customer_id, service_id, technician_id, rating, comment)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(appt.id, appt.customer_id, appt.service_id, appt.technician_id, numericRating, comment.trim());

    recalculateServiceRating(appt.service_id);

    logAudit({
      actor: req.user,
      action: 'SUBMIT_REVIEW',
      entityType: 'REVIEW',
      entityId: info.lastInsertRowid,
      detail: { bookingCode: appt.booking_code, rating: numericRating }
    });

    if (numericRating < 3) {
      createNotification({
        channel: 'INTERNAL',
        recipientRole: 'ADMIN',
        title: `Cảnh báo đánh giá thấp (${numericRating} sao)`,
        message: `Lịch ${appt.booking_code} (${appt.service_name}) vừa nhận đánh giá ${numericRating}/5 sao: "${comment.trim() || 'Không có nhận xét'}".`,
        bookingCode: appt.booking_code,
        pushTelegram: true
      });
    }

    return db.prepare('SELECT * FROM reviews WHERE id = ?').get(info.lastInsertRowid);
  });

  res.status(201).json({ review });
});

router.patch('/:id/moderate', authenticate, requireRole('ADMIN'), (req, res) => {
  const id = Number(req.params.id);
  const { isHidden, hiddenReason = '' } = req.body || {};

  const existing = db.prepare('SELECT * FROM reviews WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy đánh giá' });
  }
  if (isHidden && !hiddenReason.trim()) {
    return res.status(400).json({ error: 'Khi ẩn nhận xét vi phạm, Admin bắt buộc phải nhập lý do (FR-09)' });
  }

  withTransaction(() => {
    db.prepare(`
      UPDATE reviews
      SET is_hidden = ?, hidden_reason = ?, hidden_by = ?,
          hidden_at = CASE WHEN ? = 1 THEN datetime('now','localtime') ELSE NULL END
      WHERE id = ?
    `).run(isHidden ? 1 : 0, isHidden ? hiddenReason.trim() : '', isHidden ? req.user.id : null, isHidden ? 1 : 0, id);

    recalculateServiceRating(existing.service_id);

    logAudit({
      actor: req.user,
      action: isHidden ? 'HIDE_REVIEW' : 'UNHIDE_REVIEW',
      entityType: 'REVIEW',
      entityId: id,
      detail: { reason: hiddenReason.trim() }
    });
  });

  res.json({ review: db.prepare('SELECT * FROM reviews WHERE id = ?').get(id) });
});

export default router;
