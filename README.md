# Pour Register: handoff packet

This packet carries the POS prototype work into a Claude Code project.

| Path | What it is |
|---|---|
| `CLAUDE.md` | Instructions Claude Code reads automatically: context, how Conner works, the non-negotiables. Put it at the repo root. |
| `SPEC.md` | The full product spec and decisions log. |
| `prototype/pour-register.html` | The clickable prototype (version 39) and the reference for behavior. Open it in a browser. Test PINs are 1111 (staff) and 2222 (manager). Eight small bug fixes were applied on 2026-10-27 (listed in the comment at the top of the file); behavior is otherwise version 39. |
| `data/pos_data.json` | Seed library: 376 products, 18 categories, starting counts (377 at handoff; the Lunch Burger was consolidated on 2026-10-27 — see `data/README.md`). |
| `data/sources/` | The scripts and extracted data used to build the seed. |
| `data/README.md` | Notes on the seed data. |

## Starting in Claude Code

1. Create a new repo, for example `pour-register`, and copy this folder's contents into it, keeping `CLAUDE.md` at the root.
2. Open it in Claude Code.
3. A good first prompt: "Read CLAUDE.md and SPEC.md, open the prototype, then propose a stack and a build plan for the first milestone. Don't write code yet."

A sensible first milestone is the library, the pricing engine and the event log, with tests. Most other behavior depends on those three.

## Live app

**https://pour-register.conner-obyrne.workers.dev** — a Cloudflare Worker on Conner's account (worker
`pour-register`, next to the staff site). Data is on-device per browser until the backend decision, so each
iPad/phone has its own library, tabs and log. Since 2026-12-19 it is kept in the browser's larger store
(IndexedDB) rather than localStorage, whose ~5 MB cap the library history plus an every-button-press log
would outgrow (Conner: a stopgap, still single-device, nothing logged less). A device's earlier localStorage
save is copied across on first run, checked, and left in place as a backup; see `src/storage/idb.ts`. Deploy: `./scripts/deploy.sh` (cloud sessions
deploy through the plain Workers script API with the proxy-injected token; `npx wrangler deploy` works anywhere
with normal Cloudflare auth). Deploys are manual — pushing to `main` does not deploy.

## Development

The production build lives alongside the handoff: TypeScript, Vite + React, money as integer cents.

| Path | What it is |
|---|---|
| `src/engine/` | The pricing engine (SPEC §5) and happy hour (§14) as pure functions. Each cites the prototype lines it is faithful to. |
| `src/library/` | The library's draft → publish → revert lifecycle with full publish history, the seed loader, normalization, category cascades. |
| `src/events/` | The append-only event log (§15), with the committed/tap split. |
| `src/ui/` | The Library app (SPEC §7) and, from milestone 2, the PIN lock, Floor and Register (§3, §8, §11). |
| `src/register/` | The register domain: tabs, the line lifecycle, send/hold/fire by course, the pending lock, close with depletion, floor colours. |
| `src/storage/` | On-device adapters (IndexedDB, with localStorage as the fallback) — a stand-in until the backend decision; swapping in the real backend is an adapter change. |
| `tests/reference/prototype-ref.mjs` | The prototype's float formulas, ported verbatim — the golden reference. |
| `tests/golden.sweep.test.ts` | Verifies the cents engine against that reference across the entire seed library. |
| `supabase/migrations/` | **Draft** schema, not applied anywhere; no Supabase project exists yet. |

```
npm install
npm run typecheck && npm test     # engine + library + golden sweep
npm run build
PW_CHROMIUM=/opt/pw-browsers/chromium npm run test:e2e   # smoke, iPad + phone viewports
```
