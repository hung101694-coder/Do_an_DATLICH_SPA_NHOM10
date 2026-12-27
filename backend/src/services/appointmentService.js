  import { db, withTransaction } from '../db/index.js';
import { getAllSettings } from './settingsService.js';
import { logAudit } from './auditService.js';
import { createNotification } from './notificationService.js';
import { syncPackageStatuses } from './packageService.js';
import {
  BLOCKING_STATUSES,
  expireOverdueHolds,
  minutesToTime,
  timeToMinutes
} from './schedulingService.js';
const REPORT_EXTENSION_MINUTES = 1;

/**
 * BR-03: Calculate exact refund based on hours remaining before appointment start.
 * >= 24h: 100% deposit refund
 * 2h .. <24h: 50% of standard 30% deposit (+ 100% of any excess prepay above 30% deposit)
 * < 2h or NO_SHOW: 0đ
 */
export function calculateRefund(appointment, now = new Date()) {
  const settings = getAllSettings();
  const fullHours = settings.cancel_full_refund_hours ?? 24;
  const halfHours = settings.cancel_half_refund_hours ?? 2;
  const depositPercent = settings.deposit_percent ?? 30;

  if (appointment.deposit_paid <= 0) {
    return { refundAmount: 0, refundRateLabel: 'Không có tiền cọc', hoursUntilAppointment: null };
  }

  const [y, m, d] = appointment.appointment_date.split('-').map(Number);
  const hh = Math.floor(appointment.start_minute / 60);
  const mm = appointment.start_minute % 60;
  const apptDate = new Date(y, m - 1, d, hh, mm, 0);
  const hoursUntil = (apptDate.getTime() - now.getTime()) / (1000 * 3600);

  const standardDeposit = Math.round((appointment.total_amount * depositPercent) / 100);
  const excessPrepay = Math.max(0, appointment.deposit_paid - standardDeposit);

  if (hoursUntil >= fullHours) {
    return {
      refundAmount: appointment.deposit_paid,
      refundRateLabel: `Hủy trước ≥ ${fullHours} giờ: hoàn 100% tiền đã thanh toán`,
      hoursUntilAppointment: Number(hoursUntil.toFixed(1))
    };
  }
  if (hoursUntil >= halfHours) {
    const halfDeposit = Math.round(Math.min(appointment.deposit_paid, standardDeposit) * 0.5);
    return {
      refundAmount: halfDeposit + excessPrepay,
      refundRateLabel: `Hủy từ ${halfHours} đến dưới ${fullHours} giờ: hoàn 50% mức cọc (và phần vượt cọc nếu có)`,
      hoursUntilAppointment: Number(hoursUntil.toFixed(1))
    };
  }
  return {
    refundAmount: 0,
    refundRateLabel: `Hủy dưới ${halfHours} giờ trước hẹn: không hoàn cọc`,
    hoursUntilAppointment: Number(hoursUntil.toFixed(1))
  };
}

