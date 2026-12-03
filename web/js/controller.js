// Phone controller; the rules every view follows are at the top of
// controller.html. Two worlds, switched at the top right: Charts (the list,
// with the projector plain white, then a bottom bar between charts) and
// Settings (Calibrate, Colour, Info). Info says what each chart leaves out
// on this projector, and why.

import { connect } from './ws.js';
import {
  ISO_SERIES, nearestIndex, evaluateSeries, evaluateGrade, envFromState,
  pixelPitch, vergence, chartPages, orientations, formatDecimal, CARD, calibrationStale, scalingText,
} from './geometry.js';
import { acuityGrades, dialFits } from './charts.js';

const $ = (id) => document.getElementById(id);
let state = null;
const CHART_VIEWS = ['acuity', 'duochrome', 'jcc', 'dial'];
const TAB_VIEW = { calibrate: 'calibrate', colour: 'duochrome', info: 'blank' };
const CHART_NOTES = {
  acuity: 'Visual acuity: chart, line or single optotype',
  duochrome: 'Red-green balance of the sphere',
  dial: 'Astigmatism and its axis',
  jcc: 'Dot target for the Jackson cross-cylinder',
};
// Every page and mode has its own address, so Android's back gesture moves
// between them and a reload stays put: #/charts (the list),
// #/charts/<chart>/<mode>, #/settings/<tab>.
const SLUG = { acuity: 'landolt', duochrome: 'duochrome', jcc: 'dots', dial: 'dial' };
// Charts with modes: [session value, card title, address slug].
const MODES = {
  acuity: { key: 'acuity.mode', list: [['chart', 'Chart', 'chart'], ['line', 'Line', 'line'], ['single', 'Single', 'single']] },
  jcc: { key: 'jcc.pattern', list: [['hex', 'Hexagonal', 'hexagonal'], ['random', 'Random', 'random']] },
};
const VIEW_OF = Object.fromEntries(Object.entries(SLUG).map(([v, sl]) => [sl, v]));
const TABS = Object.keys(TAB_VIEW);
let setup = false; // in the Settings world
let tab = 'calibrate'; // its current tab
let chart = null; // the page in the Charts world: a chart, or null for the list
let lastChart = null; // the chart the Charts button goes back to from the list
try { lastChart = VIEW_OF[localStorage.getItem('telopos.lastChart')] || null; } catch {}

const client = connect('controller', (s) => {
  const first = !state;
  state = s;
  if (first) {
    $('taken').hidden = true;
    // A page opened without a route starts on what the projector shows.
    if (!parse(location.hash)) {
      const v = state.view;
      history.replaceState(null, '', hashOf(v === 'calibrate' ? { setup: true, tab: 'calibrate' } : { chart: CHART_VIEWS.includes(v) ? v : null }));
    }
    apply();
  } else update();
}, (online) => {
  $('conn').textContent = online ? 'Online' : 'Offline';
  $('conn').className = `dot ${online ? 'ok' : 'bad'}`;
}, () => {
  // Another phone (or tab) took over: only one controller at a time.
  state = null;
  $('taken').hidden = false;
});
$('take').addEventListener('click', () => client.takeOver());

// --- helpers --------------------------------------------------------------

function get(path) {
  return path.split('.').reduce((o, k) => (o == null ? o : o[k]), state);
}

function nested(path, value) {
  const keys = path.split('.');
  const out = {};
  let o = out;
  keys.slice(0, -1).forEach((k) => { o[k] = {}; o = o[k]; });
  o[keys[keys.length - 1]] = value;
  return out;
}

function set(path, value) { client.patch(nested(path, value)); }
function patch(p) { client.patch(p); }
function setIfIdle(el, value) { if (document.activeElement !== el) el.value = value; }
function pct(e) { return `${e >= 0 ? '+' : '−'}${Math.abs(e * 100).toFixed(1)}%`; }
function displayKnown() { return state.display.width > 0 && state.display.height > 0; }
const metres = (mm) => `${(mm / 1000).toFixed(2)} m`;

