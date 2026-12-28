import { Router } from 'express';
import { db, withTransaction } from '../db/index.js';
import { authenticate, optionalAuth, requireRole } from '../middleware/auth.js';
import { logAudit } from '../services/auditService.js';
import { createNotification } from '../services/notificationService.js';
import { addMonthsDateStr, syncPackageStatuses } from '../services/packageService.js';

const router = Router();

function formatEnrollment(row, installments) {
  const nextSessionNo = row.total_sessions - row.remaining_sessions + 1;
  const blockedByInstallment = installments.find(
    (i) => i.due_before_session <= nextSessionNo && i.status === 'PENDING'
  );
  return {
    ...row,
    installments,
    nextSessionNo,
    canBookNextSession: row.status === 'ACTIVE' && row.remaining_sessions > 0 && !blockedByInstallment,
    blockedReason: blockedByInstallment
      ? `Cần thanh toán đợt ${blockedByInstallment.installment_no} (${blockedByInstallment.amount.toLocaleString('vi-VN')}đ) trước buổi thứ ${nextSessionNo}`
      : null
  };
}

// P-02: Khử N+1 query bằng 1 câu SELECT ... WHERE customer_package_id IN (...)
function hydrateEnrollments(rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const allInst = db
    .prepare(
      `SELECT * FROM package_installments
       WHERE customer_package_id IN (${placeholders})
       ORDER BY customer_package_id ASC, installment_no ASC`
    )
    .all(...ids);

  const byCp = new Map();
  for (const inst of allInst) {
    if (!byCp.has(inst.customer_package_id)) byCp.set(inst.customer_package_id, []);
    byCp.get(inst.customer_package_id).push(inst);
  }
  return rows.map((row) => formatEnrollment(row, byCp.get(row.id) || []));
}

function hydrateEnrollment(row) {
  return hydrateEnrollments([row])[0];
}

router.get('/', optionalAuth, (req, res) => {
  const includeInactive = req.query.includeInactive === 'true' && req.user?.role === 'ADMIN';
  const rows = db
    .prepare(
      `SELECT p.*, s.name AS service_name, s.duration_minutes, s.price AS single_service_price
       FROM packages p
       JOIN services s ON s.id = p.service_id
       ${includeInactive ? '' : 'WHERE p.is_active = 1'}
       ORDER BY p.id ASC`
    )
    .all();
  res.json({ packages: rows });
});