export function getAppointmentById(id) {
  return db
    .prepare(
      `SELECT a.*,
              s.name AS service_name, s.code AS service_code, s.duration_minutes, s.category AS service_category,
              s.contraindications AS service_contraindications,
              c.full_name AS customer_name, c.email AS customer_email, c.phone AS customer_phone,
              t.full_name AS technician_name, t.specialty AS technician_specialty,
              r.name AS room_name, r.code AS room_code
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       JOIN users c ON c.id = a.customer_id
       JOIN users t ON t.id = a.technician_id
       JOIN rooms r ON r.id = a.room_id
       WHERE a.id = ?`
    )
    .get(Number(id));
}
// --- Khôi phục lịch đã hết hạn khi lễ tân xác nhận cọc muộn ---
function expiredDepositError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function assertCanReviveExpired(appt) {
  if (!(appt.deposit_required > 0) || appt.deposit_paid > 0) {
    throw expiredDepositError(400, 'Lịch này không có khoản cọc nào đang chờ xác nhận');
  }

  const [y, m, d] = appt.appointment_date.split('-').map(Number);
  const startAt = new Date(y, m - 1, d, Math.floor(appt.start_minute / 60), appt.start_minute % 60, 0);
  if (startAt.getTime() <= Date.now()) {
    throw expiredDepositError(400, 'Đã quá giờ hẹn nên không thể khôi phục lịch. Vui lòng hoàn tiền cho khách');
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
    throw expiredDepositError(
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
      const err = new Error('Không tìm thấy lịch hẹn');
      err.status = 404;
      throw err;
    }
        // Cọc đến muộn: lịch đã EXPIRED vẫn được khôi phục nếu khung giờ còn trống
    const revivedFromExpired = appt.status === 'EXPIRED';
    if (revivedFromExpired) {
      assertCanReviveExpired(appt);
    } else if (appt.status !== 'HOLD') {
      const err = new Error(`Không thể xác nhận cọc khi lịch đang ở trạng thái ${appt.status}`);
      err.status = 400;
      throw err;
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
      const err = new Error('Không tìm thấy lịch hẹn');
      err.status = 404;
      throw err;
    }
    if (actor.role === 'CUSTOMER' && appt.customer_id !== actor.id) {
      const err = new Error('Bạn không có quyền thao tác với lịch hẹn này');
      err.status = 403;
      throw err;
    }
    if (actor.role === 'TECHNICIAN') {
      const err = new Error('Kỹ thuật viên không có quyền báo chuyển khoản cọc');
      err.status = 403;
      throw err;
    }
    if (appt.status !== 'HOLD') {
      const err = new Error(`Chỉ có thể báo chuyển khoản khi lịch đang ở trạng thái Giữ chỗ (hiện tại: ${appt.status})`);
      err.status = 400;
      throw err;
    }
    if (appt.deposit_required <= 0) {
      const err = new Error('Lịch hẹn này không yêu cầu đặt cọc');
      err.status = 400;
      throw err;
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
      detail: { depositRequired: appt.deposit_required }
    });
    const updated = getAppointmentById(appt.id);
    const holdUntil = updated.hold_expires_at ? updated.hold_expires_at.slice(11, 16) : '';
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

export function rescheduleAppointment(id, { date, startMinute, technicianId = null }, actor) {
  expireOverdueHolds();
  const settings = getAllSettings();
  const cleanupMinutes = settings.cleanup_minutes ?? 15;

  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      const err = new Error('Không tìm thấy lịch hẹn');
      err.status = 404;
      throw err;
    }
    if (!['HOLD', 'CONFIRMED'].includes(appt.status)) {
      const err = new Error('Chỉ có thể đổi giờ với lịch đang Giữ chỗ hoặc Đã xác nhận');
      err.status = 400;
      throw err;
    }
    if (actor.role === 'CUSTOMER' && appt.customer_id !== actor.id) {
      const err = new Error('Bạn không có quyền đổi lịch hẹn này');
      err.status = 403;
      throw err;
    }
        if (actor.role === 'TECHNICIAN') {
      const err = new Error('Kỹ thuật viên không được đổi giờ lịch hẹn');
      err.status = 403;
      throw err;
    }

    const service = db.prepare('SELECT * FROM services WHERE id = ?').get(appt.service_id);
    const start = Number(startMinute);
    const end = start + service.duration_minutes;
    const blockedEnd = end + cleanupMinutes;
    const [y, m, d] = date.split('-').map(Number);
    const dow = new Date(y, m - 1, d).getDay();

    let techQuery = `
      SELECT u.id, u.full_name, ts.start_time, ts.end_time
      FROM users u
      JOIN technician_skills sk ON sk.technician_id = u.id AND sk.service_id = ?
      JOIN technician_shifts ts ON ts.technician_id = u.id AND ts.day_of_week = ? AND ts.is_active = 1
      WHERE u.role = 'TECHNICIAN' AND u.is_active = 1
    `;
    const params = [service.id, dow];
    if (technicianId) {
      techQuery += ' AND u.id = ?';
      params.push(Number(technicianId));
    }
    const candidateTechs = db.prepare(techQuery).all(...params);
    const placeholders = BLOCKING_STATUSES.map(() => '?').join(',');

    const overlapTech = db.prepare(
      `SELECT 1 FROM appointments
       WHERE id != ? AND technician_id = ? AND appointment_date = ? AND status IN (${placeholders})
       AND start_minute < ? AND blocked_end_minute > ? LIMIT 1`
    );

    let chosenTech = null;
    for (const t of candidateTechs) {
      if (start < timeToMinutes(t.start_time) || blockedEnd > timeToMinutes(t.end_time)) continue;
      if (!overlapTech.get(appt.id, t.id, date, ...BLOCKING_STATUSES, blockedEnd, start)) {
        chosenTech = t;
        break;
      }
    }
    if (!chosenTech) {
      const err = new Error('Khung giờ mới không còn KTV trống, vui lòng chọn giờ khác');
      err.status = 409;
      throw err;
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
      if (!overlapRoom.get(appt.id, r.id, date, ...BLOCKING_STATUSES, blockedEnd, start)) {
        chosenRoom = r;
        break;
      }
    }
    if (!chosenRoom) {
      const err = new Error('Khung giờ mới không còn phòng trống, vui lòng chọn giờ khác');
      err.status = 409;
      throw err;
    }

    db.prepare(`
      UPDATE appointments
      SET appointment_date = ?, start_minute = ?, end_minute = ?, blocked_end_minute = ?,
          technician_id = ?, room_id = ?, reminded_24h = 0, reminded_2h = 0,
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(date, start, end, blockedEnd, chosenTech.id, chosenRoom.id, appt.id);

    logAudit({
      actor,
      action: 'RESCHEDULE_APPOINTMENT',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: {
        from: `${appt.appointment_date} ${minutesToTime(appt.start_minute)}`,
        to: `${date} ${minutesToTime(start)}`,
        technicianId: chosenTech.id,
        roomId: chosenRoom.id
      }
    });

    return getAppointmentById(appt.id);
  });
}

export function cancelAppointment(id, reason, actor, { safetyRejection = false, nowOverride = null } = {}) {
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      const err = new Error('Không tìm thấy lịch hẹn');
      err.status = 404;
      throw err;
    }
    if (!['HOLD', 'CONFIRMED', 'CHECKED_IN'].includes(appt.status)) {
      const err = new Error(`Không thể hủy lịch ở trạng thái ${appt.status}`);
      err.status = 400;
      throw err;
    }
    if (actor.role === 'CUSTOMER' && appt.customer_id !== actor.id) {
      const err = new Error('Bạn không có quyền hủy lịch hẹn này');
      err.status = 403;
      throw err;
    }
        // KTV chỉ được "hủy" qua luồng từ chối an toàn (BR-06) và chỉ với lịch của mình
    if (actor.role === 'TECHNICIAN' && (!safetyRejection || appt.technician_id !== actor.id)) {
      const err = new Error('Kỹ thuật viên chỉ được từ chối lịch được phân công vì lý do an toàn');
      err.status = 403;
      throw err;
    }

    let refundInfo;
    if (safetyRejection) {
      // BR-06: KTV refuses unsuitable service -> not customer's fault, full 100% refund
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
      safetyRejection ? `KTV từ chối thực hiện vì lý do an toàn: ${reason}` : '',
      appt.id
    );

    // Return package session if it was a package booking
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

    logAudit({
      actor,
      action: safetyRejection ? 'KTV_SAFETY_REJECT' : 'CANCEL_APPOINTMENT',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: { reason, refundAmount: refundInfo.refundAmount, policy: refundInfo.refundRateLabel }
    });

    return { appointment: getAppointmentById(appt.id), refundInfo };
  });
}

export function checkInAppointment(id, actor) {
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      const err = new Error('Không tìm thấy lịch hẹn');
      err.status = 404;
      throw err;
    }
    if (appt.status !== 'CONFIRMED') {
      const err = new Error('Chỉ check-in được lịch ở trạng thái Đã xác nhận');
      err.status = 400;
      throw err;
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
      const err = new Error('Không tìm thấy lịch hẹn');
      err.status = 404;
      throw err;
    }
    if (appt.status !== 'CONFIRMED') {
      const err = new Error('Chỉ đánh dấu Không đến với lịch Đã xác nhận');
      err.status = 400;
      throw err;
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

export function ktvStartSession(id, { safetyConfirmed = false, safetyNote = '', swappedServiceId = null } = {}, actor) {
  if (safetyConfirmed !== true) {
    const err = new Error('KTV phải xác nhận tình trạng khách an toàn trước khi bắt đầu buổi làm');
    err.status = 400;
    throw err;
  }
  const trimmedSafetyNote = String(safetyNote || '').trim();
  if (!trimmedSafetyNote) {
    const err = new Error('Vui lòng nhập ghi chú kiểm tra an toàn trước khi bắt đầu buổi làm');
    err.status = 400;
    throw err;
  }
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      const err = new Error('Không tìm thấy lịch hẹn');
      err.status = 404;
      throw err;
    }
    if (actor.role === 'TECHNICIAN' && appt.technician_id !== actor.id) {
      const err = new Error('Lịch hẹn này không thuộc phân công của bạn');
      err.status = 403;
      throw err;
    }
    if (appt.status !== 'CHECKED_IN') {
      const err = new Error('Khách phải được Lễ tân Check-in trước khi KTV bắt đầu thực hiện');
      err.status = 400;
      throw err;
    }

    let swapText = '';
    let nextServiceId = appt.service_id;
    let nextTotal = appt.total_amount;
    let nextRemaining = appt.remaining_amount;

    if (swappedServiceId && Number(swappedServiceId) !== appt.service_id && appt.appointment_type === 'STANDARD') {
      const newSvc = db.prepare('SELECT * FROM services WHERE id = ? AND is_active = 1').get(Number(swappedServiceId));
      if (!newSvc) {
        const err = new Error('Dịch vụ đổi sang không tồn tại');
        err.status = 404;
        throw err;
      }
      swapText = `KTV đổi từ "${appt.service_name}" sang "${newSvc.name}" để đảm bảo an toàn (BR-06)`;
      nextServiceId = newSvc.id;
      nextTotal = newSvc.price;
      nextRemaining = Math.max(0, newSvc.price - appt.deposit_paid);
    }

    db.prepare(`
      UPDATE appointments
      SET status = 'IN_PROGRESS', service_id = ?, total_amount = ?, remaining_amount = ?,
          ktv_safety_confirmed = 1, ktv_safety_note = ?, ktv_rejected_or_swapped = ?,
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(nextServiceId, nextTotal, nextRemaining, safetyNote, swapText, appt.id);

    logAudit({
      actor,
      action: 'KTV_START_SESSION',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: { safetyNote, swapText }
    });
    return getAppointmentById(appt.id);
  });
}