const REASONS = { 'too-small': 'gap under 3 px', precision: 'outside 5% tolerance', 'too-large': 'too large for the screen', label: 'no room beside the line label' };

/** Live updates from a slider, at most one patch per frame. */
function onDrag(el, fn) {
  let frame = null;
  el.addEventListener('input', () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => fn(Number(el.value)));
  });
}

/**
 * A size control: an M3 discrete slider whose stops are the grades this
 * projector can show (decimal acuity, larger optotypes to the left). The
 * thumb snaps to them, a bubble shows the grade while dragging, and the
 * current grade is shown beside the slider.
 */
function stepper(el, grades, current, onPick) {
  if (!el.querySelector('input')) {
    const reset = el.querySelector('.reset');
    el.innerHTML = '<div class="sl"><input type="range" min="0" step="1" aria-label="Size"><div class="ticks"></div><span class="bubble"></span></div><output></output>';
    if (reset) el.append(reset);
    const input = el.querySelector('input');
    const sl = el.querySelector('.sl');
    const show = () => {
      const g = el.grades[Number(input.value)];
      if (!g) return;
      const f = el.grades.length > 1 ? Number(input.value) / (el.grades.length - 1) : 0;
      sl.style.setProperty('--f', f);
      el.querySelector('.bubble').textContent = g.label;
      el.querySelector('output').textContent = g.label;
      paintTicks(el, Number(input.value));
    };
    // While a finger is on it (and briefly after), the slider belongs to
    // the finger: state echoes from the server do not move it.
    input.addEventListener('pointerdown', () => { sl.classList.add('dragging'); el.touched = Date.now(); });
    const up = () => {
      sl.classList.remove('dragging'); el.touched = Date.now();
      clearTimeout(el.later); el.later = setTimeout(() => stepper(el, el.grades, el.cur, el.pick), 810);
    };
    input.addEventListener('pointerup', up);
    input.addEventListener('pointercancel', up);
    // Leaving the slider (for example by tapping its reset button) is not
    // a touch: it must not hold off the state that follows.
    input.addEventListener('blur', () => sl.classList.remove('dragging'));
    input.addEventListener('input', () => { el.touched = Date.now(); show(); buzz(); });
    onDrag(input, (i) => {
      const g = el.grades[i];
      if (g && g.decimal !== el.sent) { el.sent = g.decimal; el.pick(g.decimal); }
    });
  }
  el.grades = grades;
  el.cur = current;
  el.pick = onPick;
  const input = el.querySelector('input');
  const g = ISO_SERIES[nearestIndex(ISO_SERIES, current)];
  const shown = grades.some((x) => x.label === g.label);
  input.disabled = grades.length < 2;
  input.max = Math.max(0, grades.length - 1);
  const ticks = el.querySelector('.ticks');
  if (ticks.childElementCount !== grades.length) {
    ticks.innerHTML = grades.map((_, i) => `<i style="left: calc(2px + (100% - 4px) * ${grades.length > 1 ? i / (grades.length - 1) : 0})"></i>`).join('');
  }
  paintTicks(el, Number(input.value));
  // Held off by a recent touch: show the latest state once the hold ends,
  // or a value set meanwhile (by the reset button, say) would never show.
  clearTimeout(el.later);
  const held = 800 - (Date.now() - (el.touched || 0));
  if (held > 0 && !el.querySelector('.sl').classList.contains('dragging')) el.later = setTimeout(() => stepper(el, el.grades, el.cur, el.pick), held + 10);
  if (!el.querySelector('.sl').classList.contains('dragging') && held <= 0) {
    el.sent = current;
    const idx = grades.length ? nearestIndex(grades, current) : 0;
    input.value = idx;
    el.querySelector('.sl').style.setProperty('--f', grades.length > 1 ? idx / (grades.length - 1) : 0);
    paintTicks(el, idx);
    el.querySelector('output').innerHTML = grades.length ? `${g.label}${shown ? '' : '<small>not shown</small>'}` : '<small>none fits</small>';
  }
}
/** A short tick of the phone's vibration motor, where there is one. */
function buzz() {
  try { if (navigator.vibrate) navigator.vibrate(10); } catch {}
}
function paintTicks(el, idx) {
  el.querySelectorAll('.ticks i').forEach((t, i) => t.classList.toggle('on', i <= idx));
}

