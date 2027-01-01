import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError, api, apiBlob, apiStream } from '../../src/web/api.js';

const answer = (body: string, status = 200) => vi.stubGlobal('fetch', async () => new Response(body, { status }));
afterEach(() => vi.unstubAllGlobals());

describe('api', () => {
  test('a 200 that is not JSON is an error, not an empty success', async () => {
    answer('<!doctype html><title>Sign in to the network</title>');
    await expect(api('/x')).rejects.toThrow(ApiError);
  });

  test('field-level details are kept beside the message, which stays as the server sent it', async () => {
    answer(JSON.stringify({ error: 'Invalid input', details: [{ path: ['fields', 0, 'key'], message: 'Required' }, 'and this'] }), 422);
    const error = await api('/x', 'POST', {}).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 422, message: 'Invalid input', details: ['fields.0.key: Required', 'and this'] });
  });

  test('an unreadable error answer still reports its status', async () => {
    answer('<html>', 502);
    await expect(api('/x')).rejects.toMatchObject({ status: 502, message: 'Request failed (502)', details: [] });
  });
});

describe('apiStream', () => {
  test('a stream ending in an error event keeps the server message', async () => {
    answer('event: error\ndata: {"message":"The run could not be completed"}\n\n');
    const seen: unknown[] = [];
    await apiStream('/x', {}, (event, data) => seen.push([event, data]));
    expect(seen).toEqual([['error', { message: 'The run could not be completed' }]]);
  });

  test('a stream cut off without done or error is still reported', async () => {
    answer('event: delta\ndata: {"text":"a"}\n\n');
    await expect(apiStream('/x', {}, () => {})).rejects.toThrow('The connection ended before the run finished');
  });
});

describe('refused downloads and streams', () => {
  const refusal = JSON.stringify({ error: 'Invalid input', details: [{ path: ['format'], message: 'Required' }] });

  test.each([
    ['apiStream', () => apiStream('/x', {}, () => {})],
    ['apiBlob', () => apiBlob('/x', {})],
  ])('%s keeps the field-level details', async (_, run) => {
    answer(refusal, 422);
    await expect(run()).rejects.toMatchObject({ status: 422, message: 'Invalid input', details: ['format: Required'] });
  });
});
