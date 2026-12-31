/** Maintenance commands. Stop the server before restoring. */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config.js';
import { createBackup } from './data/index.js';
import { type Db, openDb, sha256 } from './db.js';

function restore(file: string): void {
  const source = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const check = source.pragma('integrity_check', { simple: true });
    if (check !== 'ok') throw new Error(`Backup is damaged: ${String(check)}`);
    const known = new Set(fs.readdirSync(config.migrationsDir));
    for (const { name, checksum } of source.prepare('SELECT name, checksum FROM __migrations').all() as { name: string; checksum: string }[]) {
      if (!known.has(name)) throw new Error(`Backup was written by a newer version (${name})`);
      if (sha256(fs.readFileSync(path.join(config.migrationsDir, name), 'utf8')) !== checksum) throw new Error(`Backup has a different migration ${name}`);
    }
  } finally {
    source.close();
  }
  const target = path.join(config.dataDir, 'app.db');
  fs.mkdirSync(config.dataDir, { recursive: true });
  assertNotInUse(target);
  // A complete copy first: it includes writes still in the source's -wal file, and a failure here changes nothing.
  const staged = `${target}.restoring`;
  fs.rmSync(staged, { force: true });
  const from = new Database(file, { readonly: true, fileMustExist: true });
  try {
    from.prepare('VACUUM INTO ?').run(staged);
  } finally {
    from.close();
  }
  // The -wal file holds writes not yet checkpointed, so it moves with the old database.
  const kept = `${target}.before-restore-${Date.now()}`;
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(target + suffix)) fs.renameSync(target + suffix, kept + suffix);
  }
  fs.renameSync(staged, target);
  const db = openDb(target);
  try {
    keepRevocations(db, kept);
  } finally {
    db.close();
  }
  console.log(`Restored ${file}`);
}

/** A running server would keep writing to the database that is being replaced. */
function assertNotInUse(target: string): void {
  if (!fs.existsSync(target)) return;
  const db = new Database(target, { timeout: 0 });
  try {
    db.pragma('locking_mode = EXCLUSIVE');
    db.exec('BEGIN EXCLUSIVE; COMMIT');
  } catch (error) {
    if (!String((error as { code?: string }).code).startsWith('SQLITE_BUSY')) return;
    throw new Error('The database is in use: stop the server first');
  } finally {
    db.close();
  }
}

/** A backup is older than what happened since: browsers sign in again, revoked tokens stay revoked and the password stays the current one. */
function keepRevocations(db: Db, previous: string): void {
  db.prepare('DELETE FROM sessions_auth').run();
  if (!fs.existsSync(previous)) return;
  let revoked: { token_hash: string; revoked_at: string }[];
  let users: { id: string; password_hash: string }[];
  try {
    const old = new Database(previous, { fileMustExist: true });
    try {
      revoked = old.prepare('SELECT token_hash, revoked_at FROM api_tokens WHERE revoked_at IS NOT NULL').all() as typeof revoked;
      users = old.prepare('SELECT id, password_hash FROM users').all() as typeof users;
    } finally {
      old.close();
    }
  } catch {
    console.warn(
      'The replaced database cannot be read: check under Settings that no revoked API token works again, and change your password if it was changed since the backup',
    );
    return;
  }
  const revoke = db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL');
  for (const token of revoked) revoke.run(token.revoked_at, token.token_hash);
  const keep = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
  for (const user of users) keep.run(user.password_hash, user.id);
}

const [command, argument] = process.argv.slice(2);
if (command === 'backup') {
  const db = openDb();
  console.log(createBackup(db));
  db.close();
} else if (command === 'restore' && argument) {
  restore(argument);
} else {
  console.error('Usage: cli backup | cli restore <file>');
  process.exitCode = 1;
}
