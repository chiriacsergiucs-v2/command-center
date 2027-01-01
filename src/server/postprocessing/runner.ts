import { z } from 'zod';
import { type Action, entityKinds } from '../../shared/rules.js';
import type { AiProvider } from '../ai.js';
import { cacheEpoch } from '../anthropic/cache.js';
import { type Db, newId, now } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { Deferred, enqueue, type Job, type JobHandler, PermanentError } from '../jobs.js';
import {
  type ActionEnv,
  type Apply,
  type ApplyEnv,
  array,
  object,
  prepare,
  queuePrompt,
  quoted,
  quotedSchema,
  type RecordKind,
  render,
  request,
  string,
  writeRecords,
} from '../rules/actions.js';
import { loadSession, type SessionData, withRegexBudget } from '../rules/context.js';
import { askJson, LOOP_REFUSED, Skip, SUPERSEDED, WAITING } from '../rules/model.js';

export const POST_STEP_KINDS = [
  'evaluate',
  'extract',
  'update_collections',
  'structured_output',
  'follow_ups',
  'detect_incomplete',
  'summarise',
  'compare_outputs',
  'trigger_prompt',
  'create_record',
] as const;
type PostStepKind = (typeof POST_STEP_KINDS)[number];

const mode = z.enum(['deterministic', 'ai']).default('deterministic');
const instructions = z.string().max(4000).optional();

export const postStepConfigs = {
  evaluate: z.object({ criteria: z.string().trim().min(1).max(4000) }),
  extract: z.object({
    target: z.enum(['entities', 'decisions', 'questions']),
    mode,
    entityKinds: z.array(z.enum(entityKinds)).default([]),
    pattern: z.string().max(500).optional(),
  }),
  update_collections: z.object({
    collection: z.string().min(1).max(60),
    mode,
    title: z.string().max(300).default('{{title}}'),
    values: z.record(z.string(), z.unknown()).default({}),
  }),
  structured_output: z.object({
    instructions: z.string().trim().min(1).max(4000),
    fields: z
      .array(
        z.object({
          key: z.string().regex(/^[A-Za-z_]\w{0,59}$/),
          type: z.enum(['string', 'number', 'boolean']).default('string'),
          description: z.string().max(500).optional(),
        }),
      )
      .min(1)
      .max(20),
  }),
  follow_ups: z.object({ mode }),
  detect_incomplete: z.object({ mode, requirements: z.array(z.string().trim().min(1).max(1000)).max(50).default([]) }),
  summarise: z.object({ mode, instructions }),
  compare_outputs: z.object({ instructions }),
  trigger_prompt: z.object({ promptId: z.string().min(1).max(64), when: z.enum(['always', 'incomplete']).default('always') }),
  create_record: z.object({ text: z.string().trim().min(1).max(4000).default('{{title}}') }),
} satisfies Record<PostStepKind, z.ZodType>;

export const stepUsesAi = (kind: PostStepKind, config: unknown): boolean =>
  kind === 'evaluate' || kind === 'structured_output' || kind === 'compare_outputs' || (config as { mode?: string }).mode === 'ai';

interface PostStep {
  id: string;
  kind: PostStepKind;
  config: unknown;
  usesAi: boolean;
}

export function postSteps(db: Db, pipelineId: string): PostStep[] {
  const rows = db.prepare('SELECT id, kind, config_json, uses_ai FROM pipeline_steps WHERE pipeline_id = ? ORDER BY position').all(pipelineId) as {
    id: string;
    kind: PostStepKind;
    config_json: string;
    uses_ai: number;
  }[];
  return rows.map((r) => ({ id: r.id, kind: r.kind, config: JSON.parse(r.config_json) as unknown, usesAi: r.uses_ai === 1 }));
}

// ---------- queueing ----------

/** Reserves the pipeline_runs row and queues its job. Returns the run id, or null if it already exists. */
function queueRun(db: Db, pipelineId: string, session: { id: string; revision: number }, runNo: number, cause?: Job, freshSince?: string): string | null {
  return db.transaction(() => {
    const runId = newId();
    const executionId = (db.prepare('SELECT id FROM executions WHERE session_id = ?').get(session.id) as { id: string } | undefined)?.id ?? null;
    const inserted = db
      .prepare(
        `INSERT OR IGNORE INTO pipeline_runs (id, pipeline_id, session_id, session_revision, execution_id, run_no, depth, status) VALUES (?,?,?,?,?,?,?,'queued')`,
      )
      .run(runId, pipelineId, session.id, session.revision, executionId, runNo, cause?.depth ?? 0).changes;
    if (!inserted) return null;
    const jobId = enqueue(
      db,
      'run_pipeline',
      { runId, freshSince },
      {
        chain: cause,
        lineageKey: `pipeline:${pipelineId}:${session.id}:${session.revision}`,
        dedupeKey: `run_pipeline:${pipelineId}:${session.id}:${session.revision}:${runNo}`,
        maxAttempts: postSteps(db, pipelineId).some((s) => s.usesAi) ? 5 : 3,
      },
    );
    if (!jobId) finish(db, runId, 'failed', LOOP_REFUSED);
    return runId;
  })();
}

