/** Maintenance commands. Stop the server before restoring. */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config.js';
import { createBackup } from './data/index.js';
import { openDb, sha256 } from './db.js';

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
  // The -wal file holds writes not yet checkpointed, so it moves with the old database.
  const kept = `${target}.before-restore-${Date.now()}`;
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(target + suffix)) fs.renameSync(target + suffix, kept + suffix);
  }
  fs.copyFileSync(file, target);
  openDb(target).close();
  console.log(`Restored ${file}`);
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
