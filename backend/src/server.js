import './loadEnv.js'; // PHẢI là import đầu tiên: nạp .env trước khi các module khác đọc biến môi trường
import { db, initSchema } from './db/index.js';
import { ensureSeeded } from './db/seed.js';
import { createApp } from './app.js';
import { expireOverdueHolds } from './services/schedulingService.js';
import { syncPackageStatuses } from './services/packageService.js';
import { runReminderSweep } from './services/notificationService.js';

const demoMode = process.env.DEMO_MODE === 'true';

if (demoMode) {
  const seedResult = ensureSeeded();
  console.log(`[DEMO_MODE] ${seedResult.message}`);
} else {
  initSchema();
  const { cnt } = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
  if (cnt === 0) {
    console.warn(
      '[CẢNH BÁO] CSDL chưa có người dùng nào và DEMO_MODE đang tắt. ' +
        'Đặt DEMO_MODE=true trong backend/.env để nạp dữ liệu mẫu khi demo.'
    );
  }
}

const app = createApp();
const PORT = Number(process.env.PORT || 4000);

// Background housekeeping every 30 seconds: BR-02 hold expiration, package statuses & FR-12 24h/2h reminders
const housekeepingTimer = setInterval(() => {
  try {
    expireOverdueHolds();
    syncPackageStatuses();
    runReminderSweep();
  } catch (err) {
    console.error('[Housekeeping error]', err.message);
  }
}, 30000);
housekeepingTimer.unref();

const server = app.listen(PORT, () => {
  console.log(`Sen Việt Spa Backend running on http://localhost:${PORT}${demoMode ? ' (DEMO_MODE)' : ''}`);
});

// D-01: Graceful shutdown khi nhận SIGTERM / SIGINT để đóng kết nối HTTP và checkpoint SQLite WAL an toàn
let shuttingDown = false;
function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[${signal}] Đang đóng kết nối và lưu an toàn SQLite WAL...`);
  clearInterval(housekeepingTimer);

  const forceTimer = setTimeout(() => {
    process.exit(1);
  }, 5000);
  forceTimer.unref();

  server.close(() => {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      db.close();
    } catch {
      // ignore if already closed
    }
    process.exit(0);
  });
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
