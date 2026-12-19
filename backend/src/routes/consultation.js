import { Router } from 'express';
import { db } from '../db/index.js';
import { authenticate, optionalAuth } from '../middleware/auth.js';
import { recommendServices } from '../services/consultationService.js';

const router = Router();

router.post('/recommend', optionalAuth, (req, res) => {
  const answers = req.body || {};
  const result = recommendServices(answers, req.user?.id || null);
  res.json(result);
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
