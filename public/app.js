'use strict';

const LS = { log: '5c.log', goals: '5c.goals', hall: '5c.hall', metric: '5c.metric', collapsed: '5c.collapsed' };
const DEFAULT_GOALS = { cal: 2000, protein: 150, carbs: 200, fat: 65 };
const MEAL_ORDER = ['breakfast', 'brunch', 'lunch', 'dinner'];

// Which campus owns each hall, with that college's official brand color.
// `on` is the text color that stays legible on top of `fill`; `ink` is a
// variant dark enough to read as text on the light background -- Mudd gold
// and Pitzer orange both fail that test at their published values.
const CAMPUS = {
  frank:     { code: 'POM', name: 'Pomona',           fill: '#0057b8', ink: '#0057b8', on: '#fffdf8' },
  frary:     { code: 'POM', name: 'Pomona',           fill: '#0057b8', ink: '#0057b8', on: '#fffdf8' },
  hoch:      { code: 'HMC', name: 'Harvey Mudd',      fill: '#fdb913', ink: '#7a5600', on: '#12110f' },
  mcconnell: { code: 'PZ',  name: 'Pitzer',           fill: '#ed8b00', ink: '#9c5c00', on: '#12110f' },
  collins:   { code: 'CMC', name: 'Claremont McKenna',fill: '#862633', ink: '#862633', on: '#fffdf8' },
  malott:    { code: 'SCR', name: 'Scripps',          fill: '#396c4f', ink: '#396c4f', on: '#fffdf8' },
};
const FALLBACK_CAMPUS = { code: '5C', name: '', fill: '#12110f', ink: '#12110f', on: '#fffdf8' };
const campusOf = (hall) => CAMPUS[hall] ?? FALLBACK_CAMPUS;

