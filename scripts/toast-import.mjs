/**
 * Turns a Toast MenuExportV2 database (data/toast/nettare_menu_db.json,
 * built by Conner's build.py) into src/library/toast-import.json, which the
 * app applies to the published library as a new revision (applyToastImport).
 *
 * Scope per Conner, 2026-11-30 ("update the items and modifier groups and
 * paths"):
 * - Menu items sync from the food / café / cocktail / breakfast / brunch /
 *   supper menus: names, whole-dollar prices, categories from Toast paths;
 *   new items added, items gone from Toast removed. Matched items keep
 *   their ids, recipes and allergens.
 * - Real modifier groups replace the prototype's made-up ones on items:
 *   min>=1 → required, min 0 → shown automatically; max 1 → pick-one.
 *   Size groups (REPLACES_PRICE) become a base price plus a price-delta
 *   group, since our engine adjusts prices rather than replacing them.
 * - Pours are re-tagged to Toast's paths (Bourbon/Rye/Single Malt+ etc.)
 *   where names match confidently; their costs and servings are untouched —
 *   the pour engine, not Toast's Size groups, prices them.
 * - The four café drinks Conner removed on Nov 30 (after the export) are
 *   excluded. Toast duplicates are collapsed by name.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const MARKER = 'toast-2026-11-28';
const src = JSON.parse(readFileSync(process.argv[2] ?? 'data/toast/nettare_menu_db.json', 'utf8'));
const pos = JSON.parse(readFileSync('data/pos_data.json', 'utf8'));

const REMOVED_NOV30 = new Set(['Blueberry Harvest Capp', 'Strawberry Soda', 'Strawberry Lavender Matcha', 'Carrot Cake Latte']);
const SKIP_GROUPS = new Set(['Inspection', 'Hands Up Front', 'Sauce To Go']);
const ITEM_MENUS = new Set([
  'Breakfast Sandwiches',
  'Breakfast Sandwiches (Sunday)',
  'Sunday Supper',
  'Dinner (Parent Group)',
  'Lunch',
  'Cafe (Parent Group)',
  'Cocktails (Parent Group)',
  'Brunch',
]);
const POUR_MENUS = new Set([
  'Spirits (Parent Group, On Premise)',
  'Beer & Cider (Parent Group)',
  'N/A & Hemp (Parent Group)',
  'By The Glass Wine (Parent Group)',
  'BTB Wine (Parent Group)',
]);
const MENU_PARENT = {
  'Breakfast Sandwiches': 'Breakfast',
  'Breakfast Sandwiches (Sunday)': 'Breakfast',
  'Sunday Supper': 'Dinner',
  'Dinner (Parent Group)': 'Dinner',
  Lunch: 'Lunch',
  'Cafe (Parent Group)': 'Cafe',
  'Cocktails (Parent Group)': 'Cocktails',
  Brunch: 'Brunch',
  'Spirits (Parent Group, On Premise)': 'Spirits',
  'Beer & Cider (Parent Group)': 'Beer & Cider',
  'N/A & Hemp (Parent Group)': 'N/A & Hemp',
  'By The Glass Wine (Parent Group)': 'Wine',
  'BTB Wine (Parent Group)': 'Wine',
};

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** collapses doubled letters so "Cappucino" still matches "Cappuccino" */
const loose = (s) => norm(s).replace(/(.)\1+/g, '$1');
const cents = (d) => Math.round(d * 100);

const gmap = Object.fromEntries(src.modifier_groups.map((g) => [g.guid, g]));
const imap = Object.fromEntries(src.items.map((i) => [i.guid, i]));

// placements: guid → [{menu, path: deepest group name list}]
const placed = new Map();
const walk = (menu, g) => {
  if (SKIP_GROUPS.has(g.name)) return;
  for (const gid of g.item_guids) {
    if (!placed.has(gid)) placed.set(gid, []);
    placed.get(gid).push({ menu, cat: g.path[g.path.length - 1] });
  }
  for (const s of g.subgroups ?? []) walk(menu, s);
};
for (const m of src.menus) for (const g of m.groups) walk(m.name, g);

// ---- items ----
const curItems = pos.products.filter((p) => p.kind === 'item');
const byNorm = new Map(curItems.map((p) => [norm(p.name), p]));
const byLoose = new Map(curItems.map((p) => [loose(p.name), p]));

const toastItems = new Map(); // norm name → {item, placements}
for (const [gid, pls] of placed) {
  const inItemMenus = pls.filter((p) => ITEM_MENUS.has(p.menu));
  if (!inItemMenus.length) continue;
  const it = imap[gid];
  if (REMOVED_NOV30.has(it.name)) continue;
  const key = norm(it.name);
  const prev = toastItems.get(key);
  // duplicates collapse by name: prefer the priced one
  if (!prev || (prev.item.price == null && it.price != null)) toastItems.set(key, { item: it, placements: inItemMenus });
  else prev.placements.push(...inItemMenus);
}

const catParents = {};
const addCat = (cat, menu) => {
  const parent = MENU_PARENT[menu];
  if (parent && parent !== cat && !(cat in catParents)) catParents[cat] = parent;
  return cat;
};

