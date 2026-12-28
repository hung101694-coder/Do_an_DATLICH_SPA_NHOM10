import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db, withTransaction } from '../db/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/security.js';
import { getAllSettings, getAllSettingsSafe, getSettingsDetailed, updateSettings } from '../services/settingsService.js';
import { sendTelegramMessage } from '../services/notificationService.js';
import { logAudit } from '../services/auditService.js';

const router = Router();

const VALID_ROLES = new Set(['CUSTOMER', 'RECEPTIONIST', 'TECHNICIAN', 'ADMIN']);
const VALID_ROOM_TYPES = new Set(['SINGLE', 'DOUBLE']);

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

// B-07: Sinh danh sách mốc ngày/tháng liên tục theo giờ local và điền 0 cho ngày không có giao dịch
const REVENUE_RANGES = {
  '14d': { mode: 'day', count: 14 },
  '30d': { mode: 'day', count: 30 },
  '90d': { mode: 'day', count: 90 },
  '12m': { mode: 'month', count: 12 }
};

function buildDateBuckets(mode, count) {
  const now = new Date();
  const buckets = [];
  if (mode === 'month') {
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      buckets.push(ym);
    }
  } else {
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      buckets.push(ymd);
    }
  }
  return buckets;
}

router.get('/dashboard', (req, res) => {
  const rangeKey = Object.hasOwn(REVENUE_RANGES, req.query.range) ? req.query.range : '14d';
  const { mode, count } = REVENUE_RANGES[rangeKey];
  const buckets = buildDateBuckets(mode, count);
  const startBucket = buckets[0];
  const endBucket = buckets[buckets.length - 1];
  const keyLen = mode === 'month' ? 7 : 10;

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

  const totalRefunded = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM payments
       WHERE status = 'CONFIRMED'
         AND type = 'REFUND'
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

  const rawBuckets = db
    .prepare(
      `SELECT substr(COALESCE(confirmed_at, created_at), 1, ${keyLen}) AS bucket,
              SUM(CASE WHEN type != 'REFUND' THEN amount ELSE -amount END) AS net_revenue,
              SUM(CASE WHEN type != 'REFUND' THEN amount ELSE 0 END) AS inflow,
              SUM(CASE WHEN type = 'REFUND' THEN amount ELSE 0 END) AS refunded
       FROM payments
       WHERE status = 'CONFIRMED'
         AND COALESCE(method, '') != 'BANK_AUTO_PHASE2'
         AND substr(COALESCE(confirmed_at, created_at), 1, ${keyLen}) >= ?
         AND substr(COALESCE(confirmed_at, created_at), 1, ${keyLen}) <= ?
       GROUP BY bucket
       ORDER BY bucket ASC`
    )
    .all(startBucket, endBucket);

  const bucketMap = new Map(rawBuckets.map((r) => [r.bucket, r]));
  const dailyRevenue = buckets.map((b) => {
    const found = bucketMap.get(b);
    return {
      date: b,
      net_revenue: found ? found.net_revenue : 0,
      inflow: found ? found.inflow : 0,
      refunded: found ? found.refunded : 0
    };
  });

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

  // P-02: Khử tích Đề-các (cross-join) giữa appointments và reviews bằng 2 subquery độc lập
  const ktvPerformance = db
    .prepare(
      `SELECT u.id, u.full_name, u.specialty,
              COALESCE(ap.total_sessions, 0) AS total_sessions,
              COALESCE(rv.avg_rating, 0) AS avg_rating
       FROM users u
       LEFT JOIN (
         SELECT technician_id, COUNT(*) AS total_sessions
         FROM appointments
         WHERE status IN ('COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID')
         GROUP BY technician_id
       ) ap ON ap.technician_id = u.id
       LEFT JOIN (
         SELECT technician_id, ROUND(AVG(rating), 2) AS avg_rating
         FROM reviews
         WHERE is_hidden = 0
         GROUP BY technician_id
       ) rv ON rv.technician_id = u.id
       WHERE u.role = 'TECHNICIAN'
       ORDER BY total_sessions DESC, u.id ASC`
    )
    .all();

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

router.post(
  '/settings/test-telegram',
  asyncHandler(async (_req, res) => {
    const result = await sendTelegramMessage(
      `<b>[Sen Việt Spa]</b> Kiểm tra kết nối Telegram Bot thành công lúc ${new Date().toLocaleString('vi-VN')}!`
    );
    res.json(result);
  })
);

router.get('/rooms', (_req, res) => {
  res.json({ rooms: db.prepare('SELECT * FROM rooms ORDER BY id').all() });
});

router.post('/rooms', (req, res) => {
  const { code, name, room_type = 'SINGLE', capacity = 1 } = req.body || {};
  if (!code?.trim() || !name?.trim()) {
    return res.status(400).json({ error: 'Vui lòng nhập mã phòng và tên phòng' });
  }
  if (!VALID_ROOM_TYPES.has(room_type)) {
    return res.status(400).json({ error: 'Loại phòng không hợp lệ (SINGLE hoặc DOUBLE)' });
  }
  const cap = Number(capacity);
  if (!Number.isInteger(cap) || cap < 1 || cap > 20) {
    return res.status(400).json({ error: 'Sức chứa phòng phải là số nguyên từ 1 đến 20' });
  }
  const cleanCode = code.trim().toUpperCase();
  if (db.prepare('SELECT 1 FROM rooms WHERE code = ?').get(cleanCode)) {
    return res.status(409).json({ error: 'Mã phòng đã tồn tại' });
  }
  const info = db
    .prepare('INSERT INTO rooms (code, name, room_type, capacity, is_active) VALUES (?, ?, ?, ?, 1)')
    .run(cleanCode, name.trim(), room_type, cap);
  res.status(201).json({ room: db.prepare('SELECT * FROM rooms WHERE id = ?').get(info.lastInsertRowid) });
});

router.put('/rooms/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM rooms WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy phòng' });
  const b = req.body || {};
  const nextType = b.room_type ?? existing.room_type;
  if (!VALID_ROOM_TYPES.has(nextType)) {
    return res.status(400).json({ error: 'Loại phòng không hợp lệ (SINGLE hoặc DOUBLE)' });
  }
  const nextCap = b.capacity !== undefined ? Number(b.capacity) : existing.capacity;
  if (!Number.isInteger(nextCap) || nextCap < 1 || nextCap > 20) {
    return res.status(400).json({ error: 'Sức chứa phòng phải là số nguyên từ 1 đến 20' });
  }
  const nextName = b.name !== undefined ? String(b.name).trim() : existing.name;
  if (!nextName) {
    return res.status(400).json({ error: 'Tên phòng không được để trống' });
  }
  db.prepare('UPDATE rooms SET name = ?, room_type = ?, capacity = ?, is_active = ? WHERE id = ?').run(
    nextName,
    nextType,
    nextCap,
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

router.post(
  '/users',
  asyncHandler(async (req, res) => {
    const { full_name, email, phone, password = '123456', role = 'CUSTOMER', specialty = '' } = req.body || {};
    if (!full_name?.trim() || !email?.trim() || !phone?.trim()) {
      return res.status(400).json({ error: 'Vui lòng nhập đầy đủ họ tên, email và SĐT' });
    }
    if (!VALID_ROLES.has(role)) {
      return res.status(400).json({ error: 'Vai trò người dùng không hợp lệ' });
    }
    if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
      return res.status(400).json({ error: 'Mật khẩu phải từ 6 đến 128 ký tự' });
    }
    const normalized = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      return res.status(400).json({ error: 'Định dạng email không hợp lệ' });
    }
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(normalized)) {
      return res.status(409).json({ error: 'Email đã tồn tại' });
    }
    const hash = await bcrypt.hash(password, 10);
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(normalized)) {
      return res.status(409).json({ error: 'Email đã tồn tại' });
    }
    const info = db
      .prepare('INSERT INTO users (full_name, email, phone, password_hash, role, specialty, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)')
      .run(full_name.trim(), normalized, phone.trim(), hash, role, String(specialty || '').trim());

    if (role === 'CUSTOMER') {
      db.prepare('INSERT INTO customer_profiles (user_id) VALUES (?)').run(info.lastInsertRowid);
    }
    logAudit({ actor: req.user, action: 'CREATE_USER', entityType: 'USER', entityId: info.lastInsertRowid, detail: { email: normalized, role } });
    res.status(201).json({
      user: db.prepare('SELECT id, full_name, email, phone, role, is_active, specialty FROM users WHERE id = ?').get(info.lastInsertRowid)
    });
  })
);

