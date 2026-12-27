/**
 * A stand-in for the Anthropic API on 127.0.0.1: GET /v1/models and streaming POST /v1/messages.
 * Set process.env.ANTHROPIC_BASE_URL to `url` before the application is built.
 */
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MessageBody {
  model: string;
  max_tokens: number;
  stream?: boolean;
  system?: string;
  messages: { role: string; content: string }[];
  output_config?: { effort?: string; format?: { type: string; schema: { properties?: Record<string, unknown> } } };
  temperature?: number;
  thinking?: unknown;
  tools?: unknown;
}

export interface Seen {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: MessageBody;
}

export interface Reply {
  /** HTTP error status instead of a stream. */
  status?: number;
  chunks?: string[];
  text?: string;
  stopReason?: string;
  stopDetails?: unknown;
  usage?: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  /** Send the first chunk, then never finish. */
  hang?: boolean;
}

export type Responder = (body: MessageBody) => Reply;

export const MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'];

/** The JSON-schema property names of a structured-output request. */
export const wants = (body: MessageBody): string[] => Object.keys(body.output_config?.format?.schema.properties ?? {});

export const json = (value: unknown): Reply => ({ text: JSON.stringify(value) });

/** The SDK sends the key as `Authorization: Bearer`; older releases used `x-api-key`. */
export const sentKey = (headers: IncomingHttpHeaders): string | undefined =>
  (headers['x-api-key'] as string | undefined) ?? headers.authorization?.replace(/^Bearer /, '');

export async function fakeAnthropic(defaultPort = 0) {
  const seen: Seen[] = [];
  const queue: Reply[] = [];
  const hanging = new Set<ServerResponse>();
  const state = { responder: ((): Reply => ({ text: 'OK' })) as Responder, goodKey: null as string | null };

  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const path = req.url!.split('?')[0]!;
      const body = (raw ? JSON.parse(raw) : {}) as MessageBody;
      seen.push({ method: req.method!, path, headers: req.headers, body });
      const fail = (status: number) => {
        const type = status === 401 ? 'authentication_error' : status === 429 ? 'rate_limit_error' : status >= 500 ? 'api_error' : 'invalid_request_error';
        res.writeHead(status, { 'content-type': 'application/json', 'retry-after-ms': '5' });
        res.end(JSON.stringify({ type: 'error', error: { type, message: `fake ${status}` } }));
      };
      if (state.goodKey !== null && sentKey(req.headers) !== state.goodKey) return fail(401);
      if (req.method === 'GET' && path === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        const data = MODELS.map((id) => ({ type: 'model', id, display_name: id.toUpperCase(), max_tokens: 64_000, capabilities: null }));
        return res.end(JSON.stringify({ data, has_more: false, first_id: MODELS[0], last_id: MODELS.at(-1) }));
      }
      if (req.method !== 'POST' || path !== '/v1/messages' || body.stream !== true) return fail(404);

      const reply = queue.shift() ?? state.responder(body);
      if (reply.status) return fail(reply.status);
      const usage = reply.usage ?? { input_tokens: 100, output_tokens: 20 };
      const chunks = reply.chunks ?? [reply.text ?? 'OK'];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send('message_start', {
        message: { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: body.model, content: [], usage: { ...usage, output_tokens: 0 } },
      });
      send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      const delta = (text: string) => send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
      if (reply.hang) {
        delta(chunks[0]!);
        hanging.add(res);
        res.on('close', () => hanging.delete(res));
        return;
      }
      chunks.forEach(delta);
      send('content_block_stop', { index: 0 });
      send('message_delta', {
        delta: { stop_reason: reply.stopReason ?? 'end_turn', ...(reply.stopDetails ? { stop_details: reply.stopDetails } : {}) },
        usage: { output_tokens: usage.output_tokens },
      });
      send('message_stop', {});
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(defaultPort, '127.0.0.1', resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    queue,
    state,
    calls: () => seen.filter((r) => r.path === '/v1/messages'),
    reset() {
      seen.length = 0;
      queue.length = 0;
      state.responder = () => ({ text: 'OK' });
      state.goodKey = null;
    },
    close() {
      for (const res of hanging) res.destroy();
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
