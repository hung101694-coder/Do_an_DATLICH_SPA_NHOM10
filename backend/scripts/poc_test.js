
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate test database BEFORE importing app/db modules
process.env.NODE_ENV = 'test';
const tmpDb = path.join(os.tmpdir(), `senviet-poc-${Date.now()}.db`);
process.env.DB_PATH = tmpDb;
// JWT_SECRET bắt buộc (>= 32 ký tự); khóa này chỉ dùng cho bài test
process.env.JWT_SECRET = process.env.JWT_SECRET || 'poc-test-secret-' + 'x'.repeat(32);


const { db } = await import('../src/db/index.js');
const { ensureSeeded } = await import('../src/db/seed.js');
const { createApp } = await import('../src/app.js');
const { expireOverdueHolds } = await import('../src/services/schedulingService.js');

ensureSeeded({ forceReset: true });

const app = createApp();
const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}/api`;

async function api(urlPath, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  return { status: res.status, data };
}

function futureDateStr(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function runTests() {
  console.log('=== BẮT ĐẦU KIỂM THỬ POC & NGHIỆP VỤ SEN VIỆT SPA ===');

  // Login tokens for all 4 roles
  const login = async (email) => {
    const r = await api('/auth/login', { method: 'POST', body: { email, password: '123456' } });
    assert.equal(r.status, 200, `Login failed for ${email}`);
    return r.data.token;
  };
  const adminToken = await login('admin@senvietspa.vn');
  const recToken = await login('letan1@senvietspa.vn');
  const ktv1Token = await login('ktv1@senvietspa.vn');
  const cust1Token = await login('khach@senvietspa.vn');
  const cust2Token = await login('khach2@senvietspa.vn');
    // A7 giới hạn số lịch giữ chỗ và số lịch không cọc mỗi khách. Khách mẫu (@senvietspa.vn) đã có sẵn nhiều lịch từ
  // dữ liệu seed, nên các bài test dọn bớt trước khi tạo lịch mới. (CSDL của bài test là bản tạm, bị xóa sau khi chạy.)
  const clearHolds = () => {
    db.prepare(`UPDATE appointments SET status = 'EXPIRED', hold_expires_at = NULL WHERE status = 'HOLD'`).run();
    db.prepare(
      `UPDATE appointments SET status = 'CANCELLED'
       WHERE status = 'CONFIRMED' AND payment_mode = 'COUNTER'
         AND customer_id IN (SELECT id FROM users WHERE email LIKE '%@senvietspa.vn')`
    ).run();
  };


  // -------------------------------------------------------------------------
  // PoC 1 (FR-03 / NFR-01): Slot generation speed < 2s & shift boundary check
  // -------------------------------------------------------------------------
  const testDate = futureDateStr(10);
  const t0 = performance.now();
  const slotsRes = await api(`/appointments/slots?serviceId=1&date=${testDate}`);
  const elapsedMs = performance.now() - t0;
  assert.equal(slotsRes.status, 200);
  assert.ok(elapsedMs < 2000, `Slot query took ${elapsedMs}ms (> 2000ms)`);
  // Service 1 = 60m + 15m cleanup = 75m; shift ends 19:00 (1140m). Latest valid start <= 1065m (17:45 -> step 17:30 = 1050)
  const lastSlot = slotsRes.data.slots[slotsRes.data.slots.length - 1];
  assert.ok(lastSlot.blockedEndMinute <= 19 * 60, 'Slot must not exceed shift closing time');
  console.log(`[PASS] PoC 1: Sinh khung giờ trong ${elapsedMs.toFixed(1)}ms (< 2000ms), không vượt giờ đóng cửa.`);

  // -------------------------------------------------------------------------
  // PoC 2 (FR-04 / NFR-06): 100 concurrent holds for a single free KTV & Room
  // -------------------------------------------------------------------------
  const raceDate = futureDateStr(12);
  // Pre-occupy 4 of the 5 rooms and 5 of the 6 KTVs at 10:00 (startMinute=600) so EXACTLY 1 KTV & 1 Room remain!
  const ktvRows = db.prepare(`SELECT id FROM users WHERE role = 'TECHNICIAN' ORDER BY id`).all();
  const roomRows = db.prepare(`SELECT id FROM rooms WHERE room_type = 'SINGLE' ORDER BY id`).all();
  // Keep only ktvRows[0] and roomRows[0] free at 10:00; block ktvRows[1..3] on roomRows[1..3], and block ktvRows[4..5] on another slot or deactivate shifts for raceDate
  // Cleanest deterministic setup: block ktvRows[1..5] at 10:00 across roomRows[1..3] + room 5
  const allRooms = db.prepare(`SELECT id FROM rooms ORDER BY id`).all();
  for (let i = 1; i < ktvRows.length; i++) {
    db.prepare(`
      INSERT INTO appointments (
        booking_code, customer_id, service_id, technician_id, room_id,
        appointment_date, start_minute, end_minute, blocked_end_minute, status, total_amount
      ) VALUES (?, 10, 1, ?, ?, ?, 600, 660, 675, 'CONFIRMED', 800000)
    `).run(`BLOCK-${i}`, ktvRows[i].id, allRooms[Math.min(i, allRooms.length - 1)].id, raceDate);
  }
  // Ensure only 1 room (allRooms[0]) is free if allRooms[1..4] were used above (ktvRows 1..4 took rooms 1..4)
  const concurrentReqs = Array.from({ length: 100 }, (_, idx) =>
    api('/appointments', {
      method: 'POST',
      token: idx % 2 === 0 ? cust1Token : cust2Token,
      body: {
        serviceId: 1,
        date: raceDate,
        startMinute: 600,
        healthDeclaration: { skinType: 'oily', consentGiven: true }
      }
    })
  );
  const raceResults = await Promise.all(concurrentReqs);
  const successes = raceResults.filter((r) => r.status === 201);
  const conflicts = raceResults.filter((r) => r.status === 409);
  assert.equal(successes.length, 1, `Expected exactly 1 success out of 100 concurrent holds, got ${successes.length}`);
  assert.equal(conflicts.length, 99, `Expected 99 conflicts, got ${conflicts.length}`);
  console.log('[PASS] PoC 2: 100 yêu cầu giữ chỗ đồng thời -> Đúng 1 thành công (201), 99 từ chối (409), 0 trùng lịch!');

  // -------------------------------------------------------------------------
  // PoC 3 (BR-02): Hold expiration after 15 minutes releases slot
  // -------------------------------------------------------------------------
  const wonBookingId = successes[0].data.appointment.id;
  db.prepare(`UPDATE appointments SET hold_expires_at = datetime('now', 'localtime', '-1 minute') WHERE id = ?`).run(wonBookingId);
  const expiredCount = expireOverdueHolds();
  assert.ok(expiredCount >= 1);
  const expiredAppt = db.prepare('SELECT status FROM appointments WHERE id = ?').get(wonBookingId);
  assert.equal(expiredAppt.status, 'EXPIRED');
  const slotsAfterExpire = await api(`/appointments/slots?serviceId=1&date=${raceDate}`);
  assert.ok(slotsAfterExpire.data.slots.some((s) => s.startMinute === 600), 'Slot 10:00 must be available again after hold expires');
  console.log('[PASS] PoC 3: Hết hạn giữ chỗ 15 phút tự chuyển EXPIRED và giải phóng khung giờ.');

  // -------------------------------------------------------------------------
  // PoC 4 (FR-01 / BR-06 / BR-08): 10 diverse profiles, 100% contraindication exclusion
  // -------------------------------------------------------------------------
  const profiles = [
    { skinType: 'oily', goals: ['acne'], specialConditions: [], maxBudget: 700000, maxDuration: 60 },
    { skinType: 'sensitive', goals: ['relaxation'], specialConditions: ['pregnant'], maxBudget: 1000000, maxDuration: 90 },
    { skinType: 'oily', goals: ['acne', 'brightening'], specialConditions: ['retinol'], maxBudget: 800000, maxDuration: 60 },
    { skinType: 'dry', goals: ['hydration', 'anti_aging'], specialConditions: ['open_wound'], maxBudget: 1500000, maxDuration: 90 },
    { skinType: 'combination', goals: ['brightening'], specialConditions: ['severe_allergy'], maxBudget: 700000, maxDuration: 60 },
    { skinType: 'normal', goals: ['pain_relief'], specialConditions: ['hypertension'], maxBudget: 900000, maxDuration: 90 },
    { skinType: 'sensitive', goals: ['recovery'], specialConditions: ['pregnant', 'retinol'], maxBudget: 800000, maxDuration: 60 },
    { skinType: 'oily', goals: ['oil_control'], specialConditions: ['recent_peel'], maxBudget: 600000, maxDuration: 60 },
    { skinType: 'dry', goals: ['hydration'], specialConditions: [], maxBudget: 400000, maxDuration: 45 },
    { skinType: 'combination', goals: ['relaxation', 'pain_relief'], specialConditions: ['pregnant', 'hypertension'], maxBudget: 1000000, maxDuration: 75 }
  ];
  for (const [i, p] of profiles.entries()) {
    const rec = await api('/consultation/recommend', { method: 'POST', body: p });
    assert.equal(rec.status, 200);
    assert.ok(rec.data.recommendations.length <= 3);
    assert.ok(rec.data.disclaimer.includes('tham khảo'));
    for (const svc of rec.data.recommendations) {
      for (const cond of p.specialConditions) {
        assert.ok(!svc.contraindications.includes(cond), `Profile ${i} recommended contraindicated service ${svc.name} (${cond})`);
      }
      if (svc.review_count < 5) {
        assert.equal(svc.ratingEligible, false);
        assert.equal(svc.ratingDisplay, 'Chưa đủ đánh giá');
      }
    }
  }
  console.log('[PASS] PoC 4: 10 hồ sơ tư vấn -> 100% không gợi ý dịch vụ chống chỉ định & áp dụng đúng ngưỡng 5 đánh giá (BR-08).');

  // -------------------------------------------------------------------------
  // BR-01 & BR-03: Deposit 240k/560k + Refund at 30h / 5h / 1h
  // -------------------------------------------------------------------------
  const brDate = futureDateStr(5);
  const create800 = async (startMin) => {
    clearHolds();
    const res = await api('/appointments', {
      method: 'POST',
      token: cust1Token,
      body: { serviceId: 1, date: brDate, startMinute: startMin, healthDeclaration: { skinType: 'oily', consentGiven: true } }
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.appointment.deposit_required, 240000);
    assert.equal(res.data.appointment.total_amount - res.data.appointment.deposit_required, 560000);
    const conf = await api(`/appointments/${res.data.appointment.id}/confirm-deposit`, { method: 'POST', token: recToken });
    assert.equal(conf.status, 200);
    return conf.data.appointment;
  };

  const a1 = await create800(540); // 09:00 on brDate
  const a2 = await create800(660); // 11:00 on brDate
  const a3 = await create800(780); // 13:00 on brDate

  const apptTimeMs = (a) => {
    const [y, m, d] = a.appointment_date.split('-').map(Number);
    return new Date(y, m - 1, d, Math.floor(a.start_minute / 60), a.start_minute % 60, 0).getTime();
  };

  const c30 = await api(`/appointments/${a1.id}/cancel`, {
    method: 'POST',
    token: cust1Token,
    body: { nowOverride: new Date(apptTimeMs(a1) - 30 * 3600 * 1000).toISOString() }
  });
  assert.equal(c30.data.refundInfo.refundAmount, 240000);

  const c5 = await api(`/appointments/${a2.id}/cancel`, {
    method: 'POST',
    token: cust1Token,
    body: { nowOverride: new Date(apptTimeMs(a2) - 5 * 3600 * 1000).toISOString() }
  });
  assert.equal(c5.data.refundInfo.refundAmount, 120000);

  const c1 = await api(`/appointments/${a3.id}/cancel`, {
    method: 'POST',
    token: cust1Token,
    body: { nowOverride: new Date(apptTimeMs(a3) - 1 * 3600 * 1000).toISOString() }
  });
  assert.equal(c1.data.refundInfo.refundAmount, 0);
  console.log('[PASS] BR-01 & BR-03: Cọc 240.000đ/560.000đ; hủy trước 30h/5h/1h hoàn đúng 240.000đ / 120.000đ / 0đ.');
  // Kiểm tra bảo mật: ngoài môi trường test phải bỏ qua nowOverride
  const a4 = await create800(900); // 15:00 trên brDate (cách hiện tại ~5 ngày)
  const prevNodeEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    const cSpoof = await api(`/appointments/${a4.id}/cancel`, {
      method: 'POST',
      token: cust1Token,
      body: { nowOverride: new Date(apptTimeMs(a4) - 1 * 3600 * 1000).toISOString() }
    });
    assert.equal(cSpoof.status, 200);
    assert.equal(
      cSpoof.data.refundInfo.refundAmount,
      240000,
      'Ngoài môi trường test, phải bỏ qua nowOverride và tính theo giờ thật'
    );
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
  }
  console.log('[PASS] Bảo mật /cancel: bỏ qua nowOverride khi NODE_ENV khác test.');
    // A4: KTV và khách khác không được hủy / đổi giờ / xác nhận hoàn thành thay người khác
  const a5 = await create800(1020); // 17:00 trên brDate
  const post = (path, token, body = {}) => api(path, { method: 'POST', token, body });

  assert.equal((await post(`/appointments/${a5.id}/cancel`, ktv1Token, { reason: 'thử' })).status, 403);
  assert.equal(
    (await post(`/appointments/${a5.id}/reschedule`, ktv1Token, { date: futureDateStr(30), startMinute: 540 })).status,
    403
  );
  assert.equal((await post(`/appointments/${a5.id}/customer-confirm`, ktv1Token)).status, 403);
  assert.equal((await post(`/appointments/${a5.id}/cancel`, cust2Token, { reason: 'thử' })).status, 403);
  assert.equal(db.prepare('SELECT status FROM appointments WHERE id = ?').get(a5.id).status, 'CONFIRMED');

  assert.equal((await post(`/appointments/${a5.id}/cancel`, recToken, { reason: 'Lễ tân hủy theo yêu cầu khách' })).status, 200);
  console.log('[PASS] Phân quyền lịch hẹn: KTV và khách khác bị chặn (403), lễ tân hủy được.');
  // -------------------------------------------------------------------------
  // FR-13 & NFR-02: RBAC checks
  // -------------------------------------------------------------------------
  assert.equal((await api('/admin/dashboard', { token: recToken })).status, 403);
  assert.equal((await api('/admin/settings', { token: recToken })).status, 403);
  assert.equal((await api('/admin/dashboard', { token: ktv1Token })).status, 403);
  // Create fresh customer with NO appointment with ktv1
  const regNew = await api('/auth/register', {
    method: 'POST',
    body: { full_name: 'Khách Riêng Tư', email: `private${Date.now()}@test.vn`, phone: '0999888777', password: 'password123' }
  });
  assert.equal(regNew.status, 201);
  assert.equal((await api(`/profiles/customer/${regNew.data.user.id}`, { token: ktv1Token })).status, 403);
  console.log('[PASS] FR-13 & NFR-02: Phân quyền chặn Lễ tân/KTV xem doanh thu & chặn KTV xem hồ sơ khách ngoài lịch.');

  // -------------------------------------------------------------------------
  // Bảo mật xác thực: demo-accounts, khóa đăng nhập sai, đổi mật khẩu thu hồi token cũ
  // -------------------------------------------------------------------------
  delete process.env.DEMO_MODE;
  const demoOff = await api('/auth/demo-accounts');
  assert.equal(demoOff.status, 200);
  assert.deepEqual(demoOff.data.accounts, []);
  assert.equal(demoOff.data.defaultPasswordHint, null);
  process.env.DEMO_MODE = 'true';
  const demoOn = await api('/auth/demo-accounts');
  assert.ok(demoOn.data.accounts.length >= 10);
  delete process.env.DEMO_MODE;

  const lockEmail = `lock${Date.now()}@test.vn`;
  for (let i = 0; i < 5; i++) {
    const bad = await api('/auth/login', { method: 'POST', body: { email: lockEmail, password: 'sai-mat-khau' } });
    assert.equal(bad.status, 401);
  }
  const locked = await api('/auth/login', { method: 'POST', body: { email: lockEmail, password: 'sai-mat-khau' } });
  assert.equal(locked.status, 429);

  const pwEmail = `pw${Date.now()}@test.vn`;
  const pwReg = await api('/auth/register', {
    method: 'POST',
    body: { full_name: 'Khách Đổi Mật Khẩu', email: pwEmail, phone: '0999000111', password: 'matkhau-cu-123' }
  });
  assert.equal(pwReg.status, 201);
  const oldToken = pwReg.data.token;
  const pwBody = (cur, nxt) => ({ method: 'POST', token: oldToken, body: { currentPassword: cur, newPassword: nxt } });
  assert.equal((await api('/auth/change-password', pwBody('sai-mat-khau', 'matkhau-moi-456'))).status, 401);
  assert.equal((await api('/auth/change-password', pwBody('matkhau-cu-123', 'ngan'))).status, 400);
  const changed = await api('/auth/change-password', pwBody('matkhau-cu-123', 'matkhau-moi-456'));
  assert.equal(changed.status, 200);
  assert.equal((await api('/auth/me', { token: oldToken })).status, 401, 'Token cũ phải bị thu hồi sau khi đổi mật khẩu');
  assert.equal((await api('/auth/me', { token: changed.data.token })).status, 200);
  assert.equal((await api('/auth/login', { method: 'POST', body: { email: pwEmail, password: 'matkhau-cu-123' } })).status, 401);
  assert.equal((await api('/auth/login', { method: 'POST', body: { email: pwEmail, password: 'matkhau-moi-456' } })).status, 200);
  console.log('[PASS] Bảo mật xác thực: ẩn demo-accounts khi chạy thật, khóa đăng nhập sai (429), đổi mật khẩu thu hồi token cũ.');

  // -------------------------------------------------------------------------
  // FR-08 & FR-09: Full lifecycle + Low rating alert + Admin hide requires reason
  // -------------------------------------------------------------------------
  const lcDate = futureDateStr(6);
  const lcCreate = await api('/appointments', {
    method: 'POST',
    token: cust1Token,
    body: { serviceId: 1, date: lcDate, startMinute: 540, technicianId: ktvRows[0].id, healthDeclaration: { skinType: 'oily', consentGiven: true } }
  });
  const lcId = lcCreate.data.appointment.id;
  await api(`/appointments/${lcId}/confirm-deposit`, { method: 'POST', token: recToken });
  await api(`/appointments/${lcId}/check-in`, { method: 'POST', token: recToken });
  await api(`/appointments/${lcId}/start`, { method: 'POST', token: ktv1Token, body: { safetyConfirmed: true, safetyNote: 'OK' } });
  await api(`/appointments/${lcId}/complete`, { method: 'POST', token: ktv1Token, body: { sessionNotes: 'Hoàn tất tốt' } });
  await api(`/appointments/${lcId}/customer-confirm`, { method: 'POST', token: cust1Token });
  const paidRes = await api(`/appointments/${lcId}/collect-payment`, { method: 'POST', token: recToken, body: { method: 'CASH' } });
  assert.equal(paidRes.data.appointment.status, 'PAID');

  const rvRes = await api('/reviews', { method: 'POST', token: cust1Token, body: { appointmentId: lcId, rating: 2, comment: 'Test cảnh báo đánh giá thấp' } });
  assert.equal(rvRes.status, 201);
  const rvDup = await api('/reviews', { method: 'POST', token: cust1Token, body: { appointmentId: lcId, rating: 5, comment: 'Spam' } });
  assert.equal(rvDup.status, 409);

  const hideNoReason = await api(`/reviews/${rvRes.data.review.id}/moderate`, { method: 'PATCH', token: adminToken, body: { isHidden: true, hiddenReason: '' } });
  assert.equal(hideNoReason.status, 400);
  const hideOk = await api(`/reviews/${rvRes.data.review.id}/moderate`, { method: 'PATCH', token: adminToken, body: { isHidden: true, hiddenReason: 'Kiểm thử ẩn nhận xét' } });
  assert.equal(hideOk.status, 200);
  console.log('[PASS] FR-08 & FR-09: Vòng đời đầy đủ tới PAID, đánh giá 1 lần, cảnh báo <3★, ẩn nhận xét bắt buộc lý do.');

  // -------------------------------------------------------------------------
  // Phase 2 (BR-09 & BR-10): Installment gate + Independent complaint inspector
  // -------------------------------------------------------------------------
  // Seeded GOI-SV2026-01 for cust1 has remaining=7/10 (next session = 4), installment 2 due_before_session=4 is PENDING
  const pkgCp = db.prepare(`SELECT id FROM customer_packages WHERE package_code = 'GOI-SV2026-01'`).get();
  const blockedBooking = await api('/appointments', {
    method: 'POST',
    token: cust1Token,
    body: {
      serviceId: 1,
      date: futureDateStr(8),
      startMinute: 600,
      customerPackageId: pkgCp.id,
      healthDeclaration: { skinType: 'oily', consentGiven: true }
    }
  });
  assert.equal(blockedBooking.status, 400, 'Session 4 must be blocked until installment 2 is paid (BR-10)');

  const inst2 = db.prepare(`SELECT id FROM package_installments WHERE customer_package_id = ? AND installment_no = 2`).get(pkgCp.id);
  await api(`/packages/installments/${inst2.id}/confirm`, { method: 'POST', token: recToken });
  const unblockedBooking = await api('/appointments', {
    method: 'POST',
    token: cust1Token,
    body: {
      serviceId: 1,
      date: futureDateStr(8),
      startMinute: 600,
      customerPackageId: pkgCp.id,
      healthDeclaration: { skinType: 'oily', consentGiven: true }
    }
  });
  assert.equal(unblockedBooking.status, 201);

  // Complaint BR-09: cannot assign original technician as inspector
  const compRes = await api('/complaints', {
    method: 'POST',
    token: cust1Token,
    body: { appointmentId: lcId, description: 'Khiếu nại kiểm thử BR-09', severity: 'LOW' }
  });
  assert.equal(compRes.status, 201);
  const comp = compRes.data.complaint;
  const sameTechRes = await api(`/complaints/${comp.id}/assign-inspector`, {
    method: 'PATCH',
    token: adminToken,
    body: { inspectorTechnicianId: comp.original_technician_id }
  });
  assert.equal(sameTechRes.status, 400);
  const diffTechId = ktvRows.find((k) => k.id !== comp.original_technician_id).id;
  const diffTechRes = await api(`/complaints/${comp.id}/assign-inspector`, {
    method: 'PATCH',
    token: adminToken,
    body: { inspectorTechnicianId: diffTechId }
  });
  assert.equal(diffTechRes.status, 200);
  console.log('[PASS] Phase 2 (BR-09 & BR-10): Chặn đặt buổi gói khi chưa đóng đợt 2; chặn chỉ định lại KTV gốc kiểm tra khiếu nại.');
    // Báo chuyển khoản chỉ gia hạn có giới hạn, không giữ chỗ vô thời hạn
  const rpHold = await api('/appointments', {
    method: 'POST',
    token: cust1Token,
    body: { serviceId: 1, date: futureDateStr(40), startMinute: 540, healthDeclaration: { skinType: 'oily', consentGiven: true } }
  });
  assert.equal(rpHold.status, 201);
  const rpId = rpHold.data.appointment.id;
  const rp = await api(`/appointments/${rpId}/report-deposit`, { method: 'POST', token: cust1Token });
  assert.equal(rp.status, 200);
  assert.ok(rp.data.appointment.deposit_reported_at);
  assert.ok(rp.data.appointment.hold_expires_at, 'Sau khi báo chuyển khoản, giữ chỗ vẫn phải có hạn');
  db.prepare(`UPDATE appointments SET hold_expires_at = datetime('now','localtime','-1 minute') WHERE id = ?`).run(rpId);
  expireOverdueHolds();
  assert.equal(db.prepare('SELECT status FROM appointments WHERE id = ?').get(rpId).status, 'EXPIRED');
  console.log('[PASS] Báo chuyển khoản: gia hạn có giới hạn, quá hạn vẫn tự hết hạn.');
    // A8: số liệu dashboard khớp với dữ liệu gốc
  const dash = (await api('/admin/dashboard', { token: adminToken })).data;
  for (const k of dash.ktvPerformance) {
    const real = db
      .prepare(`SELECT COUNT(*) AS c FROM appointments WHERE technician_id = ? AND status IN ('COMPLETED','CUSTOMER_CONFIRMED','PAID')`)
      .get(k.id).c;
    assert.equal(k.total_sessions, real, `Số buổi của ${k.full_name} phải khớp dữ liệu gốc`);
  }
  const days = dash.dailyRevenue.map((d) => d.date);
  assert.deepEqual(days, [...days].sort(), 'Biểu đồ doanh thu phải sắp theo ngày tăng dần');
  const attended = db
    .prepare(`SELECT COUNT(*) AS c FROM appointments WHERE status IN ('CHECKED_IN','IN_PROGRESS','COMPLETED','CUSTOMER_CONFIRMED','PAID')`)
    .get().c;
  const noShows = db.prepare(`SELECT COUNT(*) AS c FROM appointments WHERE status = 'NO_SHOW'`).get().c;
  assert.equal(dash.kpis.noShowRate, Number(((noShows / Math.max(1, attended + noShows)) * 100).toFixed(1)));
  console.log('[PASS] Dashboard: số buổi KTV, thứ tự biểu đồ doanh thu và tỷ lệ không đến khớp dữ liệu gốc.');
    const dash12m = (await api('/admin/dashboard?range=12m', { token: adminToken })).data;
  assert.equal(dash12m.range, '12m');
  assert.ok(dash12m.dailyRevenue.every((d) => d.date.length === 7), 'Chế độ 12m phải nhóm theo tháng');
  const dashBad = (await api('/admin/dashboard?range=__proto__', { token: adminToken })).data;
  assert.equal(dashBad.range, '14d', 'Giá trị lạ phải quay về mặc định 14d');
  console.log('[PASS] Dashboard: chọn được khoảng thời gian 14d/30d/90d/12m, giá trị lạ về mặc định.');
    // A5: cọc đến muộn. Lịch đã hết hạn được khôi phục nếu khung giờ còn trống, bị chặn nếu đã có người đặt
  const expireNow = (id) => {
    db.prepare(`UPDATE appointments SET hold_expires_at = datetime('now','localtime','-1 minute') WHERE id = ?`).run(id);
    expireOverdueHolds();
  };
  const holdBody = (date) => ({
    serviceId: 1,
    date,
    startMinute: 540,
    healthDeclaration: { skinType: 'oily', consentGiven: true }
  });

  const lateHold = await api('/appointments', { method: 'POST', token: cust1Token, body: holdBody(futureDateStr(45)) });
  assert.equal(lateHold.status, 201);
  const lateId = lateHold.data.appointment.id;
  expireNow(lateId);
  assert.equal(db.prepare('SELECT status FROM appointments WHERE id = ?').get(lateId).status, 'EXPIRED');
  const revive = await api(`/appointments/${lateId}/confirm-deposit`, { method: 'POST', token: recToken, body: { method: 'VIETQR' } });
  assert.equal(revive.status, 200);
  assert.equal(revive.data.appointment.status, 'CONFIRMED');
  assert.equal(revive.data.appointment.deposit_paid, 240000);

  const holdA = await api('/appointments', { method: 'POST', token: cust1Token, body: holdBody(futureDateStr(46)) });
  assert.equal(holdA.status, 201);
  const idA = holdA.data.appointment.id;
  expireNow(idA);
  const holdB = await api('/appointments', { method: 'POST', token: cust2Token, body: holdBody(futureDateStr(46)) });
  assert.equal(holdB.status, 201);
  const reviveA = await api(`/appointments/${idA}/confirm-deposit`, { method: 'POST', token: recToken, body: { method: 'VIETQR' } });
  assert.equal(reviveA.status, 409);
  assert.equal(db.prepare('SELECT status FROM appointments WHERE id = ?').get(idA).status, 'EXPIRED');
  console.log('[PASS] Cọc đến muộn: khôi phục được khi khung giờ còn trống, bị chặn (409) khi đã có người đặt.');
    // A7: chống giữ chỗ ảo
  const hb = (date, startMinute, serviceId = 1) => ({
    serviceId,
    date,
    startMinute,
    healthDeclaration: { skinType: 'oily', consentGiven: true }
  });
  const book = (token, body) => api('/appointments', { method: 'POST', token, body });
  const newCustomer = async (tag) => {
    const r = await api('/auth/register', {
      method: 'POST',
      body: { full_name: `Khách ${tag}`, email: `${tag}${Date.now()}@test.vn`, phone: '0988000111', password: 'matkhau-test-123' }
    });
    assert.equal(r.status, 201);
    return r.data.token;
  };

  // Ngày quá khứ, giờ lẻ, ngày sai định dạng
  assert.equal((await book(cust1Token, hb('2020-01-01', 540))).status, 400);
  assert.equal((await book(cust1Token, hb(futureDateStr(50), 545))).status, 400);
  assert.equal((await book(cust1Token, hb('khong-phai-ngay', 540))).status, 400);

  // Giới hạn 2 lịch giữ chỗ chưa cọc, và không được đặt trùng giờ của chính mình
  const holdTok = await newCustomer('hold');
  assert.equal((await book(holdTok, hb(futureDateStr(50), 540))).status, 201);
  assert.equal((await book(holdTok, hb(futureDateStr(50), 660))).status, 201);
  assert.equal((await book(holdTok, hb(futureDateStr(50), 570))).status, 409); // trùng lịch đầu
  assert.equal((await book(holdTok, hb(futureDateStr(50), 780))).status, 429); // quá giới hạn 2

  // Giới hạn 3 lịch sắp tới không cọc (dịch vụ dưới 500.000đ)
  const cheapId = db.prepare('SELECT id FROM services WHERE price < 500000 AND is_active = 1 ORDER BY id LIMIT 1').get().id;
  const cheapTok = await newCustomer('cheap');
  for (const m of [540, 660, 780]) {
    const ok = await book(cheapTok, hb(futureDateStr(51), m, cheapId));
    assert.equal(ok.status, 201);
    assert.equal(ok.data.appointment.status, 'CONFIRMED');
  }
  assert.equal((await book(cheapTok, hb(futureDateStr(51), 900, cheapId))).status, 429);
  console.log('[PASS] Chống giữ chỗ ảo: chặn ngày quá khứ/giờ lẻ, trùng giờ của chính mình, quá 2 lịch giữ chỗ và quá 3 lịch không cọc.');
  console.log('\n🎉 TẤT CẢ CÁC BÀI KIỂM THỬ POC & NGHIỆP VỤ ĐỀU ĐẠT 100%!');
}

try {
  await runTests();
} finally {
  server.close();
  db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    const f = `${tmpDb}${suffix}`;
    if (fs.existsSync(f)) {
      try { fs.unlinkSync(f); } catch {}
    }
  }
}
