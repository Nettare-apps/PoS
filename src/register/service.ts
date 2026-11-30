/**
 * The register domain (SPEC §8, §9 close, §13 sign-in): tabs, ring-in, the
 * line lifecycle (new → held/fired → done), the pending lock, sending by
 * course, and closing with depletion. Pure TS over the engine; the UI stays
 * thin. Splits, removals and approvals land in milestone 3.
 *
 * Reads prices ONLY from the published library.
 */
import { customQuote, itemCost, resolveCustomRing, stdQuote } from '../engine/pricing';
import { hhApply, localTimeOf, type HHQuote } from '../engine/happyHour';
import { formatCents, type Cents } from '../engine/money';
import { isItem, isPour, type Product, type Serving } from '../engine/types';
import type { VolumeUnit } from '../engine/units';
import type { EventLog } from '../events/log';
import type { LibraryData, ModAssignment, ModGroup } from '../library/types';
import { lowestTable, seedFloor } from './floor';
import type { Floor, Line, LineStatus, Tab } from './types';

export interface RegisterPorts {
  published: () => LibraryData;
  log: EventLog;
  loadTabs: () => { tabs: Tab[]; seq: number } | null;
  saveTabs: (state: { tabs: Tab[]; seq: number }) => void;
  loadInv: () => Record<string, number>;
  saveInv: (inv: Record<string, number>) => void;
  clock?: () => Date;
  idgen?: () => string;
}

export interface RingResult {
  line: Line;
  /** present when the ring landed within 5 minutes of the happy-hour window's end */
  ask?: HHQuote['ask'];
}

export class RegisterService {
  tabs: Tab[];
  private seq: number;
  private clock: () => Date;
  private newId: () => string;

  constructor(private ports: RegisterPorts) {
    const stored = ports.loadTabs();
    this.tabs = stored?.tabs ?? [];
    this.seq = stored?.seq ?? 0;
    this.clock = ports.clock ?? (() => new Date());
    let n = 0;
    this.newId = ports.idgen ?? (() => `${Date.now().toString(36)}${(n++).toString(36)}x${Math.floor(Math.random() * 1296).toString(36)}`);
  }

  private persist() {
    this.ports.saveTabs({ tabs: this.tabs, seq: this.seq });
  }

  private lib() {
    return this.ports.published();
  }

  product(pid: string): Product | undefined {
    return this.lib().products.find((p) => p.id === pid);
  }

  tab(id: string): Tab | undefined {
    return this.tabs.find((t) => t.id === id);
  }

  // ---- floor ----

  floor(): Floor {
    return seedFloor();
  }

  tableTab(tableId: string): Tab | undefined {
    return this.tabs.find((t) => t.tables.includes(tableId));
  }

  /** Open a tab on tables (empty = no table; SPEC §11 requires an area then). */
  openTab(opts: {
    tables: string[];
    guests: number;
    server: string;
    area: string;
    name?: string;
    notes?: string;
    allergies?: Tab['allergies'];
  }): Tab {
    const f = this.floor();
    const main = lowestTable(opts.tables, (id) => f.tables.find((t) => t.id === id)?.label ?? id);
    const chk = { id: this.newId(), label: 'Check 1' };
    const tab: Tab = {
      id: 't' + this.newId(),
      no: ++this.seq,
      server: opts.server,
      tables: opts.tables.slice(),
      table: main,
      guests: opts.guests,
      area: main ? (f.tables.find((t) => t.id === main)?.area ?? opts.area) : opts.area,
      name: (opts.name ?? '').trim(),
      notes: (opts.notes ?? '').trim(),
      allergies: opts.allergies?.slice() ?? [],
      checks: [chk],
      cur: chk.id,
      lines: [],
      openedAt: this.now(),
    };
    this.tabs.push(tab);
    this.persist();
    this.ports.log.append('open_tab', { user: opts.server, tab: tab.id }, {
      tables: tab.tables,
      table: tab.table,
      guests: tab.guests,
      area: tab.area,
      name: tab.name || null,
      hasNotes: !!tab.notes,
      allergies: tab.allergies.length,
    });
    return tab;
  }

  private now() {
    return this.clock().toISOString();
  }

  // ---- ring-in ----

  private hh(p: Product, base: Cents) {
    const s = this.lib().settings;
    return hhApply(s.hh, s.parents, p, base, localTimeOf(this.clock()));
  }

