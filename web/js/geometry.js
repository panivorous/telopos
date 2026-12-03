// Pure geometry and acuity maths shared by the projector and the
// controller. Everything here is a function of its arguments only, so it
// can be tested with `node --test`.
//
// Units: angles in minutes of arc (arcmin), lengths in millimetres,
// screen sizes in device pixels.

export const CARD = { label: 'ID-1 card', widthMm: 85.6, heightMm: 53.98 }; // ISO/IEC 7810

export const CLEAR_FIELD_ARCMIN = 30; // 0.5 degree uniform field (ISO 8596)
export const MIN_GAP_PX = 3; // hard floor: a 15 px ring

const RAD_PER_ARCMIN = Math.PI / (180 * 60);

/** Pixel pitch in mm per device pixel from the calibration. */
export function pixelPitch(cal) {
  return CARD.widthMm / cal.rectWidthPx;
}

/**
 * True when the projector's devicePixelRatio differs from the one the card
 * was matched at (another monitor, or browser zoom): the match in device
 * pixels should be checked again.
 */
export function calibrationStale(state) {
  const a = state.setup.dpr || 0;
  const b = state.display.dpr || 0;
  return a > 0 && b > 0 && Math.abs(a - b) > 1e-3;
}

export function scalingText(dpr) {
  return `${Math.round(dpr * 100)}%`;
}

/** Size on screen (mm) of a feature subtending `arcmin` at distance `distMm`. */
export function arcminToMm(arcmin, distMm) {
  return 2 * distMm * Math.tan((arcmin * RAD_PER_ARCMIN) / 2);
}

export function mmToArcmin(mm, distMm) {
  return (2 * Math.atan(mm / (2 * distMm))) / RAD_PER_ARCMIN;
}

export function arcminToPx(arcmin, distMm, pitchMm) {
  return arcminToMm(arcmin, distMm) / pitchMm;
}

export function pxToArcmin(px, distMm, pitchMm) {
  return mmToArcmin(px * pitchMm, distMm);
}

/** Vergence (dioptres) still reaching the eye from a chart at distMm. */
export function vergence(distMm) {
  return 1000 / distMm;
}

// ---------------------------------------------------------------------
// Acuity series

const ISO_LABELS = ['0.05', '0.063', '0.08', '0.1', '0.125', '0.16', '0.2', '0.25',
  '0.32', '0.4', '0.5', '0.63', '0.8', '1.0', '1.25', '1.6', '2.0'];

/** Minimum presentations per grade, ISO 8596 Table 1. */
export function minPresentations(decimal) {
  if (decimal <= 0.1 + 1e-9) return 2;
  if (decimal <= 0.2 + 1e-9) return 3;
  return 5;
}

/** ISO 8596 Table 2 spacing factor (edge-to-edge spacing in ring diameters). */
export function spacingFactor(decimal) {
  if (decimal < 0.06) return 0.4;
  if (decimal < 0.14) return 1.0; // 0.06 to 0.125
  if (decimal < 0.36) return 1.5; // 0.16 to 0.32
  if (decimal <= 1.0 + 1e-9) return 2; // 0.40 to 1.00
  return 3; // above 1.00
}

/** Permissible gap deviation: 5%, or 10% for decimal 2.0. */
export function tolerance(decimal) {
  return decimal >= 2 - 1e-9 ? 0.10 : 0.05;
}

function makeGrade(label, gapArcmin) {
  const decimal = Number(label);
  return {
    label,
    decimal,
    gapArcmin,
    presentations: minPresentations(decimal),
    spacing: spacingFactor(decimal),
    tolerance: tolerance(decimal),
  };
}

/** ISO 8596: gap = 10^(logMAR), logMAR 1.3 down to -0.3 in 0.1 steps. */
export const ISO_SERIES = ISO_LABELS.map((label, i) => makeGrade(label, 10 ** ((13 - i) / 10)));