export function ktvCompleteSession(id, { sessionNotes = '' }, actor) {
  return withTransaction(() => {
    const appt = getAppointmentById(id);
    if (!appt) {
      const err = new Error('Không tìm thấy lịch hẹn');
      err.status = 404;
      throw err;
    }
    if (actor.role === 'TECHNICIAN' && appt.technician_id !== actor.id) {
      const err = new Error('Lịch hẹn này không thuộc phân công của bạn');
      err.status = 403;
      throw err;
    }
    if (appt.status !== 'IN_PROGRESS') {
      const err = new Error('Buổi làm phải đang ở trạng thái Đang thực hiện');
      err.status = 400;
      throw err;
    }

    db.prepare(`
      UPDATE appointments
      SET status = 'COMPLETED', ktv_session_notes = ?, completed_at = datetime('now', 'localtime'),
          updated_at = datetime('now', 'localtime')
      WHERE id = ?
    `).run(sessionNotes, appt.id);

    logAudit({
      actor,
      action: 'KTV_COMPLETE_SESSION',
      entityType: 'APPOINTMENT',
      entityId: appt.booking_code,
      detail: { sessionNotes }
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
      const err = new Error('Không tìm thấy lịch hẹn');
      err.status = 404;
      throw err;
    }
    if (actor.role === 'CUSTOMER' && appt.customer_id !== actor.id) {
      const err = new Error('Bạn không có quyền xác nhận lịch hẹn này');
      err.status = 403;
      throw err;
    }
        if (!['CUSTOMER', 'ADMIN'].includes(actor.role)) {
      const err = new Error('Chỉ khách hàng (hoặc quản trị viên) mới được xác nhận hoàn thành');
      err.status = 403;
      throw err;
    }
    if (appt.status !== 'COMPLETED') {
      const err = new Error('Buổi làm chưa ở trạng thái Hoàn thành');
      err.status = 400;
      throw err;
    }

    // If remaining_amount === 0 (prepaid 100%, package session, or 0đ warranty), automatically mark PAID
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
      const err = new Error('Không tìm thấy lịch hẹn');
      err.status = 404;
      throw err;
    }
    if (!['COMPLETED', 'CUSTOMER_CONFIRMED'].includes(appt.status)) {
      const err = new Error('Chỉ thu phần còn lại khi buổi làm đã Hoàn thành hoặc Khách đã xác nhận');
      err.status = 400;
      throw err;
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

    return getAppointmentById(appt.id);
  });
}
