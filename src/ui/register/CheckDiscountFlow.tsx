/**
 * The check-level discount (SPEC §10): % presets, open % and open $, or
 * "Comp whole check" — the same reason and code flow as item removals.
 * Items with their own removal are left out of a discount; a full comp
 * takes whatever is left on every item.
 */
import { useState } from 'react';
import { formatCents } from '../../engine/money';
import { ADJ_REASONS, DISCOUNT_PCTS, lineTotal, type RemovalSpec } from '../../register/service';
import type { Adjustment } from '../../register/types';
import { useReg } from './ctx';
import { CodeStep } from './RemoveFlow';

export function CheckDiscountFlow(props: { onClose: (changed: boolean) => void }) {
  const reg = useReg();
  const tab = reg.svc.tab(reg.activeTab!)!;
  const sub = tab.lines.reduce((a, l) => a + lineTotal(l), 0);
  const elig = tab.lines.filter((l) => l.adj?.state !== 'applied').reduce((a, l) => a + lineTotal(l), 0);
  const [kind, setKind] = useState<Adjustment['kind']>('discount');
  const [pct, setPct] = useState<number | null>(null);
  const [amt, setAmt] = useState('');
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [step, setStep] = useState<'amount' | 'reason' | 'code'>('amount');

  const spec = (): RemovalSpec => ({
    kind,
    reason: reason!,
    note,
    pct: kind === 'discount' ? pct : null,
    amt: kind === 'discount' && !pct && amt ? Math.min(Math.round(parseFloat(amt) * 100), elig) : null,
  });
  const amountOk = kind === 'comp' || pct != null || (parseFloat(amt) || 0) > 0;
  const reasonOk = reason != null && (reason !== 'Other' || note.trim().length > 0);
  const label = kind === 'comp' ? 'Comp whole check' : pct != null ? `${pct}% off the check` : `${formatCents(Math.round((parseFloat(amt) || 0) * 100))} off the check`;

  return (
    <div className="modalbg" onClick={(e) => e.target === e.currentTarget && props.onClose(false)}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Check discount">
        <h2>Discount {tab.checks[0]?.label ?? 'Check 1'}</h2>
        <p className="muted">
          Subtotal {formatCents(sub)}
          {elig !== sub ? ` · ${formatCents(elig)} without item discounts` : ''}
        </p>
        {step === 'amount' ? (
          <>
            <p className="muted hint">Items that already have their own discount, comp or void are left out.</p>
            <div className="chips">
              {DISCOUNT_PCTS.map((p) => (
                <button key={p} className="chip" aria-pressed={kind === 'discount' && pct === p} onClick={() => { setKind('discount'); setPct(pct === p ? null : p); setAmt(''); }}>
                  {p}%
                </button>
              ))}
              <label className="f inline">
                <span className="lbl">Open %</span>
                <input type="number" min={1} max={100} style={{ width: 70 }} value={pct != null && !DISCOUNT_PCTS.includes(pct) ? pct : ''} onChange={(e) => { const v = parseFloat(e.target.value); setKind('discount'); setPct(v > 0 ? Math.min(100, v) : null); setAmt(''); }} />
              </label>
              <label className="f inline">
                <span className="lbl">Open $</span>
                <input type="number" min={0} step={0.01} style={{ width: 80 }} value={amt} onChange={(e) => { setKind('discount'); setAmt(e.target.value); setPct(null); }} />
              </label>
            </div>
            <button className="rmk" onClick={() => { setKind('comp'); setStep('reason'); }}>
              <b>Comp whole check</b>
              <span className="muted">Items already discounted keep their discount; the comp covers the rest.</span>
            </button>
            <div className="row-btns">
              <button className="btn" onClick={() => props.onClose(false)}>
                Cancel
              </button>
              <button className="btn pub" disabled={!amountOk || kind !== 'discount'} onClick={() => setStep('reason')}>
                Continue
              </button>
            </div>
          </>
        ) : step === 'reason' ? (
          <>
            <div className="chips">
              {ADJ_REASONS[kind === 'comp' ? 'comp' : 'discount'].map((r) => (
                <button key={r} className="chip" aria-pressed={reason === r} onClick={() => setReason(r)}>
                  {r}
                </button>
              ))}
            </div>
            <label className="f">
              <span className="lbl">Note {reason === 'Other' ? '(required for Other)' : <span className="opt">optional</span>}</span>
              <input value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} />
            </label>
            <div className="row-btns">
              <button className="btn" onClick={() => setStep('amount')}>
                Back
              </button>
              <button className="btn pub" disabled={!reasonOk} onClick={() => setStep('code')}>
                Continue
              </button>
            </div>
          </>
        ) : (
          <CodeStep
            summary={`${label} · ${reason}`}
            onBack={() => setStep('reason')}
            onApply={(approver, how) => {
              reg.svc.applyCheckRemoval(reg.activeTab!, reg.user, spec(), approver, how);
              props.onClose(true);
            }}
            onRequest={() => {
              reg.svc.requestCheckRemoval(reg.activeTab!, reg.user, spec());
              props.onClose(true);
            }}
          />
        )}
      </div>
    </div>
  );
}
