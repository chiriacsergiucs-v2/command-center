import { createBackup, listBackups } from './data/index.js';
import { type Db, newId, now } from './db.js';

const DAY = 24 * 3600 * 1000;

/** Backs up when there is no backup from the last 24 hours. A failure never stops the server. */
export function backupIfDue(db: Db, at = Date.now()): string | null {
  try {
    if (listBackups().some((b) => at - Date.parse(b.createdAt) < DAY)) return null;
    return createBackup(db);
  } catch (error) {
    console.error('automatic backup failed', (error as Error).message);
    notifyFailure(db, (error as Error).message);
    return null;
  }
}

/** Shown on the dashboard; one unread notice at a time. */
function notifyFailure(db: Db, message: string): void {
  try {
    db.prepare(
      `INSERT INTO notifications (id, user_id, kind, title, body, created_at)
       SELECT ?, id, 'backup', 'Automatic backup failed', ?, ? FROM users
       WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE kind = 'backup' AND read_at IS NULL)`,
    ).run(newId(), message, now());
  } catch (error) {
    console.error('backup notice failed', (error as Error).message);
  }
}