router.put('/users/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy người dùng' });

  const b = req.body || {};
  const nextRole = b.role ?? existing.role;
  if (!VALID_ROLES.has(nextRole)) {
    return res.status(400).json({ error: 'Vai trò người dùng không hợp lệ' });
  }
  const nextActive = b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active;

  // S-06: Chặn Admin tự khóa hoặc tự hạ quyền chính mình, và luôn giữ ít nhất 1 Admin hoạt động
  if (id === req.user.id) {
    if (nextActive === 0) {
      return res.status(400).json({ error: 'Không thể tự khóa tài khoản Admin đang đăng nhập' });
    }
    if (nextRole !== 'ADMIN') {
      return res.status(400).json({ error: 'Không thể tự hạ quyền Quản trị viên của chính mình' });
    }
  }
  if (existing.role === 'ADMIN' && existing.is_active === 1 && (nextRole !== 'ADMIN' || nextActive === 0)) {
    const otherAdmins = db
      .prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'ADMIN' AND is_active = 1 AND id != ?`)
      .get(id).cnt;
    if (otherAdmins === 0) {
      return res.status(400).json({ error: 'Hệ thống phải có ít nhất 1 tài khoản Quản trị viên đang hoạt động' });
    }
  }

  const nextName = b.full_name !== undefined ? String(b.full_name).trim() : existing.full_name;
  const nextPhone = b.phone !== undefined ? String(b.phone).trim() : existing.phone;
  if (!nextName || !nextPhone) {
    return res.status(400).json({ error: 'Họ tên và số điện thoại không được để trống' });
  }

  db.prepare('UPDATE users SET full_name = ?, phone = ?, role = ?, is_active = ?, specialty = ? WHERE id = ?').run(
    nextName,
    nextPhone,
    nextRole,
    nextActive,
    b.specialty !== undefined ? String(b.specialty) : existing.specialty,
    id
  );
  logAudit({ actor: req.user, action: 'UPDATE_USER', entityType: 'USER', entityId: id, detail: { role: nextRole, is_active: Boolean(nextActive) } });
  res.json({
    user: db.prepare('SELECT id, full_name, email, phone, role, is_active, specialty FROM users WHERE id = ?').get(id)
  });
});

// P-02: Tải toàn bộ kỹ năng và ca làm của KTV bằng 2 query gộp thay vì 1 + 2N queries
router.get('/technicians', (_req, res) => {
  const techs = db
    .prepare(`SELECT id, full_name, email, phone, specialty, is_active FROM users WHERE role = 'TECHNICIAN' ORDER BY id`)
    .all();

  const allSkills = db.prepare('SELECT technician_id, service_id FROM technician_skills').all();
  const allShifts = db
    .prepare('SELECT technician_id, day_of_week, start_time, end_time, is_active FROM technician_shifts ORDER BY day_of_week')
    .all();

  const skillsByTech = new Map();
  for (const sk of allSkills) {
    if (!skillsByTech.has(sk.technician_id)) skillsByTech.set(sk.technician_id, []);
    skillsByTech.get(sk.technician_id).push(sk.service_id);
  }

  const shiftsByTech = new Map();
  for (const sh of allShifts) {
    if (!shiftsByTech.has(sh.technician_id)) shiftsByTech.set(sh.technician_id, []);
    const { technician_id: _omit, ...shiftItem } = sh;
    shiftsByTech.get(sh.technician_id).push(shiftItem);
  }

  const hydrated = techs.map((t) => ({
    ...t,
    skillIds: skillsByTech.get(t.id) || [],
    shifts: shiftsByTech.get(t.id) || []
  }));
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
  const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
  const logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
  res.json({ logs });
});

export default router;