/** Index of the grade in `list` whose decimal is closest (in log terms) to `decimal`. */
export function nearestIndex(list, decimal) {
  let best = 0;
  let bestErr = Infinity;
  list.forEach((g, i) => {
    const err = Math.abs(Math.log(g.decimal) - Math.log(decimal));
    if (err < bestErr) { best = i; bestErr = err; }
  });
  return best;
}

/** Decimal acuity to three significant figures, e.g. 0.124, 1.05. */
export function formatDecimal(v) {
  return String(Number(v.toPrecision(3)));
}

// ---------------------------------------------------------------------
// Which lines can be shown

/**
 * Evaluates one grade for a calibration and screen.
 * env: { pitch (mm/px), distMm, width, height } (device pixels)
 *
 * Showable: the gap, rounded to whole device pixels, is within the ISO
 * tolerance of its nominal size (5%, or 10% at 2.0) and at least 3 px, so
 * the pixel grid does not distort it; and the optotype fits the screen.
 * Every size control offers only showable grades. Defaults are chosen on
 * optical grounds and then moved to the nearest showable grade.
 */
export function evaluateGrade(grade, env) {
  const ideal = arcminToPx(grade.gapArcmin, env.distMm, env.pitch);
  const gapPx = Math.max(1, Math.round(ideal));
  const error = gapPx / ideal - 1;
  const diameterPx = 5 * gapPx;
  const clearPx = arcminToPx(CLEAR_FIELD_ARCMIN, env.distMm, env.pitch);
  const achievedArcmin = pxToArcmin(gapPx, env.distMm, env.pitch);
  const shortSide = Math.min(env.width, env.height);
  const precisionOk = Math.abs(error) <= grade.tolerance + 1e-12;
  const floorOk = gapPx >= MIN_GAP_PX;
  const fits = shortSide > 0 && diameterPx + 2 * clearPx < shortSide;
  let reason = null;
  if (!floorOk) reason = 'too-small';
  else if (!precisionOk) reason = 'precision';
  else if (!fits) reason = 'too-large';
  return {
    grade,
    idealGapPx: ideal,
    gapPx,
    error,
    diameterPx,
    clearPx,
    achievedArcmin,
    achievedDecimal: 1 / achievedArcmin,
    precisionOk,
    floorOk,
    fits,
    usable: reason === null,
    reason,
  };
}

export function evaluateSeries(list, env) {
  return list.map((g) => evaluateGrade(g, env));
}

/** The environment for evaluateGrade from the session. */
export function envFromState(state) {
  return {
    pitch: pixelPitch(state.setup),
    distMm: state.setup.distanceMm,
    width: state.display.width || 0,
    height: state.display.height || 0,
  };
}

/** Edge-to-edge spacing in whole pixels for a grade evaluation. */
export function spacingPx(ev) {
  return Math.round(ev.grade.spacing * ev.diameterPx);
}

/**
 * How many rings of a grade fit side by side in `availWidth` pixels, with
 * the ISO edge-to-edge spacing between rings and `edge` pixels kept free
 * at both ends: the clear field, or the label column where that is wider
 * (the labels belong to the chart, so the clear field runs outside them).
 */
export function ringsThatFit(ev, availWidth, edge = ev.clearPx) {
  const s = spacingPx(ev);
  const usable = availWidth - 2 * Math.max(edge, ev.clearPx);
  if (usable < ev.diameterPx) return 0;
  return Math.floor((usable + s) / (ev.diameterPx + s));
}

/**
 * Line mode: how many rings of one grade the line shows, up to its ISO
 * minimum number of presentations. Returns { kind: 'line' | 'single' |
 * 'none', perPage, count }: 'single' when only one ring fits, 'none' when
 * not even that does.
 */
export function linePlan(ev, width, height, edge = ev.clearPx) {
  const count = ev.grade.presentations;
  if (!ev.fits || ev.diameterPx + 2 * ev.clearPx >= height) return { kind: 'none', perPage: 0, count };
  const n = ringsThatFit(ev, width, edge);
  if (n <= 0) return { kind: 'none', perPage: 0, count };
  if (n === 1) return { kind: 'single', perPage: 1, count };
  return { kind: 'line', perPage: Math.min(n, count), count };
}

