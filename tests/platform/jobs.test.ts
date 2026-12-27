import { afterEach, describe, expect, test, vi } from 'vitest';
import { type Db, openDb } from '../../src/server/db.js';
import { createWorker, enqueue, type Job, PermanentError, recoverStaleJobs, retryJob } from '../../src/server/jobs.js';
import { testApp } from '../helpers.js';

const row = (db: Db, id: string) => db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Record<string, any>;
const due = (db: Db) => db.prepare("UPDATE jobs SET run_after = '2000-01-01T00:00:00.000Z' WHERE status = 'queued'").run();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const running = (db: Db, id: string, lease: string) =>
  db.prepare("UPDATE jobs SET status = 'running', attempts = 1, lease_until = ? WHERE id = ?").run(lease, id);

afterEach(() => vi.useRealTimers());

describe('retry and dead letter', () => {
  test('retries with exponential backoff, then dead, with every attempt recorded', async () => {
    const db = openDb(':memory:');
    const worker = createWorker(db, {
      notify: () => {
        throw new Error('flaky');
      },
    });
    const id = enqueue(db, 'notify', {})!;
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const before = Date.now();
      expect(await worker.runNext()).toBe(true);
      if (attempt < 3) {
        expect(row(db, id)).toMatchObject({ status: 'queued', attempts: attempt, last_error: 'flaky' });
        delays.push(Date.parse(row(db, id).run_after) - before);
        expect(await worker.runNext()).toBe(false);
        due(db);
      }
    }
    expect(delays[0]).toBeGreaterThanOrEqual(1400);
    expect(delays[0]).toBeLessThanOrEqual(2600);
    expect(delays[1]).toBeGreaterThanOrEqual(2900);
    expect(delays[1]).toBeLessThanOrEqual(5100);
    expect(row(db, id).status).toBe('dead');
    expect(db.prepare('SELECT attempt, outcome FROM job_attempts ORDER BY attempt').all()).toEqual(
      [1, 2, 3].map((attempt) => ({ attempt, outcome: 'failed' })),
    );
  });

  test('a permanent error fails at once', async () => {
    const db = openDb(':memory:');
    const worker = createWorker(db, {
      notify: () => {
        throw new PermanentError('bad input');
      },
    });
    const id = enqueue(db, 'notify', {})!;
    await worker.runNext();
    expect(row(db, id)).toMatchObject({ status: 'failed', attempts: 1, last_error: 'bad input' });
  });

  test('a manual retry resets attempts and keeps the history', async () => {
    const db = openDb(':memory:');
    let fail = true;
    const worker = createWorker(db, {
      notify: () => {
        if (fail) throw new Error('no');
      },
    });
    const id = enqueue(db, 'notify', {}, { maxAttempts: 1 })!;
    await worker.runNext();
    expect(row(db, id).status).toBe('dead');
    expect(retryJob(db, id)).toBe(true);
    fail = false;
    await worker.runNext();
    expect(row(db, id)).toMatchObject({ status: 'succeeded', last_error: null });
    expect(db.prepare('SELECT COUNT(*) AS n FROM job_attempts').get()).toEqual({ n: 2 });
    expect(retryJob(db, id)).toBe(false);
  });

  test('the API lists failures with their history and retries only failed or dead jobs', async () => {
    const { db, call } = await testApp();
    const id = enqueue(db, 'notify', { a: 1 }, { maxAttempts: 1 })!;
    await createWorker(db, {
      notify: () => {
        throw new Error('down');
      },
    }).runNext();
    const listed = await call('/api/jobs');
    expect(listed.body.jobs).toEqual([expect.objectContaining({ id, status: 'dead', last_error: 'down', payload: { a: 1 } })]);
    expect(listed.body.jobs[0].history).toHaveLength(1);
    expect((await call(`/api/jobs/${id}/retry`, 'POST')).status).toBe(200);
    expect((await call(`/api/jobs/${id}/retry`, 'POST')).status).toBe(409);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'job.retry'").get()).toEqual({ n: 1 });
  });
});

describe('recovery (R-12.11, E25)', () => {
  test('only jobs past lease and grace are requeued', () => {
    const db = openDb(':memory:');
    const stale = enqueue(db, 'notify', {})!;
    const justExpired = enqueue(db, 'notify', {})!;
    const live = enqueue(db, 'notify', {})!;
    running(db, stale, ago(10 * 60_000));
    running(db, justExpired, ago(1000));
    running(db, live, ago(-60_000));
    expect(recoverStaleJobs(db)).toBe(1);
    expect(row(db, stale)).toMatchObject({ status: 'queued', lease_until: null });
    expect(row(db, justExpired).status).toBe('running');
    expect(row(db, live).status).toBe('running');
  });

  test('a job whose lease was still valid at restart is recovered once it expires', async () => {
    vi.useFakeTimers();
    const db = openDb(':memory:');
    const id = enqueue(db, 'notify', {})!;
    running(db, id, ago(-60_000));
    const handler = vi.fn();
    const worker = createWorker(db, { notify: handler });
    worker.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(handler).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(handler).toHaveBeenCalledOnce();
    expect(row(db, id).status).toBe('succeeded');
    worker.stop();
  });

  test('the heartbeat renews the lease of a slow job', async () => {
    vi.useFakeTimers();
    const db = openDb(':memory:');
    const id = enqueue(db, 'notify', {})!;
    let finish!: () => void;
    const worker = createWorker(db, {
      notify: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    });
    const run = worker.runNext();
    const first = row(db, id).lease_until as string;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(Date.parse(row(db, id).lease_until)).toBeGreaterThan(Date.parse(first));
    expect(recoverStaleJobs(db)).toBe(0);
    finish();
    await run;
    expect(row(db, id).status).toBe('succeeded');
  });
});

describe('guards', () => {
  const asJob = (db: Db, id: string): Job => {
    const r = row(db, id);
    return { id, type: r.type, payload: {}, attempts: 0, maxAttempts: 3, depth: r.depth, lineage: JSON.parse(r.lineage_json) };
  };

  test('refuses duplicates, loops and chains deeper than 3', () => {
    const db = openDb(':memory:');
    expect(enqueue(db, 'notify', {}, { dedupeKey: 'x' })).not.toBeNull();
    expect(enqueue(db, 'notify', {}, { dedupeKey: 'x' })).toBeNull();
    let id = enqueue(db, 'run_rule', {}, { lineageKey: 'r0' })!;
    for (let depth = 1; depth <= 3; depth++) {
      expect(enqueue(db, 'run_rule', {}, { parent: asJob(db, id), lineageKey: 'r0' })).toBeNull();
      id = enqueue(db, 'run_rule', {}, { parent: asJob(db, id), lineageKey: `r${depth}` })!;
      expect(row(db, id).depth).toBe(depth);
    }
    expect(enqueue(db, 'run_rule', {}, { parent: asJob(db, id), lineageKey: 'r4' })).toBeNull();
    const chained = enqueue(db, 'process_session', {}, { chain: asJob(db, id) })!;
    expect(row(db, chained)).toMatchObject({ depth: 3, parent_job_id: id });
  });

  test('a delayed job is not claimed early and unhandled types stay queued', async () => {
    const db = openDb(':memory:');
    const handler = vi.fn();
    const worker = createWorker(db, { notify: handler });
    enqueue(db, 'notify', {}, { delayMs: 60_000 });
    const other = enqueue(db, 'backup', {})!;
    expect(await worker.runNext()).toBe(false);
    expect(handler).not.toHaveBeenCalled();
    expect(row(db, other).status).toBe('queued');
  });
});
