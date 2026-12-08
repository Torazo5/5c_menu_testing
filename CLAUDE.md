# Context for anyone (human or LLM) working in this repo

Last updated 2026-09-14.

## What this repo is

Torazo's sandbox for 5C (Claremont Colleges) dining menus, `Torazo5/5c_menu_testing`.
**Nothing here is deployed to the 5C Menu app**, so it's safe to experiment in.

The production backend now lives in a different repo: **`../menu`** (`jojodmo/menu`), a
Node server that is live at `5cmenu-api.jojodmo.com` and serves the 5C Menu iPhone app.
Read **`../menu/CLAUDE.md`** for the full picture: live system, API contract, iOS app
facts, deploys and open issues. Pushing to `main` there deploys to production.

## What's in here

- `src/scrape.mjs`: the original scraper for Sodexo (Hoch), Pomona (Frank, Frary,
  Oldenborg) and Bon Appétit (McConnell, Collins, Malott). Writes `public/menu.json`
  (full normalized data with macros) and `public/v1/getMenu/<hall>.json` (a static
  mirror of the old 5C Menu API format). The parsers in `../menu/app/backend/lib/vendors.js`
  were ported from this file.
- `public/`: a static PWA for browsing menus and tracking macros (`app.js`, `sw.js`).
- `vercel.json`, `src/dev-server.mjs`, `.github/workflows/scrape.yml`: a Vercel-hosted
  version of the getMenu mirror. **Superseded** by `../menu` and not in use.
- `reference-getMenu.json` (untracked): a saved response from the old API (Hoch,
  Sep 6–12, 2026), the ground truth the new backend was matched against.
- `DATA_SOURCES.md`: vendor endpoints, payload shapes, gotchas.

## State

- Current branch: `getmenu-api-mirror` (pushed). `main` has the PWA before the API mirror work.
- Commit `9ee060c` ("Give Pomona meals their posted hours, and call brunch brunch") adds
  `POMONA_SCHEDULE` in `src/scrape.mjs`: Frank and Frary get real meal hours from the
  weekly schedule posted on pomona.edu's hall pages, and on brunch-schedule days the
  feed's "Breakfast" is renamed to brunch. **It has been ported to production**
  (`../menu` commit `e7b6f34`, live). The schedule is hardcoded; recheck it each term.

## Workflow

- Try scraper and format ideas here first; move them to `../menu/app/backend` once they
  work, keeping that repo's parity rules (see its CLAUDE.md).
- To check a change against the live API, use `../menu/app/backend/tools/compare.js`.
- Torazo runs git himself. Don't commit or push without asking.
