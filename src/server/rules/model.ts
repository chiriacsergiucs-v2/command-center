import { AiBlocked, type AiProvider, AiRefused, type AiRequest } from '../ai.js';
import { CallFailed } from '../anthropic/client.js';
import { clipMiddle } from '../clip.js';
import { Deferred, PermanentError } from '../jobs.js';

export const WAITING = 'waiting for API key';
export const LOOP_REFUSED = 'recursion guard: loop or depth limit reached';
export const SUPERSEDED = 'superseded by a newer session revision';
export const MAX_DATA = 400_000;

/** Raised when a model call cannot be made; the run is recorded as skipped and can be reprocessed. */
export class Skip extends Error {}

/** Model JSON is validated before use; one retry carries the validation error (E9). */
export async function askJson<T>(ai: AiProvider, request: AiRequest, jsonSchema: Record<string, unknown>, parse: (raw: unknown) => T): Promise<T> {
  const fitted = clipMiddle(request.data, MAX_DATA);
  if (fitted.omitted) request.onTruncate?.(fitted.omitted);
  let data = fitted.text;
  for (let attempt = 1; ; attempt++) {
    if (!ai.available()) throw new Skip(WAITING);
    try {
      // The provider checks spend and token limits before every call (R-10.3).
      return parse(await ai.generateJson({ ...request, data, check: parse }, jsonSchema));
    } catch (e) {
      if (e instanceof AiBlocked) throw new Skip(e.message);
      // API failures are not validation failures; the job retry policy handles them.
      if (e instanceof CallFailed || e instanceof AiRefused || e instanceof Deferred) throw e;
      const why = e instanceof Error ? e.message : String(e);
      const details = JSON.stringify((e as { details?: unknown }).details ?? '');
      if (attempt >= 2) throw new PermanentError(`Model output failed validation: ${why.slice(0, 500)} ${details.slice(0, 500)}`);
      // The error can echo model output, so it travels with the data, not the instructions.
      data = `${data}\n\nPrevious answer was rejected by validation:\n${why.slice(0, 1000)} ${details.slice(0, 1000)}`;
    }
  }
}
