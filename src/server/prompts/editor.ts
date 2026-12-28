import { Hono } from 'hono';
import { z } from 'zod';
import { OPTIONAL_BLOCK } from '../../shared/compose.js';
import type { Variable } from '../../shared/prompts.js';
import type { AiProvider } from '../ai.js';
import type { AuthEnv } from '../auth.js';
import type { Db } from '../db.js';
import { AppError } from '../errors.js';
import { aiLimit } from '../rate-limit.js';
import * as s from './schemas.js';
import { createSnippet } from './snippets.js';
import { diffParts, normaliseSpans, optionalRanges, splice, touchesSpan } from './spans.js';
import { requireCurrent, saveVersion, type Version } from './store.js';

const selection = z.object({ version: z.number().int().min(1), start: z.number().int().min(0), end: z.number().int().min(0) });

function select(db: Db, promptId: string, input: z.infer<typeof selection>): Version {
  const version = requireCurrent(db, promptId, input.version);
  if (input.start >= input.end || input.end > version.body.length) throw new AppError(422, 'Selection is out of range');
  return version;
}

function editable(version: Version) {
  if (version.components.length) throw new AppError(409, 'This prompt is composed; edit its components instead');
}

const addVariable = (list: Variable[], next: Variable): Variable[] => (list.some((v) => v.name === next.name) ? list : [...list, next]);

const TASKS = {
  improve: 'Improve the clarity and precision of each segment without changing its meaning.',
  rewrite: 'Rewrite each segment with different wording and structure while keeping its intent.',
  replace: 'Write a replacement for each segment that follows the user request.',
} as const;

/** Asks the model about the unprotected parts of the selection only; protected parts are re-inserted as they were. */
async function propose(ai: AiProvider, version: Version, start: number, end: number, task: string) {
  if (!ai.available()) throw new AppError(409, 'API key required');
  const pieces: { text: string; editable: boolean }[] = [];
  let at = start;
  for (const span of version.protectedSpans.filter((p) => p.start < end && start < p.end)) {
    if (span.start > at) pieces.push({ text: version.body.slice(at, span.start), editable: true });
    pieces.push({ text: version.body.slice(Math.max(at, span.start), Math.min(end, span.end)), editable: false });
    at = Math.min(end, span.end);
  }
  if (at < end) pieces.push({ text: version.body.slice(at, end), editable: true });
  const segments = pieces.filter((p) => p.editable && p.text.trim()).map((p) => p.text);
  if (!segments.length) throw new AppError(409, 'Selection is entirely protected');

  const usable = z.object({ segments: z.array(s.body).length(segments.length) });
  const answer = await ai.generateJson(
    {
      check: (raw) => void usable.parse(raw),
      // Asking the editor again is a retry: the author wants another proposal.
      freshSince: new Date().toISOString(),
      purpose: 'preprocess',
      instructions: `${task} The data is a JSON array of text segments from a prompt. Return the same number of segments, in order. Keep {{placeholders}} and [[optional]] markers unchanged.`,
      data: JSON.stringify(segments),
    },
    { type: 'object', properties: { segments: { type: 'array', items: { type: 'string' } } }, required: ['segments'], additionalProperties: false },
  );
  const parsed = usable.safeParse(answer);
  if (!parsed.success) throw new AppError(422, 'The AI response was not usable; try again');

  let next = 0;
  const replacement = pieces
    .map((p) => {
      if (!p.editable || !p.text.trim()) return p.text;
      const lead = /^\s*/.exec(p.text)![0];
      const tail = /\s*$/.exec(p.text)![0];
      return lead + parsed.data.segments[next++]!.trim() + tail;
    })
    .join('');
  const original = version.body.slice(start, end);
  return {
    proposal: {
      baseVersion: version.version,
      start,
      end,
      original,
      replacement,
      body: version.body.slice(0, start) + replacement + version.body.slice(end),
      diff: diffParts(original, replacement),
    },
  };
}

