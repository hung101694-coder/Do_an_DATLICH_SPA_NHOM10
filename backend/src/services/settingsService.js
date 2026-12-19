import { db, withTransaction } from '../db/index.js';
import { logAudit } from './auditService.js';

const NUMERIC_KEYS = new Set([
  'deposit_threshold',
  'deposit_percent',
  'hold_minutes',
  'cleanup_minutes',
  'cancel_full_refund_hours',
  'cancel_half_refund_hours',
  'min_reviews_for_ranking',
  'review_window_days',
  'complaint_window_days',
  'slot_step_minutes'
]);

export function getAllSettings() {
  const rows = db.prepare('SELECT key, value, description, updated_at FROM system_settings').all();
  const result = {};
  for (const r of rows) {
    if (NUMERIC_KEYS.has(r.key)) {
      result[r.key] = Number(r.value);
    } else if (r.key === 'consultation_weights') {
      try {
        result[r.key] = JSON.parse(r.value);
      } catch {
        result[r.key] = { skinType: 30, goal: 35, budget: 15, duration: 10, rating: 10 };
      }
    } else {
      result[r.key] = r.value;
    }
  }
  return result;
}

export function getSettingsDetailed() {
  return db.prepare('SELECT key, value, description, updated_at FROM system_settings ORDER BY key').all();
}

export function updateSettings(updates, actor) {
  const upsert = db.prepare(`
    INSERT INTO system_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now', 'localtime'))
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = datetime('now', 'localtime')
  `);

  withTransaction(() => {
    for (const [key, val] of Object.entries(updates)) {
      const serialized = typeof val === 'object' ? JSON.stringify(val) : String(val);
      upsert.run(key, serialized);
    }
    logAudit({
      actor,
      action: 'UPDATE_SETTINGS',
      entityType: 'SYSTEM_SETTINGS',
      entityId: 'GLOBAL',
      detail: updates
    });
  });

  return getAllSettings();
}
