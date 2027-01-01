import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { shortError } from './format';

/** Cuts long text to a few lines, with a button for the rest whenever something is cut. */
export function Clamp({ as: Tag = 'div', lines, children }: { as?: 'h1' | 'h2' | 'p' | 'div'; lines: number; children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement & HTMLParagraphElement & HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new children can change whether the text is cut
  useEffect(() => {
    const node = ref.current;
    if (!node || open) return;
    const measure = () => setCut(node.scrollHeight > node.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [open, children]);
  return (
    <>
      <Tag ref={ref} className={open ? undefined : 'clamp'} style={{ '--lines': lines } as CSSProperties}>
        {children}
      </Tag>
      {(cut || open) && (
        <button type="button" className="link more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}

/** An error message without raw validator JSON; the full text stays under Details. */
export function ErrorText({ text }: { text: string }) {
  const { short, full } = shortError(text);
  return (
    <div className="error">
      {short}
      {full && (
        <details>
          <summary>Full error</summary>
          <pre className="code">{full}</pre>
        </details>
      )}
    </div>
  );
}

export function NotFound() {
  return (
    <>
      <h1>Page not found</h1>
      <p>
        <Link to="/">Go to the dashboard</Link>
      </p>
    </>
  );
}
