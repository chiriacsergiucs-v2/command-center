import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import argon2 from 'argon2';
import { Hono } from 'hono';
import { z } from 'zod';
import { cancelBatches } from '../anthropic/batch.js';
import { purgeAiCache } from '../anthropic/cache.js';
import type { Module } from '../app.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { config } from '../config.js';
import { type Db, now, truncateWal } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { rateLimiter } from '../rate-limit.js';

const KEEP = 14;
const PASSWORD_TRIES = 10;
const BACKUP_NAME = /^app-\d{8}-\d{6}(-\d+)?\.db$/;
/** Whole database copies kept next to the live one by restore and upgrades. */
const COPY_NAME = /^app\.db\.(before-restore-|before-migrate-|restoring)/;
const backupDir = () => path.join(config.dataDir, 'backups');

/** Never exported: credentials, derived search tables and internal bookkeeping. */
const HIDDEN_TABLES = new Set(['sessions_auth', '__migrations']);
const HIDDEN_COLUMNS = new Set(['password_hash', 'token_hash', 'csrf_token', 'value_encrypted', 'api_key_hash']);
/** Never wiped: the audit trail is append-only and migrations describe the schema. */
const KEPT_TABLES = new Set(['audit_log', '__migrations']);

function tables(db: Db): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_%' ORDER BY name").all() as {
      name: string;
    }[]
  ).map((t) => t.name);
}

export function createBackup(db: Db): string {
  fs.mkdirSync(backupDir(), { recursive: true });
  const stamp = now().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  let name = `app-${stamp}.db`;
  for (let i = 1; fs.existsSync(path.join(backupDir(), name)); i++) name = `app-${stamp}-${i}.db`;
  // Written under another name first: a partial file must never count as a backup.
  const partial = path.join(backupDir(), `${name}.tmp`);
  fs.rmSync(partial, { force: true });
  try {
    db.prepare('VACUUM INTO ?').run(partial);
    fs.renameSync(partial, path.join(backupDir(), name));
  } catch (e) {
    // Every retry has a new name and pruning skips these files: they would pile up.
    fs.rmSync(partial, { force: true });
    throw e;
  }
  for (const old of listBackups().slice(KEEP)) fs.rmSync(path.join(backupDir(), old.name));
  return name;
}

export function listBackups(): { name: string; size: number; createdAt: string }[] {
  if (!fs.existsSync(backupDir())) return [];
  return fs
    .readdirSync(backupDir())
    .filter((f) => BACKUP_NAME.test(f))
    .sort()
    .reverse()
    .map((name) => {
      const stat = fs.statSync(path.join(backupDir(), name));
      return { name, size: stat.size, createdAt: stat.mtime.toISOString() };
    });
}

function removeDatabaseCopies(): void {
  if (fs.existsSync(backupDir())) fs.rmSync(backupDir(), { recursive: true, force: true });
  if (!fs.existsSync(config.dataDir)) return;
  for (const file of fs.readdirSync(config.dataDir)) if (COPY_NAME.test(file)) fs.rmSync(path.join(config.dataDir, file), { force: true });
}

function exportAll(db: Db): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const table of tables(db)) {
    if (HIDDEN_TABLES.has(table)) continue;
    // Encrypted settings are secrets: the whole row stays out.
    const where = table === 'settings' ? ' WHERE value_encrypted IS NULL' : '';
    data[table] = (db.prepare(`SELECT * FROM "${table}"${where}`).all() as Record<string, unknown>[]).map((row) =>
      Object.fromEntries(Object.entries(row).filter(([column]) => !HIDDEN_COLUMNS.has(column))),
    );
  }
  return { schema: 'command-center-export/v1', exportedAt: now(), tables: data };
}

function deleteAllData(db: Db, actor: string): void {
  db.transaction(() => {
    // Also stops an in-flight call from caching an answer afterwards.
    purgeAiCache(db);
    db.pragma('defer_foreign_keys = ON');
    for (const table of tables(db)) if (!KEPT_TABLES.has(table)) db.prepare(`DELETE FROM "${table}"`).run();
    db.prepare('DELETE FROM search_fts').run();
    db.prepare('DELETE FROM search_rows').run();
    audit(db, actor, 'account.delete');
  })();
}

export function dataModules(db: Db): Module[] {
  const app = new Hono<AuthEnv>();
  const passwordLimit = rateLimiter(PASSWORD_TRIES, 15 * 60_000);
  /** A signed-in browser is not enough for the database file or for wiping it. */
  const confirmPassword = async (userId: string, password: string) => {
    passwordLimit(userId);
    const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string };
    if (!(await argon2.verify(user.password_hash, password))) {
      audit(db, userId, 'auth.password_confirm_failed', 'user', userId);
      throw new AppError(403, 'Wrong password');
    }
  };

  app.get('/export', (c) => {
    audit(db, c.get('userId'), 'data.export');
    c.header('content-disposition', `attachment; filename="command-center-export-${now().slice(0, 10)}.json"`);
    return c.json(exportAll(db));
  });
  app.get('/backups', (c) => c.json({ backups: listBackups() }));
  app.post('/backups', (c) => {
    const name = createBackup(db);
    audit(db, c.get('userId'), 'data.backup', 'backup', name);
    return c.json({ name }, 201);
  });
  // POST: the file holds everything, so it needs the password again (and the CSRF token).
  app.post('/backups/:name', async (c) => {
    const { password } = z.object({ password: z.string().max(200) }).parse(await c.req.json());
    await confirmPassword(c.get('userId'), password);
    const name = c.req.param('name');
    const file = path.join(backupDir(), name);
    if (!BACKUP_NAME.test(name) || !fs.existsSync(file)) throw notFound('Backup');
    audit(db, c.get('userId'), 'data.backup_download', 'backup', name);
    c.header('content-type', 'application/octet-stream');
    c.header('content-disposition', `attachment; filename="${name}"`);
    c.header('content-length', String(fs.statSync(file).size));
    // Streamed: the file can be large and reading it at once would stall every request.
    return c.body(Readable.toWeb(fs.createReadStream(file)) as ReadableStream);
  });
  app.post('/delete-all', async (c) => {
    const body = z.object({ confirm: z.literal('DELETE'), password: z.string().max(200) }).parse(await c.req.json());
    await confirmPassword(c.get('userId'), body.password);
    // While the key and batch ids are still stored.
    cancelBatches(db);
    deleteAllData(db, c.get('userId'));
    truncateWal(db);
    // Backups hold the same data, so a full deletion removes them too.
    removeDatabaseCopies();
    return c.json({ ok: true });
  });
  app.get('/audit', (c) => {
    const offset = Math.max(0, Math.trunc(Number(c.req.query('offset') ?? 0)) || 0);
    const action = c.req.query('action') ?? '';
    const entries = db
      .prepare(
        "SELECT id, at, actor, action, entity_type, entity_id, detail_json FROM audit_log WHERE action LIKE ? ESCAPE '\\' ORDER BY at DESC, id DESC LIMIT 100 OFFSET ?",
      )
      .all(`${action.replace(/[\\%_]/g, '\\$&')}%`, offset);
    return c.json({ entries });
  });

  return [{ path: 'data', routes: app }];
}
