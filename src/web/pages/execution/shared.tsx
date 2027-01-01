import { type FormEvent, useState } from 'react';
import { api, apiStream } from '../../api';
import { dollars } from '../../format';
import { ErrorNote } from '../prompts/common';

export interface Execution {
  id: string;
  promptId: string | null;
  promptTitle?: string | null;
  promptVersion: number | null;
  parentExecutionId: string | null;
  model: string;
  params: { system?: string; maxTokens: number; effort: string; thinking: string; temperature?: number };
  originalInput: string;
  processedInput: string;
  status: string;
  stopReason: string | null;
  refusalCategory: string | null;
  output: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsdMicros: number;
  sessionId: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export const usd = (micros: number) => dollars(micros / 1e6, 4);

interface Live {
  id: string | null;
  text: string;
  thinking: string;
  running: boolean;
  result: Execution | null;
  error: unknown;
}
const idle: Live = { id: null, text: '', thinking: '', running: false, result: null, error: null };

/** One streaming turn at a time. */
export function useTurn(onDone: (e: Execution) => void) {
  const [live, setLive] = useState<Live>(idle);
  async function start(path: string, body: unknown): Promise<boolean> {
    setLive({ ...idle, running: true });
    let started = false;
    try {
      await apiStream(path, body, (event, raw) => {
        const data = raw as { id: string; text: string; message: string; execution: Execution };
        if (event === 'start') {
          started = true;
          setLive((l) => ({ ...l, id: data.id }));
        } else if (event === 'delta') setLive((l) => ({ ...l, text: l.text + data.text }));
        else if (event === 'thinking') setLive((l) => ({ ...l, thinking: l.thinking + data.text }));
        else if (event === 'error') setLive((l) => ({ ...l, error: data.message }));
        else if (event === 'done') {
          setLive((l) => ({ ...l, running: false, result: data.execution }));
          onDone(data.execution);
        }
      });
      setLive((l) => ({ ...l, running: false }));
    } catch (error) {
      setLive((l) => ({ ...l, running: false, error }));
    }
    return started;
  }
  const stop = () => {
    if (live.id) void api(`/executions/${live.id}/cancel`, 'POST').catch((error: unknown) => setLive((l) => ({ ...l, error })));
  };
  return { live, start, stop };
}

export function Outcome({ execution }: { execution: Execution }) {
  return (
    <p role="status" className="ps-muted">
      <strong>{execution.status}</strong>
      {execution.status === 'refused' && ` · the model refused${execution.refusalCategory ? ` (${execution.refusalCategory})` : ''}`}
      {execution.stopReason === 'max_tokens' && ' · cut off at the max tokens limit'}
      {execution.stopReason?.startsWith('error:') && ` · ${execution.stopReason.slice(7)}`}
      {` · ${execution.inputTokens} in / ${execution.outputTokens} out · ${usd(execution.costUsdMicros)}`}
    </p>
  );
}

export function LiveOutput({ live, onStop }: { live: Live; onStop: () => void }) {
  return (
    <section aria-label="Output">
      {live.running && (
        <button type="button" disabled={!live.id} onClick={onStop}>
          Stop
        </button>
      )}
      {live.thinking && (
        <details>
          <summary>Thinking</summary>
          <pre className="ps-text card">{live.thinking}</pre>
        </details>
      )}
      {(live.text || live.running) && <pre className="ps-text card">{live.text || 'Waiting for the model…'}</pre>}
      {/* Announces the start and the end; a live answer would be read out again with every token. */}
      <p className="visually-hidden" role="status">
        {live.running ? 'Running…' : live.result ? 'Run finished' : ''}
      </p>
      <ErrorNote error={live.error} />
    </section>
  );
}

export function ReplyBox({ disabled, onSend }: { disabled: boolean; onSend: (content: string) => Promise<boolean> }) {
  const [content, setContent] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const sent = content;
    setContent('');
    // Restored only into an empty box: anything typed in the meantime stays.
    if (!(await onSend(sent))) setContent((typed) => typed || sent);
  };
  return (
    <form className="ps-form" onSubmit={(e) => void submit(e)}>
      <label>
        Reply
        <textarea rows={3} value={content} onChange={(e) => setContent(e.target.value)} required />
      </label>
      <div>
        <button type="submit" disabled={disabled || !content.trim()}>
          Send
        </button>
      </div>
    </form>
  );
}
