import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { db } from '../db/index.js';

// Các giá trị mặc định cũ từng xuất hiện trong mã nguồn hoặc workflow: coi như đã lộ, không được dùng nữa.
const LEAKED_DEFAULT_SECRETS = new Set([
  'senviet-spa-secret-key-2026',
  'senviet-spa-production-jwt-secret-key-2026-nhom10-secure'
]);

function loadJwtSecret() {
  const secret = (process.env.JWT_SECRET || '').trim();
  if (!secret) {
    throw new Error(
      'Thiếu JWT_SECRET. Hãy tạo file backend/.env (mẫu: backend/.env.example) và đặt JWT_SECRET là chuỗi ngẫu nhiên dài.'
    );
  }
  if (LEAKED_DEFAULT_SECRETS.has(secret)) {
    throw new Error('JWT_SECRET đang là giá trị mặc định cũ đã lộ trong mã nguồn. Hãy tạo khóa mới.');
  }
  if (secret.length < 32) {
    throw new Error('JWT_SECRET quá ngắn (cần tối thiểu 32 ký tự).');
  }
  return secret;
}

// Chương trình dừng ngay lúc khởi động nếu thiếu khóa, thay vì âm thầm dùng khóa yếu.
export const JWT_SECRET = loadJwtSecret();

// "Dấu vân tay" của mật khẩu: nằm trong token. Đổi mật khẩu thì dấu vân tay đổi,
// mọi token cũ tự mất hiệu lực (không cần thêm cột trong CSDL).
function passwordFingerprint(passwordHash) {
  return crypto.createHash('sha256').update(String(passwordHash)).digest('hex').slice(0, 16);
}

export function signToken(user, passwordHash) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, pwf: passwordFingerprint(passwordHash) },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: process.env.JWT_EXPIRES_IN || '12h' }
  );
}

// Vai trò và trạng thái luôn lấy từ CSDL, không tin dữ liệu trong token.
function loadUserFromToken(token) {
  const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  const row = db
    .prepare(
      'SELECT id, full_name, email, phone, role, is_active, specialty, avatar_color, password_hash FROM users WHERE id = ?'
    )
    .get(decoded.id);
  if (!row) return null;
  if (decoded.pwf !== passwordFingerprint(row.password_hash)) return null; // token cũ sau khi đổi mật khẩu
  const { password_hash: _omit, ...user } = row;
  return user;
}

function extractBearer(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
}

export function authenticate(req, res, next) {
  const token = extractBearer(req);
  if (!token) {
    return res.status(401).json({ error: 'Vui lòng đăng nhập để thực hiện thao tác này' });
  }
  try {
    const user = loadUserFromToken(token);
    if (!user || !user.is_active) {
      return res.status(401).json({ error: 'Tài khoản không tồn tại, đã bị khóa hoặc phiên đăng nhập đã bị thu hồi' });
    }
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn' });
  }
}

export function optionalAuth(req, _res, next) {
  const token = extractBearer(req);
  if (!token) return next();
  try {
    const user = loadUserFromToken(token);
    if (user && user.is_active) {
      req.user = user;
    }
  } catch {
    // bỏ qua token không hợp lệ
  }
  next();
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Bạn không có quyền truy cập chức năng này' });
    }
    next();
  };
}
