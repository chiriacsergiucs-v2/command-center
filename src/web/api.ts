let csrfToken: string | null = null;
export const setCsrfToken = (token: string | null): void => {
  csrfToken = token;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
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
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new ApiError(response.status, data.error ?? `Request failed (${response.status})`);
  return data as T;
}

/** POSTs and reads a server-sent event stream. Errors raised before the stream starts arrive as ApiError. */
export async function apiStream(path: string, body: unknown, onEvent: (event: string, data: unknown) => void): Promise<void> {
  const response = await request(path, 'POST', body);
  if (!response.ok || !response.body) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(response.status, data.error ?? `Request failed (${response.status})`);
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
      if (field('event') === 'done') finished = true;
      if (data) onEvent(field('event'), JSON.parse(data));
    }
  }
}

/** POSTs and returns the response as a file. */
export async function apiBlob(path: string, body: unknown): Promise<Blob> {
  const response = await request(path, 'POST', body);
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(response.status, data.error ?? `Request failed (${response.status})`);
  }
  return response.blob();
}