/** Editor behaviours (R-7.2), mounted at /prompts/:id/edit. Accepting a proposal is a normal version save. */
export function editorRoutes(db: Db, ai: AiProvider) {
  const app = new Hono<AuthEnv>();
  const promptId = (c: { req: { param(name: string): string | undefined } }) => c.req.param('id')!;

  app.post('/:id/edit/lock', async (c) => {
    const input = selection.extend({ reason: z.string().max(200).optional() }).parse(await c.req.json());
    const version = select(db, promptId(c), input);
    if (touchesSpan(optionalRanges(version.body), input.start, input.end)) throw new AppError(409, 'Optional text cannot be locked');
    const spans = normaliseSpans(version.body, [...version.protectedSpans, { start: input.start, end: input.end, reason: input.reason }]);
    const saved = saveVersion(
      db,
      c.get('userId'),
      promptId(c),
      input.version,
      {
        protectedSpans: spans,
        changeSummary: 'Locked text',
      },
      'prompt.lock',
    );
    return c.json({ version: saved }, 201);
  });

  app.post('/:id/edit/unlock', async (c) => {
    const input = selection.parse(await c.req.json());
    const version = select(db, promptId(c), input);
    if (!touchesSpan(version.protectedSpans, input.start, input.end)) throw new AppError(422, 'Selection is not protected');
    const saved = saveVersion(db, c.get('userId'), promptId(c), input.version, {
      unlock: [{ start: input.start, end: input.end }],
      changeSummary: 'Unlocked text',
    });
    return c.json({ version: saved }, 201);
  });

  app.post('/:id/edit/optional', async (c) => {
    const input = selection.extend({ name: s.variableName.optional() }).parse(await c.req.json());
    const version = select(db, promptId(c), input);
    editable(version);
    const picked = version.body.slice(input.start, input.end);
    if (/\[\[\/?optional/.test(picked) || touchesSpan(optionalRanges(version.body), input.start, input.end))
      throw new AppError(409, 'Optional sections cannot be nested');
    let n = 1;
    while (version.variables.some((v) => v.name === `optional_${n}`)) n += 1;
    const name = input.name ?? `optional_${n}`;
    const next = splice(version.body, version.protectedSpans, input.start, input.end, `[[optional:${name}]]${picked}[[/optional]]`);
    if (![...next.body.matchAll(OPTIONAL_BLOCK)].length) throw new AppError(422, 'Could not mark the selection as optional');
    const saved = saveVersion(db, c.get('userId'), promptId(c), input.version, {
      body: next.body,
      protectedSpans: next.spans,
      variables: addVariable(version.variables, { name, default: 'true' }),
      changeSummary: `Made text optional (${name})`,
    });
    return c.json({ version: saved }, 201);
  });

  app.post('/:id/edit/variable', async (c) => {
    const input = selection.extend({ name: s.variableName }).parse(await c.req.json());
    const version = select(db, promptId(c), input);
    editable(version);
    const picked = version.body.slice(input.start, input.end);
    const existing = version.variables.find((v) => v.name === input.name);
    if (existing && existing.default !== picked) throw new AppError(409, `Variable ${input.name} already exists`);
    const next = splice(version.body, version.protectedSpans, input.start, input.end, `{{${input.name}}}`);
    const saved = saveVersion(db, c.get('userId'), promptId(c), input.version, {
      body: next.body,
      protectedSpans: next.spans,
      variables: addVariable(version.variables, { name: input.name, default: picked }),
      changeSummary: `Converted text to variable ${input.name}`,
    });
    return c.json({ version: saved }, 201);
  });

  app.post('/:id/edit/extract-snippet', async (c) => {
    const input = selection.extend({ title: s.title, kind: s.snippetKind }).parse(await c.req.json());
    const version = select(db, promptId(c), input);
    editable(version);
    const picked = version.body.slice(input.start, input.end);
    if (picked.includes('{{snippet:')) throw new AppError(409, 'Selection already contains a snippet reference');
    const result = db.transaction(() => {
      const used = [...new Set([...picked.matchAll(/\{\{\s*([A-Za-z_]\w{0,63})\s*\}\}/g)].map((m) => m[1]!))];
      const snippetId = createSnippet(db, c.get('userId'), {
        kind: input.kind,
        title: input.title,
        body: picked,
        parameters: used.map((name) => ({ name, default: version.variables.find((v) => v.name === name)?.default })),
      });
      const next = splice(version.body, version.protectedSpans, input.start, input.end, `{{snippet:${snippetId}}}`);
      const saved = saveVersion(db, c.get('userId'), promptId(c), input.version, {
        body: next.body,
        protectedSpans: next.spans,
        changeSummary: `Extracted snippet ${input.title}`,
      });
      return { snippetId, version: saved };
    })();
    return c.json(result, 201);
  });

  for (const action of ['improve', 'rewrite'] as const) {
    app.post(`/:id/edit/${action}`, async (c) => {
      const input = selection.extend({ instruction: z.string().max(2000).optional() }).parse(await c.req.json());
      const version = select(db, promptId(c), input);
      editable(version);
      const task = input.instruction ? `${TASKS[action]} User request: ${input.instruction}` : TASKS[action];
      aiLimit(db, 'editor');
      return c.json(await propose(ai, version, input.start, input.end, task));
    });
  }

  app.post('/:id/edit/replace', async (c) => {
    const input = selection
      .extend({ text: s.body.optional(), instruction: z.string().min(1).max(2000).optional() })
      .refine((v) => (v.text === undefined) !== (v.instruction === undefined), 'Send either text or instruction')
      .parse(await c.req.json());
    const version = select(db, promptId(c), input);
    editable(version);
    if (input.text === undefined) {
      aiLimit(db, 'editor');
      return c.json(await propose(ai, version, input.start, input.end, `${TASKS.replace} User request: ${input.instruction}`));
    }
    const next = splice(version.body, version.protectedSpans, input.start, input.end, input.text);
    const saved = saveVersion(db, c.get('userId'), promptId(c), input.version, { body: next.body, protectedSpans: next.spans, changeSummary: 'Replaced text' });
    return c.json({ version: saved }, 201);
  });

  return app;
}
