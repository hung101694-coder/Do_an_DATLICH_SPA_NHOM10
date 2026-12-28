import { db } from '../db/index.js';
import { getAllSettings } from './settingsService.js';
import { logAudit } from './auditService.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function sendTelegramMessage(text) {
  // C-02: Trong môi trường test tự động, không bắn request mạng thật ra api.telegram.org
  if (process.env.NODE_ENV === 'test' && process.env.ALLOW_REAL_TELEGRAM_IN_TEST !== 'true') {
    return { sent: false, skipped: true, reason: 'Bỏ qua gọi mạng Telegram thật trong môi trường test' };
  }

  const settings = getAllSettings();
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || settings.telegram_chat_id || '').trim();
  if (!token || !chatId) {
    return { sent: false, skipped: true, reason: 'Chưa cấu hình Telegram Bot Token hoặc Chat ID' };
  }

  try {
    const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML'
      }),
      signal: AbortSignal.timeout(5000)
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) {
      const reason = data?.description || `Telegram HTTP ${resp.status}`;
      console.error('[Telegram] Gửi thông báo thất bại:', reason);
      return { sent: false, skipped: false, reason, data };
    }
    return { sent: true, skipped: false, data };
  } catch (err) {
    console.error('[Telegram] Lỗi kết nối Telegram API:', err.message);
    return { sent: false, skipped: false, reason: err.message };
  }
}

export function createNotification({
  channel = 'INTERNAL',
  recipientRole = 'ALL',
  recipientUserId = null,
  title,
  message,
  bookingCode = '',
  pushTelegram = false
}) {
  const info = db.prepare(`
    INSERT INTO notifications (channel, recipient_role, recipient_user_id, title, message, booking_code)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(channel, recipientRole, recipientUserId, title, message, bookingCode);

  if (pushTelegram) {
    const safeTitle = escapeHtml(title);
    const safeMessage = escapeHtml(message);
    const safeCode = escapeHtml(bookingCode);
    const tgText = `<b>[Sen Việt Spa] ${safeTitle}</b>\n${safeMessage}${safeCode ? `\nMã lịch: <code>${safeCode}</code>` : ''}`;
    sendTelegramMessage(tgText)
      .then((res) => {
        if (!db.isOpen) return;
        if (res.sent) {
          db.prepare('UPDATE notifications SET telegram_sent = 1 WHERE id = ?').run(info.lastInsertRowid);
        } else if (!res.skipped) {
          logAudit({
            actor: null,
            action: 'TELEGRAM_SEND_FAILED',
            entityType: 'NOTIFICATION',
            entityId: String(info.lastInsertRowid),
            detail: { title, bookingCode, reason: res.reason }
          });
        }
      })
      .catch((err) => {
        if (!db.isOpen) return;
        console.error('[Telegram] Lỗi bất ngờ khi gửi thông báo:', err.message);
        try {
          logAudit({
            actor: null,
            action: 'TELEGRAM_SEND_FAILED',
            entityType: 'NOTIFICATION',
            entityId: String(info.lastInsertRowid),
            detail: { title, bookingCode, reason: err.message }
          });
        } catch {
          // ignore secondary audit error
        }
      });
  }

  return info.lastInsertRowid;
}

export function runReminderSweep() {
  const now = new Date();
  const rows = db.prepare(`
    SELECT a.id, a.booking_code, a.customer_id, a.appointment_date, a.start_minute,
           a.reminded_24h, a.reminded_2h, s.name AS service_name, u.full_name AS customer_name
    FROM appointments a
    JOIN services s ON s.id = a.service_id
    JOIN users u ON u.id = a.customer_id
    WHERE a.status = 'CONFIRMED' AND (a.reminded_24h = 0 OR a.reminded_2h = 0)
  `).all();

  let sentCount = 0;
  for (const row of rows) {
    const [y, m, d] = row.appointment_date.split('-').map(Number);
    const hh = Math.floor(row.start_minute / 60);
    const mm = row.start_minute % 60;
    const apptTime = new Date(y, m - 1, d, hh, mm, 0);
    const diffHours = (apptTime.getTime() - now.getTime()) / (1000 * 3600);
    const timeStr = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;

    if (row.reminded_24h === 0 && diffHours > 2 && diffHours <= 24.5) {
      createNotification({
        channel: 'CUSTOMER_REMINDER',
        recipientRole: 'CUSTOMER',
        recipientUserId: row.customer_id,
        title: 'Nhắc lịch hẹn trước 24 giờ',
        message: `Chào ${row.customer_name}, Sen Việt Spa nhắc bạn có lịch "${row.service_name}" vào ${row.appointment_date} lúc ${timeStr}.`,
        bookingCode: row.booking_code
      });
      db.prepare('UPDATE appointments SET reminded_24h = 1 WHERE id = ?').run(row.id);
      sentCount++;
    }

    if (row.reminded_2h === 0 && diffHours > 0 && diffHours <= 2.25) {
      createNotification({
        channel: 'CUSTOMER_REMINDER',
        recipientRole: 'CUSTOMER',
        recipientUserId: row.customer_id,
        title: 'Nhắc lịch hẹn trước 2 giờ',
        message: `Chào ${row.customer_name}, chỉ còn khoảng 2 giờ nữa tới lịch "${row.service_name}" (${timeStr} ngày ${row.appointment_date}). Hẹn gặp bạn tại Sen Việt Spa!`,
        bookingCode: row.booking_code
      });
      db.prepare('UPDATE appointments SET reminded_2h = 1 WHERE id = ?').run(row.id);
      sentCount++;
    }
  }
  return { checked: rows.length, sentCount };
}
