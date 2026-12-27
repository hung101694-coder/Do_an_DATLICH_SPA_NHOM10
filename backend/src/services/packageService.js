import { db } from '../db/index.js';
import { logAudit } from './auditService.js';
import { createNotification } from './notificationService.js';

export function getLocalTodayDateStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addMonthsDateStr(months) {
  const d = new Date();
  d.setMonth(d.getMonth() + Number(months || 6));
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Tự động đồng bộ trạng thái COMPLETED và EXPIRED cho customer_packages:
 * - COMPLETED: remaining_sessions <= 0 và không còn lịch hẹn nào đang mở (HOLD/CONFIRMED/CHECKED_IN/IN_PROGRESS).
 * - EXPIRED: đang ACTIVE và expires_at < hôm nay.
 */
export function syncPackageStatuses() {
  const todayStr = getLocalTodayDateStr();

  const toComplete = db
    .prepare(
      `SELECT cp.id, cp.package_code
       FROM customer_packages cp
       WHERE cp.status = 'ACTIVE'
         AND cp.remaining_sessions <= 0
         AND NOT EXISTS (
           SELECT 1 FROM appointments a
           WHERE a.customer_package_id = cp.id
             AND a.status IN ('HOLD', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS')
         )`
    )
    .all();

  if (toComplete.length > 0) {
    const updComplete = db.prepare(`UPDATE customer_packages SET status = 'COMPLETED' WHERE id = ? AND status = 'ACTIVE'`);
    for (const row of toComplete) {
      const res = updComplete.run(row.id);
      if (res.changes > 0) {
        logAudit({
          actor: null,
          action: 'COMPLETE_PACKAGE',
          entityType: 'CUSTOMER_PACKAGE',
          entityId: row.package_code,
          detail: { reason: 'Đã sử dụng hoàn tất toàn bộ số buổi trong gói' }
        });
      }
    }
  }

  const toExpire = db
    .prepare(
      `SELECT id, package_code, expires_at
       FROM customer_packages
       WHERE status = 'ACTIVE' AND expires_at < ?`
    )
    .all(todayStr);

  if (toExpire.length > 0) {
    const updExpire = db.prepare(`UPDATE customer_packages SET status = 'EXPIRED' WHERE id = ? AND status = 'ACTIVE'`);
    for (const row of toExpire) {
      const res = updExpire.run(row.id);
      if (res.changes > 0) {
        logAudit({
          actor: null,
          action: 'EXPIRE_PACKAGE',
          entityType: 'CUSTOMER_PACKAGE',
          entityId: row.package_code,
          detail: { expiresAt: row.expires_at, reason: 'Gói liệu trình đã hết hạn sử dụng' }
        });
      }
    }
  }

  return { completed: toComplete.length, expired: toExpire.length };
}

/**
 * Tạo gói 1 buổi tặng 0đ (customer_packages) khi duyệt phương án GIFT_SESSION cho khiếu nại.
 * Gọi bên trong transaction của complaints.js.
 */
export function createGiftSessionPackage({ customerId, serviceId, complaintTicketCode, actor }) {
  const svc = db.prepare('SELECT * FROM services WHERE id = ?').get(Number(serviceId));
  if (!svc) {
    const err = new Error('Không tìm thấy dịch vụ gốc để tạo buổi tặng');
    err.status = 404;
    throw err;
  }

  const giftDefCode = `GIFT-SVC-${svc.id}`;
  let pkgDef = db.prepare('SELECT * FROM packages WHERE code = ?').get(giftDefCode);
  if (!pkgDef) {
    const defInfo = db
      .prepare(
        `INSERT INTO packages (
          code, name, description, service_id, total_sessions, original_price, package_price,
          validity_months, allow_installments, is_active
        ) VALUES (?, ?, ?, ?, 1, ?, 0, 6, 0, 0)`
      )
      .run(
        giftDefCode,
        `Buổi tặng bảo hành: ${svc.name}`,
        `Buổi dịch vụ tặng 0đ từ quy trình giải quyết khiếu nại / bảo hành (${svc.name}).`,
        svc.id,
        svc.price
      );
    pkgDef = db.prepare('SELECT * FROM packages WHERE id = ?').get(defInfo.lastInsertRowid);
  }

  let packageCode = `TANG-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  while (db.prepare('SELECT 1 FROM customer_packages WHERE package_code = ?').get(packageCode)) {
    packageCode = `TANG-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  }

  const expiresAt = addMonthsDateStr(6);
  const cpInfo = db
    .prepare(
      `INSERT INTO customer_packages (
        package_code, customer_id, package_id, payment_plan, total_sessions, remaining_sessions,
        total_price, paid_amount, expires_at, status
      ) VALUES (?, ?, ?, 'ONE_TIME', 1, 1, 0, 0, ?, 'ACTIVE')`
    )
    .run(packageCode, Number(customerId), pkgDef.id, expiresAt);

  db.prepare(
    `INSERT INTO package_installments (
      customer_package_id, installment_no, percent, amount, due_before_session, status, confirmed_by, paid_at
    ) VALUES (?, 1, 100, 0, 1, 'PAID', ?, datetime('now', 'localtime'))`
  ).run(cpInfo.lastInsertRowid, actor?.id || null);

  logAudit({
    actor,
    action: 'ISSUE_GIFT_SESSION',
    entityType: 'CUSTOMER_PACKAGE',
    entityId: packageCode,
    detail: { complaintTicketCode, serviceId: svc.id, serviceName: svc.name, expiresAt }
  });

  createNotification({
    channel: 'CUSTOMER_REMINDER',
    recipientRole: 'CUSTOMER',
    recipientUserId: Number(customerId),
    title: `Bạn được tặng 1 buổi miễn phí (${packageCode})`,
    message: `Phiếu khiếu nại ${complaintTicketCode} đã được duyệt phương án Tặng 1 buổi "${svc.name}" (0đ, hạn dùng đến ${expiresAt}). Bạn có thể dùng mã gói ${packageCode} để đặt lịch ngay.`,
    bookingCode: packageCode
  });

  return db
    .prepare(
      `SELECT cp.*, p.name AS package_name, p.service_id, s.name AS service_name
       FROM customer_packages cp
       JOIN packages p ON p.id = cp.package_id
       JOIN services s ON s.id = p.service_id
       WHERE cp.id = ?`
    )
    .get(cpInfo.lastInsertRowid);
}
