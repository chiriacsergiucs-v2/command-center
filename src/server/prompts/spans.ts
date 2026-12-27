import { type Change, diffLines, diffWordsWithSpace } from 'diff';
import { OPTIONAL_BLOCK } from '../../shared/compose.js';
import type { DiffPart, ProtectedSpan } from '../../shared/prompts.js';
import { AppError } from '../errors.js';

/** Texts shorter than this are too ambiguous to be treated as "moved" when found elsewhere. */
const MOVABLE_LENGTH = 16;

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

export function diffParts(before: string, after: string): DiffPart[] {
  if (before === after) return before ? [{ type: 'same', value: before }] : [];
  const changes: Change[] = diffWordsWithSpace(before, after, { timeout: 1000 }) ??
    diffLines(before, after, { timeout: 1000 }) ?? [
      { value: before, removed: true, added: false, count: 1 },
      { value: after, added: true, removed: false, count: 1 },
    ];
  return changes.map((c) => ({ type: c.added ? 'added' : c.removed ? 'removed' : 'same', value: c.value }));
}

export function normaliseSpans(body: string, spans: ProtectedSpan[]): ProtectedSpan[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: ProtectedSpan[] = [];
  for (const span of sorted) {
    if (span.start < 0 || span.end > body.length || span.start >= span.end) throw new AppError(422, 'Protected span is out of range');
    const last = out.at(-1);
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
    else out.push({ ...span });
  }
  return out;
}

export function optionalRanges(body: string): { start: number; end: number }[] {
  return [...body.matchAll(OPTIONAL_BLOCK)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

export const touchesSpan = (spans: ProtectedSpan[], start: number, end: number): boolean => spans.some((s) => overlaps(s, { start, end }));

/** Replace [start, end) with text, shifting later spans. The caller guarantees no span is touched. */
export function splice(body: string, spans: ProtectedSpan[], start: number, end: number, text: string) {
  if (touchesSpan(spans, start, end) || spans.some((s) => start === end && s.start < start && start < s.end)) {
    throw new AppError(409, 'Selection includes protected text; unlock it first');
  }
  const delta = text.length - (end - start);
  return {
    body: body.slice(0, start) + text + body.slice(end),
    spans: spans.map((s) => (s.start >= end ? { ...s, start: s.start + delta, end: s.end + delta } : s)),
  };
}

/**
 * Carries the protected spans of the previous version into the new body (E18). Throws when protected
 * text would be changed, dropped or made optional. `proposed` are spans the client states for the new body.
 */
export function carrySpans(oldBody: string, oldSpans: ProtectedSpan[], newBody: string, proposed?: ProtectedSpan[]): ProtectedSpan[] {
  const extra = proposed ? normaliseSpans(newBody, proposed) : [];
  const chunks: { oldStart: number; oldEnd: number; newStart: number }[] = [];
  if (oldSpans.length) {
    let oldAt = 0;
    let newAt = 0;
    for (const part of diffParts(oldBody, newBody)) {
      const length = part.value.length;
      if (part.type === 'same') chunks.push({ oldStart: oldAt, oldEnd: oldAt + length, newStart: newAt });
      if (part.type !== 'added') oldAt += length;
      if (part.type !== 'removed') newAt += length;
    }
  }
  const optionalBefore = optionalRanges(oldBody);
  const optionalAfter = optionalRanges(newBody);
  const taken: ProtectedSpan[] = [];
  const lost: { start: number; end: number; text: string }[] = [];
  for (const span of oldSpans) {
    const text = oldBody.slice(span.start, span.end);
    const free = (start: number) => !touchesSpan(taken, start, start + text.length);
    let start: number | undefined = extra.find((s) => newBody.slice(s.start, s.end) === text && free(s.start))?.start;
    if (start === undefined) {
      const chunk = chunks.find((c) => c.oldStart <= span.start && span.end <= c.oldEnd);
      if (chunk && free(chunk.newStart + span.start - chunk.oldStart)) start = chunk.newStart + span.start - chunk.oldStart;
    }
    if (start === undefined && text.length >= MOVABLE_LENGTH) {
      for (let at = newBody.indexOf(text); at >= 0; at = newBody.indexOf(text, at + 1)) {
        if (free(at)) {
          start = at;
          break;
        }
      }
    }
    const next = start === undefined ? undefined : { ...span, start, end: start + text.length };
    const madeOptional = next && !optionalBefore.some((r) => overlaps(r, span)) && optionalAfter.some((r) => overlaps(r, next));
    if (!next || madeOptional) lost.push({ start: span.start, end: span.end, text });
    else taken.push(next);
  }
  if (lost.length) throw new AppError(409, 'Protected text would be changed or removed; unlock it first', { protected: lost });
  return normaliseSpans(newBody, [...taken, ...extra]);
}
