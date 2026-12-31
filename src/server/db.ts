import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config.js';

export type Db = Database.Database;

export const now = (): string => new Date().toISOString();

/** Sortable unique id: millisecond time prefix plus random suffix. */
export const newId = (): string => Date.now().toString(36).padStart(9, '0') + randomBytes(8).toString('hex');

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export function migrate(db: Db, dir: string): void {
  db.exec('CREATE TABLE IF NOT EXISTS __migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const known = db.prepare('SELECT checksum FROM __migrations WHERE name = ?');
  const names = () => (db.prepare('SELECT name FROM __migrations').all() as { name: string }[]).map((m) => m.name);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const name of names()) {
    if (!files.includes(name)) throw new Error(`Database has unknown migration ${name}; it was written by a newer version`);
  }
  const applied = new Set(names());
  if (applied.size > 0 && files.some((f) => !applied.has(f))) copyBeforeMigrate(db);
  // Cannot be changed inside a transaction. Off, so a migration that rebuilds a table cascades nothing.
  db.pragma('foreign_keys = OFF');
  try {
    for (const name of files) {
      const sql = fs.readFileSync(path.join(dir, name), 'utf8');
      const checksum = sha256(sql);
      // Immediate, and checked inside: a second process starting now waits and then skips it.
      db.transaction(() => {
        const row = known.get(name) as { checksum: string } | undefined;
        if (row) {
          if (row.checksum !== checksum) throw new Error(`Migration ${name} changed after it was applied`);
          return;
        }
        db.exec(sql);
        const broken = db.pragma('foreign_key_check') as unknown[];
        if (broken.length > 0) throw new Error(`Migration ${name} breaks ${broken.length} foreign key references`);
        db.prepare('INSERT INTO __migrations (name, checksum, applied_at) VALUES (?, ?, ?)').run(name, checksum, now());
      }).immediate();
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/** One copy of the database as it was before the latest upgrade, next to it. */
function copyBeforeMigrate(db: Db): void {
  if (db.memory) return;
  const prefix = `${path.basename(db.name)}.before-migrate-`;
  const folder = path.dirname(db.name);
  const target = path.join(folder, `${prefix}${Date.now()}`);
  db.prepare('VACUUM INTO ?').run(target);
  for (const old of fs.readdirSync(folder)) {
    if (old.startsWith(prefix) && path.join(folder, old) !== target) fs.rmSync(path.join(folder, old));
  }
}

/** After a deletion: the write-ahead log still holds the removed text until it is truncated. */
export function truncateWal(db: Db): void {
  db.pragma('wal_checkpoint(TRUNCATE)');
}

export function openDb(file = path.join(config.dataDir, 'app.db')): Db {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('busy_timeout = 5000');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('recursive_triggers = ON');
  // Deleted conversations must not stay readable in free pages.
  db.pragma('secure_delete = ON');
  migrate(db, config.migrationsDir);
  return db;
}
