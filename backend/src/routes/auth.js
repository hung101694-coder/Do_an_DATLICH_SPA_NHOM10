import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db } from '../db/index.js';
import { authenticate, signToken } from '../middleware/auth.js';
import { asyncHandler, createRateLimiter } from '../middleware/security.js';
import { logAudit } from '../services/auditService.js';

const router = Router();

// ---------------------------------------------------------------------------
// Giới hạn số lần nhập sai mật khẩu (lưu trong bộ nhớ; đuổi FIFO khi đầy, không clear toàn bộ)
// ---------------------------------------------------------------------------
const MAX_FAILED_ATTEMPTS = 5;
const LOCK_WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED_KEYS = 10000;
const failedAttempts = new Map(); // key -> { count, firstAt }

// Băm giả dùng khi email không tồn tại, để thời gian phản hồi không lộ email nào có tài khoản.
const DUMMY_HASH = bcrypt.hashSync('mat-khau-gia-de-can-bang-thoi-gian', 10);

const registerRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyPrefix: 'auth-register',
  message: 'Quá nhiều yêu cầu đăng ký từ địa chỉ này. Vui lòng thử lại sau ít phút.'
});

const loginRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyPrefix: 'auth-login',
  message: 'Quá nhiều yêu cầu đăng nhập từ địa chỉ này. Vui lòng thử lại sau ít phút.'
});

const changePwRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyPrefix: 'auth-changepw',
  message: 'Quá nhiều yêu cầu đổi mật khẩu. Vui lòng thử lại sau ít phút.'
});

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of failedAttempts) {
    if (now - entry.firstAt >= LOCK_WINDOW_MS) failedAttempts.delete(key);
  }
}, 5 * 60 * 1000).unref();

function attemptKey(req, subject) {
  return `${req.ip}|${subject}`;
}

function lockRemainingMs(key) {
  const entry = failedAttempts.get(key);
  if (!entry) return 0;
  const elapsed = Date.now() - entry.firstAt;
  if (elapsed >= LOCK_WINDOW_MS) {
    failedAttempts.delete(key);
    return 0;
  }
  return entry.count >= MAX_FAILED_ATTEMPTS ? LOCK_WINDOW_MS - elapsed : 0;
}

function recordFailure(key) {
  const now = Date.now();
  const entry = failedAttempts.get(key);
  if (!entry || now - entry.firstAt >= LOCK_WINDOW_MS) {
    if (!failedAttempts.has(key)) {
      // S-03: Đuổi FIFO phần tử cũ nhất thay vì .clear() toàn bộ Map
      while (failedAttempts.size >= MAX_TRACKED_KEYS) {
        const oldestKey = failedAttempts.keys().next().value;
        if (oldestKey === undefined) break;
        failedAttempts.delete(oldestKey);
      }
    }
    failedAttempts.set(key, { count: 1, firstAt: now });
  } else {
    entry.count += 1;
  }
}

function rejectIfLocked(res, key) {
  const remaining = lockRemainingMs(key);
  if (remaining <= 0) return false;
  res.set('Retry-After', String(Math.ceil(remaining / 1000)));
  res.status(429).json({
    error: `Bạn đã nhập sai quá nhiều lần. Vui lòng thử lại sau ${Math.ceil(remaining / 60000)} phút.`
  });
  return true;
}

// ---------------------------------------------------------------------------