/**
 * Chart mode: lays out the grades in `evs` (largest first) as rows, in as
 * many pages as needed, each page centred vertically. The spacing between
 * two rows is the larger row's. labelWidth is the room kept free on each
 * side of a row for its label, in pixels or as a function of the grade.
 * Returns pages of rows { ev, y (top of rings), rings }.
 */
export function chartPages(evs, width, height, labelWidth = 0) {
  const pages = [];
  let i = 0;
  while (i < evs.length) {
    const top = evs[i];
    const margin = top.clearPx;
    let y = margin;
    const rows = [];
    while (i < evs.length) {
      const ev = evs[i];
      const prev = rows[rows.length - 1];
      const gap = prev ? spacingPx(prev.ev) : 0;
      const rowTop = prev ? prev.y + prev.ev.diameterPx + gap : y;
      if (rowTop + ev.diameterPx + margin > height && rows.length > 0) break;
      const lw = typeof labelWidth === 'function' ? labelWidth(ev) : labelWidth;
      const fit = ringsThatFit(ev, width, lw);
      rows.push({ ev, y: rowTop, rings: Math.max(1, Math.min(ev.grade.presentations, fit)) });
      i++;
    }
    const last = rows[rows.length - 1];
    const blockHeight = last.y + last.ev.diameterPx - rows[0].y;
    const offset = Math.round((height - blockHeight) / 2) - rows[0].y;
    rows.forEach((r) => { r.y += offset; });
    pages.push(rows);
  }
  return pages;
}

// ---------------------------------------------------------------------
// Random presentation order

/** Small deterministic PRNG (mulberry32) so every client draws the same chart. */
export function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(seed, key) {
  let h = (seed >>> 0) ^ 0x811c9dc5;
  for (const ch of String(key)) {
    h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Gap directions in degrees, 0 = right, 90 = down (screen coordinates). */
export const CARDINALS = [0, 90, 180, 270];
export const DIAGONALS = [45, 135, 225, 315];

/**
 * A random order of `count` gap orientations. With 8 orientations, half of
 * the presentations (rounded at random for odd counts) use a horizontal or
 * vertical gap (ISO 8596 4.4). With 4, all are cardinal. Neighbours never
 * repeat when that is possible.
 */
export function orientations(seed, key, count, kinds = 8) {
  const r = rng(hashSeed(seed, key));
  const pick = (list) => list[Math.floor(r() * list.length)];
  let nCard = count;
  if (kinds === 8) {
    nCard = Math.floor(count / 2) + (count % 2 === 1 && r() < 0.5 ? 1 : 0);
  }
  const types = [];
  for (let i = 0; i < count; i++) types.push(i < nCard ? 'c' : 'd');
  for (let i = types.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [types[i], types[j]] = [types[j], types[i]];
  }
  const out = [];
  for (const t of types) {
    const list = t === 'c' ? CARDINALS : DIAGONALS;
    let o = pick(list);
    if (out.length && o === out[out.length - 1]) o = list[(list.indexOf(o) + 1 + Math.floor(r() * (list.length - 1))) % list.length];
    out.push(o);
  }
  return out;
}

/**
 * Random dot cluster for the JCC target: dots of diameter `dot` inside a
 * circle of radius `radius`, centre-to-centre at least 2 * dot apart so the
 * gap between dots is never less than one dot width.
 */
export function dotCluster(seed, dot, radius, maxDots = 40, attempts = 4000) {
  const r = rng(hashSeed(seed, 'dots'));
  const pts = [];
  const minD2 = (2 * dot) ** 2;
  const lim = radius - dot / 2;
  for (let k = 0; k < attempts && pts.length < maxDots; k++) {
    const x = (r() * 2 - 1) * lim;
    const y = (r() * 2 - 1) * lim;
    if (x * x + y * y > lim * lim) continue;
    if (pts.every((p) => (p.x - x) ** 2 + (p.y - y) ** 2 >= minD2)) pts.push({ x, y });
  }
  return pts;
}
