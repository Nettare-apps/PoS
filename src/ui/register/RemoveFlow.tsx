/**
 * The per-item removal flow (SPEC §10): kind → reason (+ amount for
 * discounts) → code. Managers apply themselves; staff enter a manager's code
 * on the spot or queue a request.
 */
import { useState } from 'react';
import { formatCents } from '../../engine/money';
import { isManager, staffName } from '../../register/staff';
import { ADJ_REASONS, DISCOUNT_PCTS, lineGross, type RemovalSpec } from '../../register/service';
import type { Adjustment, Line } from '../../register/types';
import { useReg } from './ctx';

const KIND_COPY: Record<string, { name: string; blurb: string }> = {
  delete: { name: 'Delete', blurb: 'Not sent yet, so it just comes off. No approval needed.' },
  discount: { name: 'Discount', blurb: 'The original price shows struck through next to the new price.' },
  comp: { name: 'Comp', blurb: 'Item stays on the check at $0. Product still comes out of inventory.' },
  void: { name: 'Void', blurb: 'Never made. Comes off the check and stays in inventory. If it was made, use Comp.' },
};

export function RemoveFlow(props: { line: Line; name: string; onClose: (changed: boolean) => void }) {
  const reg = useReg();
  const l = props.line;
  const mgr = isManager(reg.user);
  const [kind, setKind] = useState<Adjustment['kind'] | 'delete' | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [pct, setPct] = useState<number | null>(null);
  const [amt, setAmt] = useState<string>('');
  const [step, setStep] = useState<'kind' | 'reason' | 'code'>('kind');

  const spec = (): RemovalSpec => ({
    kind: kind as Adjustment['kind'],
    reason: reason!,
    note,
    pct: kind === 'discount' ? pct : null,
    amt: kind === 'discount' && !pct && amt ? Math.min(Math.round(parseFloat(amt) * 100), lineGross(l)) : null,
  });
  const amountOk = kind !== 'discount' || pct != null || (parseFloat(amt) || 0) > 0;
  const reasonOk = reason != null && (reason !== 'Other' || note.trim().length > 0);
  const label = kind === 'discount' ? (pct != null ? `${pct}% off` : amt ? `${formatCents(Math.round(parseFloat(amt) * 100))} off` : 'Discount') : KIND_COPY[kind ?? 'comp']!.name;

  const apply = (approver: string, how: 'self' | 'code') => {
    reg.svc.applyRemoval(reg.activeTab!, reg.user, l.id, spec(), approver, how);
    props.onClose(true);
  };

  return (
    <div className="modalbg" onClick={(e) => e.target === e.currentTarget && props.onClose(false)}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Remove item">
        <h2>Remove {props.name}</h2>
        <p className="muted">
          {formatCents(lineGross(l))} · {l.status === 'new' || l.status === 'held' ? 'not sent yet' : 'sent'}
        </p>
        {step === 'kind' ? (
          <div className="rmkinds">
            {reg.svc.removeOptions(l).map((k) => (
              <button
                key={k}
                className="rmk"
                onClick={() => {
                  if (k === 'delete') {
                    reg.svc.deleteUnsent(reg.activeTab!, reg.user, l.id);
                    props.onClose(true);
                  } else {
                    setKind(k);
                    setStep('reason');
                  }
                }}
              >
                <b>
                  {KIND_COPY[k]!.name}
                  {k !== 'delete' && !mgr ? <span className="badge rv">manager approval</span> : null}
                </b>
                <span className="muted">{KIND_COPY[k]!.blurb}</span>
              </button>
            ))}
          </div>
        ) : step === 'reason' ? (
          <>
            <div className="chips">
              {ADJ_REASONS[kind as Adjustment['kind']].map((r) => (
                <button key={r} className="chip" aria-pressed={reason === r} onClick={() => setReason(r)}>
                  {r}
                </button>
              ))}
            </div>
            {kind === 'discount' ? (
              <div className="chips">
                {DISCOUNT_PCTS.map((p) => (
                  <button key={p} className="chip" aria-pressed={pct === p} onClick={() => { setPct(pct === p ? null : p); setAmt(''); }}>
                    {p}%
                  </button>
                ))}
                <label className="f inline">
                  <span className="lbl">Open %</span>
                  <input type="number" min={1} max={100} style={{ width: 70 }} value={pct != null && !DISCOUNT_PCTS.includes(pct) ? pct : ''} onChange={(e) => { const v = parseFloat(e.target.value); setPct(v > 0 ? Math.min(100, v) : null); setAmt(''); }} />
                </label>
                <label className="f inline">
                  <span className="lbl">Open $</span>
                  <input type="number" min={0} step={0.01} style={{ width: 80 }} value={amt} onChange={(e) => { setAmt(e.target.value); setPct(null); }} />
                </label>
              </div>
            ) : null}
            <label className="f">
              <span className="lbl">Note {reason === 'Other' ? '(required for Other)' : <span className="opt">optional</span>}</span>
              <input value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} />
            </label>
            <div className="row-btns">
              <button className="btn" onClick={() => setStep('kind')}>
                Back
              </button>
              <button className="btn pub" disabled={!reasonOk || !amountOk} onClick={() => setStep('code')}>
                Continue
              </button>
            </div>
          </>
        ) : (
          <CodeStep
            summary={`${label} · ${reason}`}
            onBack={() => setStep('reason')}
            onApply={apply}
            onRequest={() => {
              reg.svc.requestRemoval(reg.activeTab!, reg.user, l.id, spec());
              props.onClose(true);
            }}
          />
        )}
      </div>
    </div>
  );
}

/** The code step (SPEC §10): managers apply; staff enter a manager code or queue a request. */
export function CodeStep(props: {
  summary: string;
  onBack: () => void;
  onApply: (approver: string, how: 'self' | 'code') => void;
  onRequest: () => void;
}) {
  const reg = useReg();
  const mgr = isManager(reg.user);
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const pinKey = (k: string) => {
    setErr('');
    if (k === '⌫') return setPin((p) => p.slice(0, -1));
    const next = (pin + k).slice(0, 4);
    setPin(next);
    if (next.length === 4) {
      if (isManager(next)) props.onApply(next, 'code');
      else {
        reg.svc.logCodeFail(reg.user, reg.activeTab);
        setErr('Not a manager code.');
        setPin('');
      }
    }
  };
  return (
    <>
      <p>
        <b>{props.summary}</b>
      </p>
      {mgr ? (
        <>
          <p className="muted">You can approve this yourself as {staffName(reg.user)}.</p>
          <div className="row-btns">
            <button className="btn" onClick={props.onBack}>
              Back
            </button>
            <button className="btn pub" onClick={() => props.onApply(reg.user, 'self')}>
              Apply
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="lbl">Manager code</p>
          <div className="pindots">
            {[0, 1, 2, 3].map((i) => (
              <span key={i} className={`pd${pin.length > i ? ' on' : ''}`} />
            ))}
          </div>
          {err ? <p className="note err">{err}</p> : null}
          <div className="pinpad sm">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map((k, i) =>
              k ? (
                <button key={i} onClick={() => pinKey(k)} aria-label={k === '⌫' ? 'Delete' : `code ${k}`}>
                  {k}
                </button>
              ) : (
                <span key={i} />
              ),
            )}
          </div>
          <div className="row-btns">
            <button className="btn" onClick={props.onBack}>
              Back
            </button>
            <button className="btn pub" onClick={props.onRequest}>
              Request
            </button>
          </div>
          <p className="muted hint">Request keeps it on the check as pending. Any manager who signs in sees it in their approvals.</p>
        </>
      )}
    </>
  );
}
