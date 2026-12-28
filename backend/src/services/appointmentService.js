import { db, withTransaction } from '../db/index.js';
import { getAllSettings } from './settingsService.js';
import { logAudit } from './auditService.js';
import { createNotification } from './notificationService.js';
import { syncPackageStatuses } from './packageService.js';
import {
  BLOCKING_STATUSES,
  CONTRAINDICATION_LABELS,
  expireOverdueHolds,
  findMatchedContraindications,
  getTodayDateStr,
  minutesToTime,
  timeToMinutes
} from './schedulingService.js';

// B-05: Gia hạn giữ chỗ thêm 30 phút khi khách báo đã chuyển khoản (khớp hoàn toàn với UI QrDepositModal & Cổng Lễ tân)
const REPORT_EXTENSION_MINUTES = 30;

function apptError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function getAppointmentStartDate(appointment) {
  const [y, m, d] = appointment.appointment_date.split('-').map(Number);
  const hh = Math.floor(appointment.start_minute / 60);
  const mm = appointment.start_minute % 60;
  return new Date(y, m - 1, d, hh, mm, 0);
}

/**
 * BR-03: Calculate exact refund based on hours remaining before appointment start.
 * B-01: Nếu lịch từng được đổi giờ khi đã nằm trong khung phạt cọc (< 24h), áp trần max_refund_cap
 * để chặn lách luật "Đổi giờ sang tuần sau rồi Hủy ngay để lấy 100% cọc".
 */
export function calculateRefund(appointment, now = new Date()) {
  const settings = getAllSettings();
  const fullHours = settings.cancel_full_refund_hours ?? 24;
  const halfHours = settings.cancel_half_refund_hours ?? 2;
  const depositPercent = settings.deposit_percent ?? 30;

  if (appointment.deposit_paid <= 0) {
    return { refundAmount: 0, refundRateLabel: 'Không có tiền cọc', hoursUntilAppointment: null };
  }

  const apptDate = getAppointmentStartDate(appointment);
  const hoursUntil = (apptDate.getTime() - now.getTime()) / (1000 * 3600);

  const standardDeposit = Math.round((appointment.total_amount * depositPercent) / 100);
  const excessPrepay = Math.max(0, appointment.deposit_paid - standardDeposit);

  let computed;
  if (hoursUntil >= fullHours) {
    computed = {
      refundAmount: appointment.deposit_paid,
      refundRateLabel: `Hủy trước ≥ ${fullHours} giờ: hoàn 100% tiền đã thanh toán`,
      hoursUntilAppointment: Number(hoursUntil.toFixed(1))
    };
  } else if (hoursUntil >= halfHours) {
    const halfDeposit = Math.round(Math.min(appointment.deposit_paid, standardDeposit) * 0.5);
    computed = {
      refundAmount: halfDeposit + excessPrepay,
      refundRateLabel: `Hủy từ ${halfHours} đến dưới ${fullHours} giờ: hoàn 50% mức cọc (và phần vượt cọc nếu có)`,
      hoursUntilAppointment: Number(hoursUntil.toFixed(1))
    };
  } else {
    computed = {
      refundAmount: 0,
      refundRateLabel: `Hủy dưới ${halfHours} giờ trước hẹn: không hoàn cọc`,
      hoursUntilAppointment: Number(hoursUntil.toFixed(1))
    };
  }

  if (
    appointment.max_refund_cap !== null &&
    appointment.max_refund_cap !== undefined &&
    computed.refundAmount > Number(appointment.max_refund_cap)
  ) {
    computed.refundAmount = Number(appointment.max_refund_cap);
    computed.refundRateLabel = `${computed.refundRateLabel} (giới hạn theo mức hoàn tại thời điểm đổi lịch trước đó — BR-03)`;
  }

  return computed;
}

export function getAppointmentById(id) {
  return db
    .prepare(
      `SELECT a.*,
              s.name AS service_name, s.code AS service_code, s.duration_minutes, s.category AS service_category,
              s.contraindications AS service_contraindications,
              c.full_name AS customer_name, c.email AS customer_email, c.phone AS customer_phone,
              t.full_name AS technician_name, t.specialty AS technician_specialty,
              r.name AS room_name, r.code AS room_code, r.room_type AS current_room_type
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       JOIN users c ON c.id = a.customer_id
       JOIN users t ON t.id = a.technician_id
       JOIN rooms r ON r.id = a.room_id
       WHERE a.id = ?`
    )
    .get(Number(id));
}

