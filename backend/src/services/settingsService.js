import { db, withTransaction } from '../db/index.js';
import { logAudit } from './auditService.js';

const NUMERIC_RULES = {
  deposit_threshold: { min: 0, max: 100_000_000, integer: true },
  deposit_percent: { min: 0, max: 100, integer: false },
  hold_minutes: { min: 1, max: 120, integer: true },
  cleanup_minutes: { min: 0, max: 120, integer: true },
  cancel_full_refund_hours: { min: 0, max: 720, integer: true },
  cancel_half_refund_hours: { min: 0, max: 720, integer: true },
  min_reviews_for_ranking: { min: 1, max: 100, integer: true },
  review_window_days: { min: 1, max: 365, integer: true },
  complaint_window_days: { min: 1, max: 365, integer: true },
  slot_step_minutes: { min: 5, max: 120, integer: true }
};

const STRING_KEYS = new Set([
  'vietqr_bank_id',
  'vietqr_account_no',
  'vietqr_account_name',
  'telegram_chat_id'
]);

const SECRET_KEYS = new Set(['telegram_bot_token', 'telegram_chat_id']);
const WEIGHT_KEYS = ['skinType', 'goal', 'budget', 'duration', 'rating'];

export function maskSecret(value) {
  const str = String(value || '').trim();
  if (!str) return '';
  if (str.length <= 4) return '****';
  return `***${str.slice(-4)}`;
}

function isMaskedPlaceholder(value) {
  const str = String(value || '').trim();
  return str === '****' || /^\*{3,}/.test(str);
}

export function getAllSettings() {
  const rows = db.prepare('SELECT key, value, description, updated_at FROM system_settings').all();
  const result = {};
  for (const r of rows) {
    // Telegram Bot Token chỉ được đọc từ biến môi trường, không đọc từ SQLite.
    if (r.key === 'telegram_bot_token') continue;
    if (Object.prototype.hasOwnProperty.call(NUMERIC_RULES, r.key)) {
      result[r.key] = Number(r.value);
    } else if (r.key === 'consultation_weights') {
      try {
        result[r.key] = JSON.parse(r.value);
      } catch {
        result[r.key] = { skinType: 30, goal: 35, budget: 15, duration: 10, rating: 10 };
      }
    } else {
      result[r.key] = r.value;
    }
  }
  return result;
}

export function getAllSettingsSafe() {
  const raw = getAllSettings();
  const safe = { ...raw };
  for (const k of SECRET_KEYS) {
    const envVal = k === 'telegram_bot_token' ? process.env.TELEGRAM_BOT_TOKEN : process.env.TELEGRAM_CHAT_ID;
    safe[k] = maskSecret(envVal || raw[k]);
  }
  return safe;
}

export function getSettingsDetailed() {
  return db
    .prepare('SELECT key, value, description, updated_at FROM system_settings ORDER BY key')
    .all()
    .map((r) => (SECRET_KEYS.has(r.key) ? { ...r, value: maskSecret(r.value) } : r));
}

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

export function validateSettingsUpdates(updates) {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    throw badRequest('Dữ liệu cấu hình không hợp lệ');
  }

  const current = getAllSettings();
  const cleaned = {};

  for (const [key, val] of Object.entries(updates)) {
    if (Object.prototype.hasOwnProperty.call(NUMERIC_RULES, key)) {
      const rule = NUMERIC_RULES[key];
      if (typeof val === 'boolean' || val === '' || val === null || val === undefined) {
        throw badRequest(`Giá trị cấu hình "${key}" phải là số hợp lệ`);
      }
      const num = Number(val);
      if (!Number.isFinite(num)) {
        throw badRequest(`Giá trị cấu hình "${key}" phải là số hợp lệ`);
      }
      if (rule.integer && !Number.isInteger(num)) {
        throw badRequest(`Giá trị cấu hình "${key}" phải là số nguyên`);
      }
      if (num < rule.min || num > rule.max) {
        throw badRequest(`Giá trị cấu hình "${key}" phải nằm trong khoảng ${rule.min} đến ${rule.max}`);
      }
      cleaned[key] = num;
    } else if (key === 'telegram_bot_token') {
      throw badRequest('Không lưu Telegram Bot Token trong cơ sở dữ liệu. Hãy cấu hình TELEGRAM_BOT_TOKEN trong file .env của Backend.');
    } else if (key === 'consultation_weights') {
      if (!val || typeof val !== 'object' || Array.isArray(val)) {
        throw badRequest('Trọng số tư vấn phải là đối tượng hợp lệ');
      }
      const weights = {};
      let sum = 0;
      for (const wk of WEIGHT_KEYS) {
        const wv = Number(val[wk]);
        if (val[wk] === undefined || val[wk] === '' || typeof val[wk] === 'boolean' || !Number.isFinite(wv) || wv < 0 || wv > 100) {
          throw badRequest(`Trọng số "${wk}" phải là số từ 0 đến 100`);
        }
        weights[wk] = wv;
        sum += wv;
      }
      if (Math.round(sum * 100) / 100 !== 100) {
        throw badRequest(`Tổng các trọng số tư vấn phải bằng 100 (hiện tại: ${sum})`);
      }
      cleaned[key] = weights;
    } else if (STRING_KEYS.has(key)) {
      if (typeof val !== 'string') {
        throw badRequest(`Giá trị cấu hình "${key}" phải là chuỗi ký tự`);
      }
      // If UI submits back a masked secret unchanged, skip overwriting DB
      if (SECRET_KEYS.has(key) && isMaskedPlaceholder(val)) {
        continue;
      }
      cleaned[key] = val.trim();
    } else {
      throw badRequest(`Khóa cấu hình không được hỗ trợ: "${key}"`);
    }
  }

  const nextFull = cleaned.cancel_full_refund_hours ?? current.cancel_full_refund_hours ?? 24;
  const nextHalf = cleaned.cancel_half_refund_hours ?? current.cancel_half_refund_hours ?? 2;
  if (nextHalf > nextFull) {
    throw badRequest('Mốc hoàn 50% (cancel_half_refund_hours) không được lớn hơn mốc hoàn 100% (cancel_full_refund_hours)');
  }

  return cleaned;
}

export function updateSettings(updates, actor) {
  const cleaned = validateSettingsUpdates(updates);
  if (Object.keys(cleaned).length === 0) {
    return getAllSettingsSafe();
  }

  const upsert = db.prepare(`
    INSERT INTO system_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now', 'localtime'))
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = datetime('now', 'localtime')
  `);

  const auditDetail = {};
  for (const [k, v] of Object.entries(cleaned)) {
    auditDetail[k] = SECRET_KEYS.has(k) ? '[REDACTED]' : v;
  }

  withTransaction(() => {
    for (const [key, val] of Object.entries(cleaned)) {
      const serialized = typeof val === 'object' ? JSON.stringify(val) : String(val);
      upsert.run(key, serialized);
    }
    logAudit({
      actor,
      action: 'UPDATE_SETTINGS',
      entityType: 'SYSTEM_SETTINGS',
      entityId: 'GLOBAL',
      detail: auditDetail
    });
  });

  return getAllSettingsSafe();
}
