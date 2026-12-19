import './loadEnv.js'; // PHẢI là import đầu tiên: nạp .env trước khi các module khác đọc biến môi trường
import { db, initSchema } from './db/index.js';
import { ensureSeeded } from './db/seed.js';
import { createApp } from './app.js';
import { expireOverdueHolds } from './services/schedulingService.js';
import { runReminderSweep } from './services/notificationService.js';

const demoMode = process.env.DEMO_MODE === 'true';

if (demoMode) {
  // Chỉ chế độ demo mới tự nạp dữ liệu mẫu (tài khoản mẫu dùng mật khẩu chung 123456).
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

// Background housekeeping every 30 seconds: BR-02 hold expiration & FR-12 24h/2h reminders
setInterval(() => {
  try {
    expireOverdueHolds();
    runReminderSweep();
  } catch (err) {
    console.error('[Housekeeping error]', err.message);
  }
}, 30000);

app.listen(PORT, () => {
  console.log(`Sen Việt Spa Backend running on http://localhost:${PORT}${demoMode ? ' (DEMO_MODE)' : ''}`);
});
