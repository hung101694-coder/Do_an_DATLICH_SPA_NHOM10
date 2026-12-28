import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDb = path.join(os.tmpdir(), `senviet-p034-${Date.now()}.db`);
process.env.NODE_ENV = 'test';
process.env.DB_PATH = tmpDb;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key-for-p0-3-4-verification-2026';

const { db } = await import('../src/db/index.js');
const { ensureSeeded } = await import('../src/db/seed.js');
const { createApp } = await import('../src/app.js');
const { escapeHtml } = await import('../src/services/notificationService.js');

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

async function login(email) {
  const r = await api('/auth/login', { method: 'POST', body: { email, password: '123456' } });
  assert.equal(r.status, 200);
  return { token: r.data.token, user: r.data.user };
}

function futureDateStr(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function run() {
  const admin = await login('admin@senvietspa.vn');
  const rec = await login('letan1@senvietspa.vn');
  const ktv1 = await login('ktv1@senvietspa.vn');
  const ktv2 = await login('ktv2@senvietspa.vn');
  const cust1 = await login('khach@senvietspa.vn');

  console.log('=== P0-3: BÍ MẬT, TELEGRAM HTML ESCAPE & VALIDATION CẤU HÌNH ===');

  // 1. Telegram token chỉ được cấu hình qua ENV, không được lưu vào SQLite.
  const secretToken = '123456789:ABCDEF_SUPER_SECRET_TOKEN_9999';
  const secretChat = '-1009876543210';
  process.env.TELEGRAM_BOT_TOKEN = secretToken;
  const rejectedTokenSave = await api('/admin/settings', {
    method: 'PUT',
    token: admin.token,
    body: { telegram_bot_token: secretToken }
  });
  assert.equal(rejectedTokenSave.status, 400, 'API must reject storing Telegram token in DB');

  const saveChat = await api('/admin/settings', {
    method: 'PUT',
    token: admin.token,
    body: { telegram_chat_id: secretChat }
  });
  assert.equal(saveChat.status, 200);
  assert.equal(saveChat.data.settings.telegram_bot_token, '***9999');
  assert.equal(saveChat.data.settings.telegram_chat_id, '***3210');

  const getTg = await api('/admin/settings', { token: admin.token });
  assert.equal(getTg.data.settings.telegram_bot_token, '***9999');
  assert.ok(!JSON.stringify(getTg.data).includes(secretToken), 'Raw token must NEVER appear in GET /admin/settings');
  assert.equal(
    db.prepare(`SELECT value FROM system_settings WHERE key = 'telegram_bot_token'`).get(),
    undefined,
    'Telegram token must not exist in SQLite'
  );

  // Round-trip save from UI excludes the read-only masked token.
  const { telegram_bot_token, ...editableSettings } = getTg.data.settings;
  const roundTrip = await api('/admin/settings', {
    method: 'PUT',
    token: admin.token,
    body: { ...editableSettings, hold_minutes: 20 }
  });
  assert.equal(roundTrip.status, 200);

  const allSettingLogs = db.prepare(`SELECT detail_json FROM audit_logs WHERE action = 'UPDATE_SETTINGS' ORDER BY id ASC`).all();
  assert.ok(allSettingLogs.length >= 2);
  for (const row of allSettingLogs) {
    assert.ok(!row.detail_json.includes(secretToken), 'Raw token must NEVER appear in audit_logs');
  }
  assert.ok(allSettingLogs.every((row) => !row.detail_json.includes(secretToken)));
  console.log('[PASS] P0-3.1: Token chỉ lấy từ ENV, không lưu SQLite và không xuất hiện trong API/audit_logs.');

  // 2. escapeHtml protects Telegram HTML parse_mode
  assert.equal(escapeHtml('Khách <script> & "test" > ok'), 'Khách &lt;script&gt; &amp; &quot;test&quot; &gt; ok');
  console.log('[PASS] P0-3.2: escapeHtml xử lý đúng <, >, &, ".');

  // 3. Invalid settings rejected with 400
  assert.equal((await api('/admin/settings', { method: 'PUT', token: admin.token, body: { unknown_key: 123 } })).status, 400);
  assert.equal((await api('/admin/settings', { method: 'PUT', token: admin.token, body: { deposit_percent: 'abc' } })).status, 400);
  assert.equal((await api('/admin/settings', { method: 'PUT', token: admin.token, body: { deposit_percent: 150 } })).status, 400);
  assert.equal(
    (
      await api('/admin/settings', {
        method: 'PUT',
        token: admin.token,
        body: { consultation_weights: { skinType: 50, goal: 50, budget: 20, duration: 10, rating: 10 } }
      })
    ).status,
    400
  );
  assert.equal(
    (await api('/admin/settings', { method: 'PUT', token: admin.token, body: { cancel_full_refund_hours: 4, cancel_half_refund_hours: 10 } })).status,
    400
  );
  console.log('[PASS] P0-3.3: PUT /admin/settings từ chối khóa lạ, chữ/NaN, ngoài khoảng và tổng trọng số != 100 với HTTP 400.');

  console.log('\n=== P0-4: KHIẾU NẠI & BẢO HÀNH — KIỂM SOÁT TRẠNG THÁI, DB CHECK & HOÀN TIỀN ===');

  const origAppt = db.prepare(`SELECT id, technician_id FROM appointments WHERE booking_code = 'SV-TODAY-101'`).get();
  const c1Res = await api('/complaints', {
    method: 'POST',
    token: cust1.token,
    body: { appointmentId: origAppt.id, description: 'Test P0-4 luồng bảo hành', severity: 'LOW' }
  });
  assert.equal(c1Res.status, 201);
  const c1 = c1Res.data.complaint;

  // Jump state directly from OPEN -> approve (must be 400)
  assert.equal(
    (await api(`/complaints/${c1.id}/approve`, { method: 'PATCH', token: admin.token, body: { resolutionType: 'REDO_FREE' } })).status,
    400
  );
  // Jump state directly from OPEN -> customer-confirm (must be 400)
  assert.equal((await api(`/complaints/${c1.id}/customer-confirm`, { method: 'PATCH', token: cust1.token })).status, 400);
  // Receptionist calling customer-confirm -> 403
  assert.equal((await api(`/complaints/${c1.id}/customer-confirm`, { method: 'PATCH', token: rec.token })).status, 403);
  // Inspect while OPEN -> 400
  assert.equal((await api(`/complaints/${c1.id}/inspect`, { method: 'PATCH', token: ktv2.token, body: { inspectionNotes: 'Sớm' } })).status, 400);

  // DB CHECK constraint enforces BR-09 even on raw SQL!
  assert.throws(() => {
    db.prepare('UPDATE complaints SET inspector_technician_id = original_technician_id WHERE id = ?').run(c1.id);
  }, /CHECK constraint failed/);

  // Assign inspector (OPEN -> INSPECTING)
  assert.equal(
    (await api(`/complaints/${c1.id}/assign-inspector`, { method: 'PATCH', token: admin.token, body: { inspectorTechnicianId: ktv2.user.id } })).status,
    200
  );
  // Approve BEFORE inspection notes -> 400
  assert.equal(
    (await api(`/complaints/${c1.id}/approve`, { method: 'PATCH', token: admin.token, body: { resolutionType: 'REDO_FREE' } })).status,
    400
  );
  // Submit inspection notes
  assert.equal(
    (await api(`/complaints/${c1.id}/inspect`, { method: 'PATCH', token: ktv2.token, body: { inspectionNotes: 'Đã kiểm tra trực tiếp, cần làm lại' } })).status,
    200
  );
  // Approve REDO_FREE (INSPECTING -> APPROVED)
  assert.equal(
    (await api(`/complaints/${c1.id}/approve`, { method: 'PATCH', token: admin.token, body: { resolutionType: 'REDO_FREE', resolutionNote: 'Làm lại 0đ' } })).status,
    200
  );
  // Re-assigning inspector after APPROVED must fail (400, no rollback!)
  assert.equal(
    (await api(`/complaints/${c1.id}/assign-inspector`, { method: 'PATCH', token: admin.token, body: { inspectorTechnicianId: ktv2.user.id } })).status,
    400
  );
  // customer-confirm BEFORE warranty booking for REDO_FREE -> 400
  assert.equal((await api(`/complaints/${c1.id}/customer-confirm`, { method: 'PATCH', token: cust1.token })).status, 400);

  // warranty-booking missing date -> 400 (NOT 500!)
  assert.equal(
    (await api(`/complaints/${c1.id}/warranty-booking`, { method: 'POST', token: admin.token, body: { startMinute: 600 } })).status,
    400
  );
  // warranty-booking with past date -> 400
  assert.equal(
    (await api(`/complaints/${c1.id}/warranty-booking`, { method: 'POST', token: admin.token, body: { date: '2020-01-01', startMinute: 600 } })).status,
    400
  );
  // warranty-booking with KTV lacking skill -> 400
  const ktv3 = await login('ktv3@senvietspa.vn');
  db.prepare('DELETE FROM technician_skills WHERE technician_id = ? AND service_id = 1').run(ktv3.user.id);
  assert.equal(
    (
      await api(`/complaints/${c1.id}/warranty-booking`, {
        method: 'POST',
        token: admin.token,
        body: { date: futureDateStr(5), startMinute: 600, technicianId: ktv3.user.id }
      })
    ).status,
    400
  );
  // TECHNICIAN cannot create complaint -> 403
  assert.equal(
    (await api('/complaints', { method: 'POST', token: ktv1.token, body: { appointmentId: origAppt.id, description: 'Invalid' } })).status,
    403
  );
  // warranty-booking with valid date -> 201 (APPROVED -> WARRANTY_BOOKED)
  assert.equal(
    (
      await api(`/complaints/${c1.id}/warranty-booking`, {
        method: 'POST',
        token: admin.token,
        body: { date: futureDateStr(5), startMinute: 600, technicianId: ktv2.user.id }
      })
    ).status,
    201
  );
  // Now customer-confirm succeeds (WARRANTY_BOOKED -> RESOLVED)
  const closed1 = await api(`/complaints/${c1.id}/customer-confirm`, { method: 'PATCH', token: cust1.token });
  assert.equal(closed1.status, 200);
  assert.equal(closed1.data.complaint.status, 'RESOLVED');

  // B-02: Duplicate complaint on the same appointment (already RESOLVED) must be blocked with 409!
  const dupComplaint = await api('/complaints', {
    method: 'POST',
    token: cust1.token,
    body: { appointmentId: origAppt.id, description: 'Khiếu nại trùng trên cùng lịch hẹn', severity: 'LOW' }
  });
  assert.equal(dupComplaint.status, 409, 'Duplicate complaint on same appointment must return 409');

  // PARTIAL_REFUND creates actual REFUND payment in payments table (using another completed appointment of cust1)!
  const secondPaidAppt = db
    .prepare(
      `SELECT id FROM appointments
       WHERE customer_id = ? AND status = 'PAID'
         AND completed_at >= datetime('now', 'localtime', '-6 days')
         AND id NOT IN (SELECT appointment_id FROM complaints)
       ORDER BY completed_at DESC LIMIT 1`
    )
    .get(cust1.user.id);
  assert.ok(secondPaidAppt, 'Expected a second paid appointment for cust1');

  const c2Res = await api('/complaints', {
    method: 'POST',
    token: cust1.token,
    body: { appointmentId: secondPaidAppt.id, description: 'Test hoàn tiền một phần', severity: 'MEDIUM' }
  });
  assert.equal(c2Res.status, 201, JSON.stringify(c2Res.data));
  const c2 = c2Res.data.complaint;
  const insp2 = c2.original_technician_id === ktv2.user.id ? ktv1 : ktv2;
  assert.equal(
    (await api(`/complaints/${c2.id}/assign-inspector`, { method: 'PATCH', token: admin.token, body: { inspectorTechnicianId: insp2.user.id } })).status,
    200
  );
  assert.equal(
    (await api(`/complaints/${c2.id}/inspect`, { method: 'PATCH', token: insp2.token, body: { inspectionNotes: 'Đề xuất hoàn 100k' } })).status,
    200
  );
  // PARTIAL_REFUND with extraCost = 0 or exceeding original total -> 400
  assert.equal(
    (await api(`/complaints/${c2.id}/approve`, { method: 'PATCH', token: admin.token, body: { resolutionType: 'PARTIAL_REFUND', extraCost: 0 } })).status,
    400
  );
  assert.equal(
    (await api(`/complaints/${c2.id}/approve`, { method: 'PATCH', token: admin.token, body: { resolutionType: 'PARTIAL_REFUND', extraCost: 9999999 } })).status,
    400
  );
  // PARTIAL_REFUND with extraCost = 100000 -> 200 + REFUND payment row
  const appr2 = await api(`/complaints/${c2.id}/approve`, {
    method: 'PATCH',
    token: admin.token,
    body: { resolutionType: 'PARTIAL_REFUND', extraCost: 100000, resolutionNote: 'Hoàn 100.000đ' }
  });
  assert.equal(appr2.status, 200);
  const refundPay = db.prepare(`SELECT * FROM payments WHERE reference_code = ? AND type = 'REFUND'`).get(`REFUND-${c2.ticket_code}`);
  assert.ok(refundPay && refundPay.amount === 100000, 'PARTIAL_REFUND must record REFUND row in payments');
  // Customer can close APPROVED PARTIAL_REFUND ticket directly
  const closed2 = await api(`/complaints/${c2.id}/customer-confirm`, { method: 'PATCH', token: cust1.token });
  assert.equal(closed2.status, 200);
  assert.equal(closed2.data.complaint.status, 'RESOLVED');

  console.log('[PASS] P0-4: Luồng trạng thái chặt, chặn nhảy/lùi trạng thái (400), DB CHECK BR-09, validate warranty-booking và ghi payments cho PARTIAL_REFUND!');
  console.log('\n🎉 TẤT CẢ KIỂM THỬ P0-3 & P0-4 ĐẠT 100%!');
}

try {
  await run();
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