  private addLine(tab: Tab, user: string, partial: Omit<Line, 'id' | 'qty' | 'part' | 'mods' | 'seats' | 'course' | 'status' | 'at' | 'chk' | 'deplete'> & { deplete?: Line['deplete'] }, qty: number): RingResult {
    const p = this.product(partial.pid);
    const q = p ? this.hh(p, partial.price) : undefined;
    const line: Line = {
      ...partial,
      deplete: partial.deplete ?? [],
      id: 'l' + this.newId(),
      qty,
      part: 1,
      mods: [],
      seats: [],
      course: null,
      status: 'new',
      at: this.now(),
      chk: tab.cur,
      ...(q && q.hh ? { hh: q.hh } : {}),
      ...(q && q.base != null ? { basePrice: q.base } : {}),
      ...(q && q.inWindow ? { hhWin: true } : {}),
    };
    if (q) line.price = q.price;
    tab.lines.push(line);
    this.persist();
    this.ports.log.append('ring_in', { user, tab: tab.id }, {
      pid: line.pid,
      line: line.label,
      ml: Math.round(line.ml * 10) / 10,
      price: line.price,
      kind: line.kind,
      qty: line.qty,
      repeat: !!line.repeatOf,
      hh: !!line.hh,
      hhWindow: !!line.hhWin,
      basePrice: line.basePrice ?? null,
      ...(line.entry != null ? { entry: line.entry, entryUnit: line.entryUnit } : {}),
    });
    return { line, ask: q?.ask };
  }

  /** Ring a standard pour button. */
  ringStd(tabId: string, user: string, pid: string, servingIndex: number, qty = 1): RingResult | null {
    const tab = this.tab(tabId);
    const p = this.product(pid);
    if (!tab || !p || !isPour(p)) return null;
    const s = p.servings[servingIndex];
    if (!s) return null;
    const q = stdQuote(p, s);
    if (q.price == null || q.price <= 0) return null;
    return this.addLine(tab, user, {
      pid,
      label: servingLabel(s),
      ml: q.ml,
      price: q.price,
      cost: q.cost ?? 0,
      kind: 'std',
    }, qty);
  }

  /** Ring a keypad entry: snaps to a standard, asks on several matches, or rings custom. */
  ringCustom(tabId: string, user: string, pid: string, entry: number, unit: VolumeUnit, qty = 1):
    | { kind: 'rung'; result: RingResult }
    | { kind: 'pick'; indices: number[] }
    | { kind: 'invalid' } {
    const tab = this.tab(tabId);
    const p = this.product(pid);
    if (!tab || !p || !isPour(p)) return { kind: 'invalid' };
    const res = resolveCustomRing(p, entry, unit);
    if (res.kind === 'invalid') return { kind: 'invalid' };
    if (res.kind === 'pick') return { kind: 'pick', indices: res.matches.map((m) => m.index) };
    if (res.kind === 'std') {
      const rung = this.ringStd(tabId, user, pid, res.match.index, qty);
      return rung ? { kind: 'rung', result: rung } : { kind: 'invalid' };
    }
    const q = res.quote;
    const rung = this.addLine(tab, user, {
      pid,
      label: `Custom ${Math.round(q.ml)} mL · bucket ${q.b}`,
      ml: q.ml,
      price: q.price!,
      cost: q.cost ?? 0,
      kind: 'custom',
      entryUnit: unit,
      entry,
    }, qty);
    return { kind: 'rung', result: rung };
  }

  /** Ring a menu item at its whole-dollar price, with its recipe depletion. */
  ringItem(tabId: string, user: string, pid: string, qty = 1): RingResult | null {
    const tab = this.tab(tabId);
    const p = this.product(pid);
    if (!tab || !p || !isItem(p)) return null;
    return this.addLine(tab, user, {
      pid,
      label: p.section ?? '',
      ml: 0,
      price: p.price,
      cost: itemCost(p, (id) => this.product(id)),
      kind: 'item',
      deplete: p.recipe.map((r) => ({ pid: r.pid, ml: r.ml })),
    }, qty);
  }