function assertCanReviveExpired(appt) {
  if (!(appt.deposit_required > 0) || appt.deposit_paid > 0) {
    throw apptError(400, 'Lịch này không có khoản cọc nào đang chờ xác nhận');
  }

  const startAt = getAppointmentStartDate(appt);
  if (startAt.getTime() <= Date.now()) {
    throw apptError(400, 'Đã quá giờ hẹn nên không thể khôi phục lịch. Vui lòng hoàn tiền cho khách');
  }

  const placeholders = BLOCKING_STATUSES.map(() => '?').join(',');
  const taken = db
    .prepare(
      `SELECT 1 FROM appointments
       WHERE id != ? AND appointment_date = ? AND status IN (${placeholders})
         AND (technician_id = ? OR room_id = ?)
         AND start_minute < ? AND blocked_end_minute > ?
       LIMIT 1`
    )
    .get(
      appt.id,
      appt.appointment_date,
      ...BLOCKING_STATUSES,
      appt.technician_id,
      appt.room_id,
      appt.blocked_end_minute,
      appt.start_minute
    );
  if (taken) {
    throw apptError(
      409,
      'Khung giờ này đã có người khác đặt sau khi lịch hết hạn. Vui lòng hoàn tiền cho khách hoặc tạo lịch mới'
    );
  }
}

