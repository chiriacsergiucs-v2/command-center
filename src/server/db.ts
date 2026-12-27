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
  const applied = new Map(
    (db.prepare('SELECT name, checksum FROM __migrations').all() as { name: string; checksum: string }[]).map((m) => [m.name, m.checksum]),
  );
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const name of applied.keys()) {
    if (!files.includes(name)) throw new Error(`Database has unknown migration ${name}; it was written by a newer version`);
  }
  for (const name of files) {
    const sql = fs.readFileSync(path.join(dir, name), 'utf8');
    const checksum = sha256(sql);
    const known = applied.get(name);
    if (known !== undefined) {
      if (known !== checksum) throw new Error(`Migration ${name} changed after it was applied`);
      continue;
    }
    db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO __migrations (name, checksum, applied_at) VALUES (?, ?, ?)').run(name, checksum, now());
    })();
  }
}

export function openDb(file = path.join(config.dataDir, 'app.db')): Db {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('recursive_triggers = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db, config.migrationsDir);
  return db;
}
