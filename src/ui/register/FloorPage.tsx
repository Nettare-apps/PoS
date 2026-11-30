/**
 * The floor (SPEC §11): the map with state colours, the open list, the guest
 * prompt (joins when the party is over the table max), tabs without a table,
 * and the quick ticket. Moves/merges and table editing land in milestone 3.
 */
import { useMemo, useState } from 'react';
import { formatCents } from '../../engine/money';
import { COLOR_TEXT, FIXTURES, FLOOR_H, FLOOR_LABELS, FLOOR_W, tabColor } from '../../register/floor';
import type { FloorTable, Tab } from '../../register/types';
import { lineTotal } from '../../register/service';
import { staffName } from '../ctx';
import { useReg } from './ctx';

const pc = (v: number, of: number) => `${((v / of) * 100).toFixed(3)}%`;

export function FloorPage() {
  const reg = useReg();
  const floor = reg.svc.floor();
  const [prompt, setPrompt] = useState<{ table: FloorTable | null } | null>(null);
  const tabs = reg.svc.tabs;
  const tabOf = (id: string) => tabs.find((t) => t.tables.includes(id));
  const total = (t: Tab) => t.lines.reduce((a, l) => a + lineTotal(l), 0);

  return (
    <div className="floorwrap">
      <div className="floormap" style={{ aspectRatio: `${FLOOR_W}/${FLOOR_H}` }} aria-label="Floor map">
        {FIXTURES.map((f, i) => (
          <i key={i} className="fixture" style={{ left: pc(f.x, FLOOR_W), top: pc(f.y, FLOOR_H), width: pc(f.w, FLOOR_W), height: pc(f.h, FLOOR_H) }} />
        ))}
        {FLOOR_LABELS.map((f, i) => (
          <span key={i} className="flabel" style={{ left: pc(f.x, FLOOR_W), top: pc(f.y, FLOOR_H) }}>
            {f.text}
          </span>
        ))}
        {floor.tables.map((t) => {
          const tab = tabOf(t.id);
          const color = tab ? tabColor(tab.lines) : null;
          return (
            <button
              key={t.id}
              className={`ftable ${t.shape}${color ? ` st-${color}` : ''}`}
              style={{ left: pc(t.x, FLOOR_W), top: pc(t.y, FLOOR_H), width: pc(t.w, FLOOR_W), height: pc(t.h, FLOOR_H) }}
              title={tab ? `${t.label} · ${COLOR_TEXT[color!]}` : `Table ${t.label}`}
              onClick={() => (tab ? reg.openRegister(tab.id) : setPrompt({ table: t }))}
            >
              {t.label}
            </button>
          );
        })}
      </div>
      <div className="floorside">
        <div className="row-btns">
          <button className="btn" onClick={() => setPrompt({ table: null })}>
            + New tab
          </button>
          <button
            className="btn"
            onClick={() => {
              const t = reg.svc.openTab({ tables: [], guests: 1, server: reg.user, area: 'Quick ticket' });
              reg.openRegister(t.id);
            }}
          >
            Quick ticket
          </button>
        </div>
        <ul className="openlist">
          {tabs.map((t) => (
            <li key={t.id}>
              <button onClick={() => reg.openRegister(t.id)}>
                <span>
                  <b>{t.table ? `Table ${t.table}${t.name ? ` · ${t.name}` : ''}` : t.name || t.area}</b>{' '}
                  <span className="muted">
                    {staffName(t.server)} · {t.guests}g
                  </span>
                </span>
                <span className="num">{formatCents(total(t))}</span>
              </button>
            </li>
          ))}
          {!tabs.length ? <li className="muted empty">No open tabs.</li> : null}
        </ul>
        <ul className="legend muted">
          {(Object.keys(COLOR_TEXT) as (keyof typeof COLOR_TEXT)[]).map((c) => (
            <li key={c}>
              <i className={`st-${c}`} /> {COLOR_TEXT[c]}
            </li>
          ))}
        </ul>
      </div>
      {prompt ? <GuestPrompt table={prompt.table} onClose={() => setPrompt(null)} /> : null}
    </div>
  );
}

