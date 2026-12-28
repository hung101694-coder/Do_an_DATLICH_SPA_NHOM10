import QRCode from 'qrcode';
import { db, withTransaction } from '../db/index.js';
import { getAllSettings } from './settingsService.js';
import { logAudit } from './auditService.js';
import { createNotification } from './notificationService.js';
import { syncPackageStatuses } from './packageService.js';

export const BLOCKING_STATUSES = [
  'HOLD',
  'CONFIRMED',
  'CHECKED_IN',
  'IN_PROGRESS',
  'COMPLETED',
  'CUSTOMER_CONFIRMED',
  'PAID'
];

export function timeToMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function minutesToTime(totalMin) {
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatLocalDatetime(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  const hh = String(dateObj.getHours()).padStart(2, '0');
  const mm = String(dateObj.getMinutes()).padStart(2, '0');
  const ss = String(dateObj.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

export function getTodayDateStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * BR-02: Automatically expire HOLD appointments past hold_expires_at.
 */
export function expireOverdueHolds() {
  const nowStr = formatLocalDatetime(new Date());
  const overdue = db
    .prepare(
      `SELECT id, booking_code
       FROM appointments
       WHERE status = 'HOLD'
         
         AND hold_expires_at IS NOT NULL
         AND hold_expires_at <= ?`
    )
    .all(nowStr);

  if (overdue.length === 0) return 0;

  return withTransaction(() => {
    const upd = db.prepare(`
      UPDATE appointments
      SET status = 'EXPIRED', updated_at = datetime('now', 'localtime')
      WHERE id = ? AND status = 'HOLD'
    `);
    for (const item of overdue) {
      const res = upd.run(item.id);
      if (res.changes > 0) {
        logAudit({
          actor: null,
          action: 'EXPIRE_HOLD',
          entityType: 'APPOINTMENT',
          entityId: item.booking_code,
          detail: { reason: 'Quá hạn giữ chỗ 15 phút chưa xác nhận cọc' }
        });
      }
    }
    return overdue.length;
  });
}

function getDayOfWeek(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
}

/**
 * FR-03 & BR-04: Compute available start slots where BOTH a skilled KTV and suitable Room
 * are free for (duration_minutes + cleanup_minutes) inside the KTV's working shift.
 */
export function getAvailableSlots({ serviceId, date, technicianId = null, ignorePast = false, skipHousekeeping = false }) {
  if (!skipHousekeeping) {
    expireOverdueHolds();
    syncPackageStatuses();
  }

  const service = db.prepare('SELECT * FROM services WHERE id = ? AND is_active = 1').get(Number(serviceId));
  if (!service) {
    const err = new Error('Không tìm thấy dịch vụ');
    err.status = 404;
    throw err;
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
    const err = new Error('Ngày đặt lịch không hợp lệ (YYYY-MM-DD)');
    err.status = 400;
    throw err;
  }

  const settings = getAllSettings();
  const cleanupMinutes = settings.cleanup_minutes ?? 15;
  const stepMinutes = settings.slot_step_minutes ?? 30;
  const blockDuration = service.duration_minutes + cleanupMinutes;
  const dow = getDayOfWeek(date);

  // Eligible technicians with skill and active shift on that day
  let techQuery = `
    SELECT u.id, u.full_name, u.specialty, ts.start_time, ts.end_time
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
  const techs = db.prepare(techQuery).all(...params);

  // Suitable active rooms (DOUBLE service requires DOUBLE room; SINGLE service can use SINGLE or DOUBLE if needed, prefer SINGLE)
  const rooms = db
    .prepare(
      service.room_type === 'DOUBLE'
        ? `SELECT * FROM rooms WHERE is_active = 1 AND room_type = 'DOUBLE' ORDER BY id`
        : `SELECT * FROM rooms WHERE is_active = 1 ORDER BY CASE WHEN room_type = 'SINGLE' THEN 0 ELSE 1 END, id`
    )
    .all();

  if (techs.length === 0 || rooms.length === 0) {
    return { service, date, cleanupMinutes, blockDuration, slots: [], allSlots: [] };
  }

  const placeholders = BLOCKING_STATUSES.map(() => '?').join(',');
  const existing = db
    .prepare(
      `SELECT technician_id, room_id, start_minute, blocked_end_minute
       FROM appointments
       WHERE appointment_date = ? AND status IN (${placeholders})`
    )
    .all(date, ...BLOCKING_STATUSES);

  const minStartBound = Math.min(...techs.map((t) => timeToMinutes(t.start_time)));
  const maxEndBound = Math.max(...techs.map((t) => timeToMinutes(t.end_time)));

  const todayStr = getTodayDateStr();
  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  const slots = [];
  const allSlots = [];
  for (let start = minStartBound; start + blockDuration <= maxEndBound; start += stepMinutes) {
    if (!ignorePast && date < todayStr) continue;
    if (!ignorePast && date === todayStr && start <= nowMinutes + 15) continue;

    const end = start + service.duration_minutes;
    const blockedEnd = start + blockDuration;

    // Find technicians free across [start, blockedEnd) within their shift
    const freeTechs = techs.filter((t) => {
      const shiftStart = timeToMinutes(t.start_time);
      const shiftEnd = timeToMinutes(t.end_time);
      if (start < shiftStart || blockedEnd > shiftEnd) return false;
      return !existing.some(
        (a) => a.technician_id === t.id && a.start_minute < blockedEnd && a.blocked_end_minute > start
      );
    });

    // Find rooms free across [start, blockedEnd)
    const freeRooms = rooms.filter(
      (r) =>
        !existing.some(
          (a) => a.room_id === r.id && a.start_minute < blockedEnd && a.blocked_end_minute > start
        )
    );

    const available = freeTechs.length > 0 && freeRooms.length > 0;
    const unavailableReason = available
      ? null
      : freeTechs.length === 0 && freeRooms.length === 0
        ? 'Đã kín lịch'
        : freeTechs.length === 0
          ? 'Hết KTV trống'
          : 'Hết phòng trống';

    const slotObj = {
      startMinute: start,
      endMinute: end,
      blockedEndMinute: blockedEnd,
      startTime: minutesToTime(start),
      endTime: minutesToTime(end),
      available,
      unavailableReason,
      availableTechnicians: freeTechs.map((t) => ({
        id: t.id,
        full_name: t.full_name,
        specialty: t.specialty
      })),
      availableRoomCount: freeRooms.length
    };

    allSlots.push(slotObj);
    if (available) {
      slots.push(slotObj);
    }
  }

  return {
    service: {
      id: service.id,
      name: service.name,
      duration_minutes: service.duration_minutes,
      price: service.price,
      room_type: service.room_type
    },
    date,
    cleanupMinutes,
    blockDuration,
    slots,
    allSlots
  };
}

export function getAvailabilitySummary({ serviceId, days = 7, technicianId = null }) {
  expireOverdueHolds();
  syncPackageStatuses();

  const totalDays = Math.min(14, Math.max(1, Number(days) || 7));
  const summary = [];
  const base = new Date();
  base.setHours(0, 0, 0, 0);

  for (let i = 0; i < totalDays; i++) {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const res = getAvailableSlots({
      serviceId,
      date: dateStr,
      technicianId,
      skipHousekeeping: true
    });
    summary.push({
      date: dateStr,
      availableCount: res.slots.length,
      totalSlots: res.allSlots.length,
      earliestStartTime: res.slots[0]?.startTime || null
    });
  }

  return {
    serviceId: Number(serviceId),
    technicianId: technicianId ? Number(technicianId) : null,
    days: summary
  };
}

export async function buildPaymentQrData({ bookingCode, amount, holdExpiresAt = null }) {
  const settings = getAllSettings();
  const bankId = settings.vietqr_bank_id || 'MB';
  const accountNo = settings.vietqr_account_no || '0987654321';
  const accountName = settings.vietqr_account_name || 'SEN VIET SPA';

  const info = `COC ${bookingCode}`;
  const vietQrUrl = `https://img.vietqr.io/image/${encodeURIComponent(bankId)}-${encodeURIComponent(accountNo)}-compact2.png?amount=${amount}&addInfo=${encodeURIComponent(info)}&accountName=${encodeURIComponent(accountName)}`;

  const payloadText = `SENVIET|${bankId}|${accountNo}|${amount}|${info}`;
  const localQrDataUrl = await QRCode.toDataURL(payloadText, {
    width: 240,
    margin: 2,
    color: { dark: '#1B4332', light: '#FAF6F0' }
  });

  let holdRemainingSeconds = null;
  if (holdExpiresAt) {
    const expiresMs = new Date(String(holdExpiresAt).replace(' ', 'T')).getTime();
    if (!Number.isNaN(expiresMs)) {
      holdRemainingSeconds = Math.max(0, Math.floor((expiresMs - Date.now()) / 1000));
    }
  }

  return {
    bankId,
    accountNo,
    accountName,
    amount,
    transferContent: info,
    vietQrUrl,
    localQrDataUrl,
    holdRemainingSeconds
  };
}

function generateBookingCode(dateStr) {
  const yymmdd = dateStr.replace(/-/g, '').slice(2);
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `SV-${yymmdd}-${rand}`;
}
// --- A7: chống giữ chỗ ảo ---
const MAX_ACTIVE_HOLDS = 2; // số lịch giữ chỗ chưa cọc tối đa mỗi khách
const MAX_UNPAID_UPCOMING = 3; // số lịch sắp tới không cọc tối đa mỗi khách

function bookingError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}
/**
 * FR-04 & NFR-06: Atomic appointment hold inside BEGIN IMMEDIATE transaction.
 * Guarantees 0 double-bookings even under 100 simultaneous requests.
 */
export const CONTRAINDICATION_LABELS = {
  pregnant: 'Đang mang thai',
  retinol: 'Đang dùng Retinol / Isotretinoin',
  open_wound: 'Có vết thương hở / viêm nhiễm da',
  severe_allergy: 'Dị ứng nặng',
  hypertension: 'Huyết áp cao / bệnh tim mạch',
  recent_peel: 'Mới peel / điều trị xâm lấn gần đây',
  sensitive: 'Da nhạy cảm'
};

export function findMatchedContraindications(contraindicationsRaw, healthDeclaration = {}) {
  let contraindications = [];
  if (Array.isArray(contraindicationsRaw)) {
    contraindications = contraindicationsRaw;
  } else {
    try {
      contraindications = JSON.parse(contraindicationsRaw || '[]');
    } catch {
      contraindications = [];
    }
  }
  if (contraindications.length === 0) return [];

  const declared = new Set(
    Array.isArray(healthDeclaration?.specialConditions) ? healthDeclaration.specialConditions : []
  );
  if (healthDeclaration?.isPregnant) declared.add('pregnant');
  if (healthDeclaration?.skinType === 'sensitive') declared.add('sensitive');
  if (/retinol|tretinoin|isotretinoin|adapalene|accutane/i.test(healthDeclaration?.medications || '')) {
    declared.add('retinol');
  }

  return contraindications.filter((c) => declared.has(c));
}
export async function createAppointmentHold(payload, actor) {
  const {
    customerId: requestedCustomerId,
    serviceId,
    date,
    startMinute,
    technicianId = null,
    paymentChoice = 'DEFAULT', // DEFAULT | PREPAY_100
    healthDeclaration = {},
    customerPackageId = null
  } = payload;

  if (!healthDeclaration?.consentGiven) {
    const err = new Error('Vui lòng đồng ý cho Sen Việt Spa lưu và sử dụng thông tin tình trạng sức khỏe để phục vụ buổi làm (FR-07)');
    err.status = 400;
    throw err;
  }

  const targetCustomerId =
    actor.role === 'CUSTOMER'
      ? actor.id
      : Number(requestedCustomerId || actor.id);
    const targetCustomer = db
    .prepare(`SELECT id FROM users WHERE id = ? AND role = 'CUSTOMER' AND is_active = 1`)
    .get(targetCustomerId);
  if (!targetCustomer) {
    const err = new Error('Khách hàng không tồn tại hoặc không hợp lệ');
    err.status = 400;
    throw err;
  }

  const settings = getAllSettings();
  const cleanupMinutes = settings.cleanup_minutes ?? 15;
  const holdMinutes = settings.hold_minutes ?? 15;
  const depositThreshold = settings.deposit_threshold ?? 500000;
  const depositPercent = settings.deposit_percent ?? 30;
    // A7: kiểm tra ngày, giờ hợp lệ (trước khi tính thứ trong tuần để ngày sai không gây lỗi 500)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || Number.isNaN(new Date(`${date}T00:00:00`).getTime())) {
    throw bookingError(400, 'Ngày đặt lịch không hợp lệ (định dạng YYYY-MM-DD)');
  }
  const stepMinutes = settings.slot_step_minutes ?? 30;
  const startNum = Number(startMinute);
  if (!Number.isInteger(startNum) || startNum % stepMinutes !== 0) {
    throw bookingError(400, `Giờ bắt đầu phải là bội số của ${stepMinutes} phút`);
  }
  const todayStr = getTodayDateStr();
  const nowDate = new Date();
  const nowMinutes = nowDate.getHours() * 60 + nowDate.getMinutes();
  if (date < todayStr || (date === todayStr && startNum <= nowMinutes + 15)) {
    throw bookingError(400, 'Không thể đặt lịch trong quá khứ hoặc quá sát giờ hiện tại');
  }
  const dow = getDayOfWeek(date);

  expireOverdueHolds();
  syncPackageStatuses();

  const created = withTransaction(() => {
    const service = db.prepare('SELECT * FROM services WHERE id = ? AND is_active = 1').get(Number(serviceId));
    if (!service) {
      const err = new Error('Dịch vụ không tồn tại hoặc đã ngừng cung cấp');
      err.status = 404;
      throw err;
    }
    const specialConditions = Array.isArray(healthDeclaration.specialConditions)
      ? [...new Set(healthDeclaration.specialConditions)]
      : [];
    if (healthDeclaration.isPregnant && !specialConditions.includes('pregnant')) {
      specialConditions.push('pregnant');
    }
    const normalizedHealth = {
      ...healthDeclaration,
      isPregnant: Boolean(healthDeclaration.isPregnant) || specialConditions.includes('pregnant'),
      specialConditions
    };

    const matchedContra = findMatchedContraindications(service.contraindications, normalizedHealth);
    if (matchedContra.length > 0) {
      const labels = matchedContra.map((c) => CONTRAINDICATION_LABELS[c] || c).join(', ');
      const err = new Error(
        `Dịch vụ "${service.name}" chống chỉ định với tình trạng bạn khai báo (${labels}). Vui lòng chọn dịch vụ khác hoặc dùng Tư vấn tự động để chọn liệu trình an toàn (BR-06).`
      );
      err.status = 400;
      throw err;
    }
    

    const start = Number(startMinute);
    if (!Number.isInteger(start) || start < 0 || start >= 24 * 60) {
      const err = new Error('Khung giờ đặt lịch không hợp lệ');
      err.status = 400;
      throw err;
    }
    

    const end = start + service.duration_minutes;
    const blockedEnd = end + cleanupMinutes;

    // Check Phase 2 Package Session eligibility (BR-10)
    let activePkg = null;
    if (customerPackageId) {
      activePkg = db
        .prepare('SELECT * FROM customer_packages WHERE id = ? AND customer_id = ?')
        .get(Number(customerPackageId), targetCustomerId);
      if (!activePkg) {
        const err = new Error('Không tìm thấy gói liệu trình của khách hàng');
        err.status = 404;
        throw err;
      }
      if (activePkg.status !== 'ACTIVE' || activePkg.remaining_sessions <= 0) {
        const err = new Error('Gói liệu trình đã hết buổi hoặc không còn hiệu lực');
        err.status = 400;
        throw err;
      }
      const pkgDef = db.prepare('SELECT * FROM packages WHERE id = ?').get(activePkg.package_id);
      if (pkgDef.service_id !== service.id) {
        const err = new Error('Gói liệu trình này không áp dụng cho dịch vụ đã chọn');
        err.status = 400;
        throw err;
      }
      if (activePkg.expires_at < date) {
        const err = new Error(`Gói liệu trình hết hạn vào ngày ${activePkg.expires_at} (BR-10)`);
        err.status = 400;
        throw err;
      }
      const nextSessionNo = activePkg.total_sessions - activePkg.remaining_sessions + 1;
      const unpaidDue = db
        .prepare(
          `SELECT * FROM package_installments
           WHERE customer_package_id = ? AND due_before_session <= ? AND status = 'PENDING'
           ORDER BY installment_no ASC LIMIT 1`
        )
        .get(activePkg.id, nextSessionNo);
      if (unpaidDue) {
        const err = new Error(
          `Cần thanh toán đợt ${unpaidDue.installment_no} (${unpaidDue.amount.toLocaleString('vi-VN')}đ) trước khi đặt buổi thứ ${nextSessionNo} (BR-10)`
        );
        err.status = 400;
        throw err;
      }
    }

    // Re-expire overdue holds inside exclusive transaction
    // Re-expire overdue holds inside exclusive transaction
    const nowStr = formatLocalDatetime(new Date());
    db.prepare(
      `UPDATE appointments
       SET status = 'EXPIRED', updated_at = datetime('now','localtime')
       WHERE status = 'HOLD'
         
         AND hold_expires_at IS NOT NULL
         AND hold_expires_at <= ?`
    ).run(nowStr);
        // A7: chống giữ chỗ ảo
    const activePlaceholders = BLOCKING_STATUSES.map(() => '?').join(',');

    // Một khách không được có hai lịch chồng thời gian
    const selfOverlap = db
      .prepare(
        `SELECT 1 FROM appointments
         WHERE customer_id = ? AND appointment_date = ? AND status IN (${activePlaceholders})
           AND start_minute < ? AND blocked_end_minute > ?
         LIMIT 1`
      )
      .get(targetCustomerId, date, ...BLOCKING_STATUSES, blockedEnd, start);
    if (selfOverlap) {
      throw bookingError(409, 'Bạn đã có lịch khác trùng khung giờ này');
    }

    // Giới hạn số lượng (chỉ khi khách tự đặt, lễ tân đặt hộ không bị giới hạn)
    if (actor.role === 'CUSTOMER') {
      const activeHolds = db
        .prepare(`SELECT COUNT(*) AS c FROM appointments WHERE customer_id = ? AND status = 'HOLD'`)
        .get(targetCustomerId).c;
      if (activeHolds >= MAX_ACTIVE_HOLDS) {
        throw bookingError(
          429,
          `Bạn đang có ${activeHolds} lịch giữ chỗ chưa thanh toán cọc. Vui lòng hoàn tất hoặc đợi hết hạn trước khi đặt thêm`
        );
      }

      const unpaidUpcoming = db
        .prepare(
          `SELECT COUNT(*) AS c FROM appointments
           WHERE customer_id = ? AND status = 'CONFIRMED' AND payment_mode = 'COUNTER'
             AND (appointment_date > ? OR (appointment_date = ? AND start_minute > ?))`
        )
        .get(targetCustomerId, todayStr, todayStr, nowMinutes).c;
      if (unpaidUpcoming >= MAX_UNPAID_UPCOMING) {
        throw bookingError(
          429,
          `Bạn đang có ${unpaidUpcoming} lịch sắp tới chưa thanh toán trước. Vui lòng sử dụng hoặc hủy bớt trước khi đặt thêm`
        );
      }
    }

    // Find skilled & shift-matching KTVs
    let techQuery = `
      SELECT u.id, u.full_name, ts.start_time, ts.end_time
      FROM users u
      JOIN technician_skills sk ON sk.technician_id = u.id AND sk.service_id = ?
      JOIN technician_shifts ts ON ts.technician_id = u.id AND ts.day_of_week = ? AND ts.is_active = 1
      WHERE u.role = 'TECHNICIAN' AND u.is_active = 1
    `;
    const techParams = [service.id, dow];
    if (technicianId) {
      techQuery += ' AND u.id = ?';
      techParams.push(Number(technicianId));
    }
    techQuery += ' ORDER BY u.id ASC';
    const candidateTechs = db.prepare(techQuery).all(...techParams);

    const placeholders = BLOCKING_STATUSES.map(() => '?').join(',');
    const overlapCheckTech = db.prepare(
      `SELECT 1 FROM appointments
       WHERE technician_id = ? AND appointment_date = ? AND status IN (${placeholders})
       AND start_minute < ? AND blocked_end_minute > ? LIMIT 1`
    );

    let chosenTech = null;
    for (const t of candidateTechs) {
      const s = timeToMinutes(t.start_time);
      const e = timeToMinutes(t.end_time);
      if (start < s || blockedEnd > e) continue;
      const busy = overlapCheckTech.get(t.id, date, ...BLOCKING_STATUSES, blockedEnd, start);
      if (!busy) {
        chosenTech = t;
        break;
      }
    }

    if (!chosenTech) {
      const err = new Error('Khung giờ vừa được đặt, vui lòng chọn giờ khác');
      err.status = 409;
      throw err;
    }

    // Find free suitable room
    const candidateRooms = db
      .prepare(
        service.room_type === 'DOUBLE'
          ? `SELECT * FROM rooms WHERE is_active = 1 AND room_type = 'DOUBLE' ORDER BY id ASC`
          : `SELECT * FROM rooms WHERE is_active = 1 ORDER BY CASE WHEN room_type = 'SINGLE' THEN 0 ELSE 1 END, id ASC`
      )
      .all();

    const overlapCheckRoom = db.prepare(
      `SELECT 1 FROM appointments
       WHERE room_id = ? AND appointment_date = ? AND status IN (${placeholders})
       AND start_minute < ? AND blocked_end_minute > ? LIMIT 1`
    );

    let chosenRoom = null;
    for (const r of candidateRooms) {
      const busy = overlapCheckRoom.get(r.id, date, ...BLOCKING_STATUSES, blockedEnd, start);
      if (!busy) {
        chosenRoom = r;
        break;
      }
    }

    if (!chosenRoom) {
      const err = new Error('Khung giờ vừa được đặt, vui lòng chọn giờ khác');
      err.status = 409;
      throw err;
    }

    // Determine payment & initial status (BR-01, BR-02)
    let totalAmount = service.price;
    let depositRequired = 0;
    let remainingAmount = service.price;
    let paymentMode = 'COUNTER';
    let initialStatus = 'CONFIRMED';
    let holdExpiresAt = null;
    let appointmentType = 'STANDARD';

    if (activePkg) {
      appointmentType = 'PACKAGE_SESSION';
      totalAmount = 0;
      depositRequired = 0;
      remainingAmount = 0;
      paymentMode = 'PACKAGE';
      initialStatus = 'CONFIRMED';
      db.prepare('UPDATE customer_packages SET remaining_sessions = remaining_sessions - 1 WHERE id = ?').run(activePkg.id);
    } else if (totalAmount >= depositThreshold) {
      if (paymentChoice === 'PREPAY_100') {
        paymentMode = 'PREPAY_100';
        depositRequired = totalAmount;
      } else {
        paymentMode = 'DEPOSIT_30';
        depositRequired = Math.round((totalAmount * depositPercent) / 100);
      }
      remainingAmount = totalAmount;
      initialStatus = 'HOLD';
      holdExpiresAt = formatLocalDatetime(new Date(Date.now() + holdMinutes * 60 * 1000));
    } else {
      // < 500.000đ: pay at counter, confirmed immediately (Bảng 1.4 & 2.3)
      paymentMode = 'COUNTER';
      depositRequired = 0;
      remainingAmount = totalAmount;
      initialStatus = 'CONFIRMED';
    }

    let bookingCode = generateBookingCode(date);
    while (db.prepare('SELECT 1 FROM appointments WHERE booking_code = ?').get(bookingCode)) {
      bookingCode = generateBookingCode(date);
    }

    const info = db
      .prepare(
        `INSERT INTO appointments (
          booking_code, customer_id, service_id, technician_id, room_id,
          appointment_date, start_minute, end_minute, blocked_end_minute, status,
          appointment_type, customer_package_id, total_amount, deposit_required, deposit_paid,
          remaining_amount, payment_mode, hold_expires_at, health_declaration_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
      )
      .run(
        bookingCode,
        targetCustomerId,
        service.id,
        chosenTech.id,
        chosenRoom.id,
        date,
        start,
        end,
        blockedEnd,
        initialStatus,
        appointmentType,
        activePkg ? activePkg.id : null,
        totalAmount,
        depositRequired,
        remainingAmount,
        paymentMode,
        holdExpiresAt,
        JSON.stringify(normalizedHealth)
      );

    // Sync customer_profiles with latest health declaration (FR-07)
    db.prepare(`
      INSERT INTO customer_profiles (user_id, skin_type, allergies, is_pregnant, medications, health_notes, consent_given, consent_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, datetime('now', 'localtime'), datetime('now', 'localtime'))
      ON CONFLICT(user_id) DO UPDATE SET
        skin_type = COALESCE(excluded.skin_type, customer_profiles.skin_type),
        allergies = excluded.allergies,
        is_pregnant = excluded.is_pregnant,
        medications = excluded.medications,
        health_notes = excluded.health_notes,
        consent_given = 1,
        consent_at = COALESCE(customer_profiles.consent_at, datetime('now', 'localtime')),
        updated_at = datetime('now', 'localtime')
    `).run(
      targetCustomerId,
      healthDeclaration.skinType || 'normal',
      healthDeclaration.allergies || '',
      normalizedHealth.isPregnant ? 1 : 0,
      healthDeclaration.medications || '',
      healthDeclaration.healthNotes || ''
    );

    logAudit({
      actor,
      action: initialStatus === 'HOLD' ? 'CREATE_HOLD' : 'CREATE_CONFIRMED_BOOKING',
      entityType: 'APPOINTMENT',
      entityId: bookingCode,
      detail: {
        serviceName: service.name,
        date,
        startTime: minutesToTime(start),
        technicianId: chosenTech.id,
        roomId: chosenRoom.id,
        depositRequired
      }
    });

    createNotification({
      channel: 'INTERNAL',
      recipientRole: 'RECEPTIONIST',
      title: initialStatus === 'HOLD' ? 'Có lịch giữ chỗ mới chờ cọc' : 'Có lịch hẹn mới đã xác nhận',
      message: `${service.name} lúc ${minutesToTime(start)} ngày ${date} (KTV: ${chosenTech.full_name}, ${chosenRoom.name}). ${
        depositRequired > 0 ? `Cần cọc ${depositRequired.toLocaleString('vi-VN')}đ.` : 'Thanh toán tại quầy / Gói.'
      }`,
      bookingCode,
      pushTelegram: true
    });

    return db
      .prepare(
        `SELECT a.*, s.name AS service_name, s.duration_minutes, u.full_name AS customer_name, u.phone AS customer_phone,
                t.full_name AS technician_name, r.name AS room_name
         FROM appointments a
         JOIN services s ON s.id = a.service_id
         JOIN users u ON u.id = a.customer_id
         JOIN users t ON t.id = a.technician_id
         JOIN rooms r ON r.id = a.room_id
         WHERE a.id = ?`
      )
      .get(info.lastInsertRowid);
  });

  let qrData = null;
  if (created.deposit_required > 0) {
    qrData = await buildPaymentQrData({
      bookingCode: created.booking_code,
      amount: created.deposit_required,
      holdExpiresAt: created.hold_expires_at
    });
  }

  return { appointment: created, qrData };
}
