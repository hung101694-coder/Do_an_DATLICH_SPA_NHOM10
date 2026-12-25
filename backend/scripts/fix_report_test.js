import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const tempDbPath = path.resolve('data/fix_report_test.db');
for (const suffix of ['', '-wal', '-shm']) {
  const f = tempDbPath + suffix;
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

process.env.DB_PATH = tempDbPath;
process.env.JWT_SECRET = 'test-secret-key-for-fix-report-verification-0123456789';
process.env.NODE_ENV = 'test';

const { createApp } = await import('../src/app.js');
const { ensureSeeded } = await import('../src/db/seed.js');
const { db } = await import('../src/db/index.js');
const { escapeHtml } = await import('../src/services/notificationService.js');

ensureSeeded({ forceReset: true });

const app = createApp();
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}/api`;

async function req(method, urlPath, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function login(email, password = '123456') {
  const r = await req('POST', '/auth/login', { body: { email, password } });
  assert.equal(r.status, 200, `Login failed for ${email}: ${JSON.stringify(r.data)}`);
  return r.data;
}

function futureDate(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

try {
  const admin = await login('admin@senvietspa.vn');
  const rec = await login('letan1@senvietspa.vn');
  const ktv1 = await login('ktv1@senvietspa.vn');
  const ktv2 = await login('ktv2@senvietspa.vn');
  const ktv3 = await login('ktv3@senvietspa.vn');
  const cust1 = await login('khach@senvietspa.vn');
  const cust2 = await login('khach2@senvietspa.vn');

  console.log('=== [1] Quyền xem hồ sơ sức khỏe ===');
  // Admin & Lễ tân bị chặn 403 khi gọi /profiles/customer/:id
  const adminProf = await req('GET', `/profiles/customer/${cust1.user.id}`, { token: admin.token });
  assert.equal(adminProf.status, 403, 'Admin must NOT view customer health profile');

  const recProf = await req('GET', `/profiles/customer/${cust1.user.id}`, { token: rec.token });
  assert.equal(recProf.status, 403, 'Receptionist must NOT view customer health profile');

  // Admin & Lễ tân gọi /appointments và /appointments/:id không thấy health_declaration
  const recList = await req('GET', '/appointments', { token: rec.token });
  assert.equal(recList.status, 200);
  assert.equal(recList.data.appointments[0].health_declaration_json, undefined, 'Receptionist must not see health_declaration_json');

  const recDetail = await req('GET', `/appointments/${recList.data.appointments[0].id}`, { token: rec.token });
  assert.equal(recDetail.status, 200);
  assert.equal(recDetail.data.appointment.health_declaration, undefined, 'Receptionist must not see health_declaration');

  // KTV1 có lịch SV-TODAY-101 (COMPLETED cách đây 1h) với cust1 -> được xem
  const ktv1Prof = await req('GET', `/profiles/customer/${cust1.user.id}`, { token: ktv1.token });
  assert.equal(ktv1Prof.status, 200, 'Assigned KTV with recent (<24h) appointment should view profile');

  // KTV3 chỉ có lịch quá khứ (> 2 ngày trước) hoặc hủy với cust2 -> bị chặn 403
  db.prepare(`UPDATE appointments SET status = 'CANCELLED' WHERE technician_id = ? AND customer_id = ? AND appointment_date >= date('now', 'localtime')`).run(
    ktv3.user.id,
    cust2.user.id
  );
  const ktv3OldProf = await req('GET', `/profiles/customer/${cust2.user.id}`, { token: ktv3.token });
  assert.equal(ktv3OldProf.status, 403, 'KTV with only cancelled/past >24h appointments must NOT view profile');
  console.log('  OK: Admin/Lễ tân bị chặn, KTV chỉ xem khi có lịch đang hoạt động/trong 24h');

  console.log('=== [2] Khiếu nại: GIFT_SESSION tạo buổi tặng thật + state flow ===');
  const completedAppt = db
    .prepare(`SELECT * FROM appointments WHERE booking_code = 'SV-TODAY-101'`)
    .get();
  const cCreate = await req('POST', '/complaints', {
    token: cust1.token,
    body: { appointmentId: completedAppt.id, description: 'Muốn trải nghiệm lại buổi khác', severity: 'LOW' }
  });
  assert.equal(cCreate.status, 201);
  const cid = cCreate.data.complaint.id;

  // Assign KTV2 (khác KTV1)
  const cAssign = await req('PATCH', `/complaints/${cid}/assign-inspector`, {
    token: admin.token,
    body: { inspectorTechnicianId: ktv2.user.id }
  });
  assert.equal(cAssign.status, 200);

  // KTV2 ghi nhận kiểm tra
  const cInspect = await req('PATCH', `/complaints/${cid}/inspect`, {
    token: ktv2.token,
    body: { inspectionNotes: 'Xác nhận da cần thêm 1 buổi phục hồi miễn phí' }
  });
  assert.equal(cInspect.status, 200);

  // Admin duyệt GIFT_SESSION -> phải tạo customer_packages mã TANG-...
  const cApproveGift = await req('PATCH', `/complaints/${cid}/approve`, {
    token: admin.token,
    body: { resolutionType: 'GIFT_SESSION', resolutionNote: 'Tặng 1 buổi chăm sóc 0đ' }
  });
  assert.equal(cApproveGift.status, 200, JSON.stringify(cApproveGift.data));
  assert.ok(cApproveGift.data.giftPackage, 'GIFT_SESSION must create giftPackage');
  assert.match(cApproveGift.data.giftPackage.package_code, /^GIFT-/);
  assert.equal(cApproveGift.data.giftPackage.remaining_sessions, 1);
  assert.equal(cApproveGift.data.giftPackage.total_price, 0);

  // Khách có thể đặt lịch 0đ ngay bằng buổi tặng đó
  const dBook = futureDate(3);
  const giftBook = await req('POST', '/appointments', {
    token: cust1.token,
    body: {
      serviceId: completedAppt.service_id,
      date: dBook,
      startMinute: 600,
      customerPackageId: cApproveGift.data.giftPackage.id,
      healthDeclaration: { skinType: 'oily', consentGiven: true }
    }
  });
  assert.equal(giftBook.status, 201, `Booking with gift session failed: ${JSON.stringify(giftBook.data)}`);
  assert.equal(giftBook.data.appointment.total_amount, 0);
  assert.equal(giftBook.data.appointment.payment_mode, 'PACKAGE');

  // Khách xác nhận đóng phiếu sau khi đã nhận GIFT_SESSION -> RESOLVED
  const cClose = await req('PATCH', `/complaints/${cid}/customer-confirm`, { token: cust1.token });
  assert.equal(cClose.status, 200);
  assert.equal(cClose.data.complaint.status, 'RESOLVED');
  console.log('  OK: GIFT_SESSION tạo gói 1 buổi 0đ thật, đặt được lịch, đóng được phiếu');

  console.log('=== [3] Gói liệu trình: terminate + hủy lịch + ghi payments + COMPLETED/EXPIRED ===');
  // Test COMPLETED: hoàn thành buổi tặng 1 buổi vừa đặt ở trên
  const giftApptId = giftBook.data.appointment.id;
  assert.equal((await req('POST', `/appointments/${giftApptId}/check-in`, { token: rec.token })).status, 200);
  const giftApptRow = db.prepare('SELECT technician_id FROM appointments WHERE id = ?').get(giftApptId);
  const giftTechEmail = db.prepare('SELECT email FROM users WHERE id = ?').get(giftApptRow.technician_id).email;
  const giftTech = await login(giftTechEmail);
  assert.equal(
    (await req('POST', `/appointments/${giftApptId}/start`, { token: giftTech.token, body: { safetyConfirmed: true, safetyNote: 'OK' } })).status,
    200
  );
  assert.equal(
    (await req('POST', `/appointments/${giftApptId}/complete`, { token: giftTech.token, body: { sessionNotes: 'Done' } })).status,
    200
  );
  const completedGiftPkg = db.prepare('SELECT status, remaining_sessions FROM customer_packages WHERE id = ?').get(cApproveGift.data.giftPackage.id);
  assert.equal(completedGiftPkg.status, 'COMPLETED', 'Package must transition to COMPLETED after last session finishes');
  assert.equal(completedGiftPkg.remaining_sessions, 0);

  // Test EXPIRED: tạo gói đã quá hạn expires_at < hôm nay -> GET /packages/my tự chuyển EXPIRED
  const pkg1 = db.prepare('SELECT id FROM packages WHERE is_active = 1 LIMIT 1').get();
  const expiredCpId = db
    .prepare(
      `INSERT INTO customer_packages (package_code, customer_id, package_id, payment_plan, total_sessions, remaining_sessions, total_price, paid_amount, expires_at, status)
       VALUES ('GOI-EXPTEST', ?, ?, 'ONE_TIME', 6, 6, 2700000, 2700000, '2020-01-01', 'ACTIVE')`
    )
    .run(cust2.user.id, pkg1.id).lastInsertRowid;
  await req('GET', '/packages/my', { token: cust2.token });
  const expRow = db.prepare('SELECT status FROM customer_packages WHERE id = ?').get(expiredCpId);
  assert.equal(expRow.status, 'EXPIRED', 'Past-expiry ACTIVE package must transition to EXPIRED');

  // Test terminate: mua gói mới 6 buổi (trả 1 lần 2.700.000đ, giá lẻ 550.000đ), đặt 2 lịch tương lai chưa làm, rồi terminate!
  const buyRes = await req('POST', '/packages/purchase', {
    token: cust2.token,
    body: { packageId: pkg1.id, paymentPlan: 'ONE_TIME' }
  });
  assert.equal(buyRes.status, 201);
  const newCp = buyRes.data.enrollment;
  // Lễ tân xác nhận thu tiền đợt 1
  const payInst = await req('POST', `/packages/installments/${newCp.installments[0].id}/confirm`, {
    token: rec.token,
    body: { method: 'VIETQR' }
  });
  assert.equal(payInst.status, 200);

  // Đặt 2 lịch tương lai từ gói này (chưa làm buổi nào!)
  const b1 = await req('POST', '/appointments', {
    token: cust2.token,
    body: {
      serviceId: newCp.service_id,
      date: futureDate(4),
      startMinute: 600,
      customerPackageId: newCp.id,
      healthDeclaration: { skinType: 'normal', consentGiven: true }
    }
  });
  assert.equal(b1.status, 201, JSON.stringify(b1.data));
  const b2 = await req('POST', '/appointments', {
    token: cust2.token,
    body: {
      serviceId: newCp.service_id,
      date: futureDate(5),
      startMinute: 600,
      customerPackageId: newCp.id,
      healthDeclaration: { skinType: 'normal', consentGiven: true }
    }
  });
  assert.equal(b2.status, 201, JSON.stringify(b2.data));

  // Dừng gói -> phải hủy 2 lịch chưa làm, tính usedSessions = 0 (KHÔNG tính 2 lịch chưa làm!), hoàn 100% paid_amount vào payments!
  const termRes = await req('POST', `/packages/enrollments/${newCp.id}/terminate`, { token: rec.token });
  assert.equal(termRes.status, 200, JSON.stringify(termRes.data));
  assert.equal(termRes.data.settlement.usedSessions, 0, 'Must NOT count booked-but-uncompleted sessions');
  assert.equal(termRes.data.settlement.cancelledAppointmentsCount, 2, 'Must cancel 2 upcoming package appointments');
  assert.equal(termRes.data.settlement.refundToCustomer, newCp.total_price, 'Must refund full paid amount when 0 sessions completed');

  const b1Status = db.prepare('SELECT status FROM appointments WHERE id = ?').get(b1.data.appointment.id).status;
  const b2Status = db.prepare('SELECT status FROM appointments WHERE id = ?').get(b2.data.appointment.id).status;
  assert.equal(b1Status, 'CANCELLED');
  assert.equal(b2Status, 'CANCELLED');

  const refundPayment = db
    .prepare(`SELECT * FROM payments WHERE customer_package_id = ? AND type = 'REFUND'`)
    .get(newCp.id);
  assert.ok(refundPayment, 'Terminate must record REFUND payment in payments table');
  assert.equal(refundPayment.amount, newCp.total_price);
  console.log('  OK: terminate hủy lịch sắp tới, không đếm buổi chưa làm, ghi payments, COMPLETED & EXPIRED hoạt động');

  console.log('=== [4] & [5] Telegram escape + không nuốt lỗi + Settings validation ===');
  assert.equal(escapeHtml('Đánh giá <3 sao & "tệ"'), 'Đánh giá &lt;3 sao &amp; &quot;tệ&quot;');
  const badSet1 = await req('PUT', '/admin/settings', { token: admin.token, body: { deposit_percent: 'abc' } });
  assert.equal(badSet1.status, 400);
  const badSet2 = await req('PUT', '/admin/settings', { token: admin.token, body: { unknown_key: 1 } });
  assert.equal(badSet2.status, 400);
  const badSet3 = await req('PUT', '/admin/settings', {
    token: admin.token,
    body: { consultation_weights: { skinType: 50, goal: 50, budget: 10, duration: 0, rating: 0 } }
  });
  assert.equal(badSet3.status, 400);
  process.env.TELEGRAM_BOT_TOKEN = '999999:SECRET_TOKEN_XYZ';
  const saveTg = await req('PUT', '/admin/settings', {
    token: admin.token,
    body: { telegram_bot_token: '999999:SECRET_TOKEN_XYZ', telegram_chat_id: '-100123456' }
  });
  assert.equal(saveTg.status, 400, 'API must reject storing Telegram token in SQLite');
  const safeTg = await req('GET', '/admin/settings', { token: admin.token });
  assert.equal(safeTg.data.settings.telegram_bot_token, '***_XYZ');
  const leakLog = db.prepare(`SELECT * FROM audit_logs WHERE detail_json LIKE '%SECRET_TOKEN_XYZ%'`).all();
  assert.equal(leakLog.length, 0, 'Telegram token must never appear in audit_logs');
  assert.equal(db.prepare(`SELECT 1 FROM system_settings WHERE key = 'telegram_bot_token'`).get(), undefined);
  console.log('  OK: Settings validation & Telegram secret redaction + HTML escape');

  console.log('=== [6] Đánh giá: ẩn tên & booking_code công khai, chặn Admin tự gửi ===');
  const pubReviews = await req('GET', '/reviews');
  assert.equal(pubReviews.status, 200);
  assert.ok(pubReviews.data.reviews.length > 0);
  const firstPub = pubReviews.data.reviews[0];
  assert.equal(firstPub.booking_code, undefined, 'Public /reviews must NOT expose booking_code');
  assert.ok(firstPub.customer_name.includes('***'), `Public /reviews must mask customer_name, got: ${firstPub.customer_name}`);

  const pubSvcDetail = await req('GET', `/services/${completedAppt.service_id}`);
  assert.equal(pubSvcDetail.status, 200);
  assert.ok(pubSvcDetail.data.reviews.length > 0);
  assert.ok(
    pubSvcDetail.data.reviews[0].customer_name.includes('***'),
    `Public /services/:id must mask customer_name, got: ${pubSvcDetail.data.reviews[0].customer_name}`
  );

  // Admin GET /reviews vẫn thấy đầy đủ booking_code và tên để kiểm duyệt
  const adminReviews = await req('GET', '/reviews', { token: admin.token });
  assert.equal(adminReviews.status, 200);
  assert.ok(adminReviews.data.reviews[0].booking_code, 'Admin should still see booking_code for moderation');

  // Admin KHÔNG được gửi đánh giá thay khách -> 403!
  const adminPostReview = await req('POST', '/reviews', {
    token: admin.token,
    body: { appointmentId: completedAppt.id, rating: 5, comment: 'Admin tự đánh giá 5 sao' }
  });
  assert.equal(adminPostReview.status, 403, 'Admin must NOT be allowed to submit review on behalf of customer');

  // Khách chủ lịch gửi đánh giá -> 201!
  const custPostReview = await req('POST', '/reviews', {
    token: cust1.token,
    body: { appointmentId: completedAppt.id, rating: 5, comment: 'Dịch vụ rất tốt <3' }
  });
  assert.equal(custPostReview.status, 201, JSON.stringify(custPostReview.data));
  console.log('  OK: Ẩn tên & booking_code công khai, chặn Admin thao tác đánh giá');

  console.log('\nALL 6 FIX-REPORT VERIFICATION CHECKS PASSED!');
} finally {
  server.close();
  try {
    db.close();
  } catch {
    // ignore
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const f = tempDbPath + suffix;
    if (fs.existsSync(f)) {
      try {
        fs.unlinkSync(f);
      } catch {
        // ignore
      }
    }
  }
}
