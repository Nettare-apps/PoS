/**
 * Register domain tests (SPEC §8, §6 depletion, §14 ring-time happy hour).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryEventLog } from '../events/log';
import { seedLibrary } from '../library/seed';
import { isPour, type Pour } from '../engine/types';
import { lowestTable, seedFloor, tabColor } from './floor';
import { isSent, lineTotal, RegisterService } from './service';
import type { Line, Tab } from './types';

const lib = seedLibrary();
const bankNote = lib.products.find((p) => p.name === 'Bank Note 5yr Peated') as Pour;
const spritz = lib.products.find((p) => p.name === 'Spritz')!;
const burger = lib.products.find((p) => p.name === 'Burger')!;

function make(opts: { hhMenus?: Record<string, { type: 'off' | 'pct' | 'price'; value: number }>; at?: Date } = {}) {
  const library = structuredClone(lib);
  if (opts.hhMenus) library.settings.hh.menus = opts.hhMenus;
  let inv: Record<string, number> = { [bankNote.id]: 3 };
  let saved: { tabs: Tab[]; seq: number } | null = null;
  const log = new MemoryEventLog(() => opts.at ?? new Date('2026-11-02T20:00:00'));
  let n = 0;
  const svc = new RegisterService({
    published: () => library,
    log,
    loadTabs: () => saved,
    saveTabs: (s) => (saved = s),
    loadInv: () => ({ ...inv }),
    saveInv: (i) => (inv = i),
    clock: () => opts.at ?? new Date('2026-11-02T20:00:00'), // a Monday evening: no happy hour
    idgen: () => `id${n++}`,
  });
  return { svc, log, inv: () => inv };
}

const open = (svc: RegisterService) =>
  svc.openTab({ tables: ['15'], guests: 2, server: '1111', area: 'Dining Room' });

describe('ring-in', () => {
  it('rings a standard pour at the engine price and logs it', () => {
    const { svc, log } = make();
    const tab = open(svc);
    const r = svc.ringStd(tab.id, '1111', bankNote.id, 0)!;
    expect(r.line.price).toBe(600);
    expect(r.line.kind).toBe('std');
    expect(r.line.status).toBe('new');
    expect(log.ofType('ring_in')[0]?.data).toMatchObject({ price: 600, hh: false, hhWindow: false, basePrice: null });
  });

  it('keypad entries snap, pick, or ring custom with the typed entry recorded', () => {
    const { svc, log } = make();
    const tab = open(svc);
    expect(svc.ringCustom(tab.id, '1111', bankNote.id, 1, 'oz')).toMatchObject({ kind: 'rung' });
    const custom = svc.ringCustom(tab.id, '1111', bankNote.id, 1.5, 'oz');
    expect(custom).toMatchObject({ kind: 'rung' });
    if (custom.kind === 'rung') {
      expect(custom.result.line.price).toBe(900);
      expect(custom.result.line.entry).toBe(1.5);
      expect(custom.result.line.entryUnit).toBe('oz');
    }
    // the ring_in event records the typed entry (2026-10-27 decision on snapping/custom audit)
    expect(log.ofType('ring_in')[1]?.data).toMatchObject({ entry: 1.5, entryUnit: 'oz' });
    expect(svc.ringCustom(tab.id, '1111', bankNote.id, 0, 'oz').kind).toBe('invalid');
  });

  it('rings a menu item with its recipe depletion and whole-dollar price', () => {
    const { svc } = make();
    const tab = open(svc);
    const r = svc.ringItem(tab.id, '1111', spritz.id)!;
    expect(r.line.price % 100).toBe(0);
    expect(r.line.kind).toBe('item');
  });

  it('applies happy hour inside the window and asks near the end', () => {
    // Sunday 20:00, window 17:00-21:00; Cocktails 20% off
    const { svc } = make({ hhMenus: { Cocktails: { type: 'pct', value: 20 } }, at: new Date('2026-11-01T20:00:00') });
    const tab = open(svc);
    const r = svc.ringItem(tab.id, '1111', spritz.id)!;
    expect(r.line.hh).toBeTruthy();
    expect(r.line.hhWin).toBe(true);
    expect(r.line.basePrice).toBe(r.line.price / 0.8);
    expect(r.ask).toBeUndefined();

    // 20:58 → within 5 minutes of the end: priced at HH, with the prompt payload
    const near = make({ hhMenus: { Cocktails: { type: 'pct', value: 20 } }, at: new Date('2026-11-01T20:58:00') });
    const tab2 = open(near.svc);
    const r2 = near.svc.ringItem(tab2.id, '1111', spritz.id)!;
    expect(r2.ask).toBeTruthy();
    near.svc.answerHHPrompt(tab2.id, '1111', r2.line.id, 'regular', r2.ask!);
    const after = near.svc.tab(tab2.id)!.lines[0]!;
    expect(after.price).toBe(r2.ask!.basePrice);
    expect(after.hhAsked).toBe('regular');
    expect(near.log.ofType('hh_prompt')[0]?.data).toMatchObject({ choice: 'regular' });
  });

  it('repeat copies the line without seats and re-prices for the current time', () => {
    const { svc } = make();
    const tab = open(svc);
    const first = svc.ringStd(tab.id, '1111', bankNote.id, 0, 2)!;
    svc.setSeats(tab.id, '1111', first.line.id, [1, 2]);
    const copy = svc.repeat(tab.id, '1111')!;
    expect(copy.line.qty).toBe(2);
    expect(copy.line.seats).toEqual([]);
    expect(copy.line.repeatOf).toBe(first.line.id);
    expect(copy.line.status).toBe('new');
  });
});

describe('send, hold, fire, pending lock', () => {
  it('send fires uncoursed new items, holds unselected courses, fires selected held courses', () => {
    const { svc } = make();
    const tab = open(svc);
    const a = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line; // no course
    const b = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    const c = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    svc.setCourse(tab.id, '1111', b.id, 'c1');
    svc.setCourse(tab.id, '1111', c.id, 'c2');
    expect(svc.sendCourses(tab.id).sort()).toEqual(['c1', 'c2']);
    svc.send(tab.id, '1111', ['c1']);
    const get = (id: string) => svc.tab(tab.id)!.lines.find((l) => l.id === id)!;
    expect(get(a.id).status).toBe('fired');
    expect(get(b.id).status).toBe('fired');
    expect(get(c.id).status).toBe('held');
    // held course fires later
    svc.fireCourse(tab.id, '1111', 'c2');
    expect(get(c.id).status).toBe('fired');
  });

  it('held items without a course fire one at a time', () => {
    const { svc } = make();
    const tab = open(svc);
    const a = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    const b = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    svc.hold(tab.id, '1111');
    svc.fireLine(tab.id, '1111', a.id);
    expect(svc.tab(tab.id)!.lines.find((l) => l.id === a.id)!.status).toBe('fired');
    expect(svc.tab(tab.id)!.lines.find((l) => l.id === b.id)!.status).toBe('held');
  });

  it('pending = new and uncoursed; discard removes and logs them', () => {
    const { svc, log } = make();
    const tab = open(svc);
    svc.ringStd(tab.id, '1111', bankNote.id, 0);
    const coursed = svc.ringStd(tab.id, '1111', bankNote.id, 0)!.line;
    svc.setCourse(tab.id, '1111', coursed.id, 'c1');
    expect(svc.pendingLines(tab.id)).toHaveLength(1);
    svc.discardPending(tab.id, '1111');
    expect(svc.tab(tab.id)!.lines).toHaveLength(1);
    expect(log.ofType('discard_pending')).toHaveLength(1);
  });
});

describe('required modifiers (Q13: per-check)', () => {
  it('the Burger needs its temperature; a cocktail does not', () => {
    const { svc } = make();
    const tab = open(svc);
    const b = svc.ringItem(tab.id, '1111', burger.id)!.line;
    const s = svc.ringItem(tab.id, '1111', spritz.id)!.line;
    expect(svc.unmetRequired(b).map((g) => g.id)).toContain('temp');
    expect(svc.unmetRequired(s)).toHaveLength(0);
    // close is blocked until the burger's required groups are answered
    expect(svc.close(tab.id, '1111')).toHaveProperty('blocked');
  });
});

describe('close and depletion (SPEC §6)', () => {
  it('posts depletion at close, logs totals with server attribution, removes the tab', () => {
    const { svc, log, inv } = make();
    const tab = open(svc);
    svc.ringStd(tab.id, '1111', bankNote.id, 0, 2); // 2 × 1 oz
    svc.send(tab.id, '1111', []);
    const res = svc.close(tab.id, '2222'); // Morgan presses Close
    expect(res).toEqual({ closed: true });
    expect(inv()[bankNote.id]).toBeCloseTo(3 - (2 * 29.5735) / 750, 6);
    const ev = log.ofType('close_tab')[0]!;
    expect(ev.data).toMatchObject({ sub: 1200, total: 1200, server: '1111', area: 'Dining Room' });
    expect(ev.user).toBe('2222');
    expect(svc.tab(tab.id)).toBeUndefined();
  });

  it('open-ticket pours come off the live count immediately', () => {
    const { svc } = make();
    const tab = open(svc);
    expect(svc.remainingMl(bankNote.id)).toBeCloseTo(2250, 6);
    svc.ringStd(tab.id, '1111', bankNote.id, 0, 2);
    expect(svc.remainingMl(bankNote.id)).toBeCloseTo(2250 - 2 * 29.5735, 4);
  });
});

describe('floor', () => {
  it('seeds Nettare: 29 tables in 3 areas; table 17 seats 3-5 with a standard of 4', () => {
    const f = seedFloor();
    expect(f.tables).toHaveLength(29);
    expect(f.areas).toEqual(['Dining Room', 'Bar', "Chef's Counter"]);
    const t17 = f.tables.find((t) => t.id === '17')!;
    expect([t17.min, t17.std, t17.max]).toEqual([3, 4, 5]);
  });

  it('joined tables take the lowest table number; bar seats parse their digits', () => {
    const f = seedFloor();
    const label = (id: string) => f.tables.find((t) => t.id === id)!.label;
    expect(lowestTable(['15', '11'], label)).toBe('11');
    expect(lowestTable(['14', 'B3'], label)).toBe('B3'); // known quirk, flagged to Conner 2026-10-27
  });

  it('tab colours match the confirmed table (red = held, nothing on fire)', () => {
    const L = (status: Line['status']): Line => ({ status } as Line);
    expect(tabColor([])).toBe('green');
    expect(tabColor([L('new')])).toBe('green');
    expect(tabColor([L('fired')])).toBe('blue');
    expect(tabColor([L('held')])).toBe('red');
    expect(tabColor([L('done'), L('held')])).toBe('red');
    expect(tabColor([L('fired'), L('held')])).toBe('orange');
    expect(tabColor([L('done')])).toBe('grey');
    expect(tabColor([L('done'), L('new')])).toBe('green');
  });
});

describe('line math', () => {
  it('line total = (price + mods) × qty, in cents', () => {
    const l = { price: 1600, qty: 2, part: 1, mods: [{ price: 400 }] } as unknown as Line;
    expect(lineTotal(l)).toBe(4000);
    expect(isSent({ status: 'new' } as Line)).toBe(false);
    expect(isSent({ status: 'done' } as Line)).toBe(true);
  });
});
