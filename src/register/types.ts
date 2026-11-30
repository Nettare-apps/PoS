import type { Cents } from '../engine/money';
import type { VolumeUnit } from '../engine/units';

/** A rung-in line (SPEC §4). Milestone 2: part is always 1 (splits are M3). */
export type LineStatus = 'new' | 'held' | 'fired' | 'done';

export interface LineMod {
  gid: string;
  id: string;
  name: string;
  price: Cents;
  link: { pid: string; ml: number } | null;
}

export interface Line {
  id: string;
  pid: string;
  label: string;
  ml: number;
  /** per unit, cents */
  price: Cents;
  /** theoretical cost per unit, cents */
  cost: Cents;
  kind: 'std' | 'custom' | 'item';
  qty: number;
  part: number;
  mods: LineMod[];
  /** seat numbers, or 'share' for the whole table */
  seats: (number | 'share')[];
  course: string | null;
  deplete: { pid: string; ml: number }[];
  status: LineStatus;
  at: string;
  firedAt?: string;
  heldAt?: string;
  doneAt?: string;
  chk: string;
  /** happy hour */
  hh?: { type: string; value: number; from: string; asked?: boolean };
  basePrice?: Cents;
  hhWin?: boolean;
  hhAsked?: 'hh' | 'regular';
  /** custom pours only: what was typed */
  entryUnit?: VolumeUnit;
  entry?: number;
  repeatOf?: string;
  adj?: Adjustment;
  adjDenied?: { kind: Adjustment['kind']; by: string; at: string };
}

/**
 * A removal on a line (SPEC §4/§10): void = never made (no depletion),
 * comp = made ($0, depletes), discount = struck-through price. Pending
 * removals keep the line at full price until a manager decides.
 */
export interface Adjustment {
  kind: 'discount' | 'comp' | 'void';
  reason: string;
  note: string;
  /** percent for % discounts */
  pct: number | null;
  /** cents for $ discounts */
  amt: Cents | null;
  /** false only for voids: never made, never depletes */
  made: boolean;
  by: string;
  at: string;
  state: 'pending' | 'applied';
  approvedBy?: string;
  approvedAt?: string;
  reqId?: string;
}

/** An approval-queue entry (SPEC §4 Request). scope 'check' = a check-level discount/comp. */
export interface RemovalRequest {
  id: string;
  scope?: 'check';
  tabId: string;
  lineIds: string[];
  kind: Adjustment['kind'];
  reason: string;
  note: string;
  pct: number | null;
  amt: Cents | null;
  by: string;
  at: string;
}

export interface Check {
  id: string;
  label: string;
  /** a check-level discount or whole-check comp (SPEC §10) */
  adj?: Adjustment;
  adjDenied?: { kind: Adjustment['kind']; by: string; at: string };
}

export interface Tab {
  id: string;
  no: number;
  /** the server who opened it (SPEC §13 / 2026-10-27: figures follow the opener) */
  server: string;
  tables: string[];
  /** the lowest table number, for ticketing and KDS; null = no table */
  table: string | null;
  guests: number;
  area: string;
  name: string;
  notes: string;
  allergies: { list: string[]; seats: (number | 'table')[] }[];
  checks: Check[];
  cur: string;
  lines: Line[];
  openedAt: string;
}

export interface FloorTable {
  id: string;
  label: string;
  shape: 'rect' | 'round';
  x: number;
  y: number;
  w: number;
  h: number;
  area: string;
  min: number;
  std: number;
  max: number;
}

export interface Floor {
  areas: string[];
  tables: FloorTable[];
}

export type TabColor = 'green' | 'blue' | 'orange' | 'red' | 'grey';
