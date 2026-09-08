# 5C Macros

A PWA for Claremont dining hall menus **with macro tracking**. The existing 5Cs Menu app
shows item names only — but every upstream vendor publishes full nutrition, and it gets
thrown away at the API layer. This keeps it.

## Run

```bash
node src/scrape.mjs          # refresh public/menu.json
python3 -m http.server 8731 --directory public
```

Open http://localhost:8731. On a phone: Share → Add to Home Screen.

## How it works

There is no server. `src/scrape.mjs` pulls from three vendors, normalizes them into one
schema, and writes `public/menu.json`. The frontend is static and reads that file.

This is deliberate — none of the upstream sources send CORS headers, so a browser can't
fetch them directly. Doing it at build time also means we hit each source once a day
instead of once per user.

Re-run the scraper on a cron (or a GitHub Action) and redeploy the `public/` folder
anywhere static: Netlify, Vercel, GitHub Pages, Cloudflare Pages.

`sw.js` serves the shell stale-while-revalidate: a cached response goes out immediately
and the file is refetched in the background, so a new build lands on the next load. It
was cache-first with no revalidation, which froze each client at whatever build it first
cached — shipped changes were invisible until the worker itself was replaced. If a
browser is somehow still stuck on an old build:

```js
navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister()));
caches.keys().then((ks) => ks.forEach((k) => caches.delete(k)));
```

## Coverage

| Hall | Vendor | Days | Items | With macros |
|---|---|---|---|---|
| Frank | Pomona | 5 | 360 | 83% |
| Frary | Pomona | 7 | 495 | 91% |
| Hoch-Shanahan | Sodexo | 7 | 867 | 98% |
| McConnell | Bon Appétit | 1 | 670 | 82% |
| Collins | Bon Appétit | 1 | 644 | 97% |
| Malott | Bon Appétit | 1 | 317 | 97% |

Oldenborg returns an empty feed upstream.

The scraper reads only *today* from Bon Appétit. Their public pages do in fact expose
other dates at `/cafe/<slug>/YYYY-MM-DD/` (about a week out, verified returning distinct
menus) — we just don't walk them yet, so those three halls stay one-day while Pomona and
Sodexo give a full week.

## Items without nutrition data

17–18% of items have no macros upstream ("Today's Soup", "Have A Nice Day"). These are
shown as `no nutrition data`, can still be logged so the day's record is complete, and are
**excluded from totals** with a count surfaced in the bar (`2 items w/o data`).

Never silently counted as zero — that would quietly understate the day.

At McConnell the gap is structural rather than scattered. The hall is 81% covered, but
Bon Appétit publishes nothing for its made-to-order lines, so whole stations come through
blank — `global`, `comfort`, `chef's table`, `herbivore`, `stocks`, `sweets` — while
`ovens`, `build your own sandwich`, `pasta bar` and the juice bar are at 100%. The blank
stations sort first, which makes a well-covered hall look empty on arrival.

So the app flags any station where *every* item lacks macros: a banner above the list
naming them, plus a `no macros` badge on the station header. It is computed from the data
rather than hard-coded per hall, so it corrects itself if a vendor starts or stops
publishing. Across the current 26 hall/meal views it fires on exactly the three McConnell
ones; Frank's 17% of scattered misses do not trip it, because those are individual items
and not a section-wide hole.

### Collapsing a station

Tapping a station header folds it away; the header keeps an item count so a folded
section still says how much is under it. State is stored per `hall|station`, because the
same station name means different things at different halls — folding McConnell's `grill`
should not fold Frank's — and it survives both re-renders and reloads.

A section only stays folded while the search box is empty. A hit hidden inside a section
collapsed an hour earlier would read as "no results", so searching opens everything and
clearing the box restores the folds.

## Layout

```
src/scrape.mjs   three parsers -> one normalized JSON
public/          the app (static, deployable as-is)
  menu.json      generated; do not edit
DATA_SOURCES.md  endpoints, payload shapes, gotchas
```

## Units and portions

The `g` / `oz` button sits in the search row, next to `Macros only`. It swaps the serving display from the vendor's free-text
string (`4 oz`, `1/4 Cup`, `1 6 FLOZ`) to a real weight (`113 g`, `65 g`, `170 ml`).

Macros are already metric everywhere (g / mg), so only the serving line changes.

The weight is recovered per vendor, not converted from the display string blindly:

- **Sodexo** — `gramWeight`, a clean integer. 100% coverage.
- **Bon Appétit** — `servingSize`, uniformly in oz. × 28.3495.
- **Pomona** — parsed from `@servingDescription`, falling back to `@servingSize`.
  That field is grams *only* for weight-coded recipes; with `@servingSizeUnit: EA` it
  is a count (`1.00`) and `BM` returns batch nonsense (`6566.50`), so both are rejected.

Volumetric portions stay volumetric — `1 8 FLOZ` reads as `237 ml`, `1/4 Cup` as `59 ml`
— and a measured gram weight does **not** override them. Sodexo reports the smoothie as
233 g, but 237 ml is what you are actually pouring.

Recognised volumes: fl oz, cup, tbsp, tsp, pint, quart, gallon, ml, l. Everything else
(oz, lb, g) becomes grams. Where both appear (`8 Oz/1 Cup`) the leading measure wins.

385 of 3353 items (11%) have no metric amount upstream. Those show a plain count
(`1 each`, `1 patty`, `1 egg`) rather than inventing a number.

Pomona also leaks internal recipe/pan codes into that field — `1 FHP2`, `1 SHEE`,
`12 SHT2`, `42.5 BM`. They are batch identifiers, not units, and their quantities are in
batch terms, so no honest serving can be derived: they are dropped, not rendered.
`0.0 oz` is dropped for the same reason. Unit words are lower-cased so `1 EA`,
`1 Each` and `1 MUFFIN` stop reading three different ways.

### Editing a portion

In `g` mode the stepper edits an actual weight rather than multiples of whatever the
vendor calls one serving — `85 g → 95 g → 105 g` for scrambled egg whites, stepping by
5/10/25/50 g depending on portion size. Tap the number to type an exact amount.

Items with no recovered weight (and everything in `oz` mode) fall back to 0.5× serving
steps, and tapping the number asks for servings instead.

Macros scale continuously off the entered weight: 150 g of a 85 g / 46.2 kcal / 9.2 g
protein serving logs as 82 kcal / 16.2 g protein.

The stored multiplier keeps 3 decimals — a 10 g step on an 85 g serving is 0.1176×, and
rounding that to one decimal drifts the weight by about a gram per tap.

## Storage

`localStorage` — food log, goals, last hall, unit preference. Per-device, no accounts,
nothing leaves the phone.
# 5c_menu_testing
