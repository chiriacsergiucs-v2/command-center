import { type Db, newId, now } from './db.js';

export function audit(db: Db, actor: string, action: string, entityType?: string, entityId?: string, detail: unknown = {}): void {
  db.prepare('INSERT INTO audit_log (id, at, actor, action, entity_type, entity_id, detail_json) VALUES (?,?,?,?,?,?,?)').run(
    newId(),
    now(),
    actor,
    action,
    entityType ?? null,
    entityId ?? null,
    JSON.stringify(detail),
  );
}
