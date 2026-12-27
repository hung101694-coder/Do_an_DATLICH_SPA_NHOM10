import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db, withTransaction } from '../db/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { getAllSettings, getAllSettingsSafe, getSettingsDetailed, updateSettings } from '../services/settingsService.js';
import { sendTelegramMessage } from '../services/notificationService.js';
import { logAudit } from '../services/auditService.js';

const router = Router();

// Public read of active rooms for informational display
router.get('/rooms/public', (_req, res) => {
  const rooms = db.prepare('SELECT id, code, name, room_type, capacity FROM rooms WHERE is_active = 1 ORDER BY id').all();
  res.json({ rooms });
});

// Public non-sensitive booking policy settings (threshold, deposit%, hold minutes, refund hours)
router.get('/policy/public', (_req, res) => {
  const s = getAllSettings();
  res.json({
    deposit_threshold: s.deposit_threshold,
    deposit_percent: s.deposit_percent,
    hold_minutes: s.hold_minutes,
    cleanup_minutes: s.cleanup_minutes,
    cancel_full_refund_hours: s.cancel_full_refund_hours,
    cancel_half_refund_hours: s.cancel_half_refund_hours,
    min_reviews_for_ranking: s.min_reviews_for_ranking,
    review_window_days: s.review_window_days,
    complaint_window_days: s.complaint_window_days
  });
});

// Everything below requires ADMIN (FR-13 & FR-14: Receptionist & KTV must NOT access revenue dashboard or config)
router.use(authenticate, requireRole('ADMIN'));