/** Automatic triggers: once per (pipeline, session revision). */
export function triggerPipelines(db: Db, job: Job, sessionId: string, revision: number): void {
  const session = loadSession(db, sessionId);
  if (!session || session.revision !== revision) return;
  const rows = db
    .prepare(
      `SELECT id FROM pipelines WHERE stage = 'post' AND enabled = 1 AND (trigger = 'ingest' OR (trigger = 'execution_completed' AND ?)) ORDER BY created_at, id`,
    )
    .all(session.isExecution ? 1 : 0) as { id: string }[];
  for (const { id } of rows) queueRun(db, id, session, 0, job);
}

export function runManually(db: Db, pipelineId: string, sessionId: string): string {
  const session = loadSession(db, sessionId);
  if (!session) throw notFound('Session');
  return db.transaction(() => {
    const { n } = db
      .prepare('SELECT COALESCE(MAX(run_no), 0) + 1 AS n FROM pipeline_runs WHERE pipeline_id = ? AND session_id = ? AND session_revision = ?')
      .get(pipelineId, sessionId, session.revision) as { n: number };
    // A manual run asks the model again.
    return queueRun(db, pipelineId, session, n, undefined, now())!;
  })();
}

/** Runs skipped for a missing key, latest per pipeline and session revision, are queued again. */
export function resumeWaitingPipelines(db: Db): void {
  const waiting = db
    .prepare(
      `SELECT r.pipeline_id AS pipelineId, r.session_id AS sessionId, r.session_revision AS revision, r.run_no AS runNo
       FROM pipeline_runs r
       JOIN pipelines p ON p.id = r.pipeline_id AND p.enabled = 1
       JOIN sessions s ON s.id = r.session_id AND s.current_revision = r.session_revision AND s.deleted_at IS NULL
       WHERE r.status = 'skipped' AND instr(r.error, ?) > 0
         AND NOT EXISTS (SELECT 1 FROM pipeline_runs n WHERE n.pipeline_id = r.pipeline_id AND n.session_id = r.session_id
           AND n.session_revision = r.session_revision AND n.run_no > r.run_no)`,
    )
    .all(WAITING) as { pipelineId: string; sessionId: string; revision: number; runNo: number }[];
  for (const run of waiting) queueRun(db, run.pipelineId, { id: run.sessionId, revision: run.revision }, run.runNo + 1);
}

function finish(db: Db, runId: string, status: 'succeeded' | 'failed' | 'skipped', error: string | null): void {
  db.prepare('UPDATE pipeline_runs SET status = ?, error = ?, finished_at = ? WHERE id = ?').run(status, error, now(), runId);
}

// ---------- steps ----------

interface Outcome {
  incomplete: number;
  refused: boolean;
}
interface Context {
  env: ActionEnv;
  job: Job;
  runId: string;
  stepId: string;
  outcome: Outcome;
}
type Planned = (apply: ApplyEnv) => void;

const items = z.array(quoted).max(50);

const listFromModel = async (env: ActionEnv, task: string) =>
  askJson(env.ai, request(env, task, undefined, 'postprocess'), object({ items: array(quotedSchema) }), (raw) => z.object({ items }).parse(raw).items);

const records = (env: ActionEnv, kind: RecordKind, list: z.infer<typeof items>, data: object = {}) => writeRecords(env, kind, list, data);

const FOLLOW_UP = /^\s*(?:[-*]\s*)?(?:todo|follow[- ]?up|next steps?|action item)\b[:\s-]*([^:\s-].*)$/i;

const actionStep = async (env: ActionEnv, action: Action): Promise<Planned> => {
  const apply: Apply = await prepare(env, action);
  return (applyEnv) => void apply(applyEnv);
};

