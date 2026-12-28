import { Router } from 'express';
import { db } from '../db/index.js';
import { authenticate, optionalAuth } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/security.js';
import { recommendServices } from '../services/consultationService.js';

const router = Router();

const consultationRateLimit = createRateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  keyPrefix: 'consultation',
  message: 'Bạn đang gửi yêu cầu tư vấn quá nhanh. Vui lòng thử lại sau ít giây.'
});

router.post('/recommend', consultationRateLimit, optionalAuth, (req, res, next) => {
  try {
    const answers = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const result = recommendServices(answers, req.user?.id || null);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/history', authenticate, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM consultation_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 20')
    .all(req.user.id);
  res.json({
    history: rows.map((r) => ({
      ...r,
      answers: JSON.parse(r.answers_json || '{}'),
      recommendationIds: JSON.parse(r.recommendations_json || '[]')
    }))
  });
});

export default router;