export function confirmDeposit(id, actor, { method = 'VIETQR', note = 'Lễ tân đối chiếu chuyển khoản thành công' } = {}) {
  expireOverdueHolds();
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      throw apptError(404, 'Không tìm thấy lịch hẹn');
    }
    const revivedFromExpired = appt.status === 'EXPIRED';
    if (revivedFromExpired) {
      assertCanReviveExpired(appt);
    } else if (appt.status !== 'HOLD') {
      throw apptError(400, `Không thể xác nhận cọc khi lịch đang ở trạng thái ${appt.status}`);
    }

    const paid = appt.deposit_required;
    const remaining = Math.max(0, appt.total_amount - paid);
    const nextStatus = 'CONFIRMED';

    db.prepare(`
      UPDATE appointments
      SET status = ?, deposit_paid = ?, remaining_amount = ?, hold_expires_at = NULL,
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(nextStatus, paid, remaining, appt.id);

    db.prepare(`
      INSERT INTO payments (appointment_id, type, amount, method, reference_code, status, confirmed_by, confirmed_at, note)
      VALUES (?, ?, ?, ?, ?, 'CONFIRMED', ?, datetime('now', 'localtime'), ?)
    `).run(
      appt.id,
      appt.payment_mode === 'PREPAY_100' ? 'PREPAY' : 'DEPOSIT',
      paid,
      method,
      appt.booking_code,
      actor.id,
      note
    );

    logAudit({
      actor,
      action: revivedFromExpired ? 'CONFIRM_DEPOSIT_AFTER_EXPIRY' : 'CONFIRM_DEPOSIT',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: { amount: paid, remaining, method, revivedFromExpired }
    });

    createNotification({
      channel: 'INTERNAL',
      recipientRole: 'RECEPTIONIST',
      title: 'Đã xác nhận tiền cọc',
      message: `Lịch ${appt.booking_code} (${appt.customer_name}) đã xác nhận ${paid.toLocaleString('vi-VN')}đ.`,
      bookingCode: appt.booking_code,
      pushTelegram: true
    });

    createNotification({
      channel: 'CUSTOMER_REMINDER',
      recipientRole: 'CUSTOMER',
      recipientUserId: appt.customer_id,
      title: 'Đặt lịch thành công',
      message: `Sen Việt Spa đã nhận ${paid.toLocaleString('vi-VN')}đ cho lịch ${appt.booking_code} (${appt.service_name} ngày ${appt.appointment_date} lúc ${minutesToTime(appt.start_minute)}).`,
      bookingCode: appt.booking_code
    });

    return getAppointmentById(appt.id);
  });
}

export function reportDepositTransfer(id, actor) {
  expireOverdueHolds();
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      throw apptError(404, 'Không tìm thấy lịch hẹn');
    }
    if (actor.role === 'CUSTOMER' && appt.customer_id !== actor.id) {
      throw apptError(403, 'Bạn không có quyền thao tác với lịch hẹn này');
    }
    if (actor.role === 'TECHNICIAN') {
      throw apptError(403, 'Kỹ thuật viên không có quyền báo chuyển khoản cọc');
    }
    if (appt.status !== 'HOLD') {
      throw apptError(400, `Chỉ có thể báo chuyển khoản khi lịch đang ở trạng thái Giữ chỗ (hiện tại: ${appt.status})`);
    }
    if (appt.deposit_required <= 0) {
      throw apptError(400, 'Lịch hẹn này không yêu cầu đặt cọc');
    }
    if (appt.deposit_reported_at) {
      return appt;
    }

    db.prepare(`
      UPDATE appointments
      SET deposit_reported_at = datetime('now', 'localtime'),
          hold_expires_at = MAX(COALESCE(hold_expires_at, ''), datetime('now', 'localtime', ?)),
          updated_at = datetime('now', 'localtime')
      WHERE id = ? AND status = 'HOLD'
    `).run(`+${REPORT_EXTENSION_MINUTES} minutes`, appt.id);

    logAudit({
      actor,
      action: 'REPORT_DEPOSIT_TRANSFER',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: { depositRequired: appt.deposit_required, extensionMinutes: REPORT_EXTENSION_MINUTES }
    });

    const updated = getAppointmentById(appt.id);
    createNotification({
      channel: 'INTERNAL',
      recipientRole: 'RECEPTIONIST',
      title: 'Khách báo đã chuyển khoản cọc',
      message: `Khách ${appt.customer_name} (${appt.customer_phone}) báo đã chuyển khoản ${appt.deposit_required.toLocaleString('vi-VN')}đ cho lịch ${appt.booking_code} (${appt.service_name} ngày ${appt.appointment_date} lúc ${minutesToTime(appt.start_minute)}). Vui lòng đối chiếu sao kê và xác nhận.`,
      bookingCode: appt.booking_code,
      pushTelegram: true
    });

    return updated;
  });
}

function parseValidIsoDate(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return null;
  const clean = dateStr.trim();
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return { clean, dow: dt.getDay() };
}

export function rescheduleAppointment(id, { date, startMinute, technicianId = null, nowOverride = null }, actor) {
  expireOverdueHolds();
  const settings = getAllSettings();
  const cleanupMinutes = settings.cleanup_minutes ?? 15;
  const stepMinutes = settings.slot_step_minutes ?? 30;
  const fullHours = settings.cancel_full_refund_hours ?? 24;
  const halfHours = settings.cancel_half_refund_hours ?? 2;

  // B-01: Validate đầy đủ ngày và giờ đầu vào (chống lỗi TypeError 500, ngày quá khứ, phút lẻ)
  const parsed = parseValidIsoDate(date);
  if (!parsed) {
    throw apptError(400, 'Ngày đổi lịch không hợp lệ (định dạng YYYY-MM-DD)');
  }
  const start = Number(startMinute);
  if (!Number.isInteger(start) || start < 0 || start >= 24 * 60 || start % stepMinutes !== 0) {
    throw apptError(400, `Giờ bắt đầu phải là bội số hợp lệ của ${stepMinutes} phút`);
  }

  const effectiveNow =
    process.env.NODE_ENV === 'test' &&
    nowOverride instanceof Date &&
    !Number.isNaN(nowOverride.getTime())
      ? nowOverride
      : new Date();

  const todayStr = getTodayDateStr();
  const nowMinutes = effectiveNow.getHours() * 60 + effectiveNow.getMinutes();
  if (parsed.clean < todayStr || (parsed.clean === todayStr && start <= nowMinutes + 15)) {
    throw apptError(400, 'Không thể đổi lịch về quá khứ hoặc quá sát giờ hiện tại');
  }

  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      throw apptError(404, 'Không tìm thấy lịch hẹn');
    }
    if (!['HOLD', 'CONFIRMED'].includes(appt.status)) {
      throw apptError(400, 'Chỉ có thể đổi giờ với lịch đang Giữ chỗ hoặc Đã xác nhận');
    }
    if (actor.role === 'CUSTOMER' && appt.customer_id !== actor.id) {
      throw apptError(403, 'Bạn không có quyền đổi lịch hẹn này');
    }
    if (actor.role === 'TECHNICIAN') {
      throw apptError(403, 'Kỹ thuật viên không được đổi giờ lịch hẹn');
    }

    // B-01: Chặn khách tự đổi giờ sát hẹn (< halfHours) và khóa trần hoàn cọc max_refund_cap nếu đổi trong khung < fullHours
    const currentStartAt = getAppointmentStartDate(appt);
    const hoursUntilCurrent = (currentStartAt.getTime() - effectiveNow.getTime()) / (1000 * 3600);
    if (actor.role === 'CUSTOMER' && appt.status === 'CONFIRMED' && hoursUntilCurrent < halfHours) {
      throw apptError(
        400,
        `Không thể tự đổi giờ khi còn dưới ${halfHours} giờ trước giờ hẹn (BR-03). Vui lòng liên hệ Lễ tân.`
      );
    }

    let nextRefundCap = appt.max_refund_cap ?? null;
    if (appt.deposit_paid > 0 && hoursUntilCurrent < fullHours) {
      const currentAllowedRefund = calculateRefund(appt, effectiveNow).refundAmount;
      nextRefundCap =
        nextRefundCap !== null && nextRefundCap !== undefined
          ? Math.min(Number(nextRefundCap), currentAllowedRefund)
          : currentAllowedRefund;
    }

    // B-01: Kiểm tra vượt hạn dùng gói liệu trình nếu lịch thuộc gói
    if (appt.customer_package_id) {
      const cp = db.prepare('SELECT expires_at, status FROM customer_packages WHERE id = ?').get(appt.customer_package_id);
      if (cp && parsed.clean > cp.expires_at) {
        throw apptError(400, `Ngày đổi lịch vượt quá hạn dùng gói liệu trình (${cp.expires_at} — BR-10)`);
      }
    }

    const service = db.prepare('SELECT * FROM services WHERE id = ?').get(appt.service_id);
    const end = start + service.duration_minutes;
    const blockedEnd = end + cleanupMinutes;
    const placeholders = BLOCKING_STATUSES.map(() => '?').join(',');

    // B-01: Kiểm tra trùng với lịch khác của chính khách hàng đó (selfOverlap)
    const selfOverlap = db
      .prepare(
        `SELECT 1 FROM appointments
         WHERE id != ? AND customer_id = ? AND appointment_date = ? AND status IN (${placeholders})
           AND start_minute < ? AND blocked_end_minute > ?
         LIMIT 1`
      )
      .get(appt.id, appt.customer_id, parsed.clean, ...BLOCKING_STATUSES, blockedEnd, start);
    if (selfOverlap) {
      throw apptError(409, 'Khách hàng đã có lịch hẹn khác trùng với khung giờ mới này');
    }

    let techQuery = `
      SELECT u.id, u.full_name, ts.start_time, ts.end_time
      FROM users u
      JOIN technician_skills sk ON sk.technician_id = u.id AND sk.service_id = ?
      JOIN technician_shifts ts ON ts.technician_id = u.id AND ts.day_of_week = ? AND ts.is_active = 1
      WHERE u.role = 'TECHNICIAN' AND u.is_active = 1
    `;
    const params = [service.id, parsed.dow];
    if (technicianId) {
      techQuery += ' AND u.id = ?';
      params.push(Number(technicianId));
    }
    const candidateTechs = db.prepare(techQuery).all(...params);

    const overlapTech = db.prepare(
      `SELECT 1 FROM appointments
       WHERE id != ? AND technician_id = ? AND appointment_date = ? AND status IN (${placeholders})
       AND start_minute < ? AND blocked_end_minute > ? LIMIT 1`
    );

    let chosenTech = null;
    for (const t of candidateTechs) {
      if (start < timeToMinutes(t.start_time) || blockedEnd > timeToMinutes(t.end_time)) continue;
      if (!overlapTech.get(appt.id, t.id, parsed.clean, ...BLOCKING_STATUSES, blockedEnd, start)) {
        chosenTech = t;
        break;
      }
    }
    if (!chosenTech) {
      throw apptError(409, 'Khung giờ mới không còn KTV trống, vui lòng chọn giờ khác');
    }

    const candidateRooms = db
      .prepare(
        service.room_type === 'DOUBLE'
          ? `SELECT * FROM rooms WHERE is_active = 1 AND room_type = 'DOUBLE' ORDER BY id`
          : `SELECT * FROM rooms WHERE is_active = 1 ORDER BY CASE WHEN room_type = 'SINGLE' THEN 0 ELSE 1 END, id`
      )
      .all();

    const overlapRoom = db.prepare(
      `SELECT 1 FROM appointments
       WHERE id != ? AND room_id = ? AND appointment_date = ? AND status IN (${placeholders})
       AND start_minute < ? AND blocked_end_minute > ? LIMIT 1`
    );

    let chosenRoom = null;
    for (const r of candidateRooms) {
      if (!overlapRoom.get(appt.id, r.id, parsed.clean, ...BLOCKING_STATUSES, blockedEnd, start)) {
        chosenRoom = r;
        break;
      }
    }
    if (!chosenRoom) {
      throw apptError(409, 'Khung giờ mới không còn phòng trống, vui lòng chọn giờ khác');
    }

    db.prepare(`
      UPDATE appointments
      SET appointment_date = ?, start_minute = ?, end_minute = ?, blocked_end_minute = ?,
          technician_id = ?, room_id = ?, max_refund_cap = ?, reminded_24h = 0, reminded_2h = 0,
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(parsed.clean, start, end, blockedEnd, chosenTech.id, chosenRoom.id, nextRefundCap, appt.id);

    logAudit({
      actor,
      action: 'RESCHEDULE_APPOINTMENT',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: {
        from: `${appt.appointment_date} ${minutesToTime(appt.start_minute)}`,
        to: `${parsed.clean} ${minutesToTime(start)}`,
        technicianId: chosenTech.id,
        roomId: chosenRoom.id,
        maxRefundCap: nextRefundCap
      }
    });

    return getAppointmentById(appt.id);
  });
}

