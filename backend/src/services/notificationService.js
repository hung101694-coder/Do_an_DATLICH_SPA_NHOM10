import { db } from '../db/index.js';
import { getAllSettings } from './settingsService.js';

export async function sendTelegramMessage(text) {
  const settings = getAllSettings();
  const token = (settings.telegram_bot_token || '').trim();
  const chatId = (settings.telegram_chat_id || '').trim();
  if (!token || !chatId) {
    return { sent: false, reason: 'Chưa cấu hình Telegram Bot Token hoặc Chat ID' };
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
    const data = await resp.json();
    return { sent: Boolean(data.ok), data };
  } catch (err) {
    return { sent: false, reason: err.message };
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
    const tgText = `<b>[Sen Việt Spa] ${title}</b>\n${message}${bookingCode ? `\nMã lịch: <code>${bookingCode}</code>` : ''}`;
    sendTelegramMessage(tgText).then((res) => {
      if (res.sent) {
        db.prepare('UPDATE notifications SET telegram_sent = 1 WHERE id = ?').run(info.lastInsertRowid);
      }
    }).catch(() => {});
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
