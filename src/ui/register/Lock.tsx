/** The PIN lock (SPEC §3): signing in clocks you in. */
import { useState } from 'react';
import { STAFF } from '../ctx';

export function Lock(props: { onSignIn: (pin: string) => void }) {
  const [entry, setEntry] = useState('');
  const [err, setErr] = useState('');
  const key = (k: string) => {
    setErr('');
    if (k === '⌫') return setEntry((e) => e.slice(0, -1));
    const next = (entry + k).slice(0, 4);
    setEntry(next);
    if (next.length === 4) {
      if (STAFF.some((s) => s.pin === next)) props.onSignIn(next);
      else {
        setErr('Code not recognized.');
        setEntry('');
      }
    }
  };
  return (
    <div className="lock" role="dialog" aria-label="Enter your code">
      <h2>Enter your code</h2>
      <div className="pindots" aria-live="polite">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={`pd${entry.length > i ? ' on' : ''}`} />
        ))}
      </div>
      {err ? <p className="note err">{err}</p> : null}
      <div className="pinpad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map((k, i) =>
          k ? (
            <button key={i} onClick={() => key(k)} aria-label={k === '⌫' ? 'Delete' : k}>
              {k}
            </button>
          ) : (
            <span key={i} />
          ),
        )}
      </div>
      <p className="muted hint">Test codes: 1111 staff · 2222 manager · 3333-5555 staff</p>
    </div>
  );
}