const upserts = [];
const flags = { unpriced: [], sizeBased: [], negativeDelta: [] };
const groupsUsed = new Map(); // guid → delta base (null for plain groups)
const itemSetups = {};
let matchedCount = 0;
for (const { item: it, placements: pls } of toastItems.values()) {
  const cats = [...new Set(pls.map((p) => addCat(p.cat, p.menu)))];
  const old = byNorm.get(norm(it.name)) ?? byLoose.get(loose(it.name));
  if (old) matchedCount++;
  const id = old ? old.id : 'tst_' + it.guid.slice(0, 8);
  const sizeGroups = it.modifier_group_guids.filter((g) => gmap[g]?.is_size_group);
  const plainGroups = it.modifier_group_guids.filter((g) => gmap[g] && !gmap[g].is_size_group);
  let price = it.price != null ? cents(it.price) : null;
  if (price == null && sizeGroups.length) {
    const g = gmap[sizeGroups[0]];
    const def = g.options.find((o) => o.is_default) ?? g.options.reduce((a, b) => ((a?.price ?? 1e9) <= (b.price ?? 1e9) ? a : b), null);
    price = def?.price != null ? cents(def.price) : null;
    if (price != null) flags.sizeBased.push(it.name);
  }
  if (price == null) {
    price = 0;
    flags.unpriced.push(it.name);
  }
  upserts.push({
    kind: 'item',
    id,
    toast: it.guid,
    name: it.name,
    cats,
    primary: cats[0] ?? null,
    section: pls[0]?.cat ?? '',
    price,
    ...(price === 0 ? { placeholder: true } : {}),
    ...(old?.allergens ? { allergens: old.allergens } : {}),
    ...(old?.station ? { station: old.station } : {}),
    recipe: old?.recipe ?? [],
    ...(old?.hh ? { hh: old.hh } : {}),
  });
  for (const g of plainGroups) if (!groupsUsed.has(g)) groupsUsed.set(g, null);
  for (const g of sizeGroups) groupsUsed.set(g, price); // delta base per item; last wins per group+item below
  // per-item setup: seats/course by family, then Toast's groups in prompt order
  const family = MENU_PARENT[pls[0].menu];
  const foodish = ['Dinner', 'Lunch', 'Brunch', 'Breakfast'].includes(family);
  const setup = [
    { gid: 'seat', rule: foodish || family === 'Cocktails' ? 'force' : 'optional' },
    { gid: 'course', rule: foodish ? 'force' : 'optional' },
  ];
  for (const g of it.modifier_group_guids) {
    if (!gmap[g]) continue;
    if (gmap[g].is_size_group) setup.push({ gid: 'tg_' + g.slice(0, 8) + '_' + id, rule: 'force' });
    else setup.push({ gid: 'tg_' + g.slice(0, 8), rule: (gmap[g].min_selections ?? 0) >= 1 ? 'required' : 'force' });
  }
  itemSetups[id] = setup;
}

// removals: current items that Toast no longer has
const keep = new Set(upserts.map((u) => u.id));
const removeIds = curItems.filter((p) => !keep.has(p.id)).map((p) => p.id);

// ---- modifier groups ----
const groups = [];
for (const [guid] of groupsUsed) {
  const g = gmap[guid];
  if (g.is_size_group) continue; // handled per item below
  groups.push({
    id: 'tg_' + guid.slice(0, 8),
    toast: guid,
    name: g.name,
    multi: g.max_selections !== 1,
    items: g.options.map((o, i) => ({ id: 'tg_' + guid.slice(0, 8) + '-' + i, name: o.name, price: o.price != null ? cents(o.price) : 0, link: null })),
  });
}
// size groups become per-item delta groups: option price − the item's base price
for (const u of upserts) {
  const it = src.items.find((x) => x.guid === u.toast);
  for (const guid of it.modifier_group_guids.filter((g) => gmap[g]?.is_size_group)) {
    const g = gmap[guid];
    groups.push({
      id: 'tg_' + guid.slice(0, 8) + '_' + u.id,
      toast: guid,
      name: g.name,
      multi: false,
      items: g.options.map((o, i) => {
        const delta = (o.price != null ? cents(o.price) : 0) - u.price;
        if (delta < 0) flags.negativeDelta.push(`${u.name}: ${o.name}`);
        return { id: 'tg_' + guid.slice(0, 8) + '_' + u.id + '-' + i, name: o.name, price: delta, link: null };
      }),
    });
  }
}

// ---- pour re-tagging from Toast paths ----
const stripServing = (s) => norm(s).replace(/\b(glass|bottle|btl|half bottle)\b/g, '').trim();
const pourCats = {};
const pourCandidates = new Map();
for (const [gid, pls] of placed) {
  const pp = pls.filter((p) => POUR_MENUS.has(p.menu));
  if (!pp.length) continue;
  const key = stripServing(imap[gid].name);
  if (!pourCandidates.has(key)) pourCandidates.set(key, { cat: addCat(pp[0].cat, pp[0].menu) });
}
let pourMatched = 0;
for (const p of pos.products.filter((x) => x.kind !== 'item')) {
  const hit = pourCandidates.get(norm(p.name)) ?? pourCandidates.get(stripServing(p.name));
  if (hit) {
    pourCats[p.id] = { cats: [hit.cat], primary: hit.cat };
    pourMatched++;
  }
}

const out = {
  marker: MARKER,
  source: src.source,
  removeIds,
  upserts,
  groups,
  itemSetups,
  categories: { parents: catParents },
  pourCats,
};
writeFileSync('src/library/toast-import.json', JSON.stringify(out, null, 1));
console.log(JSON.stringify({
  items: upserts.length,
  matchedExisting: matchedCount,
  newItems: upserts.length - matchedCount,
  removedItems: removeIds.length,
  groups: groups.length,
  pourReTagged: pourMatched,
  categories: Object.keys(catParents).length,
  unpriced: flags.unpriced.length,
  sizeBased: flags.sizeBased.length,
  negativeDeltas: flags.negativeDelta.length,
}, null, 1));
console.log('unpriced (placeholders):', flags.unpriced.join(' · '));
if (flags.negativeDelta.length) console.log('negative deltas:', flags.negativeDelta.slice(0, 10).join(' · '));