export function cancelAppointment(id, reason, actor, { safetyRejection = false, nowOverride = null } = {}) {
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      throw apptError(404, 'Không tìm thấy lịch hẹn');
    }
    if (!['HOLD', 'CONFIRMED', 'CHECKED_IN'].includes(appt.status)) {
      throw apptError(400, `Không thể hủy lịch ở trạng thái ${appt.status}`);
    }
    if (actor.role === 'CUSTOMER' && appt.customer_id !== actor.id) {
      throw apptError(403, 'Bạn không có quyền hủy lịch hẹn này');
    }
    if (actor.role === 'TECHNICIAN' && (!safetyRejection || appt.technician_id !== actor.id)) {
      throw apptError(403, 'Kỹ thuật viên chỉ được từ chối lịch được phân công vì lý do an toàn');
    }

    let refundInfo;
    if (safetyRejection) {
      refundInfo = {
        refundAmount: appt.deposit_paid,
        refundRateLabel: 'KTV xác định không phù hợp trước buổi làm: hoàn 100% cọc (BR-06)'
      };
    } else {
      const effectiveNow =
        process.env.NODE_ENV === 'test' &&
        nowOverride instanceof Date &&
        !Number.isNaN(nowOverride.getTime())
          ? nowOverride
          : new Date();
      refundInfo = calculateRefund(appt, effectiveNow);
    }

    db.prepare(`
      UPDATE appointments
      SET status = 'CANCELLED', refund_amount = ?, cancel_reason = ?, cancelled_by = ?,
          cancelled_at = datetime('now', 'localtime'),
          ktv_rejected_or_swapped = CASE WHEN ? = 1 THEN ? ELSE ktv_rejected_or_swapped END,
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(
      refundInfo.refundAmount,
      reason || 'Khách hủy lịch',
      actor.id,
      safetyRejection ? 1 : 0,
      safetyRejection ? `KTV từ chối thực hiện vì lý do an toàn (BR-06)` : '',
      appt.id
    );

    if (appt.appointment_type === 'PACKAGE_SESSION' && appt.customer_package_id) {
      db.prepare('UPDATE customer_packages SET remaining_sessions = remaining_sessions + 1 WHERE id = ?').run(
        appt.customer_package_id
      );
    }

    if (refundInfo.refundAmount > 0) {
      const demoDeposit = db
        .prepare(
          `SELECT 1 FROM payments
           WHERE appointment_id = ?
             AND type IN ('DEPOSIT', 'PREPAY')
             AND status = 'CONFIRMED'
             AND method = 'BANK_AUTO_PHASE2'
           LIMIT 1`
        )
        .get(appt.id);
      const refundMethod = demoDeposit ? 'BANK_AUTO_PHASE2' : 'BANK_TRANSFER';

      db.prepare(`
        INSERT INTO payments (appointment_id, type, amount, method, reference_code, status, confirmed_by, confirmed_at, note)
        VALUES (?, 'REFUND', ?, ?, ?, 'CONFIRMED', ?, datetime('now', 'localtime'), ?)
      `).run(appt.id, refundInfo.refundAmount, refundMethod, appt.booking_code, actor.id, refundInfo.refundRateLabel);
    }

    // S-04: Không ghi lý do sức khỏe chi tiết vào audit_logs khi KTV từ chối an toàn
    logAudit({
      actor,
      action: safetyRejection ? 'KTV_SAFETY_REJECT' : 'CANCEL_APPOINTMENT',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: {
        reason: safetyRejection ? 'Từ chối vì chống chỉ định an toàn (BR-06)' : reason,
        refundAmount: refundInfo.refundAmount,
        policy: refundInfo.refundRateLabel
      }
    });

    return { appointment: getAppointmentById(appt.id), refundInfo };
  });
}

export function checkInAppointment(id, actor) {
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      throw apptError(404, 'Không tìm thấy lịch hẹn');
    }
    if (appt.status !== 'CONFIRMED') {
      throw apptError(400, 'Chỉ check-in được lịch ở trạng thái Đã xác nhận');
    }
    // B-08: Không cho check-in lịch đã qua ngày hoặc lịch của ngày tương lai (khi chạy thực tế ngoài NODE_ENV=test)
    const todayStr = getTodayDateStr();
    if (appt.appointment_date < todayStr) {
      throw apptError(400, `Lịch hẹn ngày ${appt.appointment_date} đã qua nên không thể Check-in`);
    }
    if (process.env.NODE_ENV !== 'test' && appt.appointment_date > todayStr) {
      throw apptError(400, `Chỉ được Check-in khách trong đúng ngày hẹn (${appt.appointment_date})`);
    }

    db.prepare(`UPDATE appointments SET status = 'CHECKED_IN', updated_at = datetime('now','localtime') WHERE id = ?`).run(appt.id);
    logAudit({ actor, action: 'CHECK_IN', entityType: 'APPOINTMENT', entityId: appt.booking_code, detail: {} });
    return getAppointmentById(appt.id);
  });
}

export function markNoShow(id, actor) {
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      throw apptError(404, 'Không tìm thấy lịch hẹn');
    }
    if (appt.status !== 'CONFIRMED') {
      throw apptError(400, 'Chỉ đánh dấu Không đến với lịch Đã xác nhận');
    }
    // B-08: Không cho đánh dấu Không đến trước giờ bắt đầu hẹn (tránh tịch thu cọc nhầm lịch tương lai)
    const startAt = getAppointmentStartDate(appt);
    if (Date.now() < startAt.getTime()) {
      throw apptError(
        400,
        `Chưa tới giờ hẹn (${appt.appointment_date} ${minutesToTime(appt.start_minute)}), không thể đánh dấu Không đến`
      );
    }

    db.prepare(`UPDATE appointments SET status = 'NO_SHOW', refund_amount = 0, updated_at = datetime('now','localtime') WHERE id = ?`).run(appt.id);
    logAudit({
      actor,
      action: 'MARK_NO_SHOW',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: { forfeitedDeposit: appt.deposit_paid }
    });
    if (appt.customer_package_id) {
      syncPackageStatuses();
    }
    return getAppointmentById(appt.id);
  });
}

export function ktvStartSession(id, { safetyConfirmed = true, safetyNote = '', swappedServiceId = null }, actor) {
  if (!safetyConfirmed) {
    throw apptError(400, 'KTV phải xác nhận tình trạng khách an toàn trước khi bắt đầu buổi làm');
  }
  const settings = getAllSettings();
  const cleanupMinutes = settings.cleanup_minutes ?? 15;

  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      throw apptError(404, 'Không tìm thấy lịch hẹn');
    }
    if (actor.role === 'TECHNICIAN' && appt.technician_id !== actor.id) {
      throw apptError(403, 'Lịch hẹn này không thuộc phân công của bạn');
    }
    if (appt.status !== 'CHECKED_IN') {
      throw apptError(400, 'Khách phải được Lễ tân Check-in trước khi KTV bắt đầu thực hiện');
    }

    let decl = {};
    try {
      decl = JSON.parse(appt.health_declaration_json || '{}');
    } catch {
      decl = {};
    }

    let swapText = '';
    let nextServiceId = appt.service_id;
    let nextTotal = appt.total_amount;
    let nextRemaining = appt.remaining_amount;
    let nextEnd = appt.end_minute;
    let nextBlockedEnd = appt.blocked_end_minute;
    let nextRoomId = appt.room_id;
    let overpaidRefund = 0;

    if (swappedServiceId && Number(swappedServiceId) !== appt.service_id) {
      if (appt.appointment_type !== 'STANDARD') {
        throw apptError(400, 'Chỉ lịch đặt buổi lẻ thông thường mới được phép đổi dịch vụ trực tiếp');
      }

      const newSvc = db.prepare('SELECT * FROM services WHERE id = ? AND is_active = 1').get(Number(swappedServiceId));
      if (!newSvc) {
        throw apptError(404, 'Dịch vụ đổi sang không tồn tại hoặc đã ngừng cung cấp');
      }

      // B-06: Kiểm tra chống chỉ định BR-06 cho dịch vụ mới
      const matchedContra = findMatchedContraindications(newSvc.contraindications, decl);
      if (matchedContra.length > 0) {
        const labels = matchedContra.map((c) => CONTRAINDICATION_LABELS[c] || c).join(', ');
        throw apptError(
          400,
          `Dịch vụ đổi sang "${newSvc.name}" cũng chống chỉ định với tình trạng của khách (${labels} — BR-06)`
        );
      }

      // B-06: Kiểm tra KTV có kỹ năng thực hiện dịch vụ mới
      const hasSkill = db
        .prepare('SELECT 1 FROM technician_skills WHERE technician_id = ? AND service_id = ?')
        .get(appt.technician_id, newSvc.id);
      if (!hasSkill) {
        throw apptError(400, `KTV phụ trách hiện chưa có kỹ năng thực hiện dịch vụ "${newSvc.name}"`);
      }

      nextEnd = appt.start_minute + newSvc.duration_minutes;
      nextBlockedEnd = nextEnd + cleanupMinutes;
      const placeholders = BLOCKING_STATUSES.map(() => '?').join(',');

      // Nếu dịch vụ mới dài hơn, kiểm tra ca làm và lịch kế tiếp của KTV
      if (nextBlockedEnd > appt.blocked_end_minute) {
        const [y, m, d] = appt.appointment_date.split('-').map(Number);
        const dow = new Date(y, m - 1, d).getDay();
        const shift = db
          .prepare('SELECT start_time, end_time FROM technician_shifts WHERE technician_id = ? AND day_of_week = ? AND is_active = 1')
          .get(appt.technician_id, dow);
        if (!shift || nextBlockedEnd > timeToMinutes(shift.end_time)) {
          throw apptError(409, `Thời lượng dịch vụ "${newSvc.name}" vượt quá giờ kết thúc ca làm của KTV`);
        }

        const techBusy = db
          .prepare(
            `SELECT 1 FROM appointments
             WHERE id != ? AND technician_id = ? AND appointment_date = ? AND status IN (${placeholders})
               AND start_minute < ? AND blocked_end_minute > ?
             LIMIT 1`
          )
          .get(appt.id, appt.technician_id, appt.appointment_date, ...BLOCKING_STATUSES, nextBlockedEnd, appt.start_minute);
        if (techBusy) {
          throw apptError(409, `KTV có lịch hẹn kế tiếp bị trùng nếu đổi sang dịch vụ dài ${newSvc.duration_minutes} phút`);
        }
      }

      // B-06: Kiểm tra tương thích loại phòng (DOUBLE) và thời lượng phòng
      const currentRoomFitsType = newSvc.room_type !== 'DOUBLE' || appt.current_room_type === 'DOUBLE';
      const currentRoomBusy =
        nextBlockedEnd > appt.blocked_end_minute &&
        Boolean(
          db
            .prepare(
              `SELECT 1 FROM appointments
               WHERE id != ? AND room_id = ? AND appointment_date = ? AND status IN (${placeholders})
                 AND start_minute < ? AND blocked_end_minute > ?
               LIMIT 1`
            )
            .get(appt.id, appt.room_id, appt.appointment_date, ...BLOCKING_STATUSES, nextBlockedEnd, appt.start_minute)
        );

      if (!currentRoomFitsType || currentRoomBusy) {
        const candidateRooms = db
          .prepare(
            newSvc.room_type === 'DOUBLE'
              ? `SELECT id FROM rooms WHERE is_active = 1 AND room_type = 'DOUBLE' ORDER BY id ASC`
              : `SELECT id FROM rooms WHERE is_active = 1 ORDER BY CASE WHEN room_type = 'SINGLE' THEN 0 ELSE 1 END, id ASC`
          )
          .all();
        const freeRoom = candidateRooms.find(
          (r) =>
            !db
              .prepare(
                `SELECT 1 FROM appointments
                 WHERE id != ? AND room_id = ? AND appointment_date = ? AND status IN (${placeholders})
                   AND start_minute < ? AND blocked_end_minute > ?
                 LIMIT 1`
              )
              .get(appt.id, r.id, appt.appointment_date, ...BLOCKING_STATUSES, nextBlockedEnd, appt.start_minute)
        );
        if (!freeRoom) {
          throw apptError(409, `Không còn phòng ${newSvc.room_type === 'DOUBLE' ? 'đôi' : ''} trống phù hợp cho dịch vụ "${newSvc.name}"`);
        }
        nextRoomId = freeRoom.id;
      }

      swapText = `KTV đổi từ "${appt.service_name}" sang "${newSvc.name}" để đảm bảo an toàn (BR-06)`;
      nextServiceId = newSvc.id;
      nextTotal = newSvc.price;
      nextRemaining = Math.max(0, newSvc.price - appt.deposit_paid);

      // B-06: Hoàn tiền thừa tự động nếu khách đã trả trước nhiều hơn giá dịch vụ mới (VD: PREPAY_100)
      overpaidRefund = Math.max(0, appt.deposit_paid - newSvc.price);
      if (overpaidRefund > 0) {
        const demoDeposit = db
          .prepare(
            `SELECT 1 FROM payments
             WHERE appointment_id = ?
               AND type IN ('DEPOSIT', 'PREPAY')
               AND status = 'CONFIRMED'
               AND method = 'BANK_AUTO_PHASE2'
             LIMIT 1`
          )
          .get(appt.id);
        const refundMethod = demoDeposit ? 'BANK_AUTO_PHASE2' : 'BANK_TRANSFER';
        db.prepare(`
          INSERT INTO payments (appointment_id, type, amount, method, reference_code, status, confirmed_by, confirmed_at, note)
          VALUES (?, 'REFUND', ?, ?, ?, 'CONFIRMED', ?, datetime('now', 'localtime'), ?)
        `).run(
          appt.id,
          overpaidRefund,
          refundMethod,
          appt.booking_code,
          actor.id,
          `Hoàn tiền chênh lệch do đổi từ "${appt.service_name}" sang "${newSvc.name}" (BR-06)`
        );
      }
    }

    db.prepare(`
      UPDATE appointments
      SET status = 'IN_PROGRESS', service_id = ?, room_id = ?, end_minute = ?, blocked_end_minute = ?,
          total_amount = ?, remaining_amount = ?, refund_amount = COALESCE(refund_amount, 0) + ?,
          ktv_safety_confirmed = 1, ktv_safety_note = ?, ktv_rejected_or_swapped = ?,
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(
      nextServiceId,
      nextRoomId,
      nextEnd,
      nextBlockedEnd,
      nextTotal,
      nextRemaining,
      overpaidRefund,
      safetyNote,
      swapText,
      appt.id
    );

    // S-04: Không ghi nội dung sức khỏe nhạy cảm (safetyNote) vào audit_logs hiển thị cho Admin
    logAudit({
      actor,
      action: 'KTV_START_SESSION',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: {
        safetyConfirmed: true,
        swappedToServiceId: nextServiceId !== appt.service_id ? nextServiceId : null,
        overpaidRefund
      }
    });
    return getAppointmentById(appt.id);
  });
}