  /** The end-of-window prompt's answer (SPEC §14). */
  answerHHPrompt(tabId: string, user: string, lineId: string, choice: 'hh' | 'regular', ask: NonNullable<HHQuote['ask']>) {
    const line = this.tab(tabId)?.lines.find((l) => l.id === lineId);
    if (!line) return;
    if (choice === 'hh') {
      line.price = ask.hhPrice;
      if (line.hh) line.hh.asked = true;
    } else {
      line.price = ask.basePrice;
      delete line.hh;
    }
    line.hhAsked = choice;
    this.persist();
    this.ports.log.append('hh_prompt', { user, tab: tabId }, {
      pid: line.pid,
      line: line.label,
      choice,
      minsFromEnd: Math.round(ask.leftMs / 60000),
    });
  }

  // ---- line edits ----

  private edit(tabId: string, lineId: string, fn: (l: Line, tab: Tab) => void): Line | null {
    const tab = this.tab(tabId);
    const line = tab?.lines.find((l) => l.id === lineId);
    if (!tab || !line) return null;
    fn(line, tab);
    this.persist();
    return line;
  }

  setSeats(tabId: string, user: string, lineId: string, seats: Line['seats']) {
    const l = this.edit(tabId, lineId, (line) => (line.seats = seats.slice()));
    if (l) this.ports.log.append('seat_assign', { user, tab: tabId }, { pid: l.pid, line: l.label, seats });
  }

  setCourse(tabId: string, user: string, lineId: string, course: string | null) {
    const l = this.edit(tabId, lineId, (line) => (line.course = course));
    if (l) this.ports.log.append('course_assign', { user, tab: tabId }, { pid: l.pid, line: l.label, course });
  }

  toggleMod(tabId: string, user: string, lineId: string, group: ModGroup, itemId: string) {
    const l = this.edit(tabId, lineId, (line) => {
      const existing = line.mods.find((m) => m.gid === group.id && m.id === itemId);
      if (existing) {
        line.mods = line.mods.filter((m) => m !== existing);
      } else {
        if (!group.multi) line.mods = line.mods.filter((m) => m.gid !== group.id);
        const item = group.items.find((i) => i.id === itemId);
        if (item) line.mods.push({ gid: group.id, id: item.id, name: item.name, price: item.price, link: item.link });
      }
    });
    if (l) {
      const on = l.mods.some((m) => m.gid === group.id && m.id === itemId);
      this.ports.log.append(on ? 'modifier_add' : 'modifier_remove', { user, tab: tabId }, {
        pid: l.pid,
        line: l.label,
        group: group.name,
        item: group.items.find((i) => i.id === itemId)?.name,
      });
    }
  }

  setQty(tabId: string, user: string, lineId: string, qty: number) {
    const l = this.tab(tabId)?.lines.find((x) => x.id === lineId);
    if (!l || isSent(l) || qty < 1 || qty > 99 || qty === l.qty) return;
    const from = l.qty;
    l.qty = qty;
    this.persist();
    this.ports.log.append('qty_change', { user, tab: tabId }, { pid: l.pid, line: l.label, from, to: qty });
  }

  /** Repeat the given line (or the tab's last): no seats, re-priced for now (SPEC §8). */
  repeat(tabId: string, user: string, lineId?: string): RingResult | null {
    const tab = this.tab(tabId);
    if (!tab) return null;
    const src = lineId ? tab.lines.find((l) => l.id === lineId) : tab.lines[tab.lines.length - 1];
    if (!src) return null;
    const base = src.basePrice ?? src.price;
    const result = this.addLine(tab, user, {
      pid: src.pid,
      label: src.label,
      ml: src.ml,
      price: base,
      cost: src.cost,
      kind: src.kind,
      deplete: src.deplete.map((d) => ({ ...d })),
      ...(src.entry != null ? { entry: src.entry, entryUnit: src.entryUnit } : {}),
      repeatOf: src.id,
    } as never, src.qty);
    result.line.mods = src.mods.map((m) => ({ ...m }));
    result.line.course = src.course;
    this.persist();
    return result;
  }

  // ---- required modifiers (Q13, per Conner's examples request → per-check default) ----

  /** The built-in Course group from the published library. */
  courseGroup(): ModGroup | undefined {
    return this.lib().mods.groups.find((g) => g.kind === 'course');
  }

