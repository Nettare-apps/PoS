/** The Toast menu import (2026-11-28 export, Conner's Nov 30 removals applied). */
import { describe, expect, it } from 'vitest';
import raw from './toast-import.json';
import { isItem, isPour } from '../engine/types';
import { seedLibrary } from './seed';
import { applyToastImport, TOAST_MARKER } from './toastImport';

const lib = applyToastImport(seedLibrary());
const items = lib.products.filter(isItem);
const pours = lib.products.filter(isPour);

describe('applyToastImport', () => {
  it('syncs the items: 159 from Toast, pours untouched at 256', () => {
    expect(items).toHaveLength(159);
    expect(pours).toHaveLength(256);
    expect(lib.settings.importMarker).toBe(TOAST_MARKER);
  });

  it('is marker-guarded: applying twice changes nothing', () => {
    expect(applyToastImport(lib)).toBe(lib);
  });

  it('drops the four café drinks Conner removed on Nov 30', () => {
    for (const name of ['Blueberry Harvest Capp', 'Strawberry Soda', 'Strawberry Lavender Matcha', 'Carrot Cake Latte', 'Blueberry Harvest Cappuccino']) {
      expect(items.find((i) => i.name.toLowerCase() === name.toLowerCase())).toBeUndefined();
    }
  });

  it('matched items keep their ids (and with them recipes); Toast spelling wins', () => {
    const capp = items.find((i) => i.name === 'Cappucino')!;
    expect(capp).toBeTruthy();
    expect(capp.id.startsWith('mi')).toBe(true); // matched "Cappuccino" despite the spelling drift
    expect(capp.price).toBeGreaterThan(0);
    expect(capp.price % 100).toBe(0);
    // every matched item kept whole-dollar pricing
    for (const i of items) expect(i.price % 100).toBe(0);
  });

  it('unpriced Toast items land as $0 placeholders for Conner to fill in', () => {
    const placeholders = items.filter((i) => i.placeholder);
    expect(placeholders.length).toBe((raw as { upserts: { placeholder?: boolean }[] }).upserts.filter((u) => u.placeholder).length);
    expect(placeholders.some((i) => i.name === 'Nettare Spritz')).toBe(true);
  });

  it('imports real modifier groups with per-item setups', () => {
    const anyToastGroup = lib.mods.groups.find((g) => g.id.startsWith('tg_'));
    expect(anyToastGroup).toBeTruthy();
    const withSetup = items.filter((i) => lib.mods.items[i.id]);
    expect(withSetup.length).toBe(items.length); // every imported item has its own setup
    for (const i of items) {
      const setup = lib.mods.items[i.id]!.groups;
      expect(setup[0]!.gid).toBe('seat');
      expect(setup[1]!.gid).toBe('course');
      for (const a of setup) expect(lib.mods.groups.some((g) => g.id === a.gid)).toBe(true);
    }
  });

  it('re-tags matched pours to Toast paths without touching costs or servings', () => {
    const entries = Object.entries((raw as { pourCats: Record<string, { primary: string }> }).pourCats);
    expect(entries.length).toBeGreaterThan(50);
    const [pid, tags] = entries[0]!;
    const p = pours.find((x) => x.id === pid)!;
    expect(p.primary).toBe(tags.primary);
    const before = seedLibrary().products.find((x) => x.id === pid)!;
    expect(isPour(before) && isPour(p) && p.cost).toEqual(isPour(before) ? before.cost : null);
    // the new spirit paths sit under Spirits
    expect(lib.settings.parents['Bourbon']).toBe('Spirits');
  });

  it('keeps the category list clean: every category is used or parents one that is', () => {
    const used = new Set(lib.products.flatMap((p) => p.cats));
    for (const c of lib.categories) {
      const parentsUsed = Object.entries(lib.settings.parents).some(([child, par]) => par === c && used.has(child));
      expect(used.has(c) || parentsUsed, c).toBe(true);
    }
    for (const p of lib.products) if (p.primary) expect(p.cats).toContain(p.primary);
  });
});