export function ktvCompleteSession(id, { sessionNotes = '' }, actor) {
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      throw apptError(404, 'Không tìm thấy lịch hẹn');
    }
    if (actor.role === 'TECHNICIAN' && appt.technician_id !== actor.id) {
      throw apptError(403, 'Lịch hẹn này không thuộc phân công của bạn');
    }
    if (appt.status !== 'IN_PROGRESS') {
      throw apptError(400, 'Buổi làm phải đang ở trạng thái Đang thực hiện');
    }

    db.prepare(`
      UPDATE appointments
      SET status = 'COMPLETED', ktv_session_notes = ?, completed_at = datetime('now', 'localtime'),
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(sessionNotes, appt.id);

    // S-04: Không ghi nội dung dặn dò/sức khỏe (sessionNotes) vào audit_logs
    logAudit({
      actor,
      action: 'KTV_COMPLETE_SESSION',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: { hasSessionNotes: Boolean(String(sessionNotes || '').trim()) }
    });

    if (appt.customer_package_id) {
      syncPackageStatuses();
    }

    createNotification({
      channel: 'CUSTOMER_REMINDER',
      recipientRole: 'CUSTOMER',
      recipientUserId: appt.customer_id,
      title: 'Buổi làm đã hoàn thành',
      message: `KTV đã hoàn thành buổi "${appt.service_name}" (${appt.booking_code}). Vui lòng xác nhận hoàn thành và gửi đánh giá cho Sen Việt Spa nhé!`,
      bookingCode: appt.booking_code
    });

    return getAppointmentById(appt.id);
  });
}

export function customerConfirmCompletion(id, actor) {
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      throw apptError(404, 'Không tìm thấy lịch hẹn');
    }
    if (actor.role === 'CUSTOMER' && appt.customer_id !== actor.id) {
      throw apptError(403, 'Bạn không có quyền xác nhận lịch hẹn này');
    }
    if (!['CUSTOMER', 'ADMIN'].includes(actor.role)) {
      throw apptError(403, 'Chỉ khách hàng (hoặc quản trị viên) mới được xác nhận hoàn thành');
    }
    if (appt.status !== 'COMPLETED') {
      throw apptError(400, 'Buổi làm chưa ở trạng thái Hoàn thành');
    }

    const autoPaid = appt.remaining_amount <= 0;
    const nextStatus = autoPaid ? 'PAID' : 'CUSTOMER_CONFIRMED';

    db.prepare(`
      UPDATE appointments
      SET status = ?, customer_confirmed_at = datetime('now', 'localtime'),
          paid_at = CASE WHEN ? = 1 THEN datetime('now', 'localtime') ELSE paid_at END,
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(nextStatus, autoPaid ? 1 : 0, appt.id);

    logAudit({
      actor,
      action: 'CUSTOMER_CONFIRM_COMPLETION',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: { autoPaid, nextStatus }
    });

    if (appt.customer_package_id) {
      syncPackageStatuses();
    }

    return getAppointmentById(appt.id);
  });
}

