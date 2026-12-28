import { Router } from 'express';
import { db } from '../db/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { runReminderSweep } from '../services/notificationService.js';

const router = Router();

/**
 * S-02: Đồng nhất điều kiện quyền sở hữu thông báo giữa GET /, PATCH /:id/read và POST /read-all:
 * - CUSTOMER chỉ thấy / đánh dấu thông báo gắn đúng recipient_user_id của mình.
 * - RECEPTIONIST / TECHNICIAN / ADMIN chỉ thấy / đánh dấu thông báo gắn riêng cho user_id của mình
 *   HOẶC thông báo chung của vai trò mình (recipient_user_id IS NULL AND recipient_role IN (role, 'ALL')).
 *   Không ghi đè chéo thông báo riêng của KTV khác và không làm kẹt badge đỏ của Admin.
 */
function buildOwnershipFilter(user) {
  if (user.role === 'CUSTOMER') {
    return {
      clause: 'recipient_user_id = ?',
      params: [user.id]
    };
  }
  return {
    clause: `(recipient_user_id = ? OR (recipient_user_id IS NULL AND recipient_role IN (?, 'ALL')))`,
    params: [user.id, user.role]
  };
}

router.get('/', authenticate, (req, res) => {
  const { clause, params } = buildOwnershipFilter(req.user);
  const limit = req.user.role === 'ADMIN' ? 60 : 40;
  const rows = db
    .prepare(`SELECT * FROM notifications WHERE ${clause} ORDER BY id DESC LIMIT ?`)
    .all(...params, limit);

  const unreadRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM notifications WHERE (${clause}) AND is_read = 0`)
    .get(...params);

  res.json({ notifications: rows, unreadCount: unreadRow.cnt });
});

router.patch('/:id/read', authenticate, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Mã thông báo không hợp lệ' });
  }

  const existing = db.prepare('SELECT id FROM notifications WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy thông báo' });
  }

  const { clause, params } = buildOwnershipFilter(req.user);
  const result = db
    .prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND (${clause})`)
    .run(id, ...params);

  if (result.changes === 0) {
    return res.status(403).json({ error: 'Bạn không có quyền thao tác trên thông báo này' });
  }

  res.json({ ok: true });
});

router.post('/read-all', authenticate, (req, res) => {
  const { clause, params } = buildOwnershipFilter(req.user);
  db.prepare(`UPDATE notifications SET is_read = 1 WHERE (${clause}) AND is_read = 0`).run(...params);
  res.json({ ok: true });
});

router.post('/sweep-reminders', authenticate, requireRole('RECEPTIONIST', 'ADMIN'), (_req, res) => {
  const result = runReminderSweep();
  res.json(result);
});

export default router;
