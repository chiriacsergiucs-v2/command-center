import { type Db, newId, now } from './db.js';

export type JobType =
  'process_session' | 'run_rule' | 'run_pipeline' | 'model_call' | 'execute_prompt' | 'reprocess' | 'aggregate' | 'export' | 'backup' | 'notify';

export interface Job {
  id: string;
  type: JobType;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
  depth: number;
  lineage: string[];
}

export type JobHandler = (job: Job) => void | Promise<void>;

const LEASE_MS = 120_000;
const HEARTBEAT_MS = 30_000;
const GRACE_MS = HEARTBEAT_MS;
export const MAX_DEPTH = 3;

const INTERRUPTED = 'Interrupted with no attempts left';

export class PermanentError extends Error {}

/** Thrown by a handler that waits for something: the job runs again later and no attempt is used up. */
export class Deferred extends Error {
  constructor(
    readonly delayMs: number,
    message: string,
  ) {
    super(message);
  }
}

interface EnqueueOptions {
  dedupeKey?: string;
  maxAttempts?: number;
  delayMs?: number;
  parent?: Job;
  /** The job that caused this one without adding a step: same depth and lineage (R-10.2). */
  chain?: Job;
  lineageKey?: string;
}

/** Returns the new job id, or null when a guard (duplicate, loop, depth) refused it. */
export function enqueue(db: Db, type: JobType, payload: unknown, options: EnqueueOptions = {}): string | null {
  const { dedupeKey, maxAttempts = 3, delayMs = 0, parent, chain, lineageKey } = options;
  const depth = parent ? parent.depth + 1 : (chain?.depth ?? 0);
  const lineage = [...((parent ?? chain)?.lineage ?? [])];
  if (lineageKey) {
    if (lineage.includes(lineageKey)) return null;
    lineage.push(lineageKey);
  }
  if (depth > MAX_DEPTH) return null;
  const id = newId();
  const at = now();
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO jobs (id, type, status, payload_json, max_attempts, run_after, parent_job_id, depth, lineage_json, dedupe_key, created_at, updated_at)
       VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      type,
      JSON.stringify(payload),
      maxAttempts,
      new Date(Date.now() + delayMs).toISOString(),
      (parent ?? chain)?.id ?? null,
      depth,
      JSON.stringify(lineage),
      dedupeKey ?? null,
      at,
      at,
    );
  return result.changes === 1 ? id : null;
}

/** A job whose process died has used that attempt: without one left it is dead, not queued again. */
export function recoverStaleJobs(db: Db): number {
  const stale = "status = 'running' AND (lease_until IS NULL OR lease_until < ?)";
  const cutoff = new Date(Date.now() - GRACE_MS).toISOString();
  return db.transaction(() => {
    const dead = db
      .prepare(
        `UPDATE jobs SET status = 'dead', lease_until = NULL, last_error = '${INTERRUPTED}', updated_at = ? WHERE ${stale} AND attempts >= max_attempts
         RETURNING id`,
      )
      .all(now(), cutoff) as { id: string }[];
    for (const { id } of dead) failRuns(db, id);
    return dead.length + db.prepare(`UPDATE jobs SET status = 'queued', lease_until = NULL, updated_at = ? WHERE ${stale}`).run(now(), cutoff).changes;
  })();
}

/** A dead job's handler never ran to the end: its runs must not stay "running". */
function failRuns(db: Db, jobId: string): void {
  for (const table of ['rule_runs', 'pipeline_runs']) {
    db.prepare(
      `UPDATE ${table} SET status = 'failed', error = '${INTERRUPTED}', finished_at = ?
       WHERE status IN ('queued','running') AND id = (SELECT json_extract(payload_json, '$.runId') FROM jobs WHERE id = ?)`,
    ).run(now(), jobId);
  }
  // A rule job names its run by rule, session revision and run number instead of an id.
  const field = (name: string) => `json_extract(payload_json, '$.${name}')`;
  db.prepare(
    `UPDATE rule_runs SET status = 'failed', error = '${INTERRUPTED}', finished_at = ?
     WHERE status IN ('queued','running') AND (rule_id, rule_version, session_id, session_revision, run_no) =
       (SELECT ${['ruleId', 'version', 'sessionId', 'revision', 'runNo'].map(field).join(', ')} FROM jobs WHERE id = ? AND type = 'run_rule')`,
  ).run(now(), jobId);
}

export function retryJob(db: Db, id: string): boolean {
  return (
    db
      // An explicit retry asks the model again instead of reusing cached answers.
      .prepare(
        "UPDATE jobs SET status = 'queued', attempts = 0, run_after = ?, last_error = NULL, updated_at = ?, payload_json = json_set(payload_json, '$.freshSince', ?) WHERE id = ? AND status IN ('failed','dead')",
      )
      .run(now(), now(), now(), id).changes === 1
  );
}