router.post('/', authenticate, requireRole('ADMIN'), (req, res) => {
  const {
    code,
    name,
    description = '',
    service_id,
    total_sessions,
    package_price,
    validity_months = 6,
    allow_installments = true
  } = req.body || {};
  const svc = db.prepare('SELECT * FROM services WHERE id = ?').get(Number(service_id));
  if (!svc || !code?.trim() || !name?.trim() || total_sessions === undefined || package_price === undefined) {
    return res.status(400).json({ error: 'Vui lòng nhập đầy đủ thông tin gói liệu trình' });
  }

  const sessions = Number(total_sessions);
  const pkgPrice = Number(package_price);
  const months = Number(validity_months);
  if (!Number.isInteger(sessions) || sessions < 1 || sessions > 100) {
    return res.status(400).json({ error: 'Số buổi gói phải là số nguyên từ 1 đến 100' });
  }
  if (!Number.isFinite(pkgPrice) || pkgPrice < 0 || !Number.isInteger(pkgPrice)) {
    return res.status(400).json({ error: 'Giá gói phải là số nguyên không âm' });
  }
  if (!Number.isInteger(months) || months < 1 || months > 60) {
    return res.status(400).json({ error: 'Thời hạn gói phải là số nguyên từ 1 đến 60 tháng' });
  }

  const cleanCode = code.trim().toUpperCase();
  if (db.prepare('SELECT 1 FROM packages WHERE code = ?').get(cleanCode)) {
    return res.status(409).json({ error: `Mã gói "${cleanCode}" đã tồn tại` });
  }

  const originalPrice = svc.price * sessions;
  const info = db
    .prepare(
      `INSERT INTO packages (code, name, description, service_id, total_sessions, original_price, package_price, validity_months, allow_installments, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    )
    .run(cleanCode, name.trim(), String(description || ''), svc.id, sessions, originalPrice, pkgPrice, months, allow_installments ? 1 : 0);

  const pkg = db.prepare('SELECT * FROM packages WHERE id = ?').get(info.lastInsertRowid);
  logAudit({ actor: req.user, action: 'CREATE_PACKAGE', entityType: 'PACKAGE', entityId: pkg.code, detail: { name: pkg.name } });
  res.status(201).json({ package: pkg });
});

router.put('/:id', authenticate, requireRole('ADMIN'), (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM packages WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy gói liệu trình' });
  const b = req.body || {};

  const nextName = b.name !== undefined ? String(b.name).trim() : existing.name;
  if (!nextName) return res.status(400).json({ error: 'Tên gói không được để trống' });

  const nextSessions = b.total_sessions !== undefined ? Number(b.total_sessions) : existing.total_sessions;
  const nextPrice = b.package_price !== undefined ? Number(b.package_price) : existing.package_price;
  const nextMonths = b.validity_months !== undefined ? Number(b.validity_months) : existing.validity_months;

  if (!Number.isInteger(nextSessions) || nextSessions < 1 || nextSessions > 100) {
    return res.status(400).json({ error: 'Số buổi gói phải là số nguyên từ 1 đến 100' });
  }
  if (!Number.isFinite(nextPrice) || nextPrice < 0 || !Number.isInteger(nextPrice)) {
    return res.status(400).json({ error: 'Giá gói phải là số nguyên không âm' });
  }
  if (!Number.isInteger(nextMonths) || nextMonths < 1 || nextMonths > 60) {
    return res.status(400).json({ error: 'Thời hạn gói phải là số nguyên từ 1 đến 60 tháng' });
  }

  db.prepare(
    `UPDATE packages SET name = ?, description = ?, total_sessions = ?, package_price = ?, validity_months = ?, allow_installments = ?, is_active = ? WHERE id = ?`
  ).run(
    nextName,
    b.description !== undefined ? String(b.description) : existing.description,
    nextSessions,
    nextPrice,
    nextMonths,
    b.allow_installments !== undefined ? (b.allow_installments ? 1 : 0) : existing.allow_installments,
    b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active,
    id
  );
  res.json({ package: db.prepare('SELECT * FROM packages WHERE id = ?').get(id) });
});

router.get('/my', authenticate, (req, res) => {
  syncPackageStatuses();
  const rows = db
    .prepare(
      `SELECT cp.*, p.name AS package_name, p.service_id, s.name AS service_name, s.duration_minutes
       FROM customer_packages cp
       JOIN packages p ON p.id = cp.package_id
       JOIN services s ON s.id = p.service_id
       WHERE cp.customer_id = ?
       ORDER BY cp.id DESC`
    )
    .all(req.user.id);
  res.json({ enrollments: hydrateEnrollments(rows) });
});

router.get('/enrollments', authenticate, requireRole('RECEPTIONIST', 'ADMIN'), (_req, res) => {
  syncPackageStatuses();
  const rows = db
    .prepare(
      `SELECT cp.*, p.name AS package_name, p.service_id, s.name AS service_name,
              u.full_name AS customer_name, u.phone AS customer_phone
       FROM customer_packages cp
       JOIN packages p ON p.id = cp.package_id
       JOIN services s ON s.id = p.service_id
       JOIN users u ON u.id = cp.customer_id
       ORDER BY cp.id DESC`
    )
    .all();
  res.json({ enrollments: hydrateEnrollments(rows) });
});

router.post('/purchase', authenticate, requireRole('CUSTOMER', 'RECEPTIONIST', 'ADMIN'), (req, res) => {
  const { packageId, paymentPlan = 'ONE_TIME', customerId } = req.body || {};
  if (!['ONE_TIME', 'INSTALLMENT_3'].includes(paymentPlan)) {
    return res.status(400).json({ error: 'Hình thức thanh toán gói không hợp lệ (chỉ hỗ trợ ONE_TIME hoặc INSTALLMENT_3)' });
  }
  const pkg = db.prepare('SELECT * FROM packages WHERE id = ? AND is_active = 1').get(Number(packageId));
  if (!pkg) return res.status(404).json({ error: 'Không tìm thấy gói liệu trình' });

  const targetCustomerId =
    req.user.role === 'CUSTOMER' ? req.user.id : Number(customerId || req.user.id);

  // B-08: Kiểm tra khách hàng tồn tại và đang hoạt động trước khi INSERT (tránh lỗi FOREIGN KEY 500)
  const targetCustomer = db
    .prepare(`SELECT id FROM users WHERE id = ? AND role = 'CUSTOMER' AND is_active = 1`)
    .get(targetCustomerId);
  if (!targetCustomer) {
    return res.status(400).json({ error: 'Khách hàng không tồn tại hoặc không hợp lệ để đăng ký gói' });
  }

  if (paymentPlan === 'INSTALLMENT_3' && !pkg.allow_installments) {
    return res.status(400).json({ error: 'Gói này chỉ hỗ trợ thanh toán một lần' });
  }

  const result = withTransaction(() => {
    const code = `GOI-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const expiresAt = addMonthsDateStr(pkg.validity_months || 6);
    const info = db
      .prepare(
        `INSERT INTO customer_packages (
          package_code, customer_id, package_id, payment_plan, total_sessions, remaining_sessions,
          total_price, paid_amount, expires_at, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'ACTIVE')`
      )
      .run(code, targetCustomerId, pkg.id, paymentPlan, pkg.total_sessions, pkg.total_sessions, pkg.package_price, expiresAt);

    const cpId = info.lastInsertRowid;
    const insertInst = db.prepare(`
      INSERT INTO package_installments (customer_package_id, installment_no, percent, amount, due_before_session, status)
      VALUES (?, ?, ?, ?, ?, 'PENDING')
    `);

    if (paymentPlan === 'INSTALLMENT_3') {
      const a1 = Math.round(pkg.package_price * 0.4);
      const a2 = Math.round(pkg.package_price * 0.3);
      const a3 = pkg.package_price - a1 - a2;
      const due2 = Math.min(4, pkg.total_sessions);
      const due3 = Math.min(Math.max(due2 + 1, 7), pkg.total_sessions);
      insertInst.run(cpId, 1, 40, a1, 1);
      insertInst.run(cpId, 2, 30, a2, due2);
      insertInst.run(cpId, 3, 30, a3, due3);
    } else {
      insertInst.run(cpId, 1, 100, pkg.package_price, 1);
    }

    logAudit({
      actor: req.user,
      action: 'PURCHASE_PACKAGE',
      entityType: 'CUSTOMER_PACKAGE',
      entityId: code,
      detail: { packageName: pkg.name, paymentPlan, totalPrice: pkg.package_price }
    });

    createNotification({
      channel: 'INTERNAL',
      recipientRole: 'RECEPTIONIST',
      title: 'Đăng ký gói liệu trình mới (Phase 2)',
      message: `Khách hàng vừa đăng ký "${pkg.name}" (${code}) hình thức ${paymentPlan === 'INSTALLMENT_3' ? 'Trả 3 đợt (40/30/30)' : 'Trả 1 lần'}.`,
      bookingCode: code
    });

    const row = db
      .prepare(
        `SELECT cp.*, p.name AS package_name, p.service_id, s.name AS service_name, s.duration_minutes
         FROM customer_packages cp
         JOIN packages p ON p.id = cp.package_id
         JOIN services s ON s.id = p.service_id
         WHERE cp.id = ?`
      )
      .get(cpId);
    return hydrateEnrollment(row);
  });

  res.status(201).json({ enrollment: result });
});

