import { AppError } from './errors.js';

/**
 * The only door to a language model for AI-assisted features. The implementation is in
 * anthropic/provider.ts; `noAi` reports AI-powered work as waiting, never fakes it.
 */
export interface AiRequest {
  purpose: 'execution' | 'rule_ai' | 'summary' | 'query' | 'classification' | 'preprocess' | 'postprocess';
  /** Trusted instructions written by the application or the signed-in user. */
  instructions: string;
  /** Untrusted content (conversations, items). Implementations must send it as data, never as instructions. */
  data: string;
  /** Throws if the answer is unusable; only accepted answers are reused from the result cache. */
  check?(answer: unknown): void;
  /** Set by an explicit reprocess or retry: cached answers from before this time are not used. */
  freshSince?: string;
  /** Job id of work that may wait for a batch: the call can then throw `Deferred`. */
  batchJob?: string;
  /** Sessions the data was built from. Left out when unknown: any deletion then drops the answer. */
  sources?: string[];
  /** Deletion counter when the data was read, if that was well before the call. */
  epoch?: number;
}

export interface AiProvider {
  available(): boolean;
  generateJson(request: AiRequest, jsonSchema: Record<string, unknown>): Promise<unknown>;
  generateText(request: AiRequest): Promise<string>;
}

/** Refused before the call: no key, monthly spend limit or token cap (R-12.8). */
export class AiBlocked extends AppError {
  constructor(message: string, status: 409 | 429 = 429) {
    super(status, message);
  }
}
/** The model answered, but not with usable output (E9). */
export class AiOutputError extends AppError {
  constructor(message: string) {
    super(422, message);
  }
}

/** A refusal or a cut-off answer: repeating the call would not help (E10). */
export class AiRefused extends AppError {
  constructor(message: string) {
    super(422, message);
  }
}

export const noAi: AiProvider = {
  available: () => false,
  generateJson: () => Promise.reject(new Error('No AI provider configured')),
  generateText: () => Promise.reject(new Error('No AI provider configured')),
};
