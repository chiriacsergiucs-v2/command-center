import { type RuleDefinition, ruleSchema, usesAi } from '../../shared/rules.js';
import { audit } from '../audit.js';
import { type Db, newId, now } from '../db.js';
import { AppError, notFound } from '../errors.js';

export interface Rule extends RuleDefinition {
  id: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

interface RuleRow {
  id: string;
  name: string;
  scope: RuleDefinition['scope'];
  enabled: number;
  version: number;
  condition_json: string;
  created_at: string;
  updated_at: string;
}

export function getRule(db: Db, id: string): Rule {
  const r = db.prepare('SELECT * FROM rules WHERE id = ?').get(id) as RuleRow | undefined;
  if (!r) throw notFound('Rule');
  const actions = db.prepare('SELECT config_json FROM rule_actions WHERE rule_id = ? ORDER BY position').all(id) as { config_json: string }[];
  return {
    id: r.id,
    name: r.name,
    scope: r.scope,
    enabled: r.enabled === 1,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    condition: JSON.parse(r.condition_json) as RuleDefinition['condition'],
    actions: actions.map((a) => JSON.parse(a.config_json) as RuleDefinition['actions'][number]),
  };
}

/** The definition as saved at one version, so queued runs use what was queued. */
export function ruleAtVersion(db: Db, id: string, version: number): RuleDefinition {
  const row = db.prepare('SELECT definition_json FROM rule_versions WHERE rule_id = ? AND version = ?').get(id, version) as
    | { definition_json: string }
    | undefined;
  if (!row) throw notFound('Rule version');
  return ruleSchema.parse(JSON.parse(row.definition_json));
}

function writeDefinition(db: Db, id: string, version: number, rule: RuleDefinition): void {
  db.prepare('DELETE FROM rule_actions WHERE rule_id = ?').run(id);
  const insert = db.prepare('INSERT INTO rule_actions (id, rule_id, position, kind, config_json, deterministic) VALUES (?,?,?,?,?,?)');
  for (const [i, a] of rule.actions.entries()) insert.run(newId(), id, i, a.kind, JSON.stringify(a), usesAi(a) ? 0 : 1);
  db.prepare('INSERT INTO rule_versions (rule_id, version, definition_json, created_at) VALUES (?,?,?,?)').run(id, version, JSON.stringify(rule), now());
}

export function createRule(db: Db, rule: RuleDefinition, actor: string): string {
  const id = newId();
  const at = now();
  db.transaction(() => {
    db.prepare('INSERT INTO rules (id, name, scope, enabled, version, condition_json, created_at, updated_at) VALUES (?,?,?,?,1,?,?,?)').run(
      id,
      rule.name,
      rule.scope,
      rule.enabled ? 1 : 0,
      JSON.stringify(rule.condition),
      at,
      at,
    );
    writeDefinition(db, id, 1, rule);
    audit(db, actor, 'rule.create', 'rule', id);
  })();
  return id;
}

export function updateRule(db: Db, id: string, rule: RuleDefinition, actor: string, expectedVersion?: number): void {
  db.transaction(() => {
    const current = getRule(db, id);
    if (expectedVersion !== undefined && expectedVersion !== current.version) throw new AppError(409, 'Rule was changed by someone else', { current });
    const version = current.version + 1;
    db.prepare('UPDATE rules SET name = ?, scope = ?, enabled = ?, version = ?, condition_json = ?, updated_at = ? WHERE id = ?').run(
      rule.name,
      rule.scope,
      rule.enabled ? 1 : 0,
      version,
      JSON.stringify(rule.condition),
      now(),
      id,
    );
    writeDefinition(db, id, version, rule);
    audit(db, actor, 'rule.update', 'rule', id, { version });
  })();
}