router.post('/installments/:installmentId/confirm', authenticate, requireRole('RECEPTIONIST', 'ADMIN'), (req, res) => {
  syncPackageStatuses();
  const instId = Number(req.params.installmentId);
  const inst = db.prepare('SELECT * FROM package_installments WHERE id = ?').get(instId);
  if (!inst) return res.status(404).json({ error: 'Không tìm thấy đợt thanh toán' });
  if (inst.status === 'PAID') return res.status(400).json({ error: 'Đợt thanh toán này đã được xác nhận' });
  if (inst.status === 'CANCELLED') return res.status(400).json({ error: 'Đợt thanh toán này đã bị hủy do dừng gói' });

  const cpCheck = db.prepare('SELECT status FROM customer_packages WHERE id = ?').get(inst.customer_package_id);
  if (!cpCheck || cpCheck.status !== 'ACTIVE') {
    return res.status(400).json({ error: 'Không thể thu đợt thanh toán cho gói không còn hoạt động' });
  }

  // B-08: Bắt buộc thu tuần tự từng đợt (không cho thu đợt 2/3 khi đợt trước còn PENDING)
  const earlierUnpaid = db
    .prepare(
      `SELECT installment_no FROM package_installments
       WHERE customer_package_id = ? AND installment_no < ? AND status = 'PENDING'
       ORDER BY installment_no ASC LIMIT 1`
    )
    .get(inst.customer_package_id, inst.installment_no);
  if (earlierUnpaid) {
    return res.status(400).json({
      error: `Vui lòng xác nhận thu Đợt ${earlierUnpaid.installment_no} trước khi thu Đợt ${inst.installment_no}`
    });
  }

  const enrollment = withTransaction(() => {
    db.prepare(`
      UPDATE package_installments
      SET status = 'PAID', confirmed_by = ?, paid_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(req.user.id, instId);

    db.prepare(`
      UPDATE customer_packages SET paid_amount = paid_amount + ? WHERE id = ?
    `).run(inst.amount, inst.customer_package_id);

    const cp = db.prepare('SELECT * FROM customer_packages WHERE id = ?').get(inst.customer_package_id);
    db.prepare(`
      INSERT INTO payments (customer_package_id, type, amount, method, reference_code, status, confirmed_by, confirmed_at, note)
      VALUES (?, 'PACKAGE_PAYMENT', ?, ?, ?, 'CONFIRMED', ?, datetime('now', 'localtime'), ?)
    `).run(
      cp.id,
      inst.amount,
      req.body?.method || 'VIETQR',
      cp.package_code,
      req.user.id,
      `Thanh toán đợt ${inst.installment_no} gói ${cp.package_code}`
    );

    logAudit({
      actor: req.user,
      action: 'CONFIRM_PACKAGE_INSTALLMENT',
      entityType: 'CUSTOMER_PACKAGE',
      entityId: cp.package_code,
      detail: { installmentNo: inst.installment_no, amount: inst.amount }
    });

    const fullRow = db
      .prepare(
        `SELECT cp.*, p.name AS package_name, p.service_id, s.name AS service_name, u.full_name AS customer_name
         FROM customer_packages cp
         JOIN packages p ON p.id = cp.package_id
         JOIN services s ON s.id = p.service_id
         JOIN users u ON u.id = cp.customer_id
         WHERE cp.id = ?`
      )
      .get(cp.id);
    return hydrateEnrollment(fullRow);
  });

  res.json({ enrollment });
});

router.post('/enrollments/:id/terminate', authenticate, requireRole('RECEPTIONIST', 'ADMIN'), (req, res) => {
  syncPackageStatuses();
  const id = Number(req.params.id);
  const cp = db
    .prepare(
      `SELECT cp.*, s.price AS single_price
       FROM customer_packages cp
       JOIN packages p ON p.id = cp.package_id
       JOIN services s ON s.id = p.service_id
       WHERE cp.id = ?`
    )
    .get(id);
  if (!cp) return res.status(404).json({ error: 'Không tìm thấy gói đã mua' });
  if (cp.status !== 'ACTIVE') return res.status(400).json({ error: `Gói không ở trạng thái đang hoạt động (hiện tại: ${cp.status})` });

  // B-03: Không cho tất toán thu bù/hoàn tiền trên gói buổi tặng bảo hành 0đ (GIFT-...)
  if (cp.total_price <= 0 || String(cp.package_code || '').startsWith('GIFT-')) {
    return res.status(400).json({
      error: 'Gói buổi tặng bảo hành (0đ) không áp dụng dừng gói tất toán hoàn/thu bù tiền'
    });
  }

  const inProgressAppt = db
    .prepare(
      `SELECT booking_code FROM appointments
       WHERE customer_package_id = ? AND status = 'IN_PROGRESS'
       LIMIT 1`
    )
    .get(cp.id);
  if (inProgressAppt) {
    return res.status(400).json({
      error: `Không thể dừng gói khi lịch ${inProgressAppt.booking_code} đang thực hiện (IN_PROGRESS)`
    });
  }

  const settlement = withTransaction(() => {
    const upcomingAppts = db
      .prepare(
        `SELECT id, booking_code FROM appointments
         WHERE customer_package_id = ? AND status IN ('HOLD', 'CONFIRMED', 'CHECKED_IN')`
      )
      .all(cp.id);

    const cancelStmt = db.prepare(`
      UPDATE appointments
      SET status = 'CANCELLED',
          cancel_reason = ?,
          cancelled_by = ?,
          cancelled_at = datetime('now', 'localtime'),
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `);
    for (const appt of upcomingAppts) {
      cancelStmt.run(`Tự động hủy do chấm dứt gói liệu trình ${cp.package_code}`, req.user.id, appt.id);
    }

    // B-03: Hủy toàn bộ các đợt trả góp còn PENDING khi dừng gói
    db.prepare(`
      UPDATE package_installments
      SET status = 'CANCELLED'
      WHERE customer_package_id = ? AND status = 'PENDING'
    `).run(cp.id);

    const cancelledCount = upcomingAppts.length;
    const restoredRemaining = Math.min(cp.total_sessions, cp.remaining_sessions + cancelledCount);

    const usedSessions = Math.max(0, cp.total_sessions - restoredRemaining);
    const usedRetailValue = usedSessions * cp.single_price;
    const balance = cp.paid_amount - usedRetailValue;
    const refundToCustomer = balance > 0 ? balance : 0;
    const extraDueFromCustomer = balance < 0 ? Math.abs(balance) : 0;

    const method = req.body?.method || (refundToCustomer > 0 ? 'BANK_TRANSFER' : 'CASH');
    if (refundToCustomer > 0) {
      db.prepare(`
        INSERT INTO payments (
          customer_package_id, type, amount, method, reference_code, status, confirmed_by, confirmed_at, note
        ) VALUES (?, 'REFUND', ?, ?, ?, 'CONFIRMED', ?, datetime('now', 'localtime'), ?)
      `).run(
        cp.id,
        refundToCustomer,
        method,
        cp.package_code,
        req.user.id,
        `Hoàn tiền chênh lệch khi dừng gói ${cp.package_code} (đã dùng ${usedSessions} buổi lẻ = ${usedRetailValue.toLocaleString('vi-VN')}đ)`
      );
    } else if (extraDueFromCustomer > 0) {
      db.prepare(`
        INSERT INTO payments (
          customer_package_id, type, amount, method, reference_code, status, confirmed_by, confirmed_at, note
        ) VALUES (?, 'PACKAGE_PAYMENT', ?, ?, ?, 'CONFIRMED', ?, datetime('now', 'localtime'), ?)
      `).run(
        cp.id,
        extraDueFromCustomer,
        method,
        cp.package_code,
        req.user.id,
        `Thu bù chênh lệch theo giá lẻ khi dừng gói ${cp.package_code} (đã dùng ${usedSessions} buổi lẻ = ${usedRetailValue.toLocaleString('vi-VN')}đ)`
      );
    }

    const finalPaidAmount = cp.paid_amount + extraDueFromCustomer - refundToCustomer;
    db.prepare(`
      UPDATE customer_packages
      SET status = 'TERMINATED', remaining_sessions = ?, paid_amount = ?
      WHERE id = ?
    `).run(restoredRemaining, finalPaidAmount, cp.id);

    logAudit({
      actor: req.user,
      action: 'TERMINATE_PACKAGE',
      entityType: 'CUSTOMER_PACKAGE',
      entityId: cp.package_code,
      detail: {
        usedSessions,
        cancelledAppointments: upcomingAppts.map((a) => a.booking_code),
        usedRetailValue,
        paidAmount: cp.paid_amount,
        refundToCustomer,
        extraDueFromCustomer
      }
    });

    createNotification({
      channel: 'CUSTOMER_REMINDER',
      recipientRole: 'CUSTOMER',
      recipientUserId: cp.customer_id,
      title: `Đã tất toán dừng gói ${cp.package_code}`,
      message: `Gói ${cp.package_code} đã được dừng (đã dùng ${usedSessions} buổi, tự động hủy ${cancelledCount} lịch sắp tới). ${
        refundToCustomer > 0
          ? `Số tiền hoàn lại: ${refundToCustomer.toLocaleString('vi-VN')}đ.`
          : extraDueFromCustomer > 0
            ? `Số tiền đã thu bù: ${extraDueFromCustomer.toLocaleString('vi-VN')}đ.`
            : 'Số tiền đã cân bằng.'
      }`,
      bookingCode: cp.package_code
    });

    return {
      packageCode: cp.package_code,
      usedSessions,
      cancelledAppointmentsCount: cancelledCount,
      cancelledAppointmentCodes: upcomingAppts.map((a) => a.booking_code),
      singlePrice: cp.single_price,
      usedRetailValue,
      paidAmount: cp.paid_amount,
      refundToCustomer,
      extraDueFromCustomer
    };
  });

  res.json({ settlement });
});

export default router;
