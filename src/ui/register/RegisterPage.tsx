/**
 * The register (SPEC §8): category chips, the product grid, the pour screen
 * with standard buttons and the custom keypad (per-ring oz/mL toggle), the
 * quantity bar, and the ticket beside it.
 */
import { useMemo, useState } from 'react';
import type { HHQuote } from '../../engine/happyHour';
import { formatCents } from '../../engine/money';
import { bucket, customQuote, stdMatches, stdQuote } from '../../engine/pricing';
import { isPour, type Pour, type Product } from '../../engine/types';
import { OZ_TO_ML } from '../../engine/units';
import { inCategory } from '../../library/categories';
import { servingLabel, type RingResult } from '../../register/service';
import { useApp } from '../ctx';
import { useReg } from './ctx';
import { Ticket } from './Ticket';

export function RegisterPage() {
  const app = useApp();
  const reg = useReg();
  const lib = app.service.published();
  const parents = lib.settings.parents;
  const tops = ['All', ...lib.categories.filter((c) => !parents[c])];
  const [cat, setCat] = useState('Cocktails');
  const [sub, setSub] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [qty, setQty] = useState(1);
  const [ask, setAsk] = useState<{ lineId: string; ask: NonNullable<HHQuote['ask']>; name: string } | null>(null);
  const [autoOpen, setAutoOpen] = useState<string | null>(null);

  const subs = lib.categories.filter((c) => parents[c] === cat);
  const active = sub || cat;
  const products = useMemo(
    () => lib.products.filter((p) => active === 'All' || inCategory(parents, p, active)),
    [lib, active, parents],
  );
  const selected = sel ? lib.products.find((p) => p.id === sel) : null;

  const rung = (r: { line: { id: string; pid: string }; ask?: HHQuote['ask'] } | null, name: string) => {
    if (!r) return;
    setQty(1);
    setSel(null);
    if (r.ask) setAsk({ lineId: r.line.id, ask: r.ask, name });
    // the modifier screen opens automatically when a required or
    // shown-automatically group applies (SPEC §8; prototype addLine, 1704)
    const p = reg.svc.product(r.line.pid);
    if (p && reg.svc.effectiveGroups(p).some((a) => a.rule !== 'optional')) setAutoOpen(r.line.id);
    reg.bump();
  };

  const ringProduct = (p: Product) => {
    if (isPour(p)) setSel(p.id);
    else rung(reg.svc.ringItem(reg.activeTab!, reg.user, p.id, qty), p.name);
  };

  return (
    <div className="reg">
      <section className="regleft">
        <div className="chips">
          {tops.map((c) => (
            <button key={c} className="chip" aria-pressed={cat === c} onClick={() => { setCat(c); setSub(''); setSel(null); }}>
              {c}
            </button>
          ))}
        </div>
        {subs.length ? (
          <div className="chips">
            {['', ...subs].map((c) => (
              <button key={c || 'all'} className="chip child" aria-pressed={sub === c} onClick={() => { setSub(c); setSel(null); }}>
                {c || `All ${cat}`}
              </button>
            ))}
          </div>
        ) : null}
        <div className="qtybar">
          <span className="lbl">Qty</span>
          <button className="btn sm" disabled={qty <= 1} onClick={() => setQty((q) => q - 1)} aria-label="One less">
            −
          </button>
          <span className="num">{qty}</span>
          <button className="btn sm" onClick={() => setQty((q) => Math.min(99, q + 1))} aria-label="One more">
            +
          </button>
          {[2, 3, 4, 6].map((n) => (
            <button key={n} className="chip" aria-pressed={qty === n} onClick={() => setQty((q) => (q === n ? 1 : n))}>
              ×{n}
            </button>
          ))}
          {qty > 1 ? <span className="muted">Next ring-in ×{qty}</span> : null}
        </div>
        {selected && isPour(selected) ? (
          <PourScreen pour={selected} qty={qty} onRung={(r) => rung(r, selected.name)} onBack={() => setSel(null)} />
        ) : (
          <div className="pgrid">
            {products.map((p) => (
              <button key={p.id} className="pcard" onClick={() => ringProduct(p)}>
                <span>{p.name}</span>
                <span className="num muted">{priceTag(p)}</span>
              </button>
            ))}
            {!products.length ? <p className="muted empty">Nothing in {active}.</p> : null}
          </div>
        )}
      </section>
      <aside className="regside">
        <Ticket autoOpenLine={autoOpen} onAutoOpened={() => setAutoOpen(null)} />
      </aside>
      {ask ? (
        <div className="modalbg">
          <div className="modal" role="dialog" aria-modal="true">
            <h2>{ask.ask.leftMs >= 0 ? `Happy hour ends in ${Math.max(1, Math.round(ask.ask.leftMs / 60000))} min` : `Happy hour ended ${Math.round(-ask.ask.leftMs / 60000)} min ago`}</h2>
            <p className="muted">{ask.name}</p>
            <div className="row-btns">
              <button className="btn pub" onClick={() => { reg.svc.answerHHPrompt(reg.activeTab!, reg.user, ask.lineId, 'hh', ask.ask); setAsk(null); reg.bump(); }}>
                Happy hour · {formatCents(ask.ask.hhPrice)}
              </button>
              <button className="btn" onClick={() => { reg.svc.answerHHPrompt(reg.activeTab!, reg.user, ask.lineId, 'regular', ask.ask); setAsk(null); reg.bump(); }}>
                Regular · {formatCents(ask.ask.basePrice)}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function priceTag(p: Product): string {
  if (!isPour(p)) return formatCents(p.price);
  const priced = p.servings.map((s) => stdQuote(p, s).price).filter((x): x is number => x != null && x > 0);
  return priced.length ? `from ${formatCents(Math.min(...priced))}` : '—';
}

function PourScreen(props: { pour: Pour; qty: number; onRung: (r: RingResult) => void; onBack: () => void }) {
  const reg = useReg();
  const p = props.pour;
  const [entry, setEntry] = useState('');
  const [unit, setUnit] = useState<'oz' | 'ml'>('oz');
  const [pick, setPick] = useState<number[] | null>(null);
  const remaining = reg.svc.remainingMl(p.id);
  const val = parseFloat(entry) || 0;
  const ml = unit === 'oz' ? val * OZ_TO_ML : val;
  const quote = val ? customQuote(p, val, unit) : null;
  const matches = val ? stdMatches(p, ml) : [];

  const key = (k: string) => {
    if (k === '⌫') return setEntry((e) => e.slice(0, -1));
    if (k === '.') return setEntry((e) => (e.includes('.') ? e : (e || '0') + '.'));
    setEntry((e) => (e.length < 7 ? (e === '0' ? k : e + k) : e));
  };
  const toggleUnit = (to: 'oz' | 'ml') => {
    if (to === unit) return;
    if (val) setEntry(String(to === 'oz' ? +(ml / OZ_TO_ML).toFixed(2) : +ml.toFixed(1)));
    setUnit(to);
  };
  const add = (i?: number) => {
    const r =
      i != null
        ? reg.svc.ringStd(reg.activeTab!, reg.user, p.id, i, props.qty)
        : null;
    if (i != null) {
      if (r) props.onRung(r as never);
      return;
    }
    const res = reg.svc.ringCustom(reg.activeTab!, reg.user, p.id, val, unit, props.qty);
    if (res.kind === 'pick') setPick(res.indices);
    else if (res.kind === 'rung') props.onRung(res.result as never);
  };

  return (
    <div className="pour">
      <div className="ph">
        <button className="btn sm" onClick={props.onBack}>
          ← Products
        </button>
        <h2>{p.name}</h2>
        <span className="muted">
          {p.size} mL · custom pours priced from {p.basis} · {(remaining / p.size).toFixed(2)} bottles left
        </span>
      </div>
      <div className="stdbtns">
        {p.servings.map((s, i) => {
          const q = stdQuote(p, s);
          if (q.price == null || q.price <= 0) return null;
          const left = Math.max(0, Math.floor(remaining / q.ml + 1e-9));
          return (
            <button key={i} className="stdbtn" disabled={left < 1} onClick={() => add(i)}>
              <b>{servingLabel(s)}</b>
              <span className="num">{formatCents(q.price)}</span>
              <span className="muted">{left} left{q.actual != null ? ` · ${q.actual.toFixed(1)}%` : ''}</span>
            </button>
          );
        })}
      </div>
      <div className="customwrap">
        <div className="entryrow">
          <span className="num entryv">{entry || '0'}</span>
          <span className="seg">
            <button aria-pressed={unit === 'oz'} onClick={() => toggleUnit('oz')}>
              oz
            </button>
            <button aria-pressed={unit === 'ml'} onClick={() => toggleUnit('ml')}>
              mL
            </button>
          </span>
          {quote ? (
            <span className="muted">
              bucket {quote.b} · {quote.pct.toFixed(1)}% · {quote.price != null ? formatCents(quote.price) : '—'}
            </span>
          ) : null}
        </div>
        {matches.length === 1 ? <p className="note">Matches the {servingLabel(matches[0]!.serving)} button — rings at its standard price.</p> : null}
        {pick ? (
          <div className="row-btns" role="alert">
            <span className="note">{pick.length} standard pours match this volume — choose one:</span>
            {pick.map((i) => (
              <button key={i} className="btn sm" onClick={() => { setPick(null); setEntry(''); add(i); }}>
                {servingLabel(p.servings[i]!)} {formatCents(stdQuote(p, p.servings[i]!).price!)}
              </button>
            ))}
          </div>
        ) : null}
        <div className="keys">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫'].map((k) => (
            <button key={k} onClick={() => key(k)} aria-label={k === '⌫' ? 'Delete' : k}>
              {k}
            </button>
          ))}
          <button className="btn pub addc" disabled={!val || (quote?.price == null && matches.length === 0)} onClick={() => { add(); setEntry(''); setPick(null); }}>
            Add{quote?.price != null && matches.length !== 1 ? ` ${formatCents(quote.price)}` : ''}
          </button>
        </div>
        {quote && quote.ml > p.size ? <p className="note">This pour is more than one container. It's priced at the top bucket ({p.scale.max}%).</p> : null}
      </div>
    </div>
  );
}