const nearestISO = (v) => ISO_SERIES[nearestIndex(ISO_SERIES, v)].decimal;
const isoBetween = (lo, hi) => ISO_SERIES.filter((g) => g.decimal >= lo - 1e-9 && g.decimal <= hi + 1e-9);

// --- what each chart can show on this projector ----------------------------

function limits() {
  const env = envFromState(state);
  const known = displayKnown();
  const { width: W, height: H } = state.display;
  const sharp = (ev) => ev.floorOk && ev.precisionOk;
  const why = (ev, fits) => (!ev.floorOk ? REASONS['too-small'] : !ev.precisionOk ? REASONS.precision : fits ? '' : REASONS['too-large']);
  const graded = (lo, hi, fitsFn) => isoBetween(lo, hi).map((g) => {
    const ev = evaluateGrade(g, env);
    const fits = !known || fitsFn(ev, g);
    return { g, ok: sharp(ev) && fits, why: why(ev, fits) };
  });
  return {
    duochrome: graded(0.1, 2.0, (ev) => 9 * ev.gapPx + 2 * ev.clearPx < H),
    jcc: graded(0.1, 2.0, (ev) => 8 * ev.gapPx < Math.min(W, H)),
    dial: isoBetween(0.1, 1.0).map((g) => {
      const fits = !known || dialFits(state, g.decimal, W, H);
      return { g, ok: fits, why: REASONS['too-large'] };
    }),
  };
}

// --- navigation and generic controls ---------------------------------------

