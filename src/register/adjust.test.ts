/** Removals and approvals (SPEC §10): void never made, comp depletes, pending blocks close. */
import { describe, expect, it } from 'vitest';
import { MemoryEventLog } from '../events/log';
import { seedLibrary } from '../library/seed';
import type { Pour } from '../engine/types';
import { lineTotal, RegisterService } from './service';
import type { Tab } from './types';

const lib = seedLibrary();
const bankNote = lib.products.find((p) => p.name === 'Bank Note 5yr Peated') as Pour;

function make() {
  let inv: Record<string, number> = { [bankNote.id]: 3 };
  let saved: { tabs: Tab[]; seq: number } | null = null;
  const log = new MemoryEventLog(() => new Date('2026-11-30T20:00:00'));
  let n = 0;
  const svc = new RegisterService({
    published: () => lib,
    log,
    loadTabs: () => saved,
    saveTabs: (s) => (saved = s),
    loadInv: () => ({ ...inv }),
    saveInv: (i) => (inv = i),
    clock: () => new Date('2026-11-30T20:00:00'),
    idgen: () => `id${n++}`,
  });
  const tab = svc.openTab({ tables: ['15'], guests: 2, server: '1111', area: 'Dining Room' });
  return { svc, log, tab, inv: () => inv };
}

describe('remove options and delete', () => {
  it('unsent offers delete/discount/comp; sent offers discount/comp/void', () => {
    const { svc, tab, log } = make();
    const l = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    expect(svc.removeOptions(l)).toEqual(['delete', 'discount', 'comp']);
    svc.send(tab.id, '1111', []);
    expect(svc.removeOptions(svc.tab(tab.id)!.lines[0]!)).toEqual(['discount', 'comp', 'void']);
    // delete only works on unsent lines
    svc.deleteUnsent(tab.id, '1111', l.id);
    expect(svc.tab(tab.id)!.lines).toHaveLength(1);
    const l2 = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    svc.deleteUnsent(tab.id, '1111', l2.id);
    expect(svc.tab(tab.id)!.lines).toHaveLength(1);
    expect(log.ofType('remove_unsent')).toHaveLength(1);
  });
});

describe('manager applies directly', () => {
  it('a comp zeroes the line but still depletes at close; staff cannot self-apply', () => {
    const { svc, tab, inv, log } = make();
    const l = svc.ringStd(tab.id, '1111', bankNote.id, 0, 2)!.line; // 2 × $6
    svc.send(tab.id, '1111', []);
    expect(svc.applyRemoval(tab.id, '1111', l.id, { kind: 'comp', reason: 'Staff drink' }, '1111', 'self')).toBe(false);
    expect(svc.applyRemoval(tab.id, '1111', l.id, { kind: 'comp', reason: 'Staff drink' }, '2222', 'code')).toBe(true);
    const after = svc.tab(tab.id)!.lines[0]!;
    expect(lineTotal(after)).toBe(0);
    expect(svc.checkTotals(tab.id).total).toBe(0);
    expect(log.ofType('adjust_comp')[0]?.data).toMatchObject({ how: 'code', approvedBy: '2222' });
    svc.close(tab.id, '1111');
    expect(inv()[bankNote.id]).toBeCloseTo(3 - (2 * 29.5735) / 750, 6); // comped drinks were made
    const ev = log.ofType('close_tab')[0]!;
    expect(ev.data).toMatchObject({ sub: 1200, off: 1200, total: 0 });
    expect((ev.data['attribution'] as { own: { kind: string; off: number } }[])[0]!.own).toMatchObject({ kind: 'comp', off: 1200 });
  });

  it('a void zeroes the line and never depletes or counts as cost', () => {
    const { svc, tab, inv } = make();
    const l = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    svc.send(tab.id, '1111', []);
    svc.applyRemoval(tab.id, '2222', l.id, { kind: 'void', reason: 'Rung in error' }, '2222', 'self');
    expect(svc.checkTotals(tab.id).total).toBe(0);
    expect(svc.checkTotals(tab.id).cost).toBe(0);
    expect(svc.remainingMl(bankNote.id)).toBeCloseTo(2250, 4); // back in the live count
    svc.close(tab.id, '1111');
    expect(inv()[bankNote.id]).toBe(3); // never made, never depleted
  });

  it('percent and dollar discounts round per line and cap at the gross', () => {
    const { svc, tab } = make();
    const l = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line; // $6
    svc.applyRemoval(tab.id, '2222', l.id, { kind: 'discount', reason: 'Promo', pct: 15 }, '2222', 'self');
    expect(svc.checkTotals(tab.id).total).toBe(510); // 600 − round(90)
    svc.undoRemoval('2222', tab.id, l.id);
    expect(svc.checkTotals(tab.id).total).toBe(600);
    svc.applyRemoval(tab.id, '2222', l.id, { kind: 'discount', reason: 'Promo', amt: 10000 }, '2222', 'self');
    expect(svc.checkTotals(tab.id).total).toBe(0); // $100 off a $6 pour caps at $6
  });
});

