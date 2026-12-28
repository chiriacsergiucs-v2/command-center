import Anthropic from '@anthropic-ai/sdk';
import { AiBlocked, type AiRequest } from '../ai.js';
import { type Db, newId, now, sha256 } from '../db.js';
import { AppError } from '../errors.js';
import {
  costMicros,
  getSetting,
  monthlyLimitUsd,
  pendingBatchMicros,
  priceFor,
  prices,
  ratesFor,
  readApiKey,
  setSetting,
  spentThisMonthMicros,
  tokenCap,
  type Usage,
} from './store.js';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Thinking = 'default' | 'adaptive' | 'summarized';

export interface ModelCall {
  purpose: AiRequest['purpose'] | 'key_test';
  model: string;
  system?: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  maxTokens: number;
  effort?: Effort;
  thinking?: Thinking;
  temperature?: number;
  schema?: Record<string, unknown>;
  executionId?: string;
  /** Write the prompt to the 5-minute prompt cache, for a follow-up turn to read. */
  cache?: boolean;
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  onThinking?: (delta: string) => void;
}

export interface ModelResult {
  message: Anthropic.Message;
  text: string;
  usage: Usage;
  costUsdMicros: number;
}

/** A failed call still carries what it cost, so callers can account for it. */
export class CallFailed extends AppError {
  constructor(
    status: 422 | 502,
    message: string,
    readonly usage: Usage,
    readonly costUsdMicros: number,
  ) {
    super(status, message);
  }
}

export function client(apiKey: string, options: { maxRetries?: number; timeout?: number } = {}): Anthropic {
  // authToken is nulled so that only the key stored in the app is ever sent.
  return new Anthropic({ apiKey, authToken: null, baseURL: process.env.ANTHROPIC_BASE_URL || undefined, maxRetries: 3, ...options });
}

// ---------- models (E11): cached for 24 hours ----------

export interface Model {
  id: string;
  name: string;
  maxTokens: number | null;
  effort: boolean;
  adaptiveThinking: boolean;
  temperature: boolean;
}
export interface ModelList {
  models: Model[];
  source: 'api' | 'price_table';
  fetchedAt: string | null;
  error: string | null;
}

const CACHE_MS = 24 * 3600 * 1000;
const RETRY_AFTER_FAILURE_MS = 60_000;
const failures = new WeakMap<Db, { at: number; error: string }>();

export const acceptsTemperature = (model: string): boolean => /^claude-(haiku-4-5|sonnet-4-[56]|opus-4-[156])(?!\d)/.test(model);
const guessModern = (id: string) => !/(haiku-4|sonnet-4-5|opus-4-1|claude-3)/.test(id);
const plainModel = (id: string): Model => ({
  id,
  name: id,
  maxTokens: null,
  effort: guessModern(id),
  adaptiveThinking: guessModern(id),
  temperature: acceptsTemperature(id),
});

interface Cache {
  fetchedAt: string;
  keyHash: string;
  models: Model[];
}

const readCache = (db: Db): Cache | null => {
  const raw = getSetting(db, 'models_cache');
  return raw ? (JSON.parse(raw) as Cache) : null;
};

export async function modelList(db: Db, refresh = false): Promise<ModelList> {
  const fallback = (error: string | null): ModelList => ({ models: prices(db).map((p) => plainModel(p.model)), source: 'price_table', fetchedAt: null, error });
  const { key } = readApiKey(db);
  if (!key) return fallback(null);
  const keyHash = sha256(key).slice(0, 16);
  const cached = readCache(db);
  const mine = cached?.keyHash === keyHash ? cached : null;
  const from = (c: Cache, error: string | null): ModelList => ({ models: c.models, source: 'api', fetchedAt: c.fetchedAt, error });
  if (!refresh && mine && Date.now() - Date.parse(mine.fetchedAt) < CACHE_MS) return from(mine, null);
  const failed = failures.get(db);
  if (!refresh && failed && Date.now() - failed.at < RETRY_AFTER_FAILURE_MS) return mine ? from(mine, failed.error) : fallback(failed.error);
  try {
    const models: Model[] = [];
    for await (const info of client(key, { maxRetries: 1, timeout: 10_000 }).models.list({ limit: 1000 })) {
      const caps = info.capabilities;
      models.push({
        id: info.id,
        name: info.display_name || info.id,
        maxTokens: info.max_tokens ?? null,
        effort: caps?.effort?.supported ?? guessModern(info.id),
        adaptiveThinking: caps?.thinking?.types?.adaptive?.supported ?? guessModern(info.id),
        temperature: acceptsTemperature(info.id),
      });
    }
    const fresh = { fetchedAt: now(), keyHash, models };
    setSetting(db, 'models_cache', JSON.stringify(fresh));
    failures.delete(db);
    return from(fresh, null);
  } catch (e) {
    const error = describe(e).message;
    failures.set(db, { at: Date.now(), error });
    return mine ? from(mine, error) : fallback(error);
  }
}