const load = (k, fb) => { try { return JSON.parse(localStorage.getItem(k)) ?? fb; } catch { return fb; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const $ = (s) => document.querySelector(s);
// The device's own calendar date. toISOString() is UTC, which in Pacific time rolls
// over to tomorrow at 4-5 pm and shows the wrong menu all evening.
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const state = {
  data: null,
  hall: load(LS.hall, null),
  date: todayStr(),
  meal: null,
  q: '',
  macrosOnly: false,
  log: load(LS.log, {}),         // { 'YYYY-MM-DD': { key: {name,hall,mult,cal,protein,carbs,fat} } }
  goals: load(LS.goals, DEFAULT_GOALS),
  metric: load(LS.metric, false),
  // Used as a set of `hall|station`. Scoped per hall because the same station
  // name means different things at different halls -- collapsing McConnell's
  // grill should not collapse Frank's.
  collapsed: load(LS.collapsed, {}),
};

const collapseKey = (station) => `${state.hall}|${station}`;

const keyOf = (hall, item) => `${hall}|${item.station}|${item.name}`;
const hasMacros = (i) => i.cal != null && i.protein != null;

// Upstream serving text is free-form and inconsistent ("3 Oz", "1 EA", "1 6 FLOZ").
// In metric mode show the parsed weight instead, falling back to the raw string
// for the ~20% of items where no real weight could be recovered.
const servingText = (i) =>
  (state.metric && i.grams ? `${i.grams} ${i.gUnit ?? 'g'}` : i.serving) || null;

// In metric mode a portion is edited as a real weight rather than as a multiple of
// whatever the vendor calls one serving. Only possible where a weight was recovered.
const byWeight = (i) => state.metric && i.grams > 0;
const gramStep = (g) => (g < 50 ? 5 : g < 150 ? 10 : g < 500 ? 25 : 50);
const amountLabel = (item, mult) =>
  byWeight(item) ? `${Math.round(mult * item.grams)} ${item.gUnit ?? 'g'}` : `${r1(mult)}×`;
const r1 = (n) => Math.round(n * 10) / 10;
// The stored multiplier needs more precision than it displays: a 10 g step on an
// 85 g serving is 0.1176x, and rounding that to 0.1 drifts the weight by ~1 g a tap.
const r3 = (n) => Math.round(n * 1000) / 1000;

// ---------- data access ----------
const hallsList = () => Object.entries(state.data.halls);
const daysFor = (hall) => Object.keys(state.data.halls[hall]?.days ?? {}).sort();

function mealsFor(hall, date) {
  const d = state.data.halls[hall]?.days[date] ?? {};
  return MEAL_ORDER.filter((m) => d[m]?.length);
}

// Keep hall/date/meal pointing at something that actually exists.
function reconcile() {
  const keys = hallsList().map(([k]) => k);
  if (!keys.includes(state.hall)) state.hall = keys[0];
  const days = daysFor(state.hall);
  if (!days.includes(state.date)) {
    state.date = days.find((d) => d >= todayStr()) ?? days[days.length - 1] ?? state.date;
  }
  const meals = mealsFor(state.hall, state.date);
  if (!meals.includes(state.meal)) state.meal = meals[0] ?? null;
}

// ---------- log ----------
const dayLog = () => (state.log[state.date] ??= {});

function setMult(hall, item, mult) {
  const cur = dayLog()[keyOf(hall, item)]?.mult ?? 0;
  bump(hall, item, r3(mult) - cur);
}

// Ask for an exact amount -- grams in metric mode, servings otherwise.
function editAmount(hall, item) {
  const cur = dayLog()[keyOf(hall, item)]?.mult ?? 1;
  if (byWeight(item)) {
    const u = item.gUnit ?? 'g';
    const v = parseFloat(prompt(`${item.name}\nAmount in ${u}`, Math.round(cur * item.grams)));
    if (Number.isFinite(v) && v >= 0) setMult(hall, item, v / item.grams);
  } else {
    const v = parseFloat(prompt(`${item.name}\nServings (1 = ${item.serving ?? 'one portion'})`, cur));
    if (Number.isFinite(v) && v >= 0) setMult(hall, item, v);
  }
}

function bump(hall, item, delta) {
  const log = dayLog();
  const k = keyOf(hall, item);
  const cur = log[k];
  const mult = r3((cur?.mult ?? 0) + delta);
  if (mult <= 0) delete log[k];
  else {
    log[k] = {
      name: item.name, hall, mult,
      cal: item.cal ?? 0, protein: item.protein ?? 0,
      carbs: item.carbs ?? 0, fat: item.fat ?? 0,
      grams: item.grams ?? null, gUnit: item.gUnit ?? null,
      // Upstream has no nutrition for this item. Logged so the day is complete,
      // but excluded from totals and surfaced, never counted as a silent zero.
      nodata: !hasMacros(item) || undefined,
    };
  }
  save(LS.log, state.log);
  renderTotals();
  renderList();
}

function totals() {
  const t = { cal: 0, protein: 0, carbs: 0, fat: 0, unknown: 0 };
  for (const e of Object.values(dayLog())) {
    if (e.nodata) { t.unknown++; continue; }
    t.cal += e.cal * e.mult; t.protein += e.protein * e.mult;
    t.carbs += e.carbs * e.mult; t.fat += e.fat * e.mult;
  }
  return t;
}

// A station where the vendor publishes nothing at all, as opposed to the odd
// item missing a number. Bon Appetit does this for its made-to-order lines, so
// entire sections come through blank -- and they sort first at McConnell, which
// makes a well-covered hall look broken. Worth naming the gap explicitly.
function blankStations(items) {
  const st = new Map();
  for (const i of items) {
    const e = st.get(i.station) ?? { n: 0, withMacros: 0 };
    e.n++;
    if (hasMacros(i)) e.withMacros++;
    st.set(i.station, e);
  }
  // A lone undocumented item is noise, not a pattern.
  return new Set([...st].filter(([, e]) => e.withMacros === 0 && e.n > 1).map(([s]) => s));
}

// ---------- render ----------
function renderChips(el, items, active, onPick, decorate) {
  el.replaceChildren(...items.map(([val, label, disabled]) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.setAttribute('aria-selected', String(val === active));
    if (disabled) b.disabled = true;
    b.onclick = () => onPick(val);
    decorate?.(b, val);
    return b;
  }));
}

// Paint the whole UI in the selected hall's campus color.
function applyCampus() {
  const c = campusOf(state.hall);
  const r = document.documentElement.style;
  r.setProperty('--acc', c.fill);
  r.setProperty('--accInk', c.ink);
  r.setProperty('--accOn', c.on);
  document.querySelector('h1').textContent = c.code;
  document.querySelector('h1').title = c.name;
}

function renderHeader() {
  applyCampus();
  renderChips($('#halls'), hallsList().map(([k, h]) => [k, h.name]), state.hall, (v) => {
    state.hall = v; save(LS.hall, v); reconcile(); renderAll();
  }, (b, v) => {
    const c = campusOf(v);
    b.style.setProperty('--chip', c.fill);
    b.style.setProperty('--chipOn', c.on);
    b.title = c.name;
  });
  renderChips($('#meals'), mealsFor(state.hall, state.date).map((m) => [m, m[0].toUpperCase() + m.slice(1)]),
    state.meal, (v) => { state.meal = v; renderList(); });

  const days = daysFor(state.hall);
  const i = days.indexOf(state.date);
  $('#prev').disabled = i <= 0;
  $('#next').disabled = i < 0 || i >= days.length - 1;

  const d = new Date(state.date + 'T12:00:00');
  const today = todayStr();
  const rel = state.date === today ? 'Today'
    : d.toLocaleDateString('en-US', { weekday: 'long' });
  $('#dateBtn').innerHTML =
    `${rel}<small>${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</small>`;
}

function renderTotals() {
  const t = totals(), g = state.goals;
  $('#tCal').textContent = Math.round(t.cal);
  $('#gCal').textContent = g.cal;
  $('#unknown').textContent = t.unknown ? `${t.unknown} item${t.unknown > 1 ? 's' : ''} w/o data` : '';
  for (const [id, key] of [['P', 'protein'], ['C', 'carbs'], ['F', 'fat']]) {
    $('#t' + id).textContent = Math.round(t[key]) + 'g';
    $('#b' + id).style.width = Math.min(100, (t[key] / g[key]) * 100) + '%';
  }
  if (!$('#logPanel').hidden) renderLog();
}

function renderLog() {
  const panel = $('#logPanel');
  const entries = Object.entries(dayLog());
  const rows = entries.map(([k, e]) => {
    const row = document.createElement('div');
    row.className = 'logRow';
    row.innerHTML = `<div class="nm">${esc(e.name)}
      <small>${state.metric && e.grams ? `${Math.round(e.mult * e.grams)} ${e.gUnit ?? 'g'}` : `${r1(e.mult)}×`} · ${e.nodata
        ? 'no nutrition data'
        : `${Math.round(e.cal * e.mult)} kcal · ${r1(e.protein * e.mult)}P ${r1(e.carbs * e.mult)}C ${r1(e.fat * e.mult)}F`}</small></div>`;
    const rm = document.createElement('button');
    rm.className = 'add'; rm.textContent = '×';
    rm.onclick = () => { delete dayLog()[k]; save(LS.log, state.log); renderTotals(); renderList(); };
    row.append(rm);
    return row;
  });

  if (!rows.length) {
    const e = document.createElement('div');
    e.className = 'logEmpty';
    e.textContent = 'Nothing logged yet — tap + on any item.';
    rows.push(e);
  }

  const foot = document.createElement('div');
  foot.className = 'logFoot';
  const goalBtn = document.createElement('button');
  goalBtn.textContent = 'Set goals';
  goalBtn.onclick = editGoals;
  const clr = document.createElement('button');
  clr.textContent = 'Clear day';
  clr.onclick = () => {
    if (!entries.length || confirm('Clear everything logged for this day?')) {
      delete state.log[state.date]; save(LS.log, state.log); renderTotals(); renderList();
    }
  };
  foot.append(goalBtn, clr);
  panel.replaceChildren(...rows, foot);
}

function editGoals() {
  const g = state.goals;
  const v = prompt('Daily goals — cal, protein, carbs, fat', `${g.cal}, ${g.protein}, ${g.carbs}, ${g.fat}`);
  if (!v) return;
  const n = v.split(',').map((x) => parseInt(x.trim(), 10));
  if (n.length === 4 && n.every((x) => x > 0)) {
    state.goals = { cal: n[0], protein: n[1], carbs: n[2], fat: n[3] };
    save(LS.goals, state.goals); renderTotals();
  }
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function renderList() {
  renderHeader();
  const main = $('#list');
  const items = state.data.halls[state.hall]?.days[state.date]?.[state.meal] ?? [];
  const q = state.q.toLowerCase();
  const shown = items.filter((i) =>
    (!q || i.name.toLowerCase().includes(q)) && (!state.macrosOnly || hasMacros(i)));

  if (!shown.length) {
    main.innerHTML = `<div class="empty">${items.length
      ? 'Nothing matches that filter.'
      : 'No menu posted for this meal.'}</div>`;
    return;
  }

  const blank = blankStations(items);

  const byStation = new Map();
  for (const i of shown) {
    if (!byStation.has(i.station)) byStation.set(i.station, []);
    byStation.get(i.station).push(i);
  }

  const log = dayLog();
  const frag = document.createDocumentFragment();

  if (blank.size) {
    const w = document.createElement('div');
    w.className = 'warn';
    const names = [...blank].join(', ');
    w.innerHTML = `<b>${blank.size} station${blank.size > 1 ? 's publish' : ' publishes'} no nutrition data</b>
      <span>${esc(names)}</span>
      <span class="warnNote">Upstream omits macros for these — usually made-to-order lines.
      You can still log the items; they count toward the day but not toward totals.</span>`;
    frag.append(w);
  }

  for (const [station, list] of byStation) {
    const sec = document.createElement('section');
    sec.className = 'station';
    const key = collapseKey(station);
    // While searching, every section opens: a hit hidden inside a section
    // collapsed an hour ago reads as "no results", which is worse than noise.
    const collapsed = !state.q && !!state.collapsed[key];

    const btn = document.createElement('button');
    btn.className = 'stHead';
    btn.setAttribute('aria-expanded', String(!collapsed));
    const caret = document.createElement('span');
    caret.className = 'caret';
    caret.textContent = collapsed ? '\u25b8' : '\u25be';
    const nm = document.createElement('span');
    nm.textContent = station;
    const count = document.createElement('span');
    count.className = 'stCount';
    count.textContent = `(${list.length})`;
    btn.append(caret, nm, count);
    if (blank.has(station)) {
      const b = document.createElement('span');
      b.className = 'noData';
      b.textContent = 'no nutrition data (non-error)';
      btn.append(b);
    }
    const h = document.createElement('h2');
    h.append(btn);
    sec.append(h);

    const body = document.createElement('div');
    body.hidden = collapsed;
    for (const item of list) body.append(itemEl(item, log[keyOf(state.hall, item)]));
    sec.append(body);

    // Toggled in place rather than through renderList, so the page does not
    // jump under the finger that just tapped the header.
    btn.onclick = () => {
      const nowCollapsed = !body.hidden;
      body.hidden = nowCollapsed;
      btn.setAttribute('aria-expanded', String(!nowCollapsed));
      caret.textContent = nowCollapsed ? '\u25b8' : '\u25be';
      if (nowCollapsed) state.collapsed[key] = true;
      else delete state.collapsed[key];
      save(LS.collapsed, state.collapsed);
    };

    frag.append(sec);
  }
  main.replaceChildren(frag);
}

function itemEl(item, logged) {
  const el = document.createElement('article');
  el.className = 'item' + (logged ? ' on' : '');

  const top = document.createElement('div');
  top.className = 'itemTop';

  const info = document.createElement('div');
  info.className = 'itemInfo';
  const macro = hasMacros(item)
    ? `<span class="m">${Math.round(item.cal)} kcal</span>
       <span class="m"><i>P</i> ${r1(item.protein)}</span>
       <span class="m"><i>C</i> ${item.carbs != null ? r1(item.carbs) : '–'}</span>
       <span class="m"><i>F</i> ${item.fat != null ? r1(item.fat) : '–'}</span>`
    : `<span class="nomacro">no nutrition data</span>`;
  info.innerHTML = `<div class="nm">${esc(item.name)}</div>
    <div class="meta">${macro}${servingText(item) ? `<span>${esc(servingText(item))}</span>` : ''}
    ${(item.tags ?? []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>`;
  info.onclick = () => toggleDetail(el, item);
  top.append(info);

  if (logged) {
    const st = document.createElement('div');
    st.className = 'stepper';
    // One step is a sane weight increment by weight, else half a serving.
    const d = byWeight(item) ? gramStep(item.grams) / item.grams : 0.5;
    const mk = (txt, n) => {
      const b = document.createElement('button');
      b.textContent = txt;
      b.onclick = () => bump(state.hall, item, n);
      return b;
    };
    const cnt = document.createElement('b');
    cnt.textContent = amountLabel(item, logged.mult);
    cnt.title = 'Tap to enter an exact amount';
    cnt.onclick = () => editAmount(state.hall, item);
    st.append(mk('−', -d), cnt, mk('+', d));
    top.append(st);
  } else {
    const add = document.createElement('button');
    add.className = 'add'; add.textContent = '+';
    add.setAttribute('aria-label', 'Add ' + item.name);
    add.onclick = () => { bump(state.hall, item, 1); toast(item.name); };
    top.append(add);
  }

  el.append(top);
  return el;
}

function toggleDetail(el, item) {
  const open = el.querySelector('.detail');
  if (open) { open.remove(); return; }
  const d = document.createElement('div');
  d.className = 'detail';
  const rows = [
    ['Serving', servingText(item)],
    // Sodexo publishes kcal as a float (227.4); a tenth of a calorie is noise, and the
    // summary row already rounds it -- keep the two readings identical.
    ['Calories', item.cal == null ? null : Math.round(item.cal), ' kcal'],
    ['Protein', item.protein, 'g'],
    ['Carbs', item.carbs, 'g'], ['Fat', item.fat, 'g'], ['Sat fat', item.satFat, 'g'],
    ['Fiber', item.fiber, 'g'], ['Sugar', item.sugar, 'g'], ['Sodium', item.sodium, 'mg'],
  ].filter(([, v]) => v != null && v !== '');
  d.innerHTML = rows.map(([k, v, u]) => `<div><span>${k}</span><b>${v}${u ?? ''}</b></div>`).join('')
    + (item.allergens?.length ? `<div class="allerg">Allergens: ${esc(item.allergens.join(', '))}</div>` : '');
  el.append(d);
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = 'Added ' + msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 1300);
}

function renderAll() { renderHeader(); renderTotals(); renderList(); }

// ---------- events ----------
function shiftDay(n) {
  const days = daysFor(state.hall);
  const i = days.indexOf(state.date) + n;
  if (i >= 0 && i < days.length) { state.date = days[i]; reconcile(); renderAll(); }
}
$('#prev').onclick = () => shiftDay(-1);
$('#next').onclick = () => shiftDay(1);
$('#dateBtn').onclick = () => { state.date = todayStr(); reconcile(); renderAll(); };
$('#search').oninput = (e) => { state.q = e.target.value; renderList(); };
$('#filterBtn').onclick = (e) => {
  state.macrosOnly = !state.macrosOnly;
  e.target.setAttribute('aria-pressed', String(state.macrosOnly));
  renderList();
};
$('#unitBtn').onclick = (e) => {
  state.metric = !state.metric;
  save(LS.metric, state.metric);
  e.target.textContent = state.metric ? 'g' : 'oz';
  e.target.setAttribute('aria-pressed', String(state.metric));
  renderList();
  if (!$('#logPanel').hidden) renderLog();
};
$('#totalsToggle').onclick = () => {
  const p = $('#logPanel');
  p.hidden = !p.hidden;
  if (!p.hidden) renderLog();
};

// ---------- boot ----------
fetch('menu.json')
  .then((r) => r.json())
  .then((d) => {
    state.data = d;
    $('#unitBtn').textContent = state.metric ? 'g' : 'oz';
    $('#unitBtn').setAttribute('aria-pressed', String(state.metric));
    reconcile();
    renderAll();
  })
  .catch(() => { $('#list').innerHTML = '<div class="empty">Could not load menu data.</div>'; });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
