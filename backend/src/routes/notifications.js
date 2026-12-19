import { Router } from 'express';
import { db } from '../db/index.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { runReminderSweep } from '../services/notificationService.js';

const router = Router();

router.get('/', authenticate, (req, res) => {
  let rows;
  if (req.user.role === 'CUSTOMER') {
    rows = db
      .prepare('SELECT * FROM notifications WHERE recipient_user_id = ? ORDER BY id DESC LIMIT 40')
      .all(req.user.id);
  } else if (req.user.role === 'TECHNICIAN') {
    rows = db
      .prepare(
        `SELECT * FROM notifications
         WHERE recipient_user_id = ? OR (recipient_role IN ('TECHNICIAN', 'ALL') AND recipient_user_id IS NULL)
         ORDER BY id DESC LIMIT 40`
      )
      .all(req.user.id);
  } else if (req.user.role === 'RECEPTIONIST') {
    rows = db
      .prepare(
        `SELECT * FROM notifications
         WHERE recipient_role IN ('RECEPTIONIST', 'ALL')
         ORDER BY id DESC LIMIT 40`
      )
      .all();
  } else {
    rows = db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 60').all();
  }

  const unreadCount = rows.filter((r) => !r.is_read).length;
  res.json({ notifications: rows, unreadCount });
});

router.patch('/:id/read', authenticate, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

router.post('/read-all', authenticate, (req, res) => {
  if (req.user.role === 'CUSTOMER') {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE recipient_user_id = ?').run(req.user.id);
  } else {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE recipient_role = ? OR recipient_user_id = ?').run(
      req.user.role,
      req.user.id
    );
  }
  res.json({ ok: true });
});

router.post('/sweep-reminders', authenticate, requireRole('RECEPTIONIST', 'ADMIN'), (_req, res) => {
  const result = runReminderSweep();
  res.json(result);
});

export default router;