export async function knownModel(db: Db, id: string): Promise<Model> {
  const found = (await modelList(db)).models.find((m) => m.id === id);
  if (!found) throw new AppError(422, `Unknown model: ${id}`);
  return found;
}

/** Capabilities without a network call, for building a request. */
const capabilities = (db: Db, id: string): Model => readCache(db)?.models.find((m) => m.id === id) ?? plainModel(id);

// ---------- budget (R-12.8, R-10.3) ----------

/** Worst-case cost (input plus the whole output budget) of the calls in flight. */
const reserved = new WeakMap<Db, number>();
/** A call is refused rather than cut down to less output than this. */
const MIN_OUTPUT_TOKENS = 256;

const estimateTokens = (call: Pick<ModelCall, 'system' | 'messages' | 'schema'>): number =>
  Math.ceil(
    ((call.system?.length ?? 0) + call.messages.reduce((n, m) => n + m.content.length, 0) + (call.schema ? JSON.stringify(call.schema).length : 0)) / 4,
  );

/** Throws AiBlocked when the call must not be made; returns the output budget that fits. */
export function preflight(db: Db, call: Pick<ModelCall, 'model' | 'system' | 'messages' | 'schema' | 'maxTokens' | 'cache'>, factor = 1) {
  const { key, error } = readApiKey(db);
  if (!key) throw new AiBlocked(error ?? 'API key required', 409);
  const input = estimateTokens(call);
  let maxTokens = call.maxTokens;
  const cap = tokenCap(db);
  if (cap !== null) {
    if (input >= cap) throw new AiBlocked(`Input of about ${input} tokens exceeds the per-execution token cap of ${cap}`);
    maxTokens = Math.min(maxTokens, cap - input);
  }
  // The estimate can be low, so a long-prompt tier is reserved from half its threshold.
  const rates = ratesFor(priceFor(db, call.model), input * 2);
  // A cache write costs more than plain input, and the worst case is that all of it is written.
  const inputRate = call.cache ? Math.max(rates.inputUsd, rates.cacheWriteUsd) : rates.inputUsd;
  const inputCost = Math.round(input * inputRate * factor);
  const outputRate = rates.outputUsd * factor;
  maxTokens = Math.max(1, maxTokens);
  const limit = monthlyLimitUsd(db);
  if (limit !== null) {
    const left = limit * 1e6 - spentThisMonthMicros(db) - (reserved.get(db) ?? 0) - pendingBatchMicros(db);
    if (left <= 0 || inputCost > left) throw new AiBlocked('Monthly spend limit reached');
    // The output budget shrinks to what is still affordable, so the worst case stays inside the limit.
    const affordable = outputRate > 0 ? Math.floor((left - inputCost) / outputRate) : maxTokens;
    if (affordable < Math.min(maxTokens, MIN_OUTPUT_TOKENS)) throw new AiBlocked('Monthly spend limit reached');
    maxTokens = Math.min(maxTokens, affordable);
  }
  const worstCase = (output: number) => inputCost + Math.round(output * outputRate);
  return { key, maxTokens, worstCase };
}

/** The request body, shared by streamed and batched calls. */
export function messageParams(db: Db, call: ModelCall, maxTokens: number): Anthropic.MessageCreateParamsNonStreaming {
  const model = capabilities(db, call.model);
  const output: Anthropic.OutputConfig = {};
  if (call.effort && model.effort) output.effort = call.effort;
  if (call.schema) output.format = { type: 'json_schema', schema: call.schema };
  return {
    model: call.model,
    max_tokens: model.maxTokens ? Math.min(maxTokens, model.maxTokens) : maxTokens,
    messages: call.messages,
    ...(call.system ? { system: call.system } : {}),
    ...(call.cache ? { cache_control: { type: 'ephemeral' as const } } : {}),
    ...(Object.keys(output).length ? { output_config: output } : {}),
    ...(call.thinking && call.thinking !== 'default' && model.adaptiveThinking
      ? { thinking: { type: 'adaptive' as const, ...(call.thinking === 'summarized' ? { display: 'summarized' as const } : {}) } }
      : {}),
    ...(call.temperature !== undefined && acceptsTemperature(call.model) ? { temperature: call.temperature } : {}),
  };
}

