// 5C menu scraper -> normalized JSON with macros.
// No deps. Run: node src/scrape.mjs

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128 Safari/537.36';

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.text();
}

// Today in Claremont as YYYY-MM-DD, regardless of the machine's zone -- a cron runner
// is usually UTC, which is already tomorrow for the whole Pacific evening.
const campusToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });

// Unix seconds for a Claremont wall-clock time, DST included: ('2026-09-13', '10:30').
function campusUnix(date, hm = '00:00') {
  const utc = Date.parse(`${date}T${hm}:00Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(utc).map((x) => [x.type, x.value]));
  const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return (2 * utc - shown) / 1000;
}

// Extract a balanced JSON literal starting at `from`, ignoring braces inside strings.
function sliceJson(s, from, open = '{') {
  const close = open === '{' ? '}' : ']';
  const start = s.indexOf(open, from);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === open) depth++;
    else if (c === close && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}

// Pomona/Sodexo emit ` where they mean ' ("Today`s Soup").
const clean = (s) => String(s ?? '').replace(/`/g, "'").trim();

const num = (v) => {
  if (v == null) return null;
  const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
};

// --- metric portion weight -------------------------------------------------
// Every vendor ships a numeric portion next to its free-text serving string,
// but only some of them are trustworthy. Returns [value, 'g'|'ml'] or null.
const OZ_G = 28.3495, LB_G = 453.592;
// Volumetric portions stay volumetric: "8 FLOZ" reads as 237 ml, not 233 g.
const VOL_ML = {
  floz: 29.5735, cup: 236.588, cups: 236.588, tbsp: 14.7868, tsp: 4.9289,
  pt: 473.176, pint: 473.176, qt: 946.353, quart: 946.353, gal: 3785.41, ml: 1, l: 1000,
};

const frac = (t) => {
  const m = /^(\d+)\/(\d+)$/.exec(t);
  if (m) return +m[1] / +m[2];
  const n = parseFloat(t);
  return Number.isFinite(n) ? n : null;
};

// Pull a real weight/volume out of free text: "6 Oz", "1 Each/7.5 Oz", "8 fl oz."
function weightFromText(text) {
  const t = String(text ?? '');
  const m = /([\d.]+(?:\/\d+)?)\s*(fl\.?\s*oz|oz|lbs?|grams?|g|ml|l|cups?|tbsp|tsp|pints?|pt|quarts?|qt|gal)\b/i
    .exec(t);
  if (!m) return null;
  const n = frac(m[1]);
  if (n == null || n <= 0) return null;
  const u = m[2].toLowerCase().replace(/\./g, '').replace(/\s/g, '');
  const vol = VOL_ML[u.startsWith('floz') ? 'floz' : u];
  if (vol) return [Math.round(n * vol), 'ml'];
  if (u === 'oz') return [Math.round(n * OZ_G), 'g'];
  if (u.startsWith('lb')) return [Math.round(n * LB_G), 'g'];
  return [Math.round(n), 'g'];
}

// True when the portion text names a volume, so a measured gram weight should not
// override it.
const isVolume = (text) => weightFromText(text)?.[1] === 'ml';

// Pomona leaks internal recipe/pan codes into the serving text -- FHP2, SHEE, SHT2, BM
// are batch identifiers, not units, and their quantities are in batch terms ("42.5 BM"),
// so no honest serving can be derived. Drop them rather than print "42.5 servings".
const OPAQUE = /^(FHP\d*|HHP\d*|SHT\d*|SHEE|QP\d*|BM|PIZ|CK|LOG|PCE|FO|COOK|CUPC|SLCE)$/i;

function tidyServing(text) {
  let t = clean(text);
  if (!t) return null;
  // Sodexo writes "<servings> <qty> <unit>" -- "1 3 EA" is one serving of three.
  // Drop the leading serving count; the qty+unit is the portion. Guarded to bare
  // numerals so Pomona's "1 Patty/4 Oz" is left alone.
  t = t.replace(/^1\s+(\d+(?:\/\d+)?\s+[A-Za-z]+)$/, '$1');
  const m = /^(\S+)\s+(\S+)$/.exec(t);
  if (!m) return t;
  const [, qty, unit] = m;
  const n = frac(qty);
  if (n === 0) return null;                       // "0.0 oz" carries no information
  if (OPAQUE.test(unit)) return null;
  if (/^ea$/i.test(unit)) return `${qty} each`;   // "1 EA" -> "1 each"
  if (/^serv$/i.test(unit)) return `${qty} serving${n === 1 ? '' : 's'}`;
  // Vendors shout inconsistently ("1 MUFFIN", "1 Each", "1 patty"); settle on lower case
  // for plain words, but leave unit abbreviations like oz/g/ml alone.
  // "3 Oz" / "3 OZ" / "3.0 oz" are the same portion written three ways.
  const q = String(n ?? qty).replace(/\.0+$/, '');
  if (/^floz$/i.test(unit)) return `${q} fl oz`;
  if (/^(oz|lbs?|g|kg|ml|l)$/i.test(unit)) return `${q} ${unit.toLowerCase()}`;
  if (/^[A-Za-z]{3,}$/.test(unit)) return `${qty} ${unit.toLowerCase()}`;
  return t;
}

const MEALS = { breakfast: 'breakfast', brunch: 'brunch', lunch: 'lunch', dinner: 'dinner' };
const meal = (s) => MEALS[String(s || '').toLowerCase().trim()] || null;

// ---------- Pomona (Frank, Frary, Oldenborg) ----------
// JSONP: menuData({ EatecExchange: { menu: [ ... ] } })
// Per-recipe "@nutrients" is pipe-delimited, positionally aligned to the block's
// "nutrients" schema string.
const POMONA_KEYS = {
  'Calories (kcal)': 'cal', 'Total Lipid/Fat (g)': 'fat', 'Carbohydrate (g)': 'carbs',
  'Protein (g)': 'protein', 'Total Dietary Fiber (g)': 'fiber', 'Total Sugars (g)': 'sugar',
  'Sodium (mg)': 'sodium', 'Saturated fatty acid (g)': 'satFat',
};

async function pomona(hall, file) {
  const raw = await get(`https://api.pomona.edu/eatec/${file}.json`);
  const body = sliceJson(raw, raw.indexOf('('));
  const blocks = [].concat(JSON.parse(body).EatecExchange?.menu ?? []);
  const days = {};
  for (const b of blocks) {
    const m = meal(b['@mealperiodname']);
    const d = String(b['@servedate'] || '');
    if (!m || d.length !== 8) continue;
    const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
    const labels = String(b.nutrients || '').split('|').map((p) => p.split('~')[0]);
    let recs = b.recipes?.recipe ?? [];
    if (!Array.isArray(recs)) recs = [recs];
    for (const r of recs) {
      if (r['@displayonwebsite'] === 'No') continue;
      const vals = String(r['@nutrients'] || '').split('|').map((v) => v.trim());
      const macros = {};
      labels.forEach((l, i) => {
        const key = POMONA_KEYS[l];
        if (key) macros[key] = num(vals[i]);
      });
      const tags = [].concat(r.dietaryChoices?.dietaryChoice ?? [])
        .map((t) => (typeof t === 'string' ? t : t?.['@name'])).filter(Boolean);
      // @servingSize is grams only for weight-coded recipes; with unit EA it is a
      // count (1.00) and BM yields batch nonsense (6566.50). Parse the text first.
      let w = weightFromText(r['@servingDescription']);
      if (!w && !isVolume(r['@servingDescription'])) {
        const raw = parseFloat(r['@servingSize']);
        if (r['@servingSizeUnit'] !== 'EA' && raw >= 5 && raw <= 2000) w = [Math.round(raw), 'g'];
      }
      (days[date] ??= {})[m] ??= [];
      days[date][m].push({
        // @shortName is the menu-board name: "Beyond Breakfast Sausage" where @description
        // is the recipe card ("Beyond Breafast Sausage (Coop)", "Salsa Bar DESCRIPTION ONLY").
        // It is also what the original 5C Menu API shows.
        name: clean(r['@shortName'] || r['@description']) || 'Unknown',
        station: r['@category'] || 'Other',
        description: '',
        vegan: tags.some((t) => /vegan/i.test(t)),
        vegetarian: tags.some((t) => /vegan|vegetarian/i.test(t)),
        mindful: false,
        serving: tidyServing(r['@servingDescription']),
        grams: w?.[0] ?? null, gUnit: w?.[1] ?? null,
        ...macros, tags,
      });
    }
  }
  return { name: hall, vendor: 'Pomona', days, hours: pomonaHours(hall, days) };
}

// The feed carries no hours, and on brunch days it still calls brunch "Breakfast"
// (Frank's Sunday "Breakfast" is pork roast and pizza). Both come from the posted
// schedule instead, as the hall pages list it:
//   pomona.edu/administration/dining/menus/frank and .../frary
// Recheck those each term. Continental breakfast (7:30-9:30) and Frary's continuous
// service (1:30-4:30) have no menu of their own, so they are left out. Frary runs its
// weekend schedule on holidays too, which this can't see.
const BRUNCH_DAY = { brunch: ['10:30', '13:30'], dinner: ['17:00', '19:30'] };
const FRARY_WEEKDAY = { breakfast: ['07:30', '10:00'], lunch: ['11:00', '13:30'], dinner: ['17:00', '19:30'] };
const POMONA_SCHEDULE = {
  // Sunday first, as getUTCDay counts. Frank's Friday lunch is for language tables only.
  Frank: [BRUNCH_DAY, BRUNCH_DAY, BRUNCH_DAY, BRUNCH_DAY, BRUNCH_DAY, { lunch: ['12:00', '13:00'] }, {}],
  Frary: [BRUNCH_DAY, FRARY_WEEKDAY, FRARY_WEEKDAY, FRARY_WEEKDAY, FRARY_WEEKDAY, FRARY_WEEKDAY, BRUNCH_DAY],
};

// Renames each day's meals to the schedule's (in place) and returns their hours. A
// daytime meal the schedule doesn't list takes the one daytime slot left unclaimed;
// anything still ambiguous keeps its feed name and goes without hours.
function pomonaHours(hall, days) {
  const week = POMONA_SCHEDULE[hall];
  if (!week) return {};
  const hours = {};
  for (const [date, meals] of Object.entries(days)) {
    const slots = week[new Date(`${date}T12:00:00Z`).getUTCDay()];
    const strays = Object.keys(meals).filter((m) => !slots[m] && m !== 'dinner');
    const open = Object.keys(slots).filter((m) => !meals[m] && m !== 'dinner');
    if (strays.length === 1 && open.length === 1) {
      meals[open[0]] = meals[strays[0]];
      delete meals[strays[0]];
    }
    for (const m of Object.keys(meals)) if (slots[m]) (hours[date] ??= {})[m] = slots[m];
  }
  return hours;
}

// ---------- Sodexo (Hoch-Shanahan) ----------
// 7-day BiteMenu page with a JSON array in <div id='nutData'>
async function sodexo() {
  // Each page is the 7 days from startdate. Take next week too: the original serves the
  // week a client's startTime falls in, so browsing ahead has to find days here.
  const base = 'https://menus.sodexomyway.com/BiteMenu/MenuOnly?menuId=15258&locationId=13147001&startdate=';
  const today = campusToday();
  const nextWeek = new Date(Date.parse(`${today}T12:00:00Z`) + 7 * 864e5).toISOString().slice(0, 10);
  const arr = [];
  for (const d of [today, nextWeek]) {
    try {
      const html = await get(base + d.replaceAll('-', '/'));
      arr.push(...JSON.parse(sliceJson(html, html.indexOf('nutData'), '[')));
    } catch (e) {
      if (d === today) throw e; // next week not being up yet is normal
    }
  }
  const days = {}, hours = {};
  for (const day of arr) {
    const date = String(day.date || '').slice(0, 10);
    if (!date) continue;
    for (const dp of day.dayParts ?? []) {
      const m = meal(dp.dayPartName);
      if (!m) continue;
      for (const c of dp.courses ?? []) {
        for (const it of c.menuItems ?? []) {
          const tags = [];
          if (it.isVegan) tags.push('Vegan');
          else if (it.isVegetarian) tags.push('Vegetarian');
          if (it.isMindful) tags.push('Mindful');
          // Every item carries its meal's local service window: "2026-09-13T10:30:00".
          if (it.startTime && it.endTime) (hours[date] ??= {})[m] ??= [it.startTime.slice(11, 16), it.endTime.slice(11, 16)];
          (days[date] ??= {})[m] ??= [];
          days[date][m].push({
            name: clean(it.formalName) || 'Unknown',
            station: c.courseName || it.course || 'Other',
            description: clean(it.description),
            vegan: !!it.isVegan,
            vegetarian: !!(it.isVegan || it.isVegetarian),
            mindful: !!it.isMindful,
            serving: tidyServing(it.portion) ?? tidyServing(it.portionSize),
            ...(() => {
              const w = weightFromText(it.portion);
              if (w?.[1] === 'ml') return { grams: w[0], gUnit: 'ml' };
              const g = num(it.gramWeight);
              return g ? { grams: g, gUnit: 'g' } : { grams: w?.[0] ?? null, gUnit: w?.[1] ?? null };
            })(),
            kcal: typeof it.kcal === 'number' ? it.kcal : null,
            cal: num(it.kcal ?? it.calories), fat: num(it.fat), carbs: num(it.carbohydrates),
            protein: num(it.protein), fiber: num(it.dietaryFiber), sugar: num(it.sugar),
            sodium: num(it.sodium), satFat: num(it.saturatedFat),
            allergens: (it.allergens ?? []).map((a) => a.name).filter(Boolean),
            tags,
          });
        }
      }
    }
  }
  return { name: 'Hoch-Shanahan', vendor: 'Sodexo', days, hours };
}

// ---------- Bon Appetit (McConnell, Collins, Malott) ----------
// Bamco.menu_items holds nutrition; Bamco.dayparts holds the day/meal layout.
// Each campus puts its dining hall on a different path: Pitzer serves McConnell at the
// domain root, while Scripps and CMC also host cafes/coffee bars, so those need the
// hall's own /cafe/<slug>/ path or we would scrape whichever cafe is the site default.
async function bonAppetit(hall, host, path = '/') {
  const html = await get(`https://${host}${path}`);
  // NB: match the assignment exactly -- 'Bamco.menu_items' also hits menu_items_nonce,
  // whose next brace is Bamco.current_cafe, a JS literal with unquoted keys.
  const items = JSON.parse(sliceJson(html, html.indexOf('Bamco.menu_items = ')));
  // dayparts are assigned one at a time: Bamco.dayparts['1'] = {...}
  // The public cafe page only ever exposes today -- there is no date navigation.
  const date = campusToday();
  const days = {}, hours = {};
  const re =/Bamco\.dayparts\[['"][^'"]+['"]\]\s*=\s*/g;
  for (let m; (m = re.exec(html)); ) {
    const dp = JSON.parse(sliceJson(html, m.index + m[0].length));
    const mealName = meal(dp.label);
    if (!mealName) continue;
    if (dp.starttime && dp.endtime) (hours[date] ??= {})[mealName] ??= [dp.starttime, dp.endtime];
    for (const st of dp.stations ?? []) {
      const station = String(st.label ?? 'Other').replace(/<[^>]+>/g, '').trim() || 'Other';
      for (const id of st.items ?? []) {
        const it = items[id];
        if (!it) continue;
        const nd = it.nutrition_details ?? {};
        const g = (k) => num(nd[k]?.value);
        const icons = Object.values(it.cor_icon ?? {});
        (days[date] ??= {})[mealName] ??= [];
        days[date][mealName].push({
          name: clean(it.label) || 'Unknown',
          station,
          description: clean(String(it.description ?? '').replace(/<[^>]+>/g, '')),
          vegan: icons.some((t) => /vegan/i.test(t)),
          vegetarian: icons.some((t) => /vegan|vegetarian/i.test(t)),
          mindful: icons.some((t) => /well.?being|mindful/i.test(t)),
          // The cafe's featured dishes, vs. the always-available bars, drinks and toppings.
          special: Number(it.special) === 1,
          serving: nd.servingSize ? tidyServing(`${nd.servingSize.value} ${nd.servingSize.unit}`) : null,
          ...(() => {
            const w = weightFromText(`${nd.servingSize?.value ?? ''} ${nd.servingSize?.unit ?? ''}`);
            return { grams: w?.[0] ?? null, gUnit: w?.[1] ?? null };
          })(),
          cal: g('calories') ?? num(it.nutrition?.kcal), fat: g('fatContent'),
          carbs: g('carbohydrateContent'), protein: g('proteinContent'),
          fiber: g('fiberContent'), sugar: g('sugarContent'),
          sodium: g('sodiumContent'), satFat: g('saturatedFatContent'),
          tags: icons,
        });
      }
    }
  }
  return { name: hall, vendor: 'Bon Appetit', days, hours };
}

// ---------- run ----------
const JOBS = [
  ['frank', () => pomona('Frank', 'Frank')],
  ['frary', () => pomona('Frary', 'Frary')],
  ['oldenborg', () => pomona('Oldenborg', 'Oldenborg')],
  ['hoch', () => sodexo()],
  ['mcconnell', () => bonAppetit('McConnell', 'pitzer.cafebonappetit.com')],
  ['collins', () => bonAppetit('Collins', 'collins-cmc.cafebonappetit.com', '/cafe/collins/')],
  ['malott', () => bonAppetit('Malott', 'scripps.cafebonappetit.com', '/cafe/malott-dining-commons/')],
];

const { readFileSync, writeFileSync, mkdirSync } = await import('node:fs');
const MENU = new URL('../public/menu.json', import.meta.url);
// A vendor that errors keeps its last good scrape rather than going blank on deploy.
let prev = {};
try { prev = JSON.parse(readFileSync(MENU, 'utf8')).halls ?? {}; } catch {}

const halls = {};
let failed = 0;
for (const [key, fn] of JOBS) {
  try {
    const h = await fn();
    const items = Object.values(h.days).flatMap((d) => Object.values(d).flat());
    const withMacro = items.filter((i) => i.protein != null && i.cal != null).length;
    if (items.length) halls[key] = h;
    console.log(`${key.padEnd(11)} ${String(Object.keys(h.days).length).padStart(2)}d ${String(items.length).padStart(4)} items  ${items.length ? Math.round((withMacro / items.length) * 100) : 0}% macros`);
  } catch (e) {
    failed++;
    if (prev[key]) halls[key] = prev[key];
    console.log(`${key.padEnd(11)} FAILED: ${e.message}${prev[key] ? ' (keeping previous scrape)' : ''}`);
  }
}
if (failed === JOBS.length) {
  console.error('\nevery source failed -- leaving existing output untouched');
  process.exit(1);
}

// Bon Appetit lists the same recipe under several stations; collapse exact repeats.
for (const h of Object.values(halls)) {
  for (const day of Object.values(h.days)) {
    for (const [m, items] of Object.entries(day)) {
      const seen = new Set();
      day[m] = items.filter((i) => {
        const k = `${i.name}|${i.station}`;
        return seen.has(k) ? false : seen.add(k);
      });
    }
  }
}

// Some items carry nutrition for the whole batch -- a hotel pan, a sheet, a
// "DESCRIPTION ONLY" bar -- e.g. 256,701 kcal for Frary's Burger Bar. No real single
// serving on these menus gets near 1500 kcal, so above that the numbers are batch
// totals: dropped as unknown, never shown or summed.
const BATCH_KCAL = 1500;
const MACRO_FIELDS = ['cal', 'kcal', 'fat', 'satFat', 'carbs', 'protein', 'fiber', 'sugar', 'sodium'];
let batch = 0;
for (const h of Object.values(halls)) {
  for (const day of Object.values(h.days)) {
    for (const items of Object.values(day)) {
      for (const i of items) {
        if (!(i.cal > BATCH_KCAL)) continue;
        for (const f of MACRO_FIELDS) if (f in i) i[f] = null;
        batch++;
      }
    }
  }
}
if (batch) console.log(`dropped batch-level nutrition on ${batch} items (> ${BATCH_KCAL} kcal a serving)`);

const out = { generated: new Date().toISOString(), halls };
writeFileSync(MENU, JSON.stringify(out));
console.log(`\nwrote public/menu.json (${(JSON.stringify(out).length / 1024).toFixed(0)} KB)`);

// ---------- 5C Menu API mirror ----------
// Same shape as 5cmenu-cache.jojodmo.com/v1/getMenu, so an existing client only has
// to change domains. Every field it already reads keeps its meaning; macros are new
// and live under `nutrition`, which is null (never zeros) where the vendor publishes
// none. vercel.json rewrites /v1/getMenu/?diningHall=<id> onto these files.
// startTime is ignored: each file holds every scraped day from today on, and the
// client already picks out the day it wants by `time`.
// Keys are the original API's hall ids, including its spelling of "mcconnel".
const API_IDS = { hoch: 'hoch', mcconnell: 'mcconnel', collins: 'collins', malott: 'malott', frank: 'frank', frary: 'frary', oldenborg: 'oldenborg' };

const titleCase = (s) => String(s).toLowerCase().replace(/(^|[\s\-/(&])([a-z])/g, (_, p, c) => p + c.toUpperCase());
const clock = (hm) => {
  const [h, m] = hm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};
// Each vendor's day label as the original writes it. Its own site reads only `time`,
// but other clients may parse `date`.
const DATE_FORMAT = {
  Sodexo: (d) => `${d}T00:00:00`,
  Pomona: (d) => Number(d.replaceAll('-', '')),
  'Bon Appetit': (d) => d,
};

// Station labels as the original writes them:
// Sodexo -- title-cased course with a few renames, ordered hot line first rather than A-Z.
// Pomona -- the category minus a trailing "Station" ("Expo Station" -> "Expo").
// Bon Appetit -- title-cased label; stationOriginal upper-cased.
const SODEXO_ORDER = [
  'EXHIBITION', 'CREATIONS', 'OVEN', 'GRILL', 'SPECIAL BAR SALAD- S', 'SIMPLE SERVINGS', 'MISCELLANEOUS',
  'SOUP BAR', 'HMC SPECIAL SALAD', 'BAKERY', 'SALAD BAR YOGURT', 'CHEF CORNER', 'GROWN PLANT', 'SPECIAL HOT SALAD -N',
];
const SODEXO_RENAME = {
  'SPECIAL BAR SALAD- S': 'Special Salad Station',
  'HMC SPECIAL SALAD': 'HMC Special Salad',
  'SPECIAL HOT SALAD -N': 'Special Hot Salad-n',
};
function stationNames(vendor, name) {
  if (vendor === 'Pomona') {
    const s = name.replace(/\s+Station$/i, '');
    return { station: s, stationOriginal: s };
  }
  if (vendor === 'Sodexo') {
    return { station: SODEXO_RENAME[name] ?? titleCase(name).replace(/\bHmc\b/g, 'HMC'), stationOriginal: name };
  }
  return { station: titleCase(name), stationOriginal: name.toUpperCase() };
}
function orderStations(vendor, entries) {
  // Pomona: the original sorts A-Z on the displayed name. That reproduces Frary almost
  // exactly; Frank follows some other order that nothing in the feed explains.
  if (vendor === 'Pomona') {
    const label = (n) => stationNames(vendor, n).station;
    return entries.sort(([a], [b]) => label(a).localeCompare(label(b)));
  }
  if (vendor !== 'Sodexo') return entries;
  const rank = (n) => (SODEXO_ORDER.includes(n) ? SODEXO_ORDER.indexOf(n) : SODEXO_ORDER.length);
  return entries.sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

const apiItem = (i) => ({
  name: i.name,
  description: i.description ?? '',
  vegan: !!i.vegan,
  vegetarian: !!i.vegetarian,
  mindful: !!i.mindful,
  // The original rounds Sodexo's unrounded kcal (139.45 -> 139); cal is already 1 dp.
  ...(i.cal != null ? { calories: Math.round(i.kcal ?? i.cal) } : {}),
  // Grams, except sodium in mg. `serving` is the tidied vendor text; `grams` is the
  // recovered portion, in gUnit ('g' or 'ml').
  nutrition: [i.cal, i.protein, i.carbs, i.fat].every((v) => v == null) ? null : {
    calories: i.cal ?? null, protein: i.protein ?? null, carbs: i.carbs ?? null, fat: i.fat ?? null,
    satFat: i.satFat ?? null, fiber: i.fiber ?? null, sugar: i.sugar ?? null, sodium: i.sodium ?? null,
    serving: i.serving ?? null, grams: i.grams ?? null, gUnit: i.gUnit ?? null,
  },
});

function getMenu(h) {
  const today = campusToday();
  const dates = Object.keys(h?.days ?? {}).filter((d) => d >= today).sort();
  const menu = [];
  // A gap before the vendor's last published day is a closed day, reported the way the
  // original does. Past that day the vendor just hasn't published yet, so stop there.
  for (let d = today; dates.length && d <= dates[dates.length - 1]; d = addDays(d, 1)) {
    const day = { date: DATE_FORMAT[h.vendor](d), time: campusUnix(d) };
    const meals = {};
    for (const m of Object.keys(MEALS)) {
      // Bon Appetit halls list only the cafe's featured "special" items, as the original
      // does; the full lists stay in menu.json. Items without the flag pass through.
      const items = h.days[d]?.[m]?.filter((i) => i.special !== false);
      if (!items?.length) continue;
      // A meal with no known hours starts and ends at midnight, as the original does.
      const [start, end] = h.hours?.[d]?.[m] ?? [];
      const startTime = campusUnix(d, start), endTime = campusUnix(d, end);
      const stations = new Map();
      for (const i of items) {
        if (!stations.has(i.station)) stations.set(i.station, []);
        stations.get(i.station).push(apiItem(i));
      }
      meals[m] = {
        meal: h.vendor === 'Pomona' ? titleCase(m) : m.toUpperCase(),
        startTime, endTime,
        ...(start && end ? { friendlyHours: `${clock(start)} - ${clock(end)}` } : {}),
        stations: orderStations(h.vendor, [...stations]).map(([name, list]) => ({
          ...stationNames(h.vendor, name), startTime, endTime, menu: list,
        })),
      };
    }
    if (Object.keys(meals).length) day.meals = meals;
    else Object.assign(day, { open: false, messages: { screenMessage: 'Closed today' } });
    menu.push(day);
  }
  return menu;
}

const apiDir = new URL('../public/v1/getMenu/', import.meta.url);
mkdirSync(apiDir, { recursive: true });
const now = Math.floor(Date.now() / 1000);
for (const [key, id] of Object.entries(API_IDS)) {
  const menu = getMenu(halls[key]);
  const response = { menu, cacheMaxAge: 1800 };
  if (!menu.length) response.messages = { screenMessage: 'No menu published right now. Check back soon.' };
  writeFileSync(new URL(`${id}.json`, apiDir), JSON.stringify({ request: { time: now, timeElapsed: '0 ms' }, response }));
}
console.log(`wrote public/v1/getMenu/{${Object.values(API_IDS).join(',')}}.json`);