// Khoảng thời gian xem doanh thu: 14d (mặc định), 30d, 90d theo ngày; 12m theo tháng.
// key = độ dài chuỗi ngày: 10 -> 'YYYY-MM-DD', 7 -> 'YYYY-MM'
const REVENUE_RANGES = {
  '14d': { key: 10, count: 14 },
  '30d': { key: 10, count: 30 },
  '90d': { key: 10, count: 90 },
  '12m': { key: 7, count: 12 }
};
router.get('/dashboard', (req, res) => {
  const rangeKey = Object.hasOwn(REVENUE_RANGES, req.query.range) ? req.query.range : '14d';
  const { key, count } = REVENUE_RANGES[rangeKey];
    const totalAppointments = db.prepare('SELECT COUNT(*) AS cnt FROM appointments').get().cnt;
  const paidAppointments = db.prepare(`SELECT COUNT(*) AS cnt FROM appointments WHERE status = 'PAID'`).get().cnt;
  const noShowCount = db.prepare(`SELECT COUNT(*) AS cnt FROM appointments WHERE status = 'NO_SHOW'`).get().cnt;
  const cancelledCount = db.prepare(`SELECT COUNT(*) AS cnt FROM appointments WHERE status = 'CANCELLED'`).get().cnt;

  const grossInflow = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM payments
       WHERE status = 'CONFIRMED'
         AND type != 'REFUND'
         AND COALESCE(method, '') != 'BANK_AUTO_PHASE2'`
    )
    .get().total;

  const avgRatingRow = db
    .prepare(`SELECT COUNT(*) AS cnt, COALESCE(ROUND(AVG(rating), 2), 0) AS avg FROM reviews WHERE is_hidden = 0`)
    .get();
  const lowRatingCount = db
        .prepare(`SELECT COUNT(*) AS cnt FROM reviews WHERE rating < 3 AND is_hidden = 0`)
    .get().cnt;

  const statusBreakdown = db
    .prepare(`SELECT status, COUNT(*) AS count FROM appointments GROUP BY status`)
    .all();

    const dailyRevenue = db
    .prepare(
            `SELECT date, net_revenue, inflow, refunded FROM (
         SELECT substr(COALESCE(confirmed_at, created_at), 1, ${key}) AS date,
                SUM(CASE WHEN type != 'REFUND' THEN amount ELSE -amount END) AS net_revenue,
                SUM(CASE WHEN type != 'REFUND' THEN amount ELSE 0 END) AS inflow,
                SUM(CASE WHEN type = 'REFUND' THEN amount ELSE 0 END) AS refunded
         FROM payments
         WHERE status = 'CONFIRMED'
           AND COALESCE(method, '') != 'BANK_AUTO_PHASE2'
         GROUP BY substr(COALESCE(confirmed_at, created_at), 1, ${key})
         ORDER BY date DESC
         LIMIT ${count}
       )
       ORDER BY date ASC`
    )
    .all();

  const topServices = db
    .prepare(
      `SELECT s.id, s.name, s.category, s.price, s.avg_rating, s.review_count,
              COUNT(a.id) AS booking_count
       FROM services s
              LEFT JOIN appointments a ON a.service_id = s.id AND a.status NOT IN ('EXPIRED', 'CANCELLED', 'NO_SHOW', 'HOLD')
       GROUP BY s.id
       ORDER BY booking_count DESC, s.avg_rating DESC
       LIMIT 8`
    )
    .all();

  const ktvPerformance = db
    .prepare(
      `SELECT u.id, u.full_name, u.specialty,
              COUNT(DISTINCT a.id) AS total_sessions,
              COALESCE(ROUND(AVG(r.rating), 2), 0) AS avg_rating
       FROM users u
       LEFT JOIN appointments a ON a.technician_id = u.id AND a.status IN ('COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID')
       LEFT JOIN reviews r ON r.technician_id = u.id AND r.is_hidden = 0
       WHERE u.role = 'TECHNICIAN'
       GROUP BY u.id
       ORDER BY total_sessions DESC`
    )
    .all();
  const totalRefunded = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM payments
       WHERE status = 'CONFIRMED'
         AND type = 'REFUND'
         AND COALESCE(method, '') != 'BANK_AUTO_PHASE2'`
    )
    .get().total;

  const lowReviews = db
    .prepare(
      `SELECT r.*, s.name AS service_name, u.full_name AS customer_name, a.booking_code
       FROM reviews r
       JOIN services s ON s.id = r.service_id
       JOIN users u ON u.id = r.customer_id
       JOIN appointments a ON a.id = r.appointment_id
       WHERE r.rating < 3
       ORDER BY r.created_at DESC LIMIT 10`
    )
    .all();

    // Tỷ lệ không đến = không đến / (đã đến + không đến). Không tính lịch hủy, hết hạn, giữ chỗ hay chưa tới hạn.
  const attendedCount = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM appointments
       WHERE status IN ('CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID')`
    )
    .get().cnt;
  const noShowDenominator = Math.max(1, attendedCount + noShowCount);
  const noShowRate = Number(((noShowCount / noShowDenominator) * 100).toFixed(1));

  res.json({
    kpis: {
      totalAppointments,
      paidAppointments,
      noShowCount,
      noShowRate,
      cancelledCount,
      netRevenue: grossInflow - totalRefunded,
      grossInflow,
      totalRefunded,
      avgRating: avgRatingRow.avg,
      totalReviews: avgRatingRow.cnt,
      lowRatingCount
    },
    range: rangeKey,
    periodNetRevenue: dailyRevenue.reduce((sum, d) => sum + d.net_revenue, 0),
    statusBreakdown,
    dailyRevenue,
    topServices,
    ktvPerformance,
    lowReviews
  });
});

router.get('/settings', (_req, res) => {
  res.json({
    settings: getAllSettingsSafe(),
    detailed: getSettingsDetailed()
  });
});

router.put('/settings', (req, res, next) => {
  try {
    const settings = updateSettings(req.body || {}, req.user);
    res.json({ settings });
  } catch (err) {
    next(err);
  }
});

router.post('/settings/test-telegram', async (req, res) => {
  const result = await sendTelegramMessage(
    `<b>[Sen Việt Spa]</b> Kiểm tra kết nối Telegram Bot thành công lúc ${new Date().toLocaleString('vi-VN')}!`
  );
  res.json(result);
});

router.get('/rooms', (_req, res) => {
  res.json({ rooms: db.prepare('SELECT * FROM rooms ORDER BY id').all() });
});

router.post('/rooms', (req, res) => {
  const { code, name, room_type = 'SINGLE', capacity = 1 } = req.body || {};
  if (!code?.trim() || !name?.trim()) {
    return res.status(400).json({ error: 'Vui lòng nhập mã phòng và tên phòng' });
  }
  const info = db
    .prepare('INSERT INTO rooms (code, name, room_type, capacity, is_active) VALUES (?, ?, ?, ?, 1)')
    .run(code.trim().toUpperCase(), name.trim(), room_type, Number(capacity));
  res.status(201).json({ room: db.prepare('SELECT * FROM rooms WHERE id = ?').get(info.lastInsertRowid) });
});

router.put('/rooms/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM rooms WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng' });
  const b = req.body || {};
  db.prepare('UPDATE rooms SET name = ?, room_type = ?, capacity = ?, is_active = ? WHERE id = ?').run(
    b.name ?? existing.name,
    b.room_type ?? existing.room_type,
    b.capacity !== undefined ? Number(b.capacity) : existing.capacity,
    b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active,
    id
  );
  res.json({ room: db.prepare('SELECT * FROM rooms WHERE id = ?').get(id) });
});

router.get('/users', (_req, res) => {
  const users = db
    .prepare('SELECT id, full_name, email, phone, role, is_active, specialty, avatar_color, created_at FROM users ORDER BY id')
    .all();
  res.json({ users });
});

router.post('/users', (req, res) => {
  const { full_name, email, phone, password = '123456', role = 'CUSTOMER', specialty = '' } = req.body || {};
  if (!full_name?.trim() || !email?.trim() || !phone?.trim()) {
    return res.status(400).json({ error: 'Vui lòng nhập đầy đủ họ tên, email và SĐT' });
  }
  const normalized = email.trim().toLowerCase();
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(normalized)) {
    return res.status(409).json({ error: 'Email đã tồn tại' });
  }
  const hash = bcrypt.hashSync(password, 10);
  const info = db
    .prepare('INSERT INTO users (full_name, email, phone, password_hash, role, specialty, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)')
    .run(full_name.trim(), normalized, phone.trim(), hash, role, specialty);

  if (role === 'CUSTOMER') {
    db.prepare('INSERT INTO customer_profiles (user_id) VALUES (?)').run(info.lastInsertRowid);
  }
  logAudit({ actor: req.user, action: 'CREATE_USER', entityType: 'USER', entityId: info.lastInsertRowid, detail: { email: normalized, role } });
  res.status(201).json({
    user: db.prepare('SELECT id, full_name, email, phone, role, is_active, specialty FROM users WHERE id = ?').get(info.lastInsertRowid)
  });
});

router.put('/users/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy người dùng' });
  const b = req.body || {};
  db.prepare('UPDATE users SET full_name = ?, phone = ?, role = ?, is_active = ?, specialty = ? WHERE id = ?').run(
    b.full_name ?? existing.full_name,
    b.phone ?? existing.phone,
    b.role ?? existing.role,
    b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active,
    b.specialty ?? existing.specialty,
    id
  );
  logAudit({ actor: req.user, action: 'UPDATE_USER', entityType: 'USER', entityId: id, detail: { role: b.role ?? existing.role, is_active: b.is_active ?? existing.is_active } });
  res.json({
    user: db.prepare('SELECT id, full_name, email, phone, role, is_active, specialty FROM users WHERE id = ?').get(id)
  });
});

router.get('/technicians', (_req, res) => {
  const techs = db
    .prepare(`SELECT id, full_name, email, phone, specialty, is_active FROM users WHERE role = 'TECHNICIAN' ORDER BY id`)
    .all();

  const hydrated = techs.map((t) => {
    const skillRows = db.prepare('SELECT service_id FROM technician_skills WHERE technician_id = ?').all(t.id);
    const shiftRows = db
      .prepare('SELECT day_of_week, start_time, end_time, is_active FROM technician_shifts WHERE technician_id = ? ORDER BY day_of_week')
      .all(t.id);
    return {
      ...t,
      skillIds: skillRows.map((s) => s.service_id),
      shifts: shiftRows
    };
  });
  res.json({ technicians: hydrated });
});

router.put('/technicians/:id/config', (req, res) => {
  const techId = Number(req.params.id);
  const tech = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'TECHNICIAN'`).get(techId);
  if (!tech) return res.status(404).json({ error: 'Không tìm thấy kỹ thuật viên' });

  const { skillIds, shifts } = req.body || {};
  withTransaction(() => {
    if (Array.isArray(skillIds)) {
      db.prepare('DELETE FROM technician_skills WHERE technician_id = ?').run(techId);
      const ins = db.prepare('INSERT INTO technician_skills (technician_id, service_id) VALUES (?, ?)');
      for (const sid of skillIds) ins.run(techId, Number(sid));
    }
    if (Array.isArray(shifts)) {
      const upsert = db.prepare(`
        INSERT INTO technician_shifts (technician_id, day_of_week, start_time, end_time, is_active)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(technician_id, day_of_week) DO UPDATE SET
          start_time = excluded.start_time,
          end_time = excluded.end_time,
          is_active = excluded.is_active
      `);
      for (const sh of shifts) {
        upsert.run(techId, Number(sh.day_of_week), sh.start_time, sh.end_time, sh.is_active ? 1 : 0);
      }
    }
    logAudit({ actor: req.user, action: 'UPDATE_KTV_CONFIG', entityType: 'TECHNICIAN', entityId: techId, detail: { skillCount: skillIds?.length } });
  });

  res.json({ message: 'Đã cập nhật kỹ năng và ca làm việc cho KTV' });
});

router.get('/audit-logs', (req, res) => {
  const limit = Math.min(200, Number(req.query.limit || 100));
  const logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
  res.json({ logs });
});

export default router;