/** Model calls happen here; the returned function only writes. */
async function plan(ctx: Context, step: PostStep): Promise<Planned> {
  const { env } = ctx;
  const session: SessionData = env.session;
  const config = postStepConfigs[step.kind].parse(step.config) as never;
  switch (step.kind) {
    case 'evaluate': {
      const c = config as z.infer<typeof postStepConfigs.evaluate>;
      const result = await askJson(
        env.ai,
        request(
          env,
          `Evaluate the assistant answers against these criteria and give a score from 0 to 10 with a short verdict.\nCriteria:\n${c.criteria}`,
          undefined,
          'postprocess',
        ),
        object({ score: { type: 'number' }, verdict: string }),
        (raw) => z.object({ score: z.number().min(0).max(10), verdict: z.string().min(1).max(4000) }).parse(raw),
      );
      return () => void records(env, 'evaluation', [{ text: `${result.score}/10: ${result.verdict}` }], { score: result.score });
    }
    case 'extract': {
      const c = config as z.infer<typeof postStepConfigs.extract>;
      if (c.target === 'entities') return actionStep(env, { kind: 'extract_entities', mode: c.mode, entityKinds: c.entityKinds, pattern: c.pattern });
      return actionStep(env, { kind: c.target === 'decisions' ? 'extract_decisions_requirements' : 'unanswered_questions', mode: c.mode });
    }
    case 'update_collections': {
      const c = config as z.infer<typeof postStepConfigs.update_collections>;
      return actionStep(env, { kind: 'add_item', mode: c.mode, collection: c.collection, title: c.title, values: c.values });
    }
    case 'structured_output': {
      const c = config as z.infer<typeof postStepConfigs.structured_output>;
      const shape = object(Object.fromEntries(c.fields.map((f) => [f.key, { type: f.type, ...(f.description ? { description: f.description } : {}) }])));
      const checker = z.object(
        Object.fromEntries(c.fields.map((f) => [f.key, f.type === 'number' ? z.number() : f.type === 'boolean' ? z.boolean() : z.string().max(20_000)])),
      );
      const output = await askJson(env.ai, request(env, c.instructions, undefined, 'postprocess'), shape, (raw) => checker.parse(raw));
      return () => void records(env, 'structured_output', [{ text: JSON.stringify(output).slice(0, 4000) }], { output });
    }
    case 'follow_ups': {
      const c = config as z.infer<typeof postStepConfigs.follow_ups>;
      const found =
        c.mode === 'ai'
          ? await listFromModel(env, 'List the follow-up actions this conversation calls for, each with its exact supporting quote.')
          : session.messages
              .flatMap((m) => m.content.split(/\r?\n/))
              .flatMap((line) => {
                const match = FOLLOW_UP.exec(line);
                return match ? [{ text: match[1]!.trim().slice(0, 4000), quote: line.trim().slice(0, 2000) }] : [];
              })
              .slice(0, 50);
      return () => void records(env, 'follow_up', found);
    }
    case 'detect_incomplete': {
      const c = config as z.infer<typeof postStepConfigs.detect_incomplete>;
      let found: z.infer<typeof items>;
      if (c.mode === 'ai') {
        found = await listFromModel(
          env,
          `List the requirements the user asked for that the assistant answers do not satisfy. Return none if all are met.${c.requirements.length ? `\nAlso check these requirements:\n- ${c.requirements.join('\n- ')}` : ''}`,
        );
      } else {
        const answers = session.context.responses.join('\n').toLocaleLowerCase();
        found = c.requirements.filter((r) => !answers.includes(r.toLocaleLowerCase())).map((r) => ({ text: `Not found in the answers: ${r}` }));
        const cut = env.db
          .prepare("SELECT 1 FROM executions WHERE session_id = ? AND stop_reason IN ('max_tokens','model_context_window_exceeded')")
          .get(session.id);
        if (cut) found.push({ text: 'The answer was cut off by the token limit' });
      }
      return () => {
        ctx.outcome.incomplete += found.length;
        records(env, 'incomplete_requirement', found);
      };
    }
    case 'summarise': {
      const c = config as z.infer<typeof postStepConfigs.summarise>;
      return actionStep(env, { kind: 'summarize', mode: c.mode, instructions: c.instructions });
    }
    case 'compare_outputs': {
      const c = config as z.infer<typeof postStepConfigs.compare_outputs>;
      const pair = env.db
        .prepare(
          `SELECT p.output_text AS previous, e.output_text AS current FROM executions e JOIN executions p ON p.id = e.parent_execution_id WHERE e.session_id = ?`,
        )
        .get(session.id) as { previous: string | null; current: string | null } | undefined;
      if (!pair) throw new Skip('no earlier execution to compare with');
      // The earlier output belongs to the earlier execution's session too.
      const earlier = env.db
        .prepare('SELECT p.session_id AS id FROM executions e JOIN executions p ON p.id = e.parent_execution_id WHERE e.session_id = ?')
        .get(session.id) as { id: string | null } | undefined;
      const text = await askJson(
        env.ai,
        request(
          { ...env, calls: { ...env.calls, sources: earlier?.id ? [session.id, earlier.id] : undefined } },
          c.instructions || 'Compare the previous and the current output and describe what changed and which is better.',
          JSON.stringify(pair),
          'postprocess',
        ),
        object({ comparison: string }),
        (raw) => z.object({ comparison: z.string().min(1).max(20_000) }).parse(raw).comparison,
      );
      return () => void records(env, 'comparison', [{ text }]);
    }
    case 'trigger_prompt': {
      const c = config as z.infer<typeof postStepConfigs.trigger_prompt>;
      if (!env.db.prepare('SELECT 1 FROM prompts WHERE id = ?').get(c.promptId)) throw new PermanentError('Prompt not found');
      if (!env.ai.available()) throw new Skip(WAITING);
      return (apply) => {
        if (c.when === 'incomplete' && ctx.outcome.incomplete === 0) return;
        const result = queuePrompt(apply.db, ctx.job, c.promptId, session.id, `execute_prompt:pipeline:${ctx.runId}:${ctx.stepId}`);
        if ('refused' in result) ctx.outcome.refused = true;
      };
    }
    case 'create_record': {
      const c = config as z.infer<typeof postStepConfigs.create_record>;
      const text = String(render(c.text, session)).slice(0, 4000);
      return () => void records(env, 'knowledge', [{ text }]);
    }
  }
}