export function collectRemainingPayment(id, { method = 'CASH', note = 'Thu phần còn lại tại quầy' }, actor) {
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      throw apptError(404, 'Không tìm thấy lịch hẹn');
    }
    if (!['COMPLETED', 'CUSTOMER_CONFIRMED'].includes(appt.status)) {
      throw apptError(400, 'Chỉ thu phần còn lại khi buổi làm đã Hoàn thành hoặc Khách đã xác nhận');
    }

    const amount = appt.remaining_amount;
    if (amount > 0) {
      db.prepare(`
        INSERT INTO payments (appointment_id, type, amount, method, reference_code, status, confirmed_by, confirmed_at, note)
        VALUES (?, 'REMAINING', ?, ?, ?, 'CONFIRMED', ?, datetime('now', 'localtime'), ?)
      `).run(appt.id, amount, method, appt.booking_code, actor.id, note);
    }

    db.prepare(`
      UPDATE appointments
      SET status = 'PAID', remaining_amount = 0,
          customer_confirmed_at = COALESCE(customer_confirmed_at, datetime('now', 'localtime')),
          paid_at = datetime('now', 'localtime'),
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(appt.id);

    logAudit({
      actor,
      action: 'COLLECT_REMAINING_PAYMENT',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: { amount, method, note }
    });

    if (appt.customer_package_id) {
      syncPackageStatuses();
    }

    return getAppointmentById(appt.id);
  });
}
