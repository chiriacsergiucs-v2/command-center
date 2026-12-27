import { createBackup, listBackups } from './data/index.js';
import type { Db } from './db.js';

const DAY = 24 * 3600 * 1000;

/** Backs up when there is no backup from the last 24 hours. A failure never stops the server. */
export function backupIfDue(db: Db, at = Date.now()): string | null {
  try {
    if (listBackups().some((b) => at - Date.parse(b.createdAt) < DAY)) return null;
    return createBackup(db);
  } catch (error) {
    console.error('automatic backup failed', (error as Error).message);
    return null;
  }
}
