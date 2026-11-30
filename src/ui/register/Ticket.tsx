/**
 * The ticket (SPEC §8): lines, the modifier/seats/course screen, send/hold/
 * fire with the course prompt, the KDS-test fulfil, totals and Close.
 * One check per tab in milestone 2 — splitting is milestone 3.
 */
import { useEffect, useState } from 'react';
import { formatCents } from '../../engine/money';
import { isSent, lineGross, lineTotal, modsTotal } from '../../register/service';
import { isManager } from '../../register/staff';
import type { Line } from '../../register/types';
import { staffName } from '../ctx';
import { useReg } from './ctx';
import { RemoveFlow } from './RemoveFlow';

export function Ticket(props: { autoOpenLine?: string | null; onAutoOpened?: () => void } = {}) {
  const reg = useReg();
  const tab = reg.svc.tab(reg.activeTab!);
  const [selLine, setSelLine] = useState<string | null>(null);
  const [modsFor, setModsFor] = useState<string | null>(null);
  useEffect(() => {
    if (props.autoOpenLine) {
      setModsFor(props.autoOpenLine);
      setSelLine(props.autoOpenLine);
      props.onAutoOpened?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.autoOpenLine]);
  const [coursePrompt, setCoursePrompt] = useState<null | { mode: 'send' | 'stay'; courses: string[]; sel: string[] }>(null);
  const [closeNote, setCloseNote] = useState('');
  const [removeFor, setRemoveFor] = useState<string | null>(null);
  if (!tab) return null;
  const t = reg.svc.checkTotals(tab.id);
  const heldCourses = [...new Set(tab.lines.filter((l) => l.status === 'held' && l.course).map((l) => l.course!))];
  const heldLoose = tab.lines.filter((l) => l.status === 'held' && !l.course);
  const firedCount = tab.lines.filter((l) => l.status === 'fired').length;

  const startSend = (mode: 'send' | 'stay') => {
    const courses = reg.svc.sendCourses(tab.id);
    if (courses.length) setCoursePrompt({ mode, courses, sel: [courses[0]!] });
    else finishSend(mode, []);
  };
  const finishSend = (mode: 'send' | 'stay', sel: string[]) => {
    reg.svc.send(tab.id, reg.user, sel);
    setCoursePrompt(null);
    reg.bump();
    if (mode === 'send') reg.toFloor();
  };
  const close = () => {
    const res = reg.svc.close(tab.id, reg.user);
    if ('blocked' in res) setCloseNote(res.blocked);
    else {
      reg.bump();
      reg.toFloor();
    }
  };

  const modsLine = modsFor ? tab.lines.find((l) => l.id === modsFor) : null;

  return (
    <div className="ticket">
      <div className="ph">
        <button className="btn sm tofloor" onClick={reg.toFloor}>
          ← Floor
        </button>
        <h2>{tab.table ? `Table ${tab.table}${tab.name ? ` · ${tab.name}` : ''}` : tab.name || tab.area}</h2>
      </div>
      <p className="muted tmeta">
        {staffName(tab.server)} · {tab.guests} guest{tab.guests === 1 ? '' : 's'} · {tab.area} · {tab.lines.length} item{tab.lines.length === 1 ? '' : 's'}
      </p>
      {tab.notes ? (
        <p className="tnote">
          <span className="lbl">Notes</span> {tab.notes}
        </p>
      ) : null}
      {modsLine ? (
        <ModsScreen
          line={modsLine}
          tab={tab.id}
          // N = the table's standard layout, or the party size if larger (SPEC §8)
          guests={Math.max(tab.guests, ...tab.tables.map((id) => reg.svc.floor().tables.find((t) => t.id === id)?.std ?? 0))}
          onDone={() => setModsFor(null)}
          onRemove={() => setRemoveFor(modsLine.id)}
        />
      ) : (
        <>
          <ul className="lines">
            {tab.lines.map((l) => (
              <li key={l.id} className={selLine === l.id ? 'sel' : ''}>
                <button className="lmain" onClick={() => { setSelLine(l.id === selLine ? null : l.id); setModsFor(l.id); }}>
                  <span>
                    {l.qty > 1 ? `${l.qty} × ` : ''}
                    {productName(l, reg)} <span className="muted">{l.label}</span>
                    {l.hh ? <span className="badge qe">HH</span> : null}
                    {l.status !== 'new' ? <span className={`badge st${l.status}`}>{l.status}</span> : null}
                    {l.adj?.state === 'pending' ? <span className="badge rv">{l.adj.kind} pending</span> : null}
                    {l.adj?.state === 'applied' ? <span className="badge stheld">{l.adj.kind === 'discount' ? (l.adj.pct ? `${l.adj.pct}% off` : `${formatCents(l.adj.amt ?? 0)} off`) : l.adj.kind === 'comp' ? 'comped' : 'voided'}</span> : null}
                  </span>
                  <span className="num">
                    {l.adj?.state === 'applied' ? <s className="muted">{formatCents(lineGross(l))}</s> : null} {formatCents(lineTotal(l))}
                  </span>
                </button>
                {(l.seats.length || l.course || l.mods.length || l.adjDenied) ? (
                  <span className="lsub muted">
                    {l.seats.length ? `Seats ${l.seats.join(', ')} · ` : ''}
                    {l.course ? `${courseName(l.course, reg)} · ` : ''}
                    {l.mods.map((m) => m.name).join(', ')}
                    {modsTotal(l) ? ` (+${formatCents(modsTotal(l))})` : ''}
                    {l.adjDenied ? ` ${l.adjDenied.kind} denied by ${staffName(l.adjDenied.by)}` : ''}
                  </span>
                ) : null}
              </li>
            ))}
            {!tab.lines.length ? <li className="muted empty">Pick a product, then a size.</li> : null}
          </ul>
          <p className="note" role="status">{closeNote}</p>
          <div className="sendbar">
            <button className="btn" disabled={!tab.lines.some((l) => l.status === 'new')} onClick={() => startSend('send')}>
              Send
            </button>
            <button className="btn" disabled={!tab.lines.some((l) => l.status === 'new')} onClick={() => startSend('stay')}>
              Stay
            </button>
            <button className="btn" disabled={!tab.lines.some((l) => l.status === 'new')} onClick={() => { reg.svc.hold(tab.id, reg.user); reg.bump(); }}>
              Hold
            </button>
            {heldCourses.map((c) => (
              <button key={c} className="btn" onClick={() => { reg.svc.fireCourse(tab.id, reg.user, c); reg.bump(); }}>
                Fire {courseName(c, reg)}
              </button>
            ))}
            {heldLoose.length && selLine && heldLoose.some((l) => l.id === selLine) ? (
              <button className="btn" onClick={() => { reg.svc.fireLine(tab.id, reg.user, selLine); reg.bump(); }}>
                Fire selected item
              </button>
            ) : null}
            {firedCount ? (
              <button className="btn" title="KDS test" onClick={() => { reg.svc.fulfil(tab.id, reg.user); reg.bump(); }}>
                Fulfil all sent {firedCount}
              </button>
            ) : null}
          </div>
          {heldLoose.length ? <p className="muted hint">Held items without a course fire one at a time: select the item, then Fire selected item.</p> : null}
          <div className="tfoot">
            <span className="muted">Theoretical cost {formatCents(t.cost)}{t.pourPct != null ? ` · Pour cost ${t.pourPct.toFixed(1)}%` : ''}</span>
            <span className="num big">{formatCents(t.total)}</span>
            <button className="btn pub" disabled={!tab.lines.length} onClick={close}>
              Close
            </button>
          </div>
        </>
      )}
      {removeFor ? (
        <RemoveFlow
          line={tab.lines.find((l) => l.id === removeFor)!}
          name={productName(tab.lines.find((l) => l.id === removeFor)!, reg)}
          onClose={(changed) => {
            setRemoveFor(null);
            if (changed) {
              setModsFor(null);
              reg.bump();
            }
          }}
        />
      ) : null}
      {coursePrompt ? (
        <div className="modalbg">
          <div className="modal" role="dialog" aria-modal="true">
            <h2>Which courses go now?</h2>
            <p className="muted">The rest stay held until you fire them.</p>
            <div className="chips">
              {coursePrompt.courses.map((c) => (
                <button key={c} className="chip" aria-pressed={coursePrompt.sel.includes(c)} onClick={() => setCoursePrompt((cp) => cp && { ...cp, sel: cp.sel.includes(c) ? cp.sel.filter((x) => x !== c) : [...cp.sel, c] })}>
                  {courseName(c, reg)}
                </button>
              ))}
            </div>
            <div className="row-btns">
              <button className="btn" onClick={() => setCoursePrompt(null)}>
                Cancel
              </button>
              <button className="btn pub" onClick={() => finishSend(coursePrompt.mode, coursePrompt.sel)}>
                {coursePrompt.mode === 'send' ? 'Send' : 'Send and stay'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function productName(l: Line, reg: ReturnType<typeof useReg>): string {
  return reg.svc.product(l.pid)?.name ?? l.pid;
}

function courseName(id: string, reg: ReturnType<typeof useReg>): string {
  return reg.svc.courseGroup()?.items.find((i) => i.id === id)?.name ?? id;
}

/** Full-page modifier screen: Seats, Course, then groups by rule (SPEC §8). */
function ModsScreen(props: { line: Line; tab: string; guests: number; onDone: () => void; onRemove: () => void }) {
  const reg = useReg();
  const l = props.line;
  const p = reg.svc.product(l.pid);
  const groups = p ? reg.svc.effectiveGroups(p) : [];
  const unmet = reg.svc.unmetRequired(l);
  const frozen = isSent(l);
  const order = { required: 0, force: 1, optional: 2 } as const;
  const sorted = groups.slice().sort((a, b) => {
    const kindRank = (g: typeof a) => (g.group.kind === 'seat' ? 0 : g.group.kind === 'course' ? 1 : 2);
    return kindRank(a) - kindRank(b) || order[a.rule] - order[b.rule];
  });
  const seats = Math.max(props.guests, ...l.seats.filter((s): s is number => s !== 'share'));

  return (
    <div className="modscreen">
      {l.adj ? (
        <section className="fs adjinfo">
          <h3>
            {l.adj.kind === 'discount' ? (l.adj.pct ? `${l.adj.pct}% discount` : `${formatCents(l.adj.amt ?? 0)} discount`) : l.adj.kind === 'comp' ? 'Comped' : 'Voided'}
            {l.adj.state === 'pending' ? ' · pending' : ''}
          </h3>
          <p className="muted">
            {l.adj.reason}
            {l.adj.note ? ` · “${l.adj.note}”` : ''} · asked by {staffName(l.adj.by)}
            {l.adj.approvedBy ? ` · approved by ${staffName(l.adj.approvedBy)}` : ' · waiting on a manager'}
          </p>
          {l.adj.state === 'pending' ? (
            <button className="btn sm" onClick={() => { reg.svc.cancelRequest(reg.user, l.adj!.reqId!); reg.bump(); }}>
              Cancel request
            </button>
          ) : isManager(reg.user) ? (
            <button className="btn sm" onClick={() => { reg.svc.undoRemoval(reg.user, props.tab, l.id); reg.bump(); props.onDone(); }}>
              Undo
            </button>
          ) : null}
        </section>
      ) : null}
      {frozen && !l.adj ? <p className="note">Changes to a sent item go through a removal — use Remove below.</p> : null}
      {sorted.map(({ group, rule }) => (
        <section key={group.id} className="fs">
          <h3>
            {group.name} <span className="muted">{rule === 'required' ? 'required' : rule === 'force' ? 'shown automatically' : 'optional'}</span>
          </h3>
          {group.kind === 'seat' ? (
            <div className="chips">
              <button className="chip" disabled={frozen} aria-pressed={l.seats.includes('share')} onClick={() => { reg.svc.setSeats(props.tab, reg.user, l.id, l.seats.includes('share') ? [] : ['share']); reg.bump(); }}>
                Share (table)
              </button>
              {Array.from({ length: seats }, (_, i) => i + 1).map((n) => (
                <button key={n} className="chip" disabled={frozen} aria-pressed={l.seats.includes(n)} onClick={() => { const next = l.seats.includes(n) ? l.seats.filter((s) => s !== n) : [...l.seats.filter((s) => s !== 'share'), n]; reg.svc.setSeats(props.tab, reg.user, l.id, next); reg.bump(); }}>
                  Seat {n}
                </button>
              ))}
            </div>
          ) : group.kind === 'course' ? (
            <div className="chips">
              {group.items.map((c) => (
                <button key={c.id} className="chip" disabled={frozen} aria-pressed={l.course === c.id} onClick={() => { reg.svc.setCourse(props.tab, reg.user, l.id, l.course === c.id ? null : c.id); reg.bump(); }}>
                  {c.name}
                </button>
              ))}
            </div>
          ) : (
            <div className="chips">
              {group.items.map((it) => (
                <button key={it.id} className="chip" disabled={frozen} aria-pressed={l.mods.some((m) => m.gid === group.id && m.id === it.id)} onClick={() => { reg.svc.toggleMod(props.tab, reg.user, l.id, group, it.id); reg.bump(); }}>
                  {it.name}
                  {it.price ? ` +${formatCents(it.price)}` : ''}
                </button>
              ))}
            </div>
          )}
        </section>
      ))}
      <div className="row-btns">
        {!l.adj ? (
          <button className="btn danger" onClick={props.onRemove}>
            Remove…
          </button>
        ) : null}
        <button className="btn pub" disabled={unmet.length > 0} title={unmet.length ? `Answer: ${unmet.map((g) => g.name).join(', ')}` : ''} onClick={props.onDone}>
          Done{unmet.length ? ` (${unmet.map((g) => g.name).join(', ')} required)` : ''}
        </button>
      </div>
    </div>
  );
}