async function run(db: Db, ai: AiProvider, job: Job): Promise<void> {
  const { runId, freshSince } = z.object({ runId: z.string(), freshSince: z.string().optional() }).parse(job.payload);
  const row = db.prepare('SELECT pipeline_id, session_id, session_revision, execution_id, status FROM pipeline_runs WHERE id = ?').get(runId) as
    | { pipeline_id: string; session_id: string; session_revision: number; execution_id: string | null; status: string }
    | undefined;
  if (!row || row.status === 'succeeded' || row.status === 'skipped') return;
  const session = loadSession(db, row.session_id);
  if (!session) return finish(db, runId, 'skipped', 'session no longer exists');
  if (session.revision !== row.session_revision) return finish(db, runId, 'skipped', SUPERSEDED);
  db.prepare("UPDATE pipeline_runs SET status = 'running', error = NULL, started_at = ? WHERE id = ?").run(now(), runId);
  let truncated = 0;
  const onTruncate = (omitted: number) => {
    truncated = Math.max(truncated, omitted);
  };
  const calls = { batchJob: job.id, freshSince, epoch: cacheEpoch(db), sources: [row.session_id], onTruncate };
  try {
    let deferred: Deferred | undefined;
    const planned: { apply: Planned; env: ActionEnv }[] = [];
    const reasons: string[] = [];
    const outcome: Outcome = { incomplete: 0, refused: false };
    for (const step of postSteps(db, row.pipeline_id)) {
      // Records are owned per step, so two steps of one kind do not overwrite each other.
      const env: ActionEnv = {
        db,
        ai,
        session,
        ruleId: row.pipeline_id,
        runId: null,
        actor: `pipeline_run:${runId}`,
        pipelineId: `${row.pipeline_id}:${step.id}`,
        executionId: row.execution_id ?? undefined,
        calls,
      };
      try {
        planned.push({ apply: await plan({ env, job, runId, stepId: step.id, outcome }, step), env });
      } catch (e) {
        // The other steps still submit their batches, so they wait side by side.
        if (e instanceof Deferred) deferred = e;
        else if (e instanceof Skip) reasons.push(e.message);
        else throw e;
      }
    }
    if (deferred) throw deferred;
    db.transaction(() => {
      const current = db.prepare('SELECT current_revision AS r FROM sessions WHERE id = ? AND deleted_at IS NULL').get(row.session_id) as
        | { r: number }
        | undefined;
      if (current?.r !== row.session_revision) return finish(db, runId, 'skipped', SUPERSEDED);
      const written = new Set<string>();
      for (const { apply, env } of planned) apply({ ...env, job, written, trigger: () => 'not available in pipelines' });
      if (outcome.refused) reasons.push(LOOP_REFUSED);
      const status = outcome.refused ? 'failed' : reasons.length ? 'skipped' : 'succeeded';
      // A note, not a reason: it does not change the status.
      if (truncated) reasons.push(`model input was truncated by ${truncated} characters`);
      finish(db, runId, status, [...new Set(reasons)].join('; ') || null);
    })();
  } catch (e) {
    if (e instanceof Deferred) {
      db.prepare("UPDATE pipeline_runs SET status = 'queued', error = ? WHERE id = ?").run(e.message, runId);
      throw e;
    }
    const message = e instanceof Error ? e.message : String(e);
    finish(db, runId, 'failed', message.slice(0, 2000));
    if ((e instanceof AppError && e.status !== 502) || e instanceof z.ZodError) throw new PermanentError(message);
    throw e;
  }
}

export const pipelineHandler =
  (db: Db, ai: AiProvider): JobHandler =>
  (job) =>
    // One regex time budget for the whole run, as for a rule run: the event loop is blocked meanwhile.
    withRegexBudget(() => run(db, ai, job));
