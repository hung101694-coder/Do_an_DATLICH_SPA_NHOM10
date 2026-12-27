import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmpDb = path.join(os.tmpdir(), `senviet-health-${Date.now()}.db`);
process.env.DB_PATH = tmpDb;
process.env.JWT_SECRET = 'test-secret-key-for-health-leak-verification-0123';
process.env.NODE_ENV = 'test';

const { createApp } = await import('../src/app.js');
const { ensureSeeded } = await import('../src/db/seed.js');
const { db } = await import('../src/db/index.js');
ensureSeeded({ forceReset: true });

const server = http.createServer(createApp());
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/api`;

async function req(method, url, token, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const login = async (name) =>
  (await req('POST', '/auth/login', null, { email: `${name}@senvietspa.vn`, password: '123456' })).data;
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('sv-SE');
function assertNoHealth(label, r, expected = 200) {
  assert.equal(r.status, expected, `${label}: ${JSON.stringify(r.data)}`);
  assert.ok(!JSON.stringify(r.data).includes('health_declaration'), `${label} làm lộ hồ sơ sức khỏe`);
}

try {
  const admin = await login('admin');
  const rec = await login('letan1');
  const cust = await login('khach');
  const ktv2 = await login('ktv2');
  const ktv3 = await login('ktv3');
  const health = { skinType: 'oily', allergies: 'BI_MAT', consentGiven: true };

  const created = await req('POST', '/appointments', rec.token, {
    customerId: cust.user.id, serviceId: 1, date: day(6), startMinute: 600, healthDeclaration: health
  });
  assertNoHealth('Lễ tân tạo lịch', created, 201);
  const id = created.data.appointment.id;
  assertNoHealth('Xác nhận cọc', await req('POST', `/appointments/${id}/confirm-deposit`, rec.token, {}));
  assertNoHealth('Đổi lịch', await req('POST', `/appointments/${id}/reschedule`, rec.token, { date: day(7), startMinute: 660 }));
  assertNoHealth('Check-in', await req('POST', `/appointments/${id}/check-in`, rec.token, {}));
  assertNoHealth('Hủy lịch', await req('POST', `/appointments/${id}/cancel`, admin.token, { reason: 'test' }));

  // Khách vẫn xem được hồ sơ của chính mình
  const own = await req('GET', `/appointments/${id}`, cust.token);
  assert.equal(own.data.appointment.health_declaration.allergies, 'BI_MAT');

  const orig = db.prepare("SELECT * FROM appointments WHERE booking_code = 'SV-TODAY-101'").get();
  const ticket = await req('POST', '/complaints', cust.token, { appointmentId: orig.id, description: 'test' });
  const cid = ticket.data.complaint.id;
  const assign = (techId) =>
    req('PATCH', `/complaints/${cid}/assign-inspector`, admin.token, { inspectorTechnicianId: techId });
  const approve = () => req('PATCH', `/complaints/${cid}/approve`, admin.token, { resolutionType: 'REDO_FREE' });

  await assign(ktv2.user.id);
  await req('PATCH', `/complaints/${cid}/inspect`, ktv2.token, { inspectionNotes: 'Ghi chú KTV2' });
  const same = await assign(ktv2.user.id);
  assert.equal(same.data.complaint.inspection_notes, 'Ghi chú KTV2', 'Giữ ghi chú khi không đổi người');
  const changed = await assign(ktv3.user.id);
  assert.equal(changed.data.complaint.inspection_notes, '', 'Đổi KTV phải xóa ghi chú cũ');
  assert.equal((await approve()).status, 400, 'Không được duyệt bằng ghi chú của KTV cũ');
  await req('PATCH', `/complaints/${cid}/inspect`, ktv3.token, { inspectionNotes: 'Ghi chú KTV3' });
  assert.equal((await approve()).status, 200);

  assertNoHealth('Tạo lịch bảo hành', await req('POST', `/complaints/${cid}/warranty-booking`, admin.token, {
    date: day(9), startMinute: 600, technicianId: orig.technician_id
  }), 201);

  console.log('PASS: không lộ hồ sơ sức khỏe, không dùng lại ghi chú của KTV cũ');
} finally {
  server.close();
  db.close();
  for (const s of ['', '-wal', '-shm']) fs.rmSync(tmpDb + s, { force: true });
}
