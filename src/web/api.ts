let csrfToken: string | null = null;
export const setCsrfToken = (token: string | null): void => {
  csrfToken = token;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Field-level problems the server listed, one line each. */
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

function failure(status: number, data: { error?: string; details?: unknown }): ApiError {
  const details = Array.isArray(data.details)
    ? data.details.map((d: unknown) =>
        typeof d === 'string' ? d : `${(d as { path?: unknown[] }).path?.join('.') ?? ''}: ${(d as { message?: string }).message ?? ''}`,
      )
    : [];
  return new ApiError(status, data.error ?? `Request failed (${status})`, details);
}

/** POSTs or reads under `/api`. Another tab that signed out and in replaces the CSRF token: fetch it and try once more. */
async function request(path: string, method: string, body: unknown, retry = true): Promise<Response> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (csrfToken) headers['x-csrf-token'] = csrfToken;
  const response = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (retry && response.status === 403) {
    const refused = (await response
      .clone()
      .json()
      .catch(() => ({}))) as { error?: string };
    if (refused.error === 'Invalid CSRF token') {
      const state = (await (await fetch('/api/auth/state')).json()) as { csrfToken: string | null };
      csrfToken = state.csrfToken;
      return request(path, method, body, false);
    }
  }
  return response;
}

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await request(path, method, body);
  let unreadable = false;
  const data = (await response.json().catch(() => {
    unreadable = true;
    return {};
  })) as { error?: string; details?: unknown };
  if (!response.ok) throw failure(response.status, data);
  // A proxy or a wrong server can answer 200 with a page: that is not a success.
  if (unreadable) throw new ApiError(response.status, 'The server sent an answer that could not be read');
  return data as T;
}

/** POSTs and reads a server-sent event stream. Errors raised before the stream starts arrive as ApiError. */
export async function apiStream(path: string, body: unknown, onEvent: (event: string, data: unknown) => void): Promise<void> {
  const response = await request(path, 'POST', body);
  if (!response.ok || !response.body) {
    throw failure(response.status, (await response.json().catch(() => ({}))) as { error?: string });
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let finished = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      if (!finished) throw new ApiError(502, 'The connection ended before the run finished');
      return;
    }
    buffer += value;
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop()!;
    for (const block of blocks) {
      const lines = block.split('\n');
      const field = (name: string) =>
        lines
          .filter((l) => l.startsWith(`${name}: `))
          .map((l) => l.slice(name.length + 2))
          .join('\n');
      const data = field('data');
      // An error event is the server's last word too: its message must not be replaced by "connection ended".
      if (field('event') === 'done' || field('event') === 'error') finished = true;
      if (data) onEvent(field('event'), JSON.parse(data));
    }
  }
}

/** POSTs and returns the response as a file. */
export async function apiBlob(path: string, body: unknown): Promise<Blob> {
  const response = await request(path, 'POST', body);
  if (!response.ok) {
    throw failure(response.status, (await response.json().catch(() => ({}))) as { error?: string });
  }
  return response.blob();
}
