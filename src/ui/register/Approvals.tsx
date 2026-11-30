/**
 * The manager approval queue (SPEC §10): each request shows the tab, items,
 * reason, who asked and how long ago, with Approve, Deny and Approve all.
 */
import { formatCents } from '../../engine/money';
import { lineGross } from '../../register/service';
import { staffName } from '../../register/staff';
import { useReg } from './ctx';

export function ApprovalsModal(props: { onClose: () => void }) {
  const reg = useReg();
  const requests = reg.svc.requests;
  const ago = (at: string) => {
    const m = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 60000));
    return m < 1 ? 'just now' : `${m} min ago`;
  };
  const decide = (id: string, approve: boolean) => {
    reg.svc.decideRequest(reg.user, id, approve);
    reg.bump();
    if (reg.svc.requests.length === 0) props.onClose();
  };

  return (
    <div className="modalbg" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Pending removals">
        <h2>Pending removals</h2>
        <p className="muted">{requests.length ? `${requests.length} waiting` : 'Nothing waiting.'}</p>
        <ul className="reqlist">
          {requests.map((q) => {
            const tab = reg.svc.tab(q.tabId);
            const lines = q.lineIds.map((id) => tab?.lines.find((l) => l.id === id)).filter((l) => !!l);
            return (
              <li key={q.id}>
                <div>
                  <b>
                    {q.kind === 'discount' ? (q.pct ? `Discount · ${q.pct}%` : `Discount · ${formatCents(q.amt ?? 0)}`) : q.kind === 'comp' ? 'Comp' : 'Void'}
                  </b>{' '}
                  <span className="muted">
                    {tab ? (tab.table ? `Table ${tab.table}` : tab.name || tab.area) : 'Closed tab'} · {q.reason}
                    {q.note ? ` · “${q.note}”` : ''} · {staffName(q.by)}, {ago(q.at)}
                  </span>
                  <div className="muted">
                    {q.scope === 'check'
                      ? `whole check · ${tab ? formatCents(tab.lines.reduce((a, l) => a + lineGross(l), 0)) : ''}`
                      : lines.map((l) => `${reg.svc.product(l.pid)?.name ?? l.pid} ${l.label} ${formatCents(lineGross(l))}`).join(' · ') || 'items no longer on the check'}
                  </div>
                </div>
                <span className="row-btns">
                  <button className="btn sm" onClick={() => decide(q.id, false)}>
                    Deny
                  </button>
                  <button className="btn sm pub" onClick={() => decide(q.id, true)}>
                    Approve
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
        <div className="row-btns">
          {requests.length > 1 ? (
            <button className="btn" onClick={() => { for (const q of reg.svc.requests.slice()) reg.svc.decideRequest(reg.user, q.id, true); reg.bump(); props.onClose(); }}>
              Approve all removals
            </button>
          ) : null}
          <button className="btn" onClick={props.onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