  /** Groups applying to a product: its own setup, or its menus then their parents. */
  effectiveGroups(p: Product): (ModAssignment & { group: ModGroup })[] {
    const { mods, settings } = this.lib();
    const own = mods.items[p.id];
    const list: ModAssignment[] = [];
    if (own) list.push(...own.groups);
    else {
      const seen = new Set<string>();
      const take = (c: string) =>
        (mods.menus[c] ?? []).forEach((a) => {
          if (!seen.has(a.gid)) {
            seen.add(a.gid);
            list.push(a);
          }
        });
      p.cats.forEach(take);
      p.cats.forEach((c) => settings.parents[c] && take(settings.parents[c]!));
    }
    return list
      .map((a) => ({ ...a, group: mods.groups.find((g) => g.id === a.gid)! }))
      .filter((a) => a.group);
  }

  /** Required groups still unanswered on a line (blocks Done/Send/Close per check). */
  unmetRequired(line: Line): ModGroup[] {
    const p = this.product(line.pid);
    if (!p) return [];
    return this.effectiveGroups(p)
      .filter((a) => a.rule === 'required')
      .filter((a) => {
        if (a.group.kind === 'seat') return line.seats.length === 0;
        if (a.group.kind === 'course') return !line.course;
        return !line.mods.some((m) => m.gid === a.gid);
      })
      .map((a) => a.group);
  }

  // ---- pending lock, send, hold, fire ----

  /** New, uncoursed lines: leaving the check prompts Discard or Stay (SPEC §8). */
  pendingLines(tabId: string): Line[] {
    return this.tab(tabId)?.lines.filter((l) => l.status === 'new' && !l.course) ?? [];
  }

  discardPending(tabId: string, user: string) {
    const tab = this.tab(tabId);
    if (!tab) return;
    const pend = this.pendingLines(tabId);
    tab.lines = tab.lines.filter((l) => !pend.includes(l));
    this.persist();
    this.ports.log.append('discard_pending', { user, tab: tabId }, {
      items: pend.reduce((a, l) => a + l.qty, 0),
      lines: pend.map((l) => ({ pid: l.pid, label: l.label, qty: l.qty, total: lineTotal(l) })),
    });
  }

  /** Courses present among sendable lines → the "Which courses go now?" prompt (SPEC §8). */
  sendCourses(tabId: string): string[] {
    const tab = this.tab(tabId);
    if (!tab) return [];
    return [...new Set(tab.lines.filter((l) => (l.status === 'new' || l.status === 'held') && l.course).map((l) => l.course!))];
  }

  /**
   * Send: new items without a course always go; new items with a course go
   * when their course is selected, else they hold; held items with a selected
   * course fire (prototype finishSend, lines 1659-1668).
   */
  send(tabId: string, user: string, selCourses: string[], how: 'send' | 'stay' | 'new' = 'send') {
    const tab = this.tab(tabId);
    if (!tab) return;
    const fire: Line[] = [];
    const hold: Line[] = [];
    for (const l of tab.lines) {
      if (l.status === 'new') {
        if (!l.course || selCourses.includes(l.course)) fire.push(l);
        else hold.push(l);
      } else if (l.status === 'held' && l.course && selCourses.includes(l.course)) {
        fire.push(l);
      }
    }
    this.mark(tab, user, fire, 'fired', how);
    this.mark(tab, user, hold, 'held', how + '_coursed');
  }

  hold(tabId: string, user: string) {
    const tab = this.tab(tabId);
    if (!tab) return;
    this.mark(tab, user, tab.lines.filter((l) => l.status === 'new'), 'held', 'hold');
  }

  fireCourse(tabId: string, user: string, course: string) {
    const tab = this.tab(tabId);
    if (!tab) return;
    this.mark(tab, user, tab.lines.filter((l) => l.status === 'held' && l.course === course), 'fired', 'fire_course');
  }

  /** Held items without a course fire one at a time (SPEC §8). */
  fireLine(tabId: string, user: string, lineId: string) {
    const tab = this.tab(tabId);
    const line = tab?.lines.find((l) => l.id === lineId && l.status === 'held');
    if (!tab || !line) return;
    this.mark(tab, user, [line], 'fired', 'fire_selected');
  }

  /** The KDS-test fulfil (SPEC §2): marks fired lines done. */
  fulfil(tabId: string, user: string) {
    const tab = this.tab(tabId);
    if (!tab) return;
    this.mark(tab, user, tab.lines.filter((l) => l.status === 'fired'), 'done', 'kds_test');
  }