router.post(
  '/register',
  registerRateLimit,
  asyncHandler(async (req, res) => {
    const { full_name, email, phone, password } = req.body || {};
    if (!full_name?.trim() || !email?.trim() || !phone?.trim() || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Vui lòng nhập đầy đủ họ tên, email, SĐT và mật khẩu (>= 6 ký tự)' });
    }
    if (password.length > 128) {
      return res.status(400).json({ error: 'Mật khẩu không được vượt quá 128 ký tự' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Định dạng email không hợp lệ' });
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
    if (existing) {
      return res.status(409).json({ error: 'Email này đã được đăng ký' });
    }

    // S-03: Băm bất đồng bộ để không chặn Event Loop
    const passwordHash = await bcrypt.hash(password, 10);

    // Kiểm tra lại sau await phòng trường hợp 2 request song song cùng email
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail)) {
      return res.status(409).json({ error: 'Email này đã được đăng ký' });
    }

    const info = db
      .prepare(
        `INSERT INTO users (full_name, email, phone, password_hash, role, is_active)
         VALUES (?, ?, ?, ?, 'CUSTOMER', 1)`
      )
      .run(full_name.trim(), normalizedEmail, phone.trim(), passwordHash);

    db.prepare('INSERT INTO customer_profiles (user_id) VALUES (?)').run(info.lastInsertRowid);

    const user = db
      .prepare('SELECT id, full_name, email, phone, role, specialty, avatar_color FROM users WHERE id = ?')
      .get(info.lastInsertRowid);

    logAudit({ actor: user, action: 'REGISTER', entityType: 'USER', entityId: user.id, detail: { email: user.email } });
    const token = signToken(user, passwordHash);
    res.status(201).json({ token, user });
  })
);

router.post(
  '/login',
  loginRateLimit,
  asyncHandler(async (req, res) => {
    const { email, password } = req.body || {};
    if (!email?.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Vui lòng nhập email và mật khẩu' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const key = attemptKey(req, normalizedEmail);
    if (rejectIfLocked(res, key)) return;

    const userRow = db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail);
    // Luôn so sánh mật khẩu bất đồng bộ (dùng băm giả nếu không có tài khoản) để cân bằng thời gian và không chặn Event Loop.
    const passwordOk = await bcrypt.compare(password.slice(0, 128), userRow ? userRow.password_hash : DUMMY_HASH);

    if (!userRow || !passwordOk) {
      recordFailure(key);
      return res.status(401).json({ error: 'Email hoặc mật khẩu không chính xác' });
    }
    if (!userRow.is_active) {
      return res.status(403).json({ error: 'Tài khoản đã bị tạm khóa, vui lòng liên hệ Quản lý' });
    }

    failedAttempts.delete(key);

    const user = {
      id: userRow.id,
      full_name: userRow.full_name,
      email: userRow.email,
      phone: userRow.phone,
      role: userRow.role,
      specialty: userRow.specialty,
      avatar_color: userRow.avatar_color
    };

    const token = signToken(user, userRow.password_hash);
    res.json({ token, user });
  })
);

router.get('/me', authenticate, (req, res) => {
  res.json({ user: req.user });
});

// Đổi mật khẩu: kiểm tra mật khẩu hiện tại; mọi token cũ bị thu hồi, trả về token mới cho phiên hiện tại.
router.post(
  '/change-password',
  authenticate,
  changePwRateLimit,
  asyncHandler(async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Vui lòng nhập mật khẩu hiện tại và mật khẩu mới' });
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      return res.status(400).json({ error: 'Mật khẩu mới phải từ 8 đến 128 ký tự' });
    }
    if (newPassword === currentPassword) {
      return res.status(400).json({ error: 'Mật khẩu mới phải khác mật khẩu hiện tại' });
    }

    const key = attemptKey(req, `change-password:${req.user.id}`);
    if (rejectIfLocked(res, key)) return;

    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!row || !(await bcrypt.compare(currentPassword.slice(0, 128), row.password_hash))) {
      recordFailure(key);
      return res.status(401).json({ error: 'Mật khẩu hiện tại không đúng' });
    }

    failedAttempts.delete(key);
    const newHash = await bcrypt.hash(newPassword, 10);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, req.user.id);

    logAudit({ actor: req.user, action: 'CHANGE_PASSWORD', entityType: 'USER', entityId: req.user.id, detail: {} });
    res.json({ message: 'Đã đổi mật khẩu', token: signToken(req.user, newHash) });
  })
);

// S-01: Chỉ hoạt động khi DEMO_MODE=true VÀ chỉ trả các tài khoản demo nội bộ (@senvietspa.vn),
// tuyệt đối không lộ họ tên/email của khách hàng thật đã tự đăng ký!
router.get('/demo-accounts', (_req, res) => {
  if (process.env.DEMO_MODE !== 'true') {
    return res.json({ demoMode: false, accounts: [], defaultPasswordHint: null });
  }
  const rows = db
    .prepare(
      `SELECT id, full_name, email, role, specialty
       FROM users
       WHERE is_active = 1
         AND email LIKE '%@senvietspa.vn'
       ORDER BY CASE role WHEN 'ADMIN' THEN 1 WHEN 'RECEPTIONIST' THEN 2 WHEN 'TECHNICIAN' THEN 3 ELSE 4 END, id ASC`
    )
    .all();
  res.json({ demoMode: true, accounts: rows, defaultPasswordHint: '123456' });
});

export default router;
