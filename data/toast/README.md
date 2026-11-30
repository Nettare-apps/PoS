# Nettare menu and modifier database (Toast export)

Source: Toast MenuExportV2 for Nettare, from the business date 2026-11-28 nightly export.
It's a snapshot of Toast as it stood then. Changes made on Nov 30 aren't in it, such as the four café drinks removed that day (Blueberry Harvest Capp, Strawberry Soda, Strawberry Lavender Matcha, Carrot Cake Latte).
It describes the current live menu, not the planned layout from the Modifier Rebuild Board.

## Files
- nettare_menu_db.json: the full normalized database (start here).
- items.csv: one row per unique item, flattened for quick review.
- modifier_options.csv: one row per option per modifier group.
- build.py: the script that turns a Toast MenuExportV2 file into these files. Rerun it on any future export.

## nettare_menu_db.json
- menus[]: guid, name, visibility, start_time_local / end_time_local (HH:mm, Central Standard Time), days_available_bits (Toast weekday bitmask), groups[]
  - groups[]: guid, name, path (menu group then subgroup names), item_guids[] (in button order), subgroups[] (same shape)
- items[]: one per unique item guid. An item can sit in several menus or groups; see placements[].
  - price: base price. null means the item is priced by its size group (see modifier groups with is_size_group = true).
  - menu_specific_prices: Toast's per-menu price overrides, if any.
  - modifier_group_guids[]: groups asked for this item, in Toast's prompt order. Size groups are included.
- modifier_groups[]: one per unique group guid.
  - min_selections / max_selections: 0 min means optional, and max 0 means unlimited.
  - pricing_mode: REPLACES_PRICE = a size group (each option's price replaces the item price); ADJUSTS_PRICE = an add-on (the option price is added).
  - pricing_strategy: NONE or a Toast group-pricing rule.
  - options[]: item_guid (in Toast every modifier option is backed by an item), name, price, is_default, nested_group_guids[] (groups asked next when this option is picked, i.e. nested modifiers).
  - attached_to_item_count: how many items use the group directly.
- premodifier_groups[]: Toast pre-modifiers (No, Sub, Allergies, etc.).

## Notes for building on it
- Guids are stable Toast IDs, so you can join to sales exports (ItemSelectionDetails / ModifiersSelectionDetails) on them.
- Several old groups are duplicates; the Modifier Rebuild Board holds the de-duplicated plan.
