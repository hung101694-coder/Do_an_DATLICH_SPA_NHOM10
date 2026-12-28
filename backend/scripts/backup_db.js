import '../src/loadEnv.js';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = process.env.DB_PATH || path.resolve(__dirname, '../data/senviet.db');
const backupDir = process.env.BACKUP_DIR || path.resolve(__dirname, '../backups');
const MAX_BACKUPS = Number(process.env.MAX_BACKUPS || 10);

if (!fs.existsSync(dbPath)) {
  console.log(`[Backup] Bỏ qua sao lưu vì chưa có tệp CSDL tại ${dbPath}`);
  process.exit(0);
}

fs.mkdirSync(backupDir, { recursive: true });

const now = new Date();
const stamp = [
  now.getFullYear(),
  String(now.getMonth() + 1).padStart(2, '0'),
  String(now.getDate()).padStart(2, '0'),
  '_',
  String(now.getHours()).padStart(2, '0'),
  String(now.getMinutes()).padStart(2, '0'),
  String(now.getSeconds()).padStart(2, '0')
].join('');

const targetPath = path.join(backupDir, `senviet_${stamp}.db`);
const escapedTarget = targetPath.replace(/'/g, "''");

// D-02: VACUUM INTO sao lưu trực tuyến an toàn ngay cả khi CSDL đang bật chế độ WAL
const conn = new DatabaseSync(dbPath);
try {
  conn.exec(`VACUUM INTO '${escapedTarget}';`);
  console.log(`[Backup] Đã sao lưu SQLite an toàn tới: ${targetPath}`);
} finally {
  conn.close();
}

// Giữ lại tối đa MAX_BACKUPS bản gần nhất để tránh đầy ổ đĩa VPS
const files = fs
  .readdirSync(backupDir)
  .filter((f) => /^senviet_\d{8}_\d{6}\.db$/.test(f))
  .sort();

while (files.length > MAX_BACKUPS) {
  const oldest = files.shift();
  fs.rmSync(path.join(backupDir, oldest), { force: true });
}
