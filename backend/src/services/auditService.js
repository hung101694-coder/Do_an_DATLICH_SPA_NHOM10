import { db } from '../db/index.js';

export function logAudit({ actor, action, entityType, entityId, detail = {} }) {
  const actorId = actor?.id ?? null;
  const actorName = actor?.full_name || 'Hệ thống';
  const actorRole = actor?.role || 'SYSTEM';
  db.prepare(`
    INSERT INTO audit_logs (actor_id, actor_name, actor_role, action, entity_type, entity_id, detail_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(actorId, actorName, actorRole, action, entityType, String(entityId), JSON.stringify(detail));
}
