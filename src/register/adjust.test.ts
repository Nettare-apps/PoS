/** Removals and approvals (SPEC §10): void never made, comp depletes, pending blocks close. */
import { describe, expect, it } from 'vitest';
import { MemoryEventLog } from '../events/log';
import { seedLibrary } from '../library/seed';
import type { Pour } from '../engine/types';
import { allocate, lineTotal, RegisterService } from './service';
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

  it('check-level discounts skip own-adjusted items; comps take the remainder; attribution sums exactly', () => {
    const { svc, tab, log } = make();
    const a = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line; // $6
    svc.ringStd(tab.id, '1111', bankNote.id, 0); // $6
    svc.ringStd(tab.id, '1111', bankNote.id, 0); // $6
    // give one item its own 50% discount, then a 10% check discount
    svc.applyRemoval(tab.id, '2222', a.id, { kind: 'discount', reason: 'Promo', pct: 50 }, '2222', 'self');
    expect(svc.applyCheckRemoval(tab.id, '2222', { kind: 'discount', reason: 'Promo', pct: 10 }, '2222', 'self')).toBe(true);
    // eligible base = the two untouched $6 lines = $12 → off $1.20
    expect(svc.checkTotals(tab.id)).toMatchObject({ sub: 1500, off: 120, total: 1380 });
    svc.close(tab.id, '2222');
    const attr = log.ofType('close_tab')[0]!.data['attribution'] as { own: unknown; check: { off: number } | null }[];
    expect(attr[0]!.check).toBeNull(); // own-discounted line skipped
    expect((attr[1]!.check?.off ?? 0) + (attr[2]!.check?.off ?? 0)).toBe(120);
    // whole-check comp takes whatever is left on every item, own discounts included
    const second = make();
    const x = second.svc.ringStd(second.tab.id, '1111', bankNote.id, 0)!.line;
    second.svc.ringStd(second.tab.id, '1111', bankNote.id, 0);
    second.svc.applyRemoval(second.tab.id, '2222', x.id, { kind: 'discount', reason: 'Promo', pct: 50 }, '2222', 'self');
    second.svc.applyCheckRemoval(second.tab.id, '2222', { kind: 'comp', reason: 'Manager guest' }, '2222', 'self');
    expect(second.svc.checkTotals(second.tab.id)).toMatchObject({ sub: 900, off: 900, total: 0 });
  });

  it('a pending check request blocks close; approve applies it, and anyone can cancel', () => {
    const { svc, tab } = make();
    svc.ringStd(tab.id, '1111', bankNote.id, 0);
    svc.requestCheckRemoval(tab.id, '1111', { kind: 'discount', reason: 'Service recovery', amt: 200 });
    expect(svc.pendingRemovals(tab.id)).toBe(1);
    expect(svc.close(tab.id, '1111')).toHaveProperty('blocked');
    svc.decideRequest('2222', svc.requests[0]!.id, true);
    expect(svc.checkTotals(tab.id)).toMatchObject({ off: 200, total: 400 });
    svc.undoCheckRemoval('2222', tab.id);
    expect(svc.checkTotals(tab.id).off).toBe(0);
    svc.requestCheckRemoval(tab.id, '1111', { kind: 'comp', reason: 'Walkout' });
    svc.cancelRequest('3333', svc.requests[0]!.id);
    expect(svc.pendingRemovals(tab.id)).toBe(0);
  });

  it('allocate splits to whole cents that sum exactly (Conner’s $10-over-three example)', () => {
    expect(allocate(1000, [1000, 1000, 1000])).toEqual([334, 333, 333]);
    expect(allocate(1000, [1000, 1000, 1000]).reduce((a, b) => a + b, 0)).toBe(1000);
    expect(allocate(120, [600, 600])).toEqual([60, 60]);
    expect(allocate(0, [1, 2])).toEqual([0, 0]);
    expect(allocate(100, [0, 0])).toEqual([0, 0]);
  });

  it('tab details edit mid-meal: name, notes, guests, capacity', () => {
    const { svc, tab, log } = make();
    svc.editTab(tab.id, '1111', { name: 'Jeff', notes: 'Birthday' });
    expect(svc.tab(tab.id)).toMatchObject({ name: 'Jeff', notes: 'Birthday' });
    svc.setGuests(tab.id, '1111', 4);
    expect(svc.tab(tab.id)!.guests).toBe(4);
    expect(log.ofType('tab_edit')).toHaveLength(1);
    expect(log.ofType('guest_change')[0]?.data).toMatchObject({ from: 2, to: 4 });
    expect(svc.tabCapacity(tab.id)).toBe(2); // table 15 seats up to 2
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