export const textOf = (message: Anthropic.Message): string => message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');

export const usageOf = (u: Anthropic.Usage): Usage => ({
  input: u.input_tokens ?? 0,
  output: u.output_tokens ?? 0,
  cacheRead: u.cache_read_input_tokens ?? 0,
  cacheWrite: u.cache_creation_input_tokens ?? 0,
});

export function recordUsage(
  db: Db,
  call: { purpose: ModelCall['purpose']; model: string; executionId?: string },
  usage: Usage,
  costUsdMicros: number,
  how: { cached?: boolean; batch?: boolean } = {},
): void {
  db.prepare(
    `INSERT INTO api_usage (id, at, purpose, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd_micros, execution_id, cached, batch)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    newId(),
    now(),
    call.purpose,
    call.model,
    usage.input,
    usage.output,
    usage.cacheRead,
    usage.cacheWrite,
    costUsdMicros,
    call.executionId ?? null,
    how.cached ? 1 : 0,
    how.batch ? 1 : 0,
  );
}

export function describe(e: unknown): { status: 422 | 502; message: string } {
  if (e instanceof Anthropic.APIConnectionError) return { status: 502, message: 'Anthropic API unreachable' };
  if (e instanceof Anthropic.AuthenticationError) return { status: 422, message: 'Anthropic rejected the API key' };
  if (e instanceof Anthropic.APIError) {
    const status = e.status as number | undefined;
    // No status: an error event inside the stream, such as overloaded_error.
    const transient = status === undefined || status === 408 || status === 409 || status === 429 || status >= 500;
    return { status: transient ? 502 : 422, message: `Anthropic API error${status ? ` ${status}` : ''}: ${e.message.slice(0, 500)}` };
  }
  return { status: 502, message: e instanceof Error ? `Anthropic call failed: ${e.message.slice(0, 500)}` : 'Anthropic call failed' };
}

/** Every Messages API call goes through here: budget check, streaming, usage record. */
export async function callModel(db: Db, call: ModelCall): Promise<ModelResult> {
  const { key, maxTokens, worstCase: worstCaseOf } = preflight(db, call);
  const price = priceFor(db, call.model);
  const params = messageParams(db, call, maxTokens);

  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let streamed = 0;
  let cost = 0;
  const take = (u: {
    input_tokens?: number | null;
    output_tokens?: number | null;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
  }) => {
    usage.input = u.input_tokens ?? usage.input;
    usage.output = u.output_tokens ?? usage.output;
    usage.cacheRead = u.cache_read_input_tokens ?? usage.cacheRead;
    usage.cacheWrite = u.cache_creation_input_tokens ?? usage.cacheWrite;
  };
  // No await since preflight, so a concurrent call sees this reservation.
  const worstCase = worstCaseOf(params.max_tokens);
  reserved.set(db, (reserved.get(db) ?? 0) + worstCase);
  let done = false;
  try {
    const stream = client(key).messages.stream(params, { signal: call.signal });
    stream.on('streamEvent', (event) => {
      if (event.type === 'message_start') take(event.message.usage);
      else if (event.type === 'message_delta') take(event.usage);
      else if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') {
          streamed += event.delta.text.length;
          call.onText?.(event.delta.text);
        } else if (event.delta.type === 'thinking_delta') call.onThinking?.(event.delta.thinking);
      }
    });
    const message = await stream.finalMessage();
    take(message.usage);
    done = true;
    const text = textOf(message);
    cost = costMicros(price, usage);
    return { message, text, usage, costUsdMicros: cost };
  } catch (e) {
    // An interrupted response was still billed for what it produced.
    if (usage.input + usage.cacheRead + usage.cacheWrite > 0) usage.output = Math.max(usage.output, Math.ceil(streamed / 4));
    cost = costMicros(price, usage);
    const { status, message } = describe(e);
    throw new CallFailed(status, call.signal?.aborted ? 'Cancelled' : message, usage, cost);
  } finally {
    reserved.set(db, (reserved.get(db) ?? 0) - worstCase);
    if (!done) cost = costMicros(price, usage);
    recordUsage(db, call, usage, cost);
  }
}
