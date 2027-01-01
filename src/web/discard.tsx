import { useEffect, useRef, useState } from 'react';

/** Makes the browser ask before a reload or tab close drops unsaved edits. */
export function useUnloadWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
}

/** The unload warning for a form that stays open after saving. Call the returned function once the shown value is saved. */
export function useUnsavedWarning(value: unknown) {
  const now = JSON.stringify(value);
  const [saved, setSaved] = useState(now);
  useUnloadWarning(now !== saved);
  return () => setSaved(now);
}

/** Asks before an action that would drop unsaved edits. Render `prompt` near the control that triggers it. */
export function useDiscardGuard(dirty: boolean) {
  useUnloadWarning(dirty);
  const [pending, setPending] = useState<{ run: () => void } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const guard = (run: () => void) => {
    if (!dirty) return run();
    // Asking again while the prompt is open must not replace the opener with a button of the prompt.
    if (!pending) opener.current = document.activeElement as HTMLElement | null;
    setPending({ run });
  };
  const prompt = pending && (
    // biome-ignore lint/a11y/useSemanticElements: an inline confirmation group, not a set of form fields, so <fieldset> does not fit
    <div className="toolbar" role="group" aria-label="Discard unsaved changes">
      <span>You have unsaved changes.</span>
      <button
        type="button"
        className="danger"
        onClick={() => {
          setPending(null);
          pending.run();
        }}
      >
        Discard changes
      </button>
      <button
        type="button"
        // biome-ignore lint/a11y/noAutofocus: focus moves to the confirmation the user just asked for
        autoFocus
        onClick={() => {
          setPending(null);
          opener.current?.focus();
        }}
      >
        Keep editing
      </button>
    </div>
  );
  return { guard, prompt };
}

/** `inert` while a request is pending drops keyboard focus: put it back when the request ends. */
export function useKeepFocus(busy: boolean) {
  const held = useRef<HTMLElement | null>(null);
  // Read during render: the commit that sets `inert` has already moved focus by the time an effect runs.
  if (busy && !held.current) held.current = document.activeElement as HTMLElement | null;
  useEffect(() => {
    if (busy || !held.current) return;
    if (held.current.isConnected && document.activeElement === document.body) held.current.focus();
    held.current = null;
  }, [busy]);
}

/** For two-step confirmations: focus goes back to the button that opened one, once it is back. */
export function useReturnFocus() {
  const [returning, setReturning] = useState(false);
  const ref = (button: HTMLButtonElement | null) => {
    // A disabled button cannot take focus: wait until it is enabled again.
    if (!button || !returning || button.disabled) return;
    setReturning(false);
    // Focus that has since moved somewhere else is left there.
    if (document.activeElement === document.body) button.focus();
  };
  return { ref, returnFocus: () => setReturning(true) };
}
