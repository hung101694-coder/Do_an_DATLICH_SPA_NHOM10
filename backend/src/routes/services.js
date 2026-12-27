import { Router } from 'express';
import { db } from '../db/index.js';
import { authenticate, optionalAuth, requireRole } from '../middleware/auth.js';
import { getAllSettings } from '../services/settingsService.js';
import { logAudit } from '../services/auditService.js';
import { maskCustomerName } from './reviews.js';

const router = Router();

function formatServiceRow(row, minReviews = 5) {
  const ratingEligible = row.review_count >= minReviews;
  return {
    ...row,
    suitable_skin_types: JSON.parse(row.suitable_skin_types || '[]'),
    target_goals: JSON.parse(row.target_goals || '[]'),
    contraindications: JSON.parse(row.contraindications || '[]'),
    ratingEligible,
    ratingDisplay: ratingEligible ? `${row.avg_rating}/5 (${row.review_count} đánh giá)` : 'Chưa đủ đánh giá'
  };
}

router.get('/', optionalAuth, (req, res) => {
  const settings = getAllSettings();
  const minReviews = settings.min_reviews_for_ranking ?? 5;
  const includeInactive = req.query.includeInactive === 'true' && req.user?.role === 'ADMIN';

  const rows = db
    .prepare(
      includeInactive
        ? 'SELECT * FROM services ORDER BY id ASC'
        : 'SELECT * FROM services WHERE is_active = 1 ORDER BY id ASC'
    )
    .all();

  const categories = [...new Set(rows.map((r) => r.category))];
  res.json({
    services: rows.map((r) => formatServiceRow(r, minReviews)),
    categories,
    minReviewsForRanking: minReviews
  });
});

router.get('/:id', (req, res) => {
  const settings = getAllSettings();
  const minReviews = settings.min_reviews_for_ranking ?? 5;
  const row = db.prepare('SELECT * FROM services WHERE id = ?').get(Number(req.params.id));
  if (!row) {
    return res.status(404).json({ error: 'Không tìm thấy dịch vụ' });
  }

  const reviews = db
    .prepare(
      `SELECT r.id, r.rating, r.comment, r.created_at, u.full_name AS customer_name, t.full_name AS technician_name
       FROM reviews r
       JOIN users u ON u.id = r.customer_id
       JOIN users t ON t.id = r.technician_id
       WHERE r.service_id = ? AND r.is_hidden = 0
       ORDER BY r.created_at DESC`
    )
    .all(row.id);

  res.json({
    service: formatServiceRow(row, minReviews),
    reviews: reviews.map((r) => ({
      ...r,
      customer_name: maskCustomerName(r.customer_name)
    }))
  });
});

router.post('/', authenticate, requireRole('ADMIN'), (req, res) => {
  const {
    code,
    name,
    category,
    description = '',
    benefits = '',
    duration_minutes,
    price,
    room_type = 'SINGLE',
    suitable_skin_types = [],
    target_goals = [],
    contraindications = []
  } = req.body || {};

  if (!code?.trim() || !name?.trim() || !category?.trim() || !duration_minutes || price === undefined) {
    return res.status(400).json({ error: 'Vui lòng nhập đầy đủ mã, tên, danh mục, thời lượng và giá dịch vụ' });
  }

  const info = db
    .prepare(
      `INSERT INTO services (
        code, name, category, description, benefits, duration_minutes, price,
        room_type, suitable_skin_types, target_goals, contraindications, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    )
    .run(
      code.trim().toUpperCase(),
      name.trim(),
      category.trim(),
      description,
      benefits,
      Number(duration_minutes),
      Number(price),
      room_type,
      JSON.stringify(suitable_skin_types),
      JSON.stringify(target_goals),
      JSON.stringify(contraindications)
    );

  // Assign default skill to all active KTVs if requested or keep configurable
  const svc = db.prepare('SELECT * FROM services WHERE id = ?').get(info.lastInsertRowid);
  logAudit({ actor: req.user, action: 'CREATE_SERVICE', entityType: 'SERVICE', entityId: svc.code, detail: { name: svc.name } });
  res.status(201).json({ service: formatServiceRow(svc) });
});

router.put('/:id', authenticate, requireRole('ADMIN'), (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM services WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy dịch vụ' });
  }

  const body = req.body || {};
  db.prepare(
    `UPDATE services
     SET name = ?, category = ?, description = ?, benefits = ?, duration_minutes = ?, price = ?,
         room_type = ?, suitable_skin_types = ?, target_goals = ?, contraindications = ?,
         is_active = ?, updated_at = datetime('now', 'localtime')
     WHERE id = ?`
  ).run(
    body.name ?? existing.name,
    body.category ?? existing.category,
    body.description ?? existing.description,
    body.benefits ?? existing.benefits,
    body.duration_minutes !== undefined ? Number(body.duration_minutes) : existing.duration_minutes,
    body.price !== undefined ? Number(body.price) : existing.price,
    body.room_type ?? existing.room_type,
    body.suitable_skin_types ? JSON.stringify(body.suitable_skin_types) : existing.suitable_skin_types,
    body.target_goals ? JSON.stringify(body.target_goals) : existing.target_goals,
    body.contraindications ? JSON.stringify(body.contraindications) : existing.contraindications,
    body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active,
    id
  );

  const updated = db.prepare('SELECT * FROM services WHERE id = ?').get(id);
  logAudit({ actor: req.user, action: 'UPDATE_SERVICE', entityType: 'SERVICE', entityId: updated.code, detail: { name: updated.name, price: updated.price } });
  res.json({ service: formatServiceRow(updated) });
});

router.delete('/:id', authenticate, requireRole('ADMIN'), (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM services WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy dịch vụ' });
  }
  db.prepare(`UPDATE services SET is_active = 0, updated_at = datetime('now','localtime') WHERE id = ?`).run(id);
  logAudit({ actor: req.user, action: 'DEACTIVATE_SERVICE', entityType: 'SERVICE', entityId: existing.code, detail: {} });
  res.json({ message: 'Đã tạm ngừng cung cấp dịch vụ' });
});

export default router;
