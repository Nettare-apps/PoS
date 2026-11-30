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
import { isManager } from './staff';
import type { Adjustment, Floor, Line, LineStatus, RemovalRequest, Tab } from './types';

export interface RegisterPorts {
  published: () => LibraryData;
  log: EventLog;
  loadTabs: () => { tabs: Tab[]; seq: number; requests?: RemovalRequest[] } | null;
  saveTabs: (state: { tabs: Tab[]; seq: number; requests: RemovalRequest[] }) => void;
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
  requests: RemovalRequest[];
  private seq: number;
  private clock: () => Date;
  private newId: () => string;

  constructor(private ports: RegisterPorts) {
    const stored = ports.loadTabs();
    this.tabs = stored?.tabs ?? [];
    this.requests = stored?.requests ?? [];
    this.seq = stored?.seq ?? 0;
    this.clock = ports.clock ?? (() => new Date());
    let n = 0;
    this.newId = ports.idgen ?? (() => `${Date.now().toString(36)}${(n++).toString(36)}x${Math.floor(Math.random() * 1296).toString(36)}`);
  }

  private persist() {
    this.ports.saveTabs({ tabs: this.tabs, seq: this.seq, requests: this.requests });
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

  /** Mid-meal changes to the tab's details (SPEC §11): name, notes, guest count. */
  editTab(tabId: string, user: string, details: { name?: string; notes?: string }) {
    const tab = this.tab(tabId);
    if (!tab) return;
    if (details.name != null) tab.name = details.name.trim();
    if (details.notes != null) tab.notes = details.notes.trim();
    this.persist();
    this.ports.log.append('tab_edit', { user, tab: tabId }, { name: tab.name || null, hasNotes: !!tab.notes });
  }

  setGuests(tabId: string, user: string, guests: number) {
    const tab = this.tab(tabId);
    if (!tab || guests < 1 || guests > 99 || guests === tab.guests) return;
    const from = tab.guests;
    tab.guests = guests;
    this.persist();
    this.ports.log.append('guest_change', { user, tab: tabId }, { from, to: guests });
  }

  /** Seats across the tab's tables, by each table's max (capacity decision, 2026-10-27). */
  tabCapacity(tabId: string): number | null {
    const tab = this.tab(tabId);
    if (!tab || !tab.tables.length) return null;
    const f = this.floor();
    return tab.tables.reduce((a, id) => a + (f.tables.find((t) => t.id === id)?.max ?? 0), 0);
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

  // ---- removals: discount, comp, void (SPEC §10) ----

  /** Unsent items offer Delete, Discount, Comp; sent items Discount, Comp, Void. */
  removeOptions(line: Line): ('delete' | 'discount' | 'comp' | 'void')[] {
    return isSent(line) ? ['discount', 'comp', 'void'] : ['delete', 'discount', 'comp'];
  }

  /** Delete an unsent item: nothing was made, no approval needed. */
  deleteUnsent(tabId: string, user: string, lineId: string) {
    const tab = this.tab(tabId);
    const line = tab?.lines.find((l) => l.id === lineId);
    if (!tab || !line || isSent(line) || line.adj) return;
    tab.lines = tab.lines.filter((l) => l !== line);
    this.persist();
    this.ports.log.append('remove_unsent', { user, tab: tabId }, {
      pid: line.pid,
      line: line.label,
      qty: line.qty,
      total: lineGross(line),
    });
  }

  private buildAdj(user: string, spec: RemovalSpec): Adjustment {
    return {
      kind: spec.kind,
      reason: spec.reason,
      note: spec.note ?? '',
      pct: spec.kind === 'discount' ? (spec.pct ?? null) : null,
      amt: spec.kind === 'discount' && !spec.pct ? (spec.amt ?? null) : null,
      made: spec.kind !== 'void',
      by: user,
      at: this.now(),
      state: 'pending',
    };
  }

  /**
   * Apply a removal now, under someone with permission — the actor, or a
   * manager whose code was entered on the spot ('code').
   */
  applyRemoval(tabId: string, actor: string, lineId: string, spec: RemovalSpec, approver: string, how: 'self' | 'code'): boolean {
    const tab = this.tab(tabId);
    const line = tab?.lines.find((l) => l.id === lineId);
    if (!tab || !line || line.adj || !isManager(approver)) return false;
    line.adj = { ...this.buildAdj(actor, spec), state: 'applied', approvedBy: approver, approvedAt: this.now() };
    delete line.adjDenied;
    this.persist();
    this.ports.log.append('adjust_' + spec.kind, { user: actor, tab: tabId }, {
      how,
      approvedBy: approver,
      reason: spec.reason,
      note: spec.note || null,
      pct: line.adj.pct,
      amt: line.adj.amt,
      lines: [{ pid: line.pid, line: line.label, qty: line.qty, gross: lineGross(line), off: adjOff(line.adj, lineGross(line)), sent: isSent(line) }],
    });
    return true;
  }

  /** Queue a removal for any manager; the item stays at full price, pending. */
  requestRemoval(tabId: string, user: string, lineId: string, spec: RemovalSpec) {
    const tab = this.tab(tabId);
    const line = tab?.lines.find((l) => l.id === lineId);
    if (!tab || !line || line.adj) return;
    const id = 'r' + this.newId();
    this.requests.push({
      id,
      tabId,
      lineIds: [lineId],
      kind: spec.kind,
      reason: spec.reason,
      note: spec.note ?? '',
      pct: spec.kind === 'discount' ? (spec.pct ?? null) : null,
      amt: spec.kind === 'discount' && !spec.pct ? (spec.amt ?? null) : null,
      by: user,
      at: this.now(),
    });
    line.adj = { ...this.buildAdj(user, spec), reqId: id };
    delete line.adjDenied;
    this.persist();
    this.ports.log.append('adjust_request', { user, tab: tabId }, {
      req: id,
      kind: spec.kind,
      reason: spec.reason,
      note: spec.note || null,
      lines: [{ pid: line.pid, line: line.label, qty: line.qty, gross: lineGross(line) }],
    });
  }

  /** Anyone can cancel a pending request; only managers approve (2026-10-27). */
  cancelRequest(user: string, reqId: string) {
    const q = this.requests.find((x) => x.id === reqId);
    if (!q) return;
    const tab = this.tab(q.tabId);
    if (q.scope === 'check') {
      const chk = tab?.checks[0];
      if (chk?.adj?.reqId === reqId) delete chk.adj;
    }
    for (const id of q.lineIds) {
      const l = tab?.lines.find((x) => x.id === id);
      if (l?.adj?.reqId === reqId) delete l.adj;
    }
    this.requests = this.requests.filter((x) => x.id !== reqId);
    this.persist();
    this.ports.log.append('adjust_request_cancel', { user, tab: q.tabId }, { req: reqId, kind: q.kind, scope: q.scope ?? 'line' });
  }

  decideRequest(approver: string, reqId: string, approve: boolean) {
    const q = this.requests.find((x) => x.id === reqId);
    if (!q || !isManager(approver)) return;
    const tab = this.tab(q.tabId);
    const now = this.now();
    if (q.scope === 'check') {
      const chk = tab?.checks[0];
      if (chk) {
        if (approve) chk.adj = { ...chk.adj!, state: 'applied', approvedBy: approver, approvedAt: now };
        else {
          delete chk.adj;
          chk.adjDenied = { kind: q.kind, by: approver, at: now };
        }
      }
      this.requests = this.requests.filter((x) => x.id !== reqId);
      this.persist();
      this.ports.log.append(approve ? 'check_approve' : 'check_deny', { user: approver, tab: q.tabId }, {
        req: reqId,
        kind: q.kind,
        reason: q.reason,
        requestedBy: q.by,
        waitedSec: Math.round((Date.parse(now) - Date.parse(q.at)) / 1000),
        off: approve ? this.checkOff(q.tabId) : 0,
      });
      return;
    }
    const detail: Record<string, unknown>[] = [];
    for (const id of q.lineIds) {
      const line = tab?.lines.find((x) => x.id === id);
      if (!line) continue;
      const gross = lineGross(line);
      if (approve) {
        if (q.kind === 'void' && !isSent(line) && tab) {
          // a never-sent void just comes off the check
          tab.lines = tab.lines.filter((x) => x !== line);
          detail.push({ pid: line.pid, line: line.label, qty: line.qty, gross, off: gross });
          continue;
        }
        line.adj = { ...line.adj!, state: 'applied', approvedBy: approver, approvedAt: now };
        detail.push({ pid: line.pid, line: line.label, qty: line.qty, gross, off: adjOff(line.adj, gross) });
      } else {
        delete line.adj;
        line.adjDenied = { kind: q.kind, by: approver, at: now };
        detail.push({ pid: line.pid, line: line.label, qty: line.qty, gross, off: 0 });
      }
    }
    this.requests = this.requests.filter((x) => x.id !== reqId);
    this.persist();
    this.ports.log.append(approve ? 'adjust_approve' : 'adjust_deny', { user: approver, tab: q.tabId }, {
      req: reqId,
      kind: q.kind,
      reason: q.reason,
      requestedBy: q.by,
      waitedSec: Math.round((Date.parse(now) - Date.parse(q.at)) / 1000),
      lines: detail,
    });
  }

  /** A manager can undo an applied removal (SPEC §10). */
  undoRemoval(user: string, tabId: string, lineId: string) {
    const line = this.tab(tabId)?.lines.find((l) => l.id === lineId);
    if (!line || line.adj?.state !== 'applied' || !isManager(user)) return;
    const was = line.adj;
    delete line.adj;
    this.persist();
    this.ports.log.append('adjust_undo', { user, tab: tabId }, { pid: line.pid, line: line.label, kind: was.kind, reason: was.reason });
  }

  /** Failed manager codes are logged too (SPEC §10). */
  logCodeFail(user: string, tabId: string | null) {
    this.ports.log.append('remove_code_fail', { user, tab: tabId });
  }

  // ---- check-level discount / whole-check comp (SPEC §10) ----

  /**
   * A check discount ignores items that already have their own removal; a
   * whole-check comp takes whatever is left on every item.
   */
  private checkOff(tabId: string): Cents {
    const tab = this.tab(tabId);
    const a = tab?.checks[0]?.adj;
    if (!tab || !a || a.state !== 'applied') return 0;
    const sub = tab.lines.reduce((x, l) => x + lineTotal(l), 0);
    if (a.kind === 'comp') return sub;
    const elig = tab.lines.filter((l) => l.adj?.state !== 'applied').reduce((x, l) => x + lineTotal(l), 0);
    return Math.min(elig, a.pct ? Math.round((elig * a.pct) / 100) : (a.amt ?? 0));
  }

  applyCheckRemoval(tabId: string, actor: string, spec: RemovalSpec, approver: string, how: 'self' | 'code'): boolean {
    const chk = this.tab(tabId)?.checks[0];
    if (!chk || chk.adj || !isManager(approver) || spec.kind === 'void') return false;
    chk.adj = { ...this.buildAdj(actor, spec), state: 'applied', approvedBy: approver, approvedAt: this.now() };
    delete chk.adjDenied;
    this.persist();
    this.ports.log.append(spec.kind === 'comp' ? 'check_comp' : 'check_discount', { user: actor, tab: tabId }, {
      how,
      approvedBy: approver,
      reason: spec.reason,
      note: spec.note || null,
      pct: chk.adj.pct,
      amt: chk.adj.amt,
      off: this.checkOff(tabId),
    });
    return true;
  }

  requestCheckRemoval(tabId: string, user: string, spec: RemovalSpec) {
    const chk = this.tab(tabId)?.checks[0];
    if (!chk || chk.adj || spec.kind === 'void') return;
    const id = 'r' + this.newId();
    this.requests.push({
      id,
      scope: 'check',
      tabId,
      lineIds: [],
      kind: spec.kind,
      reason: spec.reason,
      note: spec.note ?? '',
      pct: spec.kind === 'discount' ? (spec.pct ?? null) : null,
      amt: spec.kind === 'discount' && !spec.pct ? (spec.amt ?? null) : null,
      by: user,
      at: this.now(),
    });
    chk.adj = { ...this.buildAdj(user, spec), reqId: id };
    delete chk.adjDenied;
    this.persist();
    this.ports.log.append('check_request', { user, tab: tabId }, { req: id, kind: spec.kind, reason: spec.reason, pct: spec.pct ?? null, amt: spec.amt ?? null });
  }

  undoCheckRemoval(user: string, tabId: string) {
    const chk = this.tab(tabId)?.checks[0];
    if (!chk || chk.adj?.state !== 'applied' || !isManager(user)) return;
    const was = chk.adj;
    delete chk.adj;
    this.persist();
    this.ports.log.append('check_adjust_undo', { user, tab: tabId }, { kind: was.kind, reason: was.reason });
  }

  // ---- totals and close ----

  checkTotals(tabId: string) {
    const tab = this.tab(tabId);
    const ls = tab?.lines ?? [];
    const sub = ls.reduce((a, l) => a + lineTotal(l), 0);
    const off = this.checkOff(tabId);
    // voids were never made: their cost never existed
    const cost = ls.filter((l) => !notMade(l)).reduce((a, l) => a + l.cost * l.qty * l.part, 0);
    const total = sub - off;
    return { sub, off, total, cost, pourPct: total > 0 ? (cost / total) * 100 : null, checkAdj: tab?.checks[0]?.adj ?? null };
  }

  /** Pending removals on the tab (lines + check): a check can't close while one waits. */
  pendingRemovals(tabId: string): number {
    const tab = this.tab(tabId);
    if (!tab) return 0;
    return tab.lines.filter((l) => l.adj?.state === 'pending').length + (tab.checks[0]?.adj?.state === 'pending' ? 1 : 0);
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
    const np = this.pendingRemovals(tabId);
    if (np) {
      this.ports.log.append('close_blocked_pending', { user, tab: tab.id }, { pending: np });
      return { blocked: `${np} removal${np === 1 ? ' is' : 's are'} waiting on a manager. Approve or cancel ${np === 1 ? 'it' : 'them'} before closing.` };
    }
    const unmet = tab.lines.find((l) => this.unmetRequired(l).length);
    if (unmet) return { blocked: `Finish the required modifiers on ${unmet.label || this.product(unmet.pid)?.name} before closing.` };
    const t = this.checkTotals(tabId);
    const gross = tab.lines.reduce((a, l) => a + lineGross(l), 0);
    // the check-level off, split across lines exactly (Q8: largest remainder)
    const chkAdj = t.checkAdj?.state === 'applied' ? t.checkAdj : null;
    const weights = tab.lines.map((l) =>
      !chkAdj ? 0 : chkAdj.kind === 'comp' ? lineTotal(l) : l.adj?.state === 'applied' ? 0 : lineTotal(l),
    );
    const checkShares = allocate(t.off, weights);
    const inv = this.ports.loadInv();
    // voids were never made, so they never deplete; comps and discounts do (SPEC §6)
    for (const l of tab.lines.filter((l) => !notMade(l))) {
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
      sub: gross,
      off: gross - t.total,
      total: t.total,
      server: tab.server,
      guests: tab.guests,
      area: tab.area,
      attribution: tab.lines.map((l, i) => {
        const g = lineGross(l);
        const own = l.adj?.state === 'applied' ? l.adj : null;
        return {
          pid: l.pid,
          line: l.label,
          gross: g,
          own: own ? { kind: own.kind, reason: own.reason, off: adjOff(own, g) } : null,
          check: chkAdj && checkShares[i] ? { kind: chkAdj.kind, reason: chkAdj.reason, off: checkShares[i]! } : null,
        };
      }),
    });
    this.tabs = this.tabs.filter((x) => x.id !== tab.id);
    this.persist();
    return { closed: true };
  }

  /** Live counts: open-ticket pours come off the count immediately (SPEC §6). */
  openMl(pid: string): number {
    return this.tabs
      .flatMap((t) => t.lines)
      .filter((l) => !notMade(l))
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

export interface RemovalSpec {
  kind: Adjustment['kind'];
  reason: string;
  note?: string;
  pct?: number | null;
  amt?: Cents | null;
}

/** Preset reasons per kind (SPEC §10; first drafts, review with staff). */
export const ADJ_REASONS: Record<Adjustment['kind'], string[]> = {
  discount: ['Regular / industry', 'Service recovery', 'Promo', 'Price correction', 'Other'],
  comp: ['Service recovery', 'Quality / sent back', 'Wrong item made', 'Walkout', 'Staff drink', 'Manager guest', 'Tasting / promo', 'Other'],
  void: ['Rung in error', 'Duplicate ring', 'Wrong check', 'Guest changed mind', 'Other'],
};

export const DISCOUNT_PCTS = [10, 15, 20, 25, 50];

export const isSent = (l: Line): boolean => l.status === 'fired' || l.status === 'done';

export const modsTotal = (l: Line): Cents => l.mods.reduce((a, m) => a + m.price, 0);

/** Line gross before any removal = (price + modifier prices) × qty × part; cents. */
export const lineGross = (l: Line): Cents => Math.round((l.price + modsTotal(l)) * l.qty * l.part);

/**
 * What a removal takes off a gross, in cents, rounded per line (Q8:
 * largest-remainder allocation applies when a CHECK-level amount is split
 * across lines — milestone 3's check discounts). Comps and voids take it all.
 */
export const adjOff = (a: Adjustment, gross: Cents): Cents =>
  a.kind === 'discount' ? Math.min(gross, a.pct ? Math.round((gross * a.pct) / 100) : (a.amt ?? 0)) : gross;

/** Pending removals keep the line at full price (SPEC §10). */
export const lineTotal = (l: Line): Cents =>
  lineGross(l) - (l.adj?.state === 'applied' ? adjOff(l.adj, lineGross(l)) : 0);

/** Applied void: never made — no depletion, no cost (SPEC §10). */
export const notMade = (l: Line): boolean => l.adj?.state === 'applied' && l.adj.kind === 'void' && !l.adj.made;

/**
 * Split an amount across weights so the parts are whole cents and sum exactly
 * to the total: floor each share, then hand leftover cents to the largest
 * remainders (Q8, Conner's example: $10 over three $10 items = 3.34/3.33/3.33).
 */
export function allocate(total: Cents, weights: Cents[]): Cents[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (total <= 0 || sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const parts = raw.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    parts[i]! += 1;
    left -= 1;
  }
  return parts;
}

export const servingLabel = (s: Serving): string => s.label ?? `${s.qty} ${s.unit}`;

export const fmtLineTotal = (l: Line): string => formatCents(lineTotal(l));