  private mark(tab: Tab, user: string, lines: Line[], status: LineStatus, how: string) {
    if (!lines.length) return;
    const ts = this.now();
    for (const l of lines) {
      l.status = status;
      if (status === 'fired') l.firedAt = ts;
      else if (status === 'held') l.heldAt = ts;
      else if (status === 'done') l.doneAt = ts;
    }
    this.persist();
    this.ports.log.append(status === 'held' ? 'hold' : status === 'done' ? 'fulfil' : 'fire', { user, tab: tab.id }, {
      how,
      lines: lines.map((l) => ({ pid: l.pid, line: l.label, qty: l.qty, course: l.course })),
    });
  }

  // ---- totals and close ----

  checkTotals(tabId: string) {
    const tab = this.tab(tabId);
    const ls = tab?.lines ?? [];
    const sub = ls.reduce((a, l) => a + lineTotal(l), 0);
    const cost = ls.reduce((a, l) => a + l.cost * l.qty * l.part, 0);
    return { sub, total: sub, cost, pourPct: sub > 0 ? (cost / sub) * 100 : null };
  }

  /**
   * Close the tab's check (single check in M2; splits are M3). Posts
   * depletion (SPEC §6) and logs the close with totals and a per-line
   * attribution (no adjustments exist yet, so own/check are null). Closing
   * the last check closes the tab.
   */
  close(tabId: string, user: string): { blocked: string } | { closed: true } {
    const tab = this.tab(tabId);
    if (!tab) return { blocked: 'No such tab.' };
    const unmet = tab.lines.find((l) => this.unmetRequired(l).length);
    if (unmet) return { blocked: `Finish the required modifiers on ${unmet.label || this.product(unmet.pid)?.name} before closing.` };
    const t = this.checkTotals(tabId);
    const inv = this.ports.loadInv();
    for (const l of tab.lines) {
      const n = l.qty * l.part;
      const p = this.product(l.pid);
      if (p && isPour(p)) inv[p.id] = (inv[p.id] ?? 0) - (n * l.ml) / p.size;
      for (const d of l.deplete) {
        const q = this.product(d.pid);
        if (q && isPour(q)) inv[q.id] = (inv[q.id] ?? 0) - (n * d.ml) / q.size;
      }
    }
    this.ports.saveInv(inv);
    this.ports.log.append(tab.table ? 'close_tab' : 'close_ticket', { user, tab: tab.id }, {
      check: tab.checks[0]?.label ?? 'Check 1',
      checks: tab.checks.length,
      lines: tab.lines.length,
      sub: t.sub,
      off: 0,
      total: t.total,
      server: tab.server,
      guests: tab.guests,
      area: tab.area,
      attribution: tab.lines.map((l) => ({ pid: l.pid, line: l.label, gross: lineTotal(l), own: null, check: null })),
    });
    this.tabs = this.tabs.filter((x) => x.id !== tab.id);
    this.persist();
    return { closed: true };
  }

  /** Live counts: open-ticket pours come off the count immediately (SPEC §6). */
  openMl(pid: string): number {
    return this.tabs
      .flatMap((t) => t.lines)
      .reduce((a, l) => {
        const direct = l.pid === pid ? l.ml : 0;
        const linked = l.deplete.filter((d) => d.pid === pid).reduce((x, d) => x + d.ml, 0);
        return a + (direct + linked) * l.qty * l.part;
      }, 0);
  }

  remainingMl(pid: string): number {
    const p = this.product(pid);
    if (!p || !isPour(p)) return 0;
    return (this.ports.loadInv()[pid] ?? 0) * p.size - this.openMl(pid);
  }
}

export const isSent = (l: Line): boolean => l.status === 'fired' || l.status === 'done';

export const modsTotal = (l: Line): Cents => l.mods.reduce((a, m) => a + m.price, 0);

/** Line total = (price + modifier prices) × qty × part (SPEC §4); cents. */
export const lineTotal = (l: Line): Cents => Math.round((l.price + modsTotal(l)) * l.qty * l.part);

export const servingLabel = (s: Serving): string => s.label ?? `${s.qty} ${s.unit}`;

export const fmtLineTotal = (l: Line): string => formatCents(lineTotal(l));
