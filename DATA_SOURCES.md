# 5C Dining Data Sources — verified 2026-09-07

All three upstream vendors expose **full macros**. jojodmo's public API drops them.

## 1. Pomona (Frank, Frary, Oldenborg) — BEST SOURCE
JSONP, no auth, 7 days ahead, per-item serving size + allergens.

    https://api.pomona.edu/eatec/Frank.json
    https://api.pomona.edu/eatec/Frary.json
    https://api.pomona.edu/eatec/Oldenborg.json

NOTE: old repos use `my.pomona.edu` — DEAD. New host is `api.pomona.edu`.
Discoverable via `data-dining-menu-json-url` attr on pomona.edu/administration/dining/menus/<hall>.

Shape: `menuData({"EatecExchange":{"menu":[ {@servedate,@mealperiodname,nutrients,recipes:{recipe:[...]}} ]}})`
- `nutrients` = schema string: `"Calories (kcal)~CAL|Total Lipid/Fat (g)~TL|...|Protein (g)~PRO|..."` (18 fields)
- each recipe `@nutrients` = pipe-delimited values, positionally aligned to schema. `NA` = missing.
- also: `@description`, `@category` (station), `@servingDescription` ("6 Oz"), `@servingSize`,
  `@servingsPerContainer`, `allergens`, `dietaryChoices`, `ingredients`

Coverage measured: Frank 299/358 (83%), Frary 441/478 (92%)

## 2. Bon Appetit (Collins/CMC, McConnell/Pitzer, Malott/Scripps)
`legacy.cafebonappetit.com/api/2/...` is DEAD (403, auth required) — this is why jojodmo's
API returns empty for collins/malott today.

Working path: scrape `Bamco.menu_items` JS object from the public cafe page HTML.

    https://pitzer.cafebonappetit.com/                             -> McConnell Dining Hall
    https://collins-cmc.cafebonappetit.com/cafe/collins/           -> Collins
    https://scripps.cafebonappetit.com/cafe/malott-dining-commons/ -> Malott Dining Commons

Each campus site hosts several cafes, so the hall needs its own `/cafe/<slug>/` path --
only Pitzer serves the dining hall at the domain root. Scripps' root happens to resolve to
Malott today, but the explicit slug is what pins it. Find the slugs by grepping `/cafe/<x>/`
links out of the site root.

Do NOT key off `Bamco.current_cafe.id`: McConnell and Collins BOTH report `id: 243`
(Malott reports 11082). It is not a unique cafe identifier. The URL is the identity.

Date navigation DOES exist, contrary to earlier notes: `/cafe/<slug>/YYYY-MM-DD/` returns
200 with a genuinely different menu, roughly a week ahead (the site root lists the
available dates as `/cafe/YYYY-MM-DD/` links). The scraper does not walk these yet -- it
reads today only -- so these three halls are 1-day while Pomona/Sodexo are 7-day.

Each item: `nutrition.kcal` + `nutrition_details{calories, servingSize, fatContent,
saturatedFatContent, transFatContent, cholesterolContent, sodiumContent,
carbohydrateContent, fiberContent, sugarContent, proteinContent}` (label/value/unit),
plus `cor_icon` (Vegan/Vegetarian), `station`.

Coverage measured 2026-09-08: McConnell 670 items (82% full macros), Collins 644 (97%),
Malott 317 (97%).

Caveat: a handful of Bon Appetit items are entered at BATCH size, not serving size --
Malott "pesto" reads 128 oz / 17,940 kcal, "teriyaki" 162.9 oz / 3,780 kcal. It is the
vendor's own data, not a parse error, and it is the same class of problem Pomona has
(Frank 19 items >1200 kcal, Frary 26). Nothing filters these yet.

## 3. Sodexo (Hoch-Shanahan, Harvey Mudd)
HTML page with `<div id='nutData'>` containing a JSON array.

    https://menus.sodexomyway.com/BiteMenu/MenuOnly?menuId=15258&locationId=13147001&startdate=YYYY/MM/DD

Per item: kcal, calories, fat, saturatedFat, transFat, polyunsaturatedFat, cholesterol,
sodium, dietaryFiber, sugar, protein, potassium, portionSize, portion, gramWeight,
carbohydrates, iron, calcium, vitaminA, vitaminC, allergens[], isVegan/isVegetarian/isMindful

Coverage: 738/738 items had calories today. Richest source.

## 4. jojodmo cache API (menu names only — NO macros except Hoch calories)
    https://5cmenu-cache.jojodmo.com/v1/getMenu/?diningHall=<hall>&startTime=<unix>&language=en
Halls: hoch, malott, mcconnel (one L), collins, frank, frary, oldenborg
Status today: hoch 738 items (w/ calories), frank 358, frary 478, mcconnel 79 (no calories),
malott/collins/oldenborg EMPTY.