interface JobRow {
  id: string;
  type: JobType;
  payload_json: string;
  attempts: number;
  max_attempts: number;
  depth: number;
  lineage_json: string;
}

function claim(db: Db, types: string[]): JobRow | undefined {
  if (types.length === 0) return undefined;
  const marks = types.map(() => '?').join(',');
  return db
    .prepare(
      `UPDATE jobs SET status = 'running', attempts = attempts + 1, lease_until = ?, updated_at = ?
       WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND run_after <= ? AND type IN (${marks}) ORDER BY run_after, id LIMIT 1)
       RETURNING id, type, payload_json, attempts, max_attempts, depth, lineage_json`,
    )
    .get(new Date(Date.now() + LEASE_MS).toISOString(), now(), now(), ...types) as JobRow | undefined;
}

const TICK_MS = 30_000;

export function createWorker(db: Db, handlers: Partial<Record<JobType, JobHandler>>, tick?: () => Promise<void>) {
  let ticked = 0;
  /** Runs one queued job; returns false when the queue has nothing to do. */
  async function runNext(): Promise<boolean> {
    const row = claim(db, Object.keys(handlers));
    if (!row) return false;
    const job: Job = {
      id: row.id,
      type: row.type,
      payload: JSON.parse(row.payload_json),
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      depth: row.depth,
      lineage: JSON.parse(row.lineage_json) as string[],
    };
    const startedAt = now();
    const heartbeat = setInterval(() => {
      try {
        db.prepare('UPDATE jobs SET lease_until = ? WHERE id = ?').run(new Date(Date.now() + LEASE_MS).toISOString(), job.id);
      } catch (e) {
        // A throw here would end the process; the next beat tries again.
        console.error('heartbeat failed', (e as Error).message);
      }
    }, HEARTBEAT_MS);
    let error: unknown;
    try {
      await handlers[job.type]!(job);
    } catch (e) {
      error = e ?? new Error('Unknown error');
    } finally {
      clearInterval(heartbeat);
    }
    if (error instanceof Deferred) {
      db.prepare(
        "UPDATE jobs SET status = 'queued', attempts = attempts - 1, lease_until = NULL, last_error = ?, run_after = ?, updated_at = ? WHERE id = ? AND status = 'running'",
      ).run(error.message, new Date(Date.now() + error.delayMs).toISOString(), now(), job.id);
      return true;
    }
    const message = error === undefined ? null : error instanceof Error ? error.message : String(error);
    const attemptNo = (db.prepare('SELECT COALESCE(MAX(attempt), 0) + 1 AS n FROM job_attempts WHERE job_id = ?').get(job.id) as { n: number }).n;
    db.transaction(() => {
      // Batch answers this job rejected are kept only while it runs or waits.
      const done = () => db.prepare('DELETE FROM ai_rejected WHERE job_id = ?').run(job.id);
      if (error === undefined || error instanceof PermanentError || job.attempts >= job.maxAttempts) done();
      db.prepare('INSERT INTO job_attempts (id, job_id, attempt, started_at, finished_at, outcome, error) VALUES (?,?,?,?,?,?,?)').run(
        newId(),
        job.id,
        attemptNo,
        startedAt,
        now(),
        error === undefined ? 'succeeded' : 'failed',
        message,
      );
      if (error === undefined) {
        db.prepare("UPDATE jobs SET status = 'succeeded', lease_until = NULL, last_error = NULL, updated_at = ? WHERE id = ?").run(now(), job.id);
      } else if (error instanceof PermanentError || job.attempts >= job.maxAttempts) {
        db.prepare('UPDATE jobs SET status = ?, lease_until = NULL, last_error = ?, updated_at = ? WHERE id = ?').run(
          error instanceof PermanentError ? 'failed' : 'dead',
          message,
          now(),
          job.id,
        );
      } else {
        const backoff = Math.min(60_000, 2000 * 2 ** (job.attempts - 1)) * (0.75 + Math.random() / 2);
        db.prepare("UPDATE jobs SET status = 'queued', lease_until = NULL, last_error = ?, run_after = ?, updated_at = ? WHERE id = ?").run(
          message,
          new Date(Date.now() + backoff).toISOString(),
          now(),
          job.id,
        );
      }
    })();
    return true;
  }

  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  async function loop(): Promise<void> {
    if (stopped) return;
    let busy = false;
    try {
      // Every pass, not only at start: a lease left by a crashed process may still be valid at restart.
      recoverStaleJobs(db);
      if (tick && Date.now() - ticked >= TICK_MS) {
        ticked = Date.now();
        await tick();
      }
      busy = await runNext();
    } catch (e) {
      console.error('worker error', e instanceof Error ? e.message : e);
    }
    if (!stopped) timer = setTimeout(loop, busy ? 0 : 500);
  }

  return {
    runNext,
    start(): void {
      stopped = false;
      void loop();
    },
    stop(): void {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