function GuestPrompt(props: { table: FloorTable | null; onClose: () => void }) {
  const reg = useReg();
  const floor = reg.svc.floor();
  const t = props.table;
  const [n, setN] = useState<number | null>(t ? null : 1);
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [area, setArea] = useState('');
  const [joins, setJoins] = useState<string[]>([]);
  const [confirmShort, setConfirmShort] = useState(false);

  const free = floor.tables.filter((x) => x.id !== t?.id && !reg.svc.tableTab(x.id));
  const joined = [t?.id, ...joins].filter(Boolean) as string[];
  const capacity = joined.reduce((a, id) => a + (floor.tables.find((x) => x.id === id)?.max ?? 0), 0);
  const over = t && n != null && n > t.max;
  const short = over && n != null && capacity < n;

  const openIt = () => {
    if (!n || n < 1) return;
    if (!t && !area) return;
    if (over && short && !confirmShort) return setConfirmShort(true);
    const tab = reg.svc.openTab({
      tables: t ? (over && joins.length ? joined : [t.id]) : [],
      guests: n,
      server: reg.user,
      area: t ? t.area : area,
      name,
      notes,
    });
    props.onClose();
    reg.openRegister(tab.id);
  };

  return (
    <div className="modalbg" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={t ? `Table ${t.label}` : 'New tab'}>
        <h2>{t ? `Table ${t.label}` : 'New tab'}</h2>
        <p className="muted">{t ? `${t.area} · seats ${t.min}–${t.max} · layout ${t.std}` : 'Not on a table'}</p>
        {!t ? (
          <div className="chips">
            {[...floor.areas, 'Standing room'].map((a) => (
              <button key={a} className="chip" aria-pressed={area === a} onClick={() => setArea(a)}>
                {a}
              </button>
            ))}
          </div>
        ) : null}
        <label className="f">
          <span className="lbl">How many guests?</span>
          <div className="gquick">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((k) => (
              <button key={k} className="chip" aria-pressed={n === k} onClick={() => setN(k)}>
                {k}
              </button>
            ))}
          </div>
        </label>
        {t && n != null && n < t.min ? (
          <p className="note">Table {t.label} is set for {t.min}–{t.max}. A party of {n} is below that. You can still open the tab.</p>
        ) : null}
        {over ? (
          <div className="joinbox">
            <p className="note">
              Table {t!.label} seats up to {t!.max}. Pick the other tables this party will use ({capacity} of {n} seats
              {capacity >= (n ?? 0) ? ' ✓' : ''}), or seat them here anyway.
            </p>
            <div className="chips">
              {free.map((x) => (
                <button key={x.id} className="chip" aria-pressed={joins.includes(x.id)} onClick={() => setJoins((j) => (j.includes(x.id) ? j.filter((y) => y !== x.id) : [...j, x.id]))}>
                  {x.label} ({x.max})
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <label className="f">
          <span className="lbl">Tab name <span className="opt">optional</span></span>
          <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="e.g. Jeff" />
        </label>
        <label className="f">
          <span className="lbl">Notes <span className="opt">optional</span></span>
          <textarea value={notes} rows={2} maxLength={300} onChange={(e) => setNotes(e.target.value)} placeholder="Allergies, occasions, preferences" />
        </label>
        {confirmShort ? (
          <p className="warnbox" role="alert">
            These tables won't fit a party of {n} ({capacity} seats). Open anyway?
          </p>
        ) : null}
        <div className="row-btns">
          <button className="btn" onClick={props.onClose}>
            Cancel
          </button>
          {over && !joins.length ? (
            <button className="btn" onClick={() => { setJoins([]); setConfirmShort(true); }} hidden={confirmShort}>
              Seat anyway
            </button>
          ) : null}
          <button className="btn pub" disabled={!n || (!t && !area)} onClick={openIt}>
            {confirmShort ? 'Open tab anyway' : 'Open tab'}
          </button>
        </div>
      </div>
    </div>
  );
}
