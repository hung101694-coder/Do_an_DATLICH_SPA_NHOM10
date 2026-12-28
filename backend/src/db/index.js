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
  // B-01: Cột lưu trần hoàn cọc khi khách đổi lịch trong khung < 24h trước hẹn
  if (!apptCols.some((c) => c.name === 'max_refund_cap')) {
    db.exec('ALTER TABLE appointments ADD COLUMN max_refund_cap INTEGER');
  }

  // B-03: Nâng cấp ràng buộc CHECK của package_installments trên DB cũ để hỗ trợ trạng thái 'CANCELLED'
  const instTable = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'package_installments'")
    .get();
  if (instTable?.sql && !instTable.sql.includes("'CANCELLED'")) {
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE package_installments_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_package_id INTEGER NOT NULL REFERENCES customer_packages(id) ON DELETE CASCADE,
          installment_no INTEGER NOT NULL,
          percent INTEGER NOT NULL,
          amount INTEGER NOT NULL,
          due_before_session INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PAID', 'CANCELLED')),
          confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          paid_at TEXT
        );
        INSERT INTO package_installments_new (id, customer_package_id, installment_no, percent, amount, due_before_session, status, confirmed_by, paid_at)
        SELECT id, customer_package_id, installment_no, percent, amount, due_before_session, status, confirmed_by, paid_at
        FROM package_installments;
        DROP TABLE package_installments;
        ALTER TABLE package_installments_new RENAME TO package_installments;
        CREATE INDEX IF NOT EXISTS idx_pkg_installments_cp ON package_installments(customer_package_id, installment_no);
        COMMIT;
      `);
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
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