function parse(hash) {
  const [world, page, sub] = hash.replace(/^#\/?/, '').split('/');
  if (world === 'settings') return { setup: true, tab: TABS.includes(page) ? page : 'calibrate' };
  if (world === 'charts') {
    const c = VIEW_OF[page] || null;
    const m = c && MODES[c] && MODES[c].list.find((x) => x[2] === sub);
    return { setup: false, chart: c, mode: m ? m[0] : null };
  }
  return null;
}
function hashOf(p) {
  if (p.setup) return `#/settings/${p.tab}`;
  if (!p.chart) return '#/charts';
  const m = p.mode && MODES[p.chart] && MODES[p.chart].list.find((x) => x[0] === p.mode);
  return `#/charts/${SLUG[p.chart]}${m ? '/' + m[2] : ''}`;
}
/** The mode the address names, or else the one the projector is in. */
function modeOf(c) {
  const p = parse(location.hash);
  return (p && p.chart === c && p.mode) || (state && MODES[c] ? String(get(MODES[c].key)) : null);
}
function setMode(c, v) {
  if (c === 'acuity') switchAcuityMode(v);
  else if (get(MODES[c].key) !== v) set(MODES[c].key, v);
}
function go(p) {
  const h = hashOf(p);
  if (location.hash !== h) history.pushState(null, '', h);
  apply();
}
// Shows the page the address names and puts its chart on the projector.
function apply() {
  const p = parse(location.hash) || { setup: false, chart: null };
  setup = p.setup;
  if (setup) tab = p.tab;
  else {
    chart = p.chart;
    if (chart) {
      lastChart = chart;
      try { localStorage.setItem('telopos.lastChart', SLUG[chart]); } catch {}
    }
  }
  if (!state) return;
  if (!setup && chart && MODES[chart]) {
    // The address names the mode; one without a mode gets the current one.
    if (p.mode) setMode(chart, p.mode);
    else history.replaceState(null, '', hashOf({ setup: false, chart, mode: String(get(MODES[chart].key)) }));
  }
  const want = setup ? TAB_VIEW[tab] : chart || 'blank';
  if (state.view !== want) set('view', want);
  update();
}
window.addEventListener('popstate', apply);
const showChart = (v) => go({ setup: false, chart: v });
const openTab = (t) => go({ setup: true, tab: t });

$('chart-list').innerHTML = [...document.querySelectorAll('.navbar .dest')].map((b) => `<li><button data-chart="${b.dataset.view}">`
  + `<span class="lead">${b.querySelector('svg').outerHTML}</span><span class="txt"><b>${b.textContent.trim()}</b><small>${CHART_NOTES[b.dataset.view]}</small></span></button></li>`).join('');
$('chart-list').addEventListener('click', (e) => { const b = e.target.closest('[data-chart]'); if (b) showChart(b.dataset.chart); });
document.querySelectorAll('.navbar .dest').forEach((b) => b.addEventListener('click', () => showChart(b.dataset.view)));
$('w-charts').addEventListener('click', () => {
  // From Settings, back to the charts as they were; within Charts, it
  // toggles between the list (projector plain white) and the last chart.
  if (setup) go({ setup: false, chart });
  else go({ setup: false, chart: chart ? null : lastChart });
});
$('w-settings').addEventListener('click', () => openTab(tab));
// Each mode is a card; its own options (an element .opts whose data-for
// names the mode, or * for whichever mode is selected) sit inside it.
document.querySelectorAll('.mcards[data-chart]').forEach((box) => {
  const c = box.dataset.chart;
  const opts = [...box.querySelectorAll(':scope > .opts')];
  for (const [v, label] of MODES[c].list) {
    const card = document.createElement('div');
    card.className = 'mcard';
    card.dataset.mode = v;
    card.innerHTML = `<button class="mhead" aria-expanded="false">${label}</button><div class="mbody"><div></div></div>`;
    card.querySelector('.mhead').addEventListener('click', () => go({ setup: false, chart: c, mode: v }));
    const own = opts.find((o) => o.dataset.for === v);
    if (own) card.querySelector('.mbody > div').append(own);
    box.append(card);
  }
});
$('warn').addEventListener('click', () => openTab('info'));
document.querySelectorAll('.tab[data-tab]').forEach((b) => b.addEventListener('click', () => openTab(b.dataset.tab)));


// Reset to default: a tonal icon button at the end of the row of every
// size, the green level and the distance, enabled only while the value
// differs from its default. The defaults come from the server; the green's
// is the suggestion for the display.
let defaults = null;
fetch('/defaults.json').then((r) => r.json()).then((d) => { defaults = d; update(); }).catch(() => {});
const rawDefault = (key) => key.split('.').reduce((o, k) => (o == null ? o : o[k]), defaults);

// The grades each size setting can show on this projector now.
let showMemo = { state: null, lim: null };
function showable(key) {
  if (showMemo.state !== state) showMemo = { state, lim: limits() };
  const { lim } = showMemo;
  const ok = (list) => list.filter((x) => x.ok).map((x) => x.g);
  switch (key) {
    case 'duochrome.grade': return ok(lim.duochrome);
    case 'dial.strokeDecimal': return ok(lim.dial);
    case 'jcc.grade': return ok(lim.jcc);
    default: return null;
  }
}

// A size's default is the showable grade nearest the built-in default (on
// a log scale, ties to the larger optotype), so a reset never lands on a
// size this projector cannot show; it follows calibration and distance.
function defaultOf(key) {
  if (key === 'setup.green') return state.setup.suggested;
  const raw = rawDefault(key);
  const grades = showable(key);
  if (raw === undefined || !grades || !grades.length || !displayKnown()) return raw;
  let best = grades[0];
  for (const g of grades) {
    const d = Math.abs(Math.log(g.decimal / raw)) - Math.abs(Math.log(best.decimal / raw));
    if (d < -1e-9 || (Math.abs(d) <= 1e-9 && g.decimal < best.decimal)) best = g;
  }
  return best.decimal;
}

// A size still at its built-in default that this projector cannot show
// (a fresh start, or after the calibration changed) moves to the
// effective default. Each correction is sent once.
const corrected = new Set();
function correctDefaults() {
  if (!defaults || !displayKnown()) return;
  for (const key of ['duochrome.grade', 'dial.strokeDecimal', 'jcc.grade']) {
    const want = defaultOf(key);
    const sig = `${key}=${want}`;
    if (get(key) === rawDefault(key) && want !== rawDefault(key) && !corrected.has(sig)) {
      corrected.add(sig);
      set(key, want);
    }
  }
}
document.querySelectorAll('.reset[data-reset]').forEach((b) => {
  // The button is written in the label; move it to its control.
  const control = b.closest('.slabel').nextElementSibling;
  if (control.classList.contains('stepper')) control.append(b);
  else {
    const row = document.createElement('div');
    row.className = 'with-reset';
    control.replaceWith(row);
    row.append(control, b);
  }
  b.classList.add('tonal');
  b.setAttribute('aria-label', 'Reset to default');
  // Material Symbols restart_alt: a round arrow.
  b.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 5V2L8 6l4 4V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>';
  b.addEventListener('click', () => {
    const key = b.dataset.reset;
    // The reset is meant: let its value show at once, not after the
    // slider's hold-off from the last touch.
    const s = b.closest('.stepper');
    if (s) s.touched = 0;
    const p = nested(key, defaultOf(key));
    if (key.startsWith('acuity.')) Object.assign(p.acuity, { page: 0, item: 0 });
    patch(p);
  });
});
function updateResets() {
  document.querySelectorAll('.reset[data-reset]').forEach((b) => {
    const d = defaults ? defaultOf(b.dataset.reset) : undefined;
    b.disabled = !(d !== undefined && get(b.dataset.reset) !== d);
  });
}


document.querySelectorAll('input[type=checkbox][data-key]').forEach((c) => {
  c.addEventListener('change', () => set(c.dataset.key, c.checked));
});

// Material sliders paint their active track from --f.
function paintRange(el) {
  const min = Number(el.min) || 0;
  const max = Number(el.max) || 100;
  el.style.setProperty('--f', max > min ? (Number(el.value) - min) / (max - min) : 0);
}
document.addEventListener('input', (e) => { if (e.target.type === 'range') paintRange(e.target); });

// --- acuity ---------------------------------------------------------------

// Each mode starts at the largest showable optotype the first time it is
// used, and afterwards where it was left.
function switchAcuityMode(mode) {
  const a = state.acuity;
  if (mode === a.mode) return;
  let pos = {};
  try { pos = JSON.parse(localStorage.getItem('telopos.acuityPos')) || {}; } catch {}
  pos[a.mode] = { grade: a.grade, page: a.page, item: a.item };
  try { localStorage.setItem('telopos.acuityPos', JSON.stringify(pos)); } catch {}
  const largest = acuityInfo().usable[0];
  const start = { grade: largest ? largest.grade.decimal : a.grade, page: 0, item: 0 };
  patch({ acuity: { mode, ...(pos[mode] || start) } });
}

function acuityInfo() {
  const a = state.acuity;
  const list = ISO_SERIES;
  const { evs, usable } = acuityGrades(state);
  const current = evs[nearestIndex(list, a.grade)];
  return { a, list, evs, usable, current };
}

function chartPageList() {
  const { chart, column } = acuityGrades(state);
  return chart.length ? chartPages(chart, state.display.width, state.display.height, column) : [];
}

function stepGrade(dir) {
  const { usable, current } = acuityInfo();
  if (!usable.length) return;
  let idx = usable.findIndex((e) => e.grade.label === current.grade.label);
  if (idx < 0) idx = nearestIndex(usable.map((e) => e.grade), current.grade.decimal);
  else idx = Math.max(0, Math.min(usable.length - 1, idx + dir));
  patch({ acuity: { grade: usable[idx].grade.decimal, page: 0, item: 0 } });
}

function stepPage(dir) {
  if (state.acuity.mode !== 'chart') { stepGrade(dir); return; }
  // Pages stop at the ends, like the lines: no jump from the smallest
  // optotypes back to the largest.
  const n = chartPageList().length || 1;
  const p = Math.max(0, Math.min(n - 1, state.acuity.page % n + dir));
  if (p !== state.acuity.page) set('acuity.page', p);
}
$('a-prev').addEventListener('click', () => { buzz(); stepPage(-1); });
$('a-next').addEventListener('click', () => { buzz(); stepPage(1); });

const newSeed = () => Math.floor(Math.random() * 2147483647);

// New orientations for every line. A single ring always changes.
$('a-shuffle').addEventListener('click', () => {
  const { a, current } = acuityInfo();
  let seed = newSeed();
  if (a.mode === 'single' && current) {
    const first = (s) => orientations(s, current.grade.label, current.grade.presentations)[0];
    for (let i = 0; i < 20 && first(seed) === first(a.seed); i++) seed = newSeed();
  }
  set('acuity.seed', seed);
});

function updateAcuity() {
  const { a, current } = acuityInfo();

  let pos = '';
  if (a.mode === 'chart') {
    const pages = chartPageList();
    if (pages.length) {
      const p = a.page % pages.length;
      const rows = pages[p];
      pos = rows.length > 1 ? `${rows[0].ev.grade.label} to ${rows[rows.length - 1].ev.grade.label}` : rows[0].ev.grade.label;
    } else pos = '<small>Nothing to show: see Info</small>';
  } else if (current.usable) {
    pos = current.grade.label;
  } else {
    pos = `${current.grade.label}<small>not shown: see Info</small>`;
  }
  $('a-pos').innerHTML = pos;
  // Previous and next stop at the ends: the first and last page in chart
  // mode, the largest and smallest showable line otherwise.
  let atStart = true, atEnd = true;
  if (a.mode === 'chart') {
    const n = chartPageList().length;
    if (n) { const p = a.page % n; atStart = p === 0; atEnd = p === n - 1; }
  } else {
    const { usable } = acuityInfo();
    const i = usable.findIndex((e) => e.grade.label === current.grade.label);
    if (usable.length) { atStart = i === 0; atEnd = i === usable.length - 1; }
    if (i < 0 && usable.length) { atStart = current.grade.decimal <= usable[0].grade.decimal; atEnd = current.grade.decimal >= usable[usable.length - 1].grade.decimal; }
  }
  $('a-prev').disabled = atStart;
  $('a-next').disabled = atEnd;

}

// --- duochrome ------------------------------------------------------------

$('d-swap').addEventListener('click', () => set('duochrome.swap', !state.duochrome.swap));
onDrag($('d-green'), (v) => set('setup.green', v));
$('d-green').addEventListener('input', (e) => { $('d-green-val').textContent = e.target.value; });


function updateDuochrome(lim) {
  const du = state.duochrome;
  const su = state.setup;
  const where = su.monitor ? 'on this display' : 'on an sRGB display';
  $('d-green-hint').textContent = `${su.suggested} has the same luminance as red ${where}; details below.`;
  stepper($('d-size'), lim.duochrome.filter((x) => x.ok).map((x) => x.g), nearestISO(du.grade), (dec) => set('duochrome.grade', dec));
  setIfIdle($('d-green'), su.green);
  if (document.activeElement !== $('d-green')) $('d-green-val').textContent = su.green;
}

// --- clock dial -----------------------------------------------------------

function updateDial(lim) {
  stepper($('g-size'), lim.dial.filter((x) => x.ok).map((x) => x.g), nearestISO(state.dial.strokeDecimal), (dec) => set('dial.strokeDecimal', dec));
}

// --- dots (JCC target) ----------------------------------------------------


$('j-shuffle').addEventListener('click', () => set('jcc.seed', newSeed()));

function updateJCC(lim) {
  const j = state.jcc;
  stepper($('j-size'), lim.jcc.filter((x) => x.ok).map((x) => x.g), nearestISO(j.grade), (dec) => set('jcc.grade', dec));
}

// --- calibration ----------------------------------------------------------

onDrag($('c-width'), (v) => set('setup.rectWidthPx', v));
$('c-width').addEventListener('input', (e) => { $('c-width-val').textContent = `${e.target.value} px`; });
// A slider step spans several pixels on a phone, too coarse to match the
// card's edge; the buttons move it by one.
document.querySelectorAll('[data-nudge]').forEach((b) => b.addEventListener('click', () => {
  const s = $('c-width');
  const w = Math.min(Number(s.max), Math.max(50, Math.round(state.setup.rectWidthPx) + Number(b.dataset.nudge)));
  s.value = w;
  paintRange(s);
  $('c-width-val').textContent = `${w} px`;
  set('setup.rectWidthPx', w);
}));

$('c-dist').addEventListener('change', (e) => {
  const m = Number(e.target.value.replace(',', '.'));
  if (m >= 0.3 && m <= 20) patch({ setup: { distanceMm: Math.round(m * 1000) }, acuity: { page: 0 } });
});
$('c-note').addEventListener('change', (e) => set('setup.brightnessNote', e.target.value));
for (const id of ['c-dist', 'c-note']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

function updateCalibration() {
  const c = state.setup;
  const slider = $('c-width');
  slider.max = displayKnown() ? state.display.width : 4000;
  if (document.activeElement !== slider) {
    slider.value = Math.round(c.rectWidthPx);
    $('c-width-val').textContent = `${Math.round(c.rectWidthPx)} px`;
  }
  setIfIdle($('c-dist'), (c.distanceMm / 1000).toFixed(2));
  setIfIdle($('c-note'), c.brightnessNote || '');
}

// --- info -----------------------------------------------------------------

function warnings() {
  const w = [];
  if (state.projectors === 0) w.push('The projector page is not open, so the screen size is unknown and sizes are not limited to it.');
  if (calibrationStale(state)) w.push(`Display scaling changed from ${scalingText(state.setup.dpr)} to ${scalingText(state.display.dpr)} since calibration. Check the card match in Calibrate.`);
  return w;
}

function updateInfo(lim) {
  const c = state.setup;
  const d = state.display;
  const ref = CARD;
  const w = warnings();
  $('i-warn').hidden = !w.length;
  $('i-warn').innerHTML = w.map((x) => `<p>${x}</p>`).join('');

  const facts = [
    ['Screen', displayKnown() ? `${d.width} × ${d.height} device px, ${scalingText(d.dpr)} scaling` : 'unknown'],
    ['Pixel', `${pixelPitch(c).toFixed(4)} mm (${Math.round(c.rectWidthPx)} px = ${ref.widthMm} mm ${ref.label})`],
    ['Distance', `${metres(c.distanceMm)}; the chart sends ${vergence(c.distanceMm).toFixed(2)} D, not corrected for`],
  ];
  $('i-facts').innerHTML = facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');

  const { evs } = acuityInfo();
  $('i-grades').innerHTML = evs.map((e) => `<tr class="${e.usable ? '' : 'off'}"><td>${e.grade.label}</td>`
    + `<td>${e.gapPx} px</td><td>${pct(e.error)}</td><td>${formatDecimal(e.achievedDecimal)}</td>`
    + `<td>${e.usable ? '' : REASONS[e.reason]}</td></tr>`).join('');

  const names = { duochrome: 'Duochrome', jcc: 'Dots', dial: 'Dial' };
  const rows = Object.entries(lim).map(([k, list]) => {
    const off = list.filter((x) => !x.ok);
    if (!off.length) return `<dt>${names[k]}</dt><dd>all sizes offered</dd>`;
    const groups = {};
    for (const x of off) (groups[x.why] ||= []).push(x.g.label);
    return `<dt>${names[k]}</dt><dd>not offered: ${Object.entries(groups).map(([why, ls]) => `${ls.join(', ')} (${why})`).join('; ')}</dd>`;
  });
  const tooLarge = evs.some((e) => e.reason === 'too-large')
    || Object.values(lim).some((l) => l.some((x) => !x.ok && x.why === REASONS['too-large']));
  $('i-limits').innerHTML = rows.join('')
    + (tooLarge ? '<dt>Larger</dt><dd>Move closer and enter the distance under Calibrate.</dd>' : '');
  return w.length;
}

// The PC's displays and the green suggestion, fetched when Info is shown or
// the display in use changes.
let displays = null;
let displaysFor = null;
async function loadDisplays() {
  try {
    displays = await (await fetch('/displays.json', { cache: 'no-store' })).json();
  } catch { displays = []; }
  renderDisplays();
}

function renderDisplays() {
  const el = $('i-displays');
  if (!displays) { el.innerHTML = ''; return; }
  const du = state.setup;
  if (!displays.length) {
    el.innerHTML = '<div class="disp"><p>No display information found on this PC (EDID under /sys/class/drm). The duochrome green defaults to the sRGB value, 148.</p></div>';
    return;
  }
  const xy = (c) => `${c.x.toFixed(3)}, ${c.y.toFixed(3)}`;
  const open = new Set([...el.querySelectorAll('details[open]')].map((x) => x.dataset.conn));
  el.innerHTML = displays.map((d) => {
    const inUse = d.connector === du.monitor;
    if (d.error) return `<div class="disp"><b>${d.connector}</b><p>${d.error}</p></div>`;
    return `<details class="disp" data-conn="${d.connector}"${open.has(d.connector) ? ' open' : ''}><summary><b>${d.name} (${d.connector})</b>${inUse ? ' · shows the charts' : ''} · green ${d.green}, from the ${d.source.startsWith('ICC') ? 'ICC profile' : 'EDID'}</summary>`
      + `<p>${d.width ? `${d.width} × ${d.height}. ` : ''}${d.source}: R ${xy(d.primaries.r)}, G ${xy(d.primaries.g)}, B ${xy(d.primaries.b)}, white ${xy(d.primaries.w)}, gamma ${d.gamma}; red Y ${d.yr.toFixed(3)}, green Y ${d.yg.toFixed(3)}.</p>`
      + `<p>${d.pipeline}</p>`
      + (d.notes || []).map((n) => `<p>${n}</p>`).join('')
      + '</details>'
      + (displays.length > 1 && !inUse ? `<button data-conn="${d.connector}">${d.connector} shows the charts</button>` : '')
      ;
  }).join('') + (displays.length > 1 && !du.monitor ? '<div class="disp"><p>Several displays: tap the one that shows the charts.</p></div>' : '');
  el.querySelectorAll('button[data-conn]').forEach((b) => b.addEventListener('click', () => set('setup.greenDisplay', b.dataset.conn)));
}

// --- main update ----------------------------------------------------------

function update() {
  if (!state) return;
  $('proj').textContent = state.projectors > 0 ? 'Projector' : 'No projector';
  $('proj').className = `dot ${state.projectors > 0 ? 'ok' : 'bad'}`;
  $('distinfo').textContent = metres(state.setup.distanceMm);

  const chartOn = !setup && chart !== null;
  $('w-charts').classList.toggle('on', !setup);
  $('w-settings').classList.toggle('on', setup);
  document.querySelector('.navbar').hidden = !chartOn;
  $('setup-tabs').hidden = !setup;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  const shown = setup ? tab : chartOn ? chart : 'home';
  document.querySelectorAll('.dest').forEach((b) => b.classList.toggle('on', b.dataset.view === shown));
  document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.id !== `p-${shown}`; });
  document.querySelectorAll('.mcards[data-chart]').forEach((box) => {
    const cur = modeOf(box.dataset.chart);
    box.querySelectorAll('.mcard').forEach((card) => {
      const on = card.dataset.mode === cur;
      card.classList.toggle('on', on);
      card.querySelector('.mhead').setAttribute('aria-expanded', on);
      card.querySelector('.mbody').inert = !on;
      const any = box.querySelector('.opts[data-for="*"]');
      if (on && any && any.parentElement !== card.querySelector('.mbody > div')) card.querySelector('.mbody > div').append(any);
    });
  });

  const lim = limits();
  updateAcuity();
  updateDuochrome(lim);
  updateDial(lim);
  updateJCC(lim);
  updateCalibration();
  document.querySelectorAll('input[type=checkbox][data-key]').forEach((cb) => { cb.checked = !!get(cb.dataset.key); });
  document.querySelectorAll('input[type=range]').forEach(paintRange);
  updateResets();
  correctDefaults();
  const nWarn = updateInfo(lim);
  if (shown === 'colour' && (displays === null || displaysFor !== state.setup.monitor)) {
    displaysFor = state.setup.monitor;
    loadDisplays();
  } else renderDisplays();
  $('warn').hidden = !nWarn;
}