describe('the approval queue', () => {
  it('request keeps full price and blocks close; approve applies; deny leaves the note', () => {
    const { svc, tab, log } = make();
    const a = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    const b = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    svc.send(tab.id, '1111', []);
    svc.requestRemoval(tab.id, '1111', a.id, { kind: 'discount', reason: 'Service recovery', pct: 10 });
    svc.requestRemoval(tab.id, '1111', b.id, { kind: 'comp', reason: 'Quality / sent back' });
    expect(svc.checkTotals(tab.id).total).toBe(1200); // pending = full price
    expect(svc.pendingRemovals(tab.id)).toBe(2);
    expect(svc.close(tab.id, '1111')).toMatchObject({ blocked: expect.stringContaining('waiting on a manager') });
    expect(log.ofType('close_blocked_pending')).toHaveLength(1);
    // staff cannot decide
    svc.decideRequest('1111', svc.requests[0]!.id, true);
    expect(svc.requests).toHaveLength(2);
    // manager approves one, denies the other
    svc.decideRequest('2222', svc.requests[0]!.id, true);
    svc.decideRequest('2222', svc.requests[0]!.id, false);
    expect(svc.requests).toHaveLength(0);
    const lines = svc.tab(tab.id)!.lines;
    expect(lineTotal(lines[0]!)).toBe(540);
    expect(lines[1]!.adj).toBeUndefined();
    expect(lines[1]!.adjDenied).toMatchObject({ kind: 'comp', by: '2222' });
    expect(log.ofType('adjust_approve')[0]?.data).toMatchObject({ requestedBy: '1111' });
    const detail = log.ofType('adjust_approve')[0]?.data['lines'] as { off: number }[];
    expect(detail[0]!.off).toBe(60);
    expect(svc.close(tab.id, '1111')).toEqual({ closed: true });
  });

  it('anyone can cancel a pending request', () => {
    const { svc, tab, log } = make();
    const l = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    svc.requestRemoval(tab.id, '1111', l.id, { kind: 'comp', reason: 'Walkout' });
    svc.cancelRequest('5555', svc.requests[0]!.id);
    expect(svc.requests).toHaveLength(0);
    expect(svc.tab(tab.id)!.lines[0]!.adj).toBeUndefined();
    expect(log.ofType('adjust_request_cancel')).toHaveLength(1);
  });

  it('an approved void on a never-sent line comes off the check entirely', () => {
    const { svc, tab } = make();
    const l = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    svc.hold(tab.id, '1111'); // held = not sent
    svc.requestRemoval(tab.id, '1111', l.id, { kind: 'void', reason: 'Rung in error' });
    svc.decideRequest('2222', svc.requests[0]!.id, true);
    expect(svc.tab(tab.id)!.lines).toHaveLength(0);
  });
});
