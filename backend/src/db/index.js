import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultDbPath = path.resolve(__dirname, '../../data/senviet.db');
const dbPath = process.env.DB_PATH || defaultDbPath;

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

export function initSchema() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf-8');
  db.exec(sql);

  // Xóa token Telegram cũ từng được lưu trong SQLite; bí mật chỉ còn trong biến môi trường.
  db.prepare("DELETE FROM system_settings WHERE key = 'telegram_bot_token'").run();

  // Che các token cũ nếu phiên bản trước từng ghi chúng vào JSON audit log.
  db.prepare(`
    UPDATE audit_logs
    SET detail_json = json_set(detail_json, '$.telegram_bot_token', '[REDACTED]')
    WHERE json_valid(detail_json)
      AND json_type(detail_json, '$.telegram_bot_token') IS NOT NULL
  `).run();

  const apptCols = db.prepare('PRAGMA table_info(appointments)').all();
  if (!apptCols.some((c) => c.name === 'deposit_reported_at')) {
    db.exec('ALTER TABLE appointments ADD COLUMN deposit_reported_at TEXT');
  }
}

/**
 * Executes a synchronous callback inside an exclusive SQLite IMMEDIATE transaction
 * so concurrent booking requests serialize deterministically without double-booking.
 */
export function withTransaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if transaction already aborted
    }
    throw err;
  }
}

export function getDbPath() {
  return dbPath;
}
