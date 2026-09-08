// 5C menu scraper -> normalized JSON with macros.
// No deps. Run: node src/scrape.mjs

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128 Safari/537.36';

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.text();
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
        name: clean(r['@description'] || r['@shortName']) || 'Unknown',
        station: r['@category'] || 'Other',
        serving: tidyServing(r['@servingDescription']),
        grams: w?.[0] ?? null, gUnit: w?.[1] ?? null,
        ...macros, tags,
      });
    }
  }
  return { name: hall, vendor: 'Pomona', days };
}

// ---------- Sodexo (Hoch-Shanahan) ----------
// 7-day BiteMenu page with a JSON array in <div id='nutData'>
async function sodexo() {
  const d = new Date();
  const stamp = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  const html = await get(`https://menus.sodexomyway.com/BiteMenu/MenuOnly?menuId=15258&locationId=13147001&startdate=${stamp}`);
  const arr = JSON.parse(sliceJson(html, html.indexOf('nutData'), '['));
  const days = {};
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
          (days[date] ??= {})[m] ??= [];
          days[date][m].push({
            name: clean(it.formalName) || 'Unknown',
            station: c.courseName || it.course || 'Other',
            serving: tidyServing(it.portion) ?? tidyServing(it.portionSize),
            ...(() => {
              const w = weightFromText(it.portion);
              if (w?.[1] === 'ml') return { grams: w[0], gUnit: 'ml' };
              const g = num(it.gramWeight);
              return g ? { grams: g, gUnit: 'g' } : { grams: w?.[0] ?? null, gUnit: w?.[1] ?? null };
            })(),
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
  return { name: 'Hoch-Shanahan', vendor: 'Sodexo', days };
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
  const date = new Date().toISOString().slice(0, 10);
  const days = {};
  const re = /Bamco\.dayparts\[['"][^'"]+['"]\]\s*=\s*/g;
  for (let m; (m = re.exec(html)); ) {
    const dp = JSON.parse(sliceJson(html, m.index + m[0].length));
    const mealName = meal(dp.label);
    if (!mealName) continue;
    for (const st of dp.stations ?? []) {
      const station = String(st.label ?? 'Other').replace(/<[^>]+>/g, '').trim() || 'Other';
      for (const id of st.items ?? []) {
        const it = items[id];
        if (!it) continue;
        const nd = it.nutrition_details ?? {};
        const g = (k) => num(nd[k]?.value);
        (days[date] ??= {})[mealName] ??= [];
        days[date][mealName].push({
          name: clean(it.label) || 'Unknown',
          station,
          serving: nd.servingSize ? tidyServing(`${nd.servingSize.value} ${nd.servingSize.unit}`) : null,
          ...(() => {
            const w = weightFromText(`${nd.servingSize?.value ?? ''} ${nd.servingSize?.unit ?? ''}`);
            return { grams: w?.[0] ?? null, gUnit: w?.[1] ?? null };
          })(),
          cal: g('calories') ?? num(it.nutrition?.kcal), fat: g('fatContent'),
          carbs: g('carbohydrateContent'), protein: g('proteinContent'),
          fiber: g('fiberContent'), sugar: g('sugarContent'),
          sodium: g('sodiumContent'), satFat: g('saturatedFatContent'),
          tags: Object.values(it.cor_icon ?? {}),
        });
      }
    }
  }
  return { name: hall, vendor: 'Bon Appetit', days };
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

const halls = {};
for (const [key, fn] of JOBS) {
  try {
    const h = await fn();
    const items = Object.values(h.days).flatMap((d) => Object.values(d).flat());
    const withMacro = items.filter((i) => i.protein != null && i.cal != null).length;
    if (items.length) halls[key] = h;
    console.log(`${key.padEnd(11)} ${String(Object.keys(h.days).length).padStart(2)}d ${String(items.length).padStart(4)} items  ${items.length ? Math.round((withMacro / items.length) * 100) : 0}% macros`);
  } catch (e) {
    console.log(`${key.padEnd(11)} FAILED: ${e.message}`);
  }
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

const out = { generated: new Date().toISOString(), halls };
const { writeFileSync } = await import('node:fs');
writeFileSync(new URL('../public/menu.json', import.meta.url), JSON.stringify(out));
console.log(`\nwrote public/menu.json (${(JSON.stringify(out).length / 1024).toFixed(0)} KB)`);
