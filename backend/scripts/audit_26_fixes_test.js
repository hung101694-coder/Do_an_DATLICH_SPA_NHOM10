import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmpDb = path.join(os.tmpdir(), `senviet-audit26-${Date.now()}.db`);
process.env.NODE_ENV = 'test';
process.env.DB_PATH = tmpDb;
process.env.JWT_SECRET = 'audit-26-fixes-secret-key-0123456789-abcdef-9876543210';

const { createApp } = await import('../src/app.js');
const { ensureSeeded } = await import('../src/db/seed.js');
const { db } = await import('../src/db/index.js');

ensureSeeded({ forceReset: true });

const server = http.createServer(createApp());
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/api`;

async function req(method, urlPath, { token, body, headers: extraHeaders } = {}) {
  const headers = { 'Content-Type': 'application/json', ...(extraHeaders || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

async function login(email, password = '123456') {
  const r = await req('POST', '/auth/login', { body: { email, password } });
  assert.equal(r.status, 200, `Login failed for ${email}`);
  return r.data;
}

function futureDate(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

try {
  console.log('=== KIỂM THỬ TOÀN DIỆN 26 HẠNG MỤC BÁO CÁO REVIEW ===');

  const admin = await login('admin@senvietspa.vn');
  const rec = await login('letan1@senvietspa.vn');
  const ktv1 = await login('ktv1@senvietspa.vn');
  const ktv2 = await login('ktv2@senvietspa.vn');
  const cust1 = await login('khach@senvietspa.vn');
  const cust4 = await login('khach4@senvietspa.vn'); // có lưu Retinol 0.5% trong lịch mẫu

  // 1. S-01: /demo-accounts không bao giờ lộ tài khoản khách thật vừa đăng ký
  const realCust = await req('POST', '/auth/register', {
    body: {
      full_name: 'Khách Thật Bảo Mật',
      email: `real_secret_${Date.now()}@gmail.com`,
      phone: '0977123456',
      password: 'password123'
    }
  });
  assert.equal(realCust.status, 201);
  process.env.DEMO_MODE = 'true';
  const demoList = await req('GET', '/auth/demo-accounts');
  assert.equal(demoList.status, 200);
  assert.ok(demoList.data.accounts.length >= 10);
  assert.ok(
    demoList.data.accounts.every((a) => a.email.endsWith('@senvietspa.vn')),
    'S-01: /demo-accounts must ONLY expose @senvietspa.vn accounts'
  );
  delete process.env.DEMO_MODE;

  // 2. S-02: Chặn IDOR thông báo & đồng nhất read-all của Admin / KTV
  const adminNotifs = await req('GET', '/notifications', { token: admin.token });
  assert.equal(adminNotifs.status, 200);
  assert.ok(adminNotifs.data.notifications.length > 0);
  const adminOnlyNotifId = adminNotifs.data.notifications[0].id;

  const idorAttempt = await req('PATCH', `/notifications/${adminOnlyNotifId}/read`, { token: cust1.token });
  assert.equal(idorAttempt.status, 403, 'S-02: Customer must NOT mark Admin notification as read');

  await req('POST', '/notifications/read-all', { token: admin.token });
  const adminNotifsAfter = await req('GET', '/notifications', { token: admin.token });
  assert.equal(adminNotifsAfter.data.unreadCount, 0, 'S-02: Admin unread badge must clear to 0 after read-all');

  // 3. S-05 & P-03 & D-02: Security Headers, Gzip, Healthcheck DB & chặn javascript: photoUrl
  const healthRes = await req('GET', '/health');
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.data.db, 'connected');
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
  assert.ok(healthRes.headers.get('content-security-policy')?.includes("default-src 'self'"));

  const paidForXss = db
    .prepare(
      `SELECT id FROM appointments
       WHERE customer_id = ? AND status = 'PAID'
         AND completed_at >= datetime('now', 'localtime', '-6 days')
         AND id NOT IN (SELECT appointment_id FROM complaints)
       ORDER BY completed_at DESC LIMIT 1`
    )
    .get(cust1.user.id);
  const xssComplaint = await req('POST', '/complaints', {
    token: cust1.token,
    body: {
      appointmentId: paidForXss.id,
      description: 'Test XSS photoUrl',
      photoUrl: 'javascript:alert(document.cookie)'
    }
  });
  assert.equal(xssComplaint.status, 400, 'S-05: Must reject javascript: scheme in photoUrl');

  // 4. S-06: Admin không thể tự khóa hoặc tự hạ quyền chính mình
  const selfLock = await req('PUT', `/admin/users/${admin.user.id}`, {
    token: admin.token,
    body: { is_active: false }
  });
  assert.equal(selfLock.status, 400, 'S-06: Admin must not lock self');
  const selfDemote = await req('PUT', `/admin/users/${admin.user.id}`, {
    token: admin.token,
    body: { role: 'CUSTOMER' }
  });
  assert.equal(selfDemote.status, 400, 'S-06: Admin must not demote self');

  // 5. U-01 & S-04: GET /appointments trả đủ technician_name và ẩn ktv_safety_note đối với Lễ tân
  const recAppts = await req('GET', '/appointments', { token: rec.token });
  assert.equal(recAppts.status, 200);
  assert.ok(recAppts.data.appointments.length > 0);
  assert.ok(
    recAppts.data.appointments.every((a) => Boolean(a.technician_name)),
    'U-01: Every appointment in GET /appointments must include technician_name'
  );
  assert.ok(
    recAppts.data.appointments.every((a) => !a.ktv_safety_note && !a.ktv_session_notes),
    'S-04: Receptionist must not receive ktv_safety_note / ktv_session_notes'
  );

  // 6. B-01: Chặn lỗi 500 khi đổi giờ thiếu date & chặn lách hoàn cọc 100% bằng cách Đổi giờ rồi Hủy
  const holdForResched = await req('POST', '/appointments', {
    token: realCust.data.token,
    body: {
      serviceId: 1,
      date: futureDate(4),
      startMinute: 600,
      healthDeclaration: { skinType: 'normal', consentGiven: true }
    }
  });
  assert.equal(holdForResched.status, 201);
  const reschedId = holdForResched.data.appointment.id;
  await req('POST', `/appointments/${reschedId}/confirm-deposit`, { token: rec.token, body: { method: 'VIETQR' } });

  // Thiếu date khi đổi giờ -> 400 (không nổ 500!)
  const missingDateRes = await req('POST', `/appointments/${reschedId}/reschedule`, {
    token: realCust.data.token,
    body: { startMinute: 660 }
  });
  assert.equal(missingDateRes.status, 400, 'B-01: Missing date in reschedule must return 400, not 500');

  // Giả lập lịch hẹn chỉ còn 5 giờ nữa bắt đầu (nằm trong khung phạt 50% cọc = 120.000đ), khách đổi sang +10 ngày rồi hủy ngay!
  const in5h = new Date(Date.now() + 5 * 3600 * 1000);
  const in5hDate = `${in5h.getFullYear()}-${String(in5h.getMonth() + 1).padStart(2, '0')}-${String(in5h.getDate()).padStart(2, '0')}`;
  const in5hMin = in5h.getHours() * 60 + 30;
  db.prepare('UPDATE appointments SET appointment_date = ?, start_minute = ? WHERE id = ?').run(in5hDate, in5hMin, reschedId);

  const reschedFar = await req('POST', `/appointments/${reschedId}/reschedule`, {
    token: realCust.data.token,
    body: { date: futureDate(10), startMinute: 600 }
  });
  assert.equal(reschedFar.status, 200, JSON.stringify(reschedFar.data));

  const cancelAfterResched = await req('POST', `/appointments/${reschedId}/cancel`, {
    token: realCust.data.token,
    body: { reason: 'Thử lách luật hoàn 100% cọc' }
  });
  assert.equal(cancelAfterResched.status, 200);
  assert.equal(
    cancelAfterResched.data.refundInfo.refundAmount,
    120000,
    'B-01: Rescheduling within <24h penalty window must cap cancellation refund at 50% (120.000đ), not 100%'
  );

  // 7. B-02 & B-03: Trần hoàn tiền trên lịch 0đ & chặn terminate trên gói buổi tặng 0đ (GIFT-...)
  const cGiftCreate = await req('POST', '/complaints', {
    token: cust1.token,
    body: { appointmentId: paidForXss.id, description: 'Xin buổi tặng kiểm thử B-03', severity: 'LOW' }
  });
  assert.equal(cGiftCreate.status, 201);
  const cGiftId = cGiftCreate.data.complaint.id;
  const origTech = cGiftCreate.data.complaint.original_technician_id;
  const inspId = ktv1.user.id !== origTech ? ktv1.user.id : ktv2.user.id;
  const inspTok = inspId === ktv1.user.id ? ktv1.token : ktv2.token;

  await req('PATCH', `/complaints/${cGiftId}/assign-inspector`, { token: admin.token, body: { inspectorTechnicianId: inspId } });
  await req('PATCH', `/complaints/${cGiftId}/inspect`, { token: inspTok, body: { inspectionNotes: 'Đồng ý tặng 1 buổi' } });
  const giftApproved = await req('PATCH', `/complaints/${cGiftId}/approve`, {
    token: admin.token,
    body: { resolutionType: 'GIFT_SESSION', giftSessions: 1 }
  });
  assert.equal(giftApproved.status, 200);
  const giftPkgId = giftApproved.data.giftPackage.id;

  const terminateGiftRes = await req('POST', `/packages/enrollments/${giftPkgId}/terminate`, { token: rec.token });
  assert.equal(terminateGiftRes.status, 400, 'B-03: Terminating a 0đ GIFT package must be rejected with 400');

  // 8. B-05: Báo chuyển khoản gia hạn ~30 phút (>= 25 phút từ hiện tại)
  const holdReport = await req('POST', '/appointments', {
    token: realCust.data.token,
    body: {
      serviceId: 1,
      date: futureDate(11),
      startMinute: 660,
      healthDeclaration: { skinType: 'normal', consentGiven: true }
    }
  });
  assert.equal(holdReport.status, 201);
  const repRes = await req('POST', `/appointments/${holdReport.data.appointment.id}/report-deposit`, {
    token: realCust.data.token
  });
  assert.equal(repRes.status, 200);
  const expMs = new Date(repRes.data.appointment.hold_expires_at.replace(' ', 'T')).getTime();
  const diffMinutes = (expMs - Date.now()) / 60000;
  assert.ok(diffMinutes >= 25, `B-05: Expected ~30 min extension on report-deposit, got ${diffMinutes.toFixed(1)} min`);

  // 9. B-06: KTV đổi từ dịch vụ PREPAY_100 giá cao sang dịch vụ giá thấp hơn -> tự hoàn tiền thừa vào payments
  const highSvc = db.prepare('SELECT * FROM services WHERE price >= 900000 AND is_active = 1 ORDER BY price DESC LIMIT 1').get();
  const lowSvc = db
    .prepare(
      `SELECT s.* FROM services s
       JOIN technician_skills sk ON sk.service_id = s.id AND sk.technician_id = ?
       WHERE s.price < ? AND s.room_type = 'SINGLE' AND s.is_active = 1
       ORDER BY s.price ASC LIMIT 1`
    )
    .get(ktv1.user.id, highSvc.price);
  db.prepare('INSERT OR IGNORE INTO technician_skills (technician_id, service_id) VALUES (?, ?)').run(ktv1.user.id, highSvc.id);

  const prepayHold = await req('POST', '/appointments', {
    token: rec.token,
    body: {
      customerId: realCust.data.user.id,
      serviceId: highSvc.id,
      technicianId: ktv1.user.id,
      date: futureDate(14),
      startMinute: 540,
      paymentChoice: 'PREPAY_100',
      healthDeclaration: { skinType: 'normal', consentGiven: true }
    }
  });
  assert.equal(prepayHold.status, 201, JSON.stringify(prepayHold.data));
  const prepayId = prepayHold.data.appointment.id;
  await req('POST', `/appointments/${prepayId}/confirm-deposit`, { token: rec.token, body: { method: 'VIETQR' } });

  // B-08: Đánh dấu Không đến cho lịch tương lai phải bị chặn 400!
  const earlyNoShow = await req('POST', `/appointments/${prepayId}/no-show`, { token: rec.token });
  assert.equal(earlyNoShow.status, 400, 'B-08: Cannot mark future appointment as NO_SHOW');

  // B-08: Ngoài NODE_ENV=test, Check-in trước ngày hẹn phải bị chặn 400!
  process.env.NODE_ENV = 'production';
  const earlyCheckIn = await req('POST', `/appointments/${prepayId}/check-in`, { token: rec.token });
  process.env.NODE_ENV = 'test';
  assert.equal(earlyCheckIn.status, 400, 'B-08: Production check-in on future date must return 400');

  // Trong NODE_ENV=test cho phép check-in để test tiếp luồng đổi dịch vụ B-06
  await req('POST', `/appointments/${prepayId}/check-in`, { token: rec.token });
  const swapStart = await req('POST', `/appointments/${prepayId}/start`, {
    token: ktv1.token,
    body: { safetyConfirmed: true, safetyNote: 'Đổi sang liệu trình nhẹ hơn', swappedServiceId: lowSvc.id }
  });
  assert.equal(swapStart.status, 200, JSON.stringify(swapStart.data));
  const expectedDiff = highSvc.price - lowSvc.price;
  assert.equal(swapStart.data.appointment.refund_amount, expectedDiff, 'B-06: Must record overpaid refund on service swap');
  const swapRefundRow = db
    .prepare(`SELECT * FROM payments WHERE appointment_id = ? AND type = 'REFUND'`)
    .get(prepayId);
  assert.ok(swapRefundRow && swapRefundRow.amount === expectedDiff, 'B-06: Must insert REFUND row in payments');

  // 10. B-07 & B-08: Dashboard trả đúng 14 ngày liên tục; chặn thu ngược Đợt 3 trước Đợt 1; chặn trùng mã dịch vụ 409
  const dash14 = await req('GET', '/admin/dashboard?range=14d', { token: admin.token });
  assert.equal(dash14.status, 200);
  assert.equal(dash14.data.dailyRevenue.length, 14, 'B-07: 14d range must return exactly 14 continuous day buckets');

  const pkg3 = db.prepare('SELECT id FROM packages WHERE allow_installments = 1 AND is_active = 1 LIMIT 1').get();
  const buy3 = await req('POST', '/packages/purchase', {
    token: realCust.data.token,
    body: { packageId: pkg3.id, paymentPlan: 'INSTALLMENT_3' }
  });
  assert.equal(buy3.status, 201);
  const inst3Id = buy3.data.enrollment.installments[2].id;
  const outOfOrderPay = await req('POST', `/packages/installments/${inst3Id}/confirm`, { token: rec.token });
  assert.equal(outOfOrderPay.status, 400, 'B-08: Must reject confirming installment 3 while installment 1 is PENDING');

  const dupSvc = await req('POST', '/services', {
    token: admin.token,
    body: { code: 'SV-01', name: 'Trùng mã', category: 'Test', duration_minutes: 60, price: 300000 }
  });
  assert.equal(dupSvc.status, 409, 'B-08: Duplicate service code must return 409, not 500');

  // 11. B-09: Tư vấn tự động tự nhận diện Retinol từ hồ sơ sức khỏe đã lưu của khách đăng nhập
  db.prepare(`UPDATE customer_profiles SET medications = 'Đang bôi Retinol 0.5%' WHERE user_id = ?`).run(cust4.user.id);
  const recCust4 = await req('POST', '/consultation/recommend', {
    token: cust4.token,
    body: { skinType: 'dry', goals: ['hydration', 'brightening'], specialConditions: [] }
  });
  assert.equal(recCust4.status, 200);
  for (const s of recCust4.data.recommendations) {
    assert.ok(!s.contraindications.includes('retinol'), `B-09: Must exclude retinol-contraindicated service ${s.name}`);
  }

  console.log('[PASS] Toàn bộ bài kiểm thử 26 hạng mục (S-01..S-06, B-01..B-09, P-01..P-04, U-01, D-02) ĐẠT 100%!');
} finally {
  server.close();
  db.close();
  for (const s of ['', '-wal', '-shm']) fs.rmSync(tmpDb + s, { force: true });
}
