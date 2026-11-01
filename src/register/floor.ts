/**
 * The floor (SPEC §11): Nettare's layout ported from the prototype's
 * seedFloor (lines 2523-2537), tab state colours (§8, with the red meaning
 * Conner confirmed 2026-10-27: items held while nothing is on fire), and the
 * lowest-table rule for joined tables.
 */
import type { Floor, FloorTable, Line, TabColor } from './types';

export const FLOOR_W = 970;
export const FLOOR_H = 620;
export const FIXTURES = [
  { x: 600, y: 249, w: 356, h: 16 },
  { x: 576, y: 249, w: 16, h: 101 },
];
export const FLOOR_LABELS = [{ x: 698, y: 201, w: 146, h: 37, text: "Chef's Counter" }];

export function seedFloor(): Floor {
  const t: FloorTable[] = [];
  const add = (p: Omit<FloorTable, 'min' | 'std'> & { min?: number; std?: number }) => {
    // prototype defaults (line 2537): rect max-4 tables seat 3-5 with a standard of 4
    const rect4 = p.shape === 'rect' && p.max === 4;
    t.push({
      min: p.min ?? (rect4 ? 3 : 1),
      std: p.std ?? (rect4 ? 4 : p.max),
      ...p,
      max: rect4 ? 5 : p.max,
    });
  };
  [120, 193, 266, 339, 412, 485, 558, 631, 704, 777, 849, 922].forEach((x, i) => {
    const n = 'B' + (12 - i);
    add({ id: n, label: n, shape: 'round', x: x - 53, y: 81, w: 62, h: 62, area: 'Bar', max: 1 });
  });
  [648, 709, 770, 831, 892, 952].forEach((x, i) => {
    const n = String(36 - i);
    add({ id: n, label: n, shape: 'round', x: x - 47, y: 276, w: 50, h: 50, area: "Chef's Counter", max: 1 });
  });
  (
    [
      [24, 213],
      [23, 299],
      [22, 371],
      [21, 456],
    ] as const
  ).forEach(([n, y]) => add({ id: String(n), label: String(n), shape: 'rect', x: 18, y, w: 75, h: 51, area: 'Dining Room', max: 2 }));
  (
    [
      [17, 150, 249, 4],
      [16, 271, 334, 2],
      [15, 356, 419, 2],
      [14, 441, 528, 4],
      [13, 551, 613, 2],
      [12, 636, 698, 2],
      [11, 721, 808, 4],
    ] as const
  ).forEach(([n, a, b, m]) => add({ id: String(n), label: String(n), shape: 'rect', x: a - 22, y: 505, w: b - a, h: 63, area: 'Dining Room', max: m }));
  return { areas: ['Dining Room', 'Bar', "Chef's Counter"], tables: t };
}

/** Joined tables take the lowest table number (SPEC non-negotiable). */
export function lowestTable(tables: string[], labelOf: (id: string) => string): string | null {
  if (!tables.length) return null;
  const num = (id: string) => {
    const m = String(labelOf(id)).match(/\d+/);
    return m ? +m[0]! : Infinity;
  };
  return tables.slice().sort((a, b) => num(a) - num(b))[0]!;
}

/**
 * Floor colours (SPEC §8, as confirmed 2026-10-27):
 * green = open, nothing sent · blue = fired, waiting · orange = waiting with
 * items held · red = items held, nothing on fire · grey = all fulfilled.
 */
export function tabColor(lines: readonly Line[]): TabColor {
  const has = (s: Line['status']) => lines.some((l) => l.status === s);
  const fired = has('fired');
  const held = has('held');
  if (held && fired) return 'orange';
  if (held) return 'red';
  if (fired) return 'blue';
  if (lines.length && lines.every((l) => l.status === 'done')) return 'grey';
  return 'green';
}

export const COLOR_TEXT: Record<TabColor, string> = {
  green: 'Open, nothing sent',
  blue: 'Fired, waiting',
  orange: 'Waiting, with items held',
  red: 'Items held, nothing on fire',
  grey: 'All fulfilled',
};
