// Chart drawing. Each function is pure: it takes the session (setup and
// presentation) and the screen size in device pixels, and returns an SVG
// string.

import {
  CARD, ISO_SERIES, nearestIndex, evaluateGrade, envFromState,
  pixelPitch, arcminToPx, spacingPx, linePlan, chartPages,
  orientations, dotCluster, vergence, calibrationStale, scalingText,
} from './geometry.js';

const BLACK = '#000';
const WHITE = '#fff';

function num(v) {
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/** Wraps content in a full-screen SVG in device pixels. */
export function svgDoc(width, height, body, { background = WHITE } = {}) {
  const inner = body;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`
    + `<rect width="${width}" height="${height}" fill="${background}"/>${inner}</svg>`;
}

/**
 * Landolt ring path centred on the origin with its gap facing right:
 * outer diameter 5g, stroke g, gap g with parallel edges (ISO 8596 4.1).
 */
export function landoltPath(g) {
  const R = 2.5 * g;
  const r = 1.5 * g;
  const h = g / 2;
  const xo = Math.sqrt(R * R - h * h);
  const xi = Math.sqrt(r * r - h * h);
  return `M${num(xo)} ${num(-h)}A${num(R)} ${num(R)} 0 1 0 ${num(xo)} ${num(h)}`
    + `L${num(xi)} ${num(h)}A${num(r)} ${num(r)} 0 1 1 ${num(xi)} ${num(-h)}Z`;
}

/** A Landolt C whose bounding box starts at whole pixel (left, top). */
export function landoltRing(left, top, g, orientation, fill = BLACK) {
  const c = 2.5 * g;
  return `<path fill="${fill}" d="${landoltPath(g)}" transform="translate(${num(left + c)} ${num(top + c)}) rotate(${orientation})"/>`;
}

/** A closed ring (an O) of the same proportions as a Landolt ring. */
export function closedRing(left, top, g, fill = BLACK) {
  const c = 2.5 * g;
  return `<path fill="${fill}" fill-rule="evenodd" d="M${num(left + c - 2.5 * g)} ${num(top + c)}a${num(2.5 * g)} ${num(2.5 * g)} 0 1 0 ${num(5 * g)} 0a${num(2.5 * g)} ${num(2.5 * g)} 0 1 0 ${num(-5 * g)} 0Z`
    + `M${num(left + c - 1.5 * g)} ${num(top + c)}a${num(1.5 * g)} ${num(1.5 * g)} 0 1 0 ${num(3 * g)} 0a${num(1.5 * g)} ${num(1.5 * g)} 0 1 0 ${num(-3 * g)} 0Z"/>`;
}

/** A row of Landolt rings centred horizontally at whole-pixel positions. */
function ringRow(ev, centreX, top, orients) {
  const d = ev.diameterPx;
  const s = spacingPx(ev);
  const total = orients.length * d + (orients.length - 1) * s;
  let x = Math.round(centreX - total / 2);
  let out = '';
  for (const o of orients) {
    out += landoltRing(x, top, ev.gapPx, o);
    x += d + s;
  }
  return out;
}

function label(x, y, text, size, anchor = 'start', fill = '#555') {
  return `<text x="${num(x)}" y="${num(y)}" font-family="sans-serif" font-size="${num(size)}" fill="${fill}" text-anchor="${anchor}" dominant-baseline="middle">${esc(text)}</text>`;
}

// ---------------------------------------------------------------------
// Landolt C acuity chart
//
// ISO 8596 throughout: only the standard's decimal series and decimal
// labels, the eight orientations, its spacing and its 0.5 degree clear
// field. Chart mode shows every line that fits, in pages; line mode up to
// 5 rings of one line; single mode one ring. What is shown is all a line
// has: New orientations draws a fresh set instead of paging through more.

/**
 * Every ISO grade evaluated for this display, with where its label goes.
 *
 * In line and single mode the label goes at the left unless that would
 * cost rings, and then centred at the bottom, 2 label strokes above the
 * edge; the rings move up only when they would come within one label
 * height of it. A grade whose label fits in neither place is not usable
 * (reason 'label'). `chart` lists the usable grades that fit beside the
 * chart mode's label column.
 */
export function acuityGrades(state) {
  const env = envFromState(state);
  const evs = ISO_SERIES.map((g) => evaluateGrade(g, env));
  for (const ev of evs) {
    ev.labelColumn = labelColumn([ev], env);
    ev.lineTop = lineTop(ev, env);
    const full = linePlan(ev, env.width, env.height);
    const left = linePlan(ev, env.width, env.height, ev.labelColumn);
    // Where the label goes in line mode, and in single mode (one ring).
    ev.labelAt = {
      line: left.perPage >= full.perPage ? 'left' : 'bottom',
      single: left.perPage >= 1 ? 'left' : 'bottom',
    };
    for (const m of ['line', 'single']) if (ev.labelAt[m] === 'bottom' && ev.lineTop === null) ev.labelAt[m] = null;
    if (ev.usable && (full.kind === 'none' || !ev.labelAt.line || !ev.labelAt.single)) {
      ev.usable = false;
      ev.reason = 'label';
    }
  }
  const usable = evs.filter((ev) => ev.usable);
  const column = labelColumn(usable, env);
  const chart = usable.filter((ev) => linePlan(ev, env.width, env.height, column).kind !== 'none');
  return { evs, usable, chart, column };
}

/** Top of the ring row with the label at the bottom, or null if it has no room. */
function lineTop(ev, env) {
  const g = labelStroke(ev, env);
  const below = ev.diameterPx + 5 * g + 5 * g + 2 * g; // rings, gap, label, margin
  if (below > env.height) return null;
  const centred = Math.round((env.height - ev.diameterPx) / 2);
  return Math.min(centred, env.height - below);
}

function bottomLabel(ev, env) {
  const g = labelStroke(ev, env);
  return numberText(ev.grade.label, env.width / 2, env.height - 2 * g - 2.5 * g, g, LABEL_GREY);
}

/**
 * Labels are grey even-stroke numerals the size of the line's own optotypes
 * (5 gaps high, stroke one gap), capped at the size of the 0.8 line's, so
 * large lines' labels do not take the room their rings need.
 *
 * A left label starts 2 cap strokes from the edge in every mode, so
 * switching modes never moves it. Its column adds a gutter of 5 cap strokes,
 * and the same width is kept free on the right so the rings stay centred.
 * In chart mode the column fits the widest showable label, so it does not
 * move between pages.
 */
export const LABEL_CAP_DECIMAL = 0.8;

export function labelStroke(ev, env) {
  const cap = evaluateGrade(ISO_SERIES[nearestIndex(ISO_SERIES, LABEL_CAP_DECIMAL)], env).gapPx;
  return Math.min(ev.gapPx, cap);
}

export function labelColumn(evs, env) {
  if (!evs.length) return 0;
  const cap = evaluateGrade(ISO_SERIES[nearestIndex(ISO_SERIES, LABEL_CAP_DECIMAL)], env).gapPx;
  const widest = Math.max(...evs.map((ev) => textUnits(ev.grade.label) * labelStroke(ev, env)));
  return Math.ceil(2 * cap + widest + 5 * cap);
}

function rowLabel(ev, env, centreY) {
  const g = labelStroke(ev, env);
  const cap = evaluateGrade(ISO_SERIES[nearestIndex(ISO_SERIES, LABEL_CAP_DECIMAL)], env).gapPx;
  const w = textUnits(ev.grade.label) * g;
  return numberText(ev.grade.label, 2 * cap + w / 2, centreY, g, LABEL_GREY);
}

const LABEL_GREY = '#8a8a8a';

export function acuityChart(state, width, height) {
  const a = state.acuity;
  const env = envFromState(state);
  let body = '';

  if (a.mode === 'chart') {
    const { chart: evs, column } = acuityGrades(state);
    if (!evs.length) return svgDoc(width, height, '');
    const pages = chartPages(evs, width, height, column);
    const rows = pages[a.page % pages.length];
    for (const row of rows) {
      const orients = orientations(a.seed, row.ev.grade.label, row.ev.grade.presentations).slice(0, row.rings);
      body += ringRow(row.ev, width / 2, row.y, orients);
      body += rowLabel(row.ev, env, row.y + row.ev.diameterPx / 2);
    }
    return svgDoc(width, height, body);
  }

  const { evs } = acuityGrades(state);
  const ev = evs[nearestIndex(ISO_SERIES, a.grade)];
  const grade = ev.grade;
  if (!ev.usable) return svgDoc(width, height, '');
  const all = orientations(a.seed, grade.label, grade.presentations);
  const at = ev.labelAt[a.mode === 'single' ? 'single' : 'line'];
  const plan = linePlan(ev, width, height, at === 'left' ? ev.labelColumn : ev.clearPx);
  const top = at === 'left' ? Math.round((height - ev.diameterPx) / 2) : ev.lineTop;
  let shown;
  if (a.mode === 'single' || plan.kind === 'single') {
    shown = [all[0]];
  } else if (plan.kind === 'line') {
    shown = all.slice(0, plan.perPage);
  } else {
    return svgDoc(width, height, '');
  }
  body += ringRow(ev, width / 2, top, shown);
  body += at === 'left' ? rowLabel(ev, env, top + ev.diameterPx / 2) : bottomLabel(ev, env);
  return svgDoc(width, height, body);
}

// ---------------------------------------------------------------------
// Duochrome

/** The selected duochrome grade, from the ISO series. */
export function duochromeEval(state) {
  const grade = ISO_SERIES[nearestIndex(ISO_SERIES, state.duochrome.grade)];
  return evaluateGrade(grade, envFromState(state));
}

/**
 * The duochrome: a 6 on red, concentric rings on the border and a 9 on
 * green, all in the stroke of the chosen grade. The 9 is the 6 turned
 * through 180 degrees, so both halves carry exactly the same strokes.
 * Swapping the halves keeps the 6 on red. The green is the setup's level of
 * equal luminance.
 */
export function duochrome(state, width, height) {
  const du = state.duochrome;
  const red = 'rgb(255,0,0)';
  const green = `rgb(0,${state.setup.green},0)`;
  const half = Math.floor(width / 2);
  const [left, right] = du.swap ? [green, red] : [red, green];
  let body = `<rect x="0" y="0" width="${half}" height="${height}" fill="${left}"/>`
    + `<rect x="${half}" y="0" width="${width - half}" height="${height}" fill="${right}"/>`;

  // An O of the chosen grade (outer diameter 5g, stroke g) inside a second
  // ring of stroke g, a gap of g apart, so 9g across.
  const ev = duochromeEval(state);
  const g = ev.gapPx;
  if (9 * g + 2 * ev.clearPx < height) {
    // Whole-pixel edges: the bounding box starts on a whole pixel, so for
    // an odd g the centre sits half a pixel off the border.
    const x = Math.round(half - 2.5 * g);
    const top = Math.round(height / 2 - 2.5 * g);
    body += closedRing(x, top, g) + annulus(x + 2.5 * g, top + 2.5 * g, 4.5 * g, 3.5 * g);
    // One numeral on each side, one optotype width (5g) beyond the outer ring.
    const [l, r] = du.swap ? ['9', '6'] : ['6', '9'];
    const off = Math.round(4.5 * g) + 5 * g;
    body += numeral(l, Math.round(half - off - NUMERAL_WIDTH * g), top, g)
      + numeral(r, Math.round(half + off), top, g);
  }
  return svgDoc(width, height, body, { background: left });
}

/** A ring of outer radius R and inner radius r centred on (cx, cy). */
function annulus(cx, cy, R, r) {
  return `<path fill="${BLACK}" fill-rule="evenodd" d="M${num(cx - R)} ${num(cy)}a${num(R)} ${num(R)} 0 1 0 ${num(2 * R)} 0a${num(R)} ${num(R)} 0 1 0 ${num(-2 * R)} 0Z`
    + `M${num(cx - r)} ${num(cy)}a${num(r)} ${num(r)} 0 1 0 ${num(2 * r)} 0a${num(r)} ${num(r)} 0 1 0 ${num(-2 * r)} 0Z"/>`;
}

/** Width of a numeral in strokes; the height is 5 strokes, like a ring. */
export const NUMERAL_WIDTH = 4;

// Centre lines of even-stroke numerals in a 4 x 5 box with stroke 1 (the
// 1 is a single bar, 1 wide), so counters are one stroke high, like the
// gap of a Landolt ring.
const SIX = 'M3.3 0.5H1.5A1 1 0 0 0 0.5 1.5V3.5'
  + 'M1.5 2.5H2.5A1 1 0 0 1 2.5 4.5H1.5A1 1 0 0 1 1.5 2.5Z';
const GLYPHS = {
  0: 'M1.5 0.5H2.5A1 1 0 0 1 3.5 1.5V3.5A1 1 0 0 1 2.5 4.5H1.5A1 1 0 0 1 0.5 3.5V1.5A1 1 0 0 1 1.5 0.5Z',
  1: 'M0.5 0V5',
  2: 'M0.5 0.5H2.5A1 1 0 0 1 2.5 2.5H1.5A1 1 0 0 0 0.5 3.5V4.5H4',
  3: 'M0 0.5H2.5A1 1 0 0 1 2.5 2.5H1.5M2.5 2.5A1 1 0 0 1 2.5 4.5H0',
  4: 'M0.5 0V2.5H4M2.5 0V5',
  5: 'M4 0.5H0.5V2.5H2.5A1 1 0 0 1 2.5 4.5H0',
  6: SIX,
  7: 'M0 0.5H3.5L1.5 5',
  8: 'M1.5 0.5H2.5A1 1 0 0 1 2.5 2.5H1.5A1 1 0 0 1 1.5 0.5Z'
    + 'M1.5 2.5H2.5A1 1 0 0 1 2.5 4.5H1.5A1 1 0 0 1 1.5 2.5Z',
  9: SIX,
  '.': 'M0.5 4V5',
};
const glyphWidth = (ch) => (ch === '1' || ch === '.' ? 1 : NUMERAL_WIDTH);

/** Width of a number in strokes: glyphs plus one stroke between them. */
export function textUnits(text) {
  const chars = [...String(text)];
  return chars.reduce((t, ch) => t + glyphWidth(ch), 0) + chars.length - 1;
}

/** A numeral 4g wide (a 1: g wide) and 5g high, stroke g, box at (left, top). */
export function numeral(ch, left, top, g, colour = BLACK) {
  const turn = ch === '9' ? ' rotate(180 2 2.5)' : '';
  return `<path fill="none" stroke="${colour}" stroke-width="1" d="${GLYPHS[ch]}"`
    + ` transform="translate(${num(left)} ${num(top)}) scale(${num(g)})${turn}"/>`;
}

/** A number in even-stroke numerals, one stroke apart, centred on (cx, cy). */
export function numberText(text, cx, cy, g, colour = BLACK) {
  const chars = [...String(text)];
  const w = textUnits(text);
  let x = Math.round(cx - (w * g) / 2);
  const top = Math.round(cy - 2.5 * g);
  let out = '';
  for (const ch of chars) {
    out += numeral(ch, x, top, g, colour);
    x += (glyphWidth(ch) + 1) * g;
  }
  return out;
}

// ---------------------------------------------------------------------
// Astigmatic clock dial

/**
 * Line width in whole pixels for a line given as a decimal acuity grade:
 * the stroke (= gap) of the Landolt ring of the nearest ISO grade.
 */
export function strokePx(state, decimal) {
  const grade = ISO_SERIES[nearestIndex(ISO_SERIES, decimal)];
  const px = arcminToPx(grade.gapArcmin, state.setup.distanceMm, pixelPitch(state.setup));
  return Math.max(1, Math.round(px));
}

function polar(cx, cy, r, deg) {
  const t = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(t), cy - r * Math.sin(t)];
}

function spoke(cx, cy, r1, r2, deg, s) {
  const [x1, y1] = polar(cx, cy, r1, deg);
  const [x2, y2] = polar(cx, cy, r2, deg);
  return `<line x1="${num(x1)}" y1="${num(y1)}" x2="${num(x2)}" y2="${num(y2)}" stroke="${BLACK}" stroke-width="${s}"/>`;
}

export const DIAL_STEP = 10; // degrees between bars

// Proportions of the clock dial, all in strokes s (the bar width, which is
// the gap of a Landolt ring of the chosen grade). Our own choices:
// - Bars reach out to R = 38 s, so they are about 26 strokes long: at the
//   default grade 0.5 that is nearly four times the blur streak of 1 D of
//   astigmatism through a 4 mm pupil (4 mrad = 13.75 arcmin = 6.9 s), so a
//   blurred bar still reads as a line, and the whole dial is about 3 degrees
//   across, small enough to take in without large eye movements.
// - The clear centre is where neighbouring bars are one stroke apart,
//   r = 36 x 2s / 2 pi = 11.5 s, so the bars never merge.
// - The numerals are optotypes of the same grade: 5 s high in stroke s,
//   the proportions of the Landolt ring (ISO 8596). Each is placed so that
//   its nearest edge is 5 s (one numeral height) beyond the bar tips, the
//   spacing logMAR charts use between optotypes (Bailey and Lovie, 1976).
const DIAL_R = 38;
const DIAL_CLEAR = 5;
// Half-extent of a dial number's box in the direction of angle deg.
const labelSupport = (text, deg) => {
  const t = (deg * Math.PI) / 180;
  return (textUnits(String(text)) / 2) * Math.abs(Math.cos(t)) + 2.5 * Math.abs(Math.sin(t));
};
const labelRadius = (text, deg) => DIAL_R + DIAL_CLEAR + labelSupport(text, deg);
// Width and height of the dial including the 12 and the 3 and 9: the outer
// edge of the numbers is R + 5 s + 5 s at the top and bottom.
const dialExtent = (s) => 2 * (DIAL_R + DIAL_CLEAR + 5) * s + 2 * s;

/**
 * Geometry of the clock dial. The size is a decimal grade: bars and
 * numerals have the stroke of a ring of that grade. When that dial does
 * not fit the screen, the largest grade that fits is drawn instead.
 */
export function dialLayout(state, width, height) {
  const want = nearestIndex(ISO_SERIES, state.dial.strokeDecimal);
  let k = want;
  while (k < ISO_SERIES.length - 1 && dialExtent(strokePx(state, ISO_SERIES[k].decimal)) > Math.min(width, height)) k++;
  const grade = ISO_SERIES[k];
  const s = strokePx(state, grade.decimal);
  const R = DIAL_R * s;
  return {
    s, R, grade, fits: k === want,
    r: ((360 / DIAL_STEP) * 2 * s) / (2 * Math.PI),
    labelR: (hour) => labelRadius(hour, 90 - hour * 30) * s,
    cx: Math.round(width / 2), cy: Math.round(height / 2),
  };
}

/** Whether the dial of a grade fits a screen (device pixels). */
export function dialFits(state, decimal, width, height) {
  return dialExtent(strokePx(state, decimal)) <= Math.min(width, height);
}

/**
 * The astigmatic dial, as a clock only, so a direction is read as a clock
 * hour.
 */
export function dial(state, width, height) {
  const { s, R, r, labelR, cx, cy } = dialLayout(state, width, height);
  let body = '';
  for (let deg = 0; deg < 360; deg += DIAL_STEP) body += spoke(cx, cy, r, R, deg, s);
  for (let hour = 1; hour <= 12; hour++) {
    const [lx, ly] = polar(cx, cy, labelR(hour), 90 - hour * 30); // 12 at the top
    body += numberText(hour, lx, ly, s);
  }
  return svgDoc(width, height, body);
}

// ---------------------------------------------------------------------
// Jackson cross-cylinder target

/** The JCC target grade, chosen directly from the ISO series. */
export function jccEval(state) {
  const grade = ISO_SERIES[nearestIndex(ISO_SERIES, state.jcc.grade)];
  return evaluateGrade(grade, envFromState(state));
}

/**
 * Hexagonal dot cluster: the 19 points of a hexagonal lattice within two
 * steps of the centre (rows of 3, 4, 5, 4 and 3). Dots have diameter g and
 * centres 2g apart, so neighbouring dots are separated by exactly one dot
 * width, the gap of a ring of the chosen grade. Our own choice: two shells
 * keep the cluster compact, about 9 dot widths across.
 */
export function hexCluster(g) {
  const pts = [];
  for (let r = -2; r <= 2; r++) {
    for (let q = -2; q <= 2; q++) {
      if (Math.abs(q + r) > 2) continue;
      pts.push({ x: 2 * g * (q + r / 2), y: 2 * g * r * (Math.sqrt(3) / 2) });
    }
  }
  return pts;
}

/**
 * The dot target for the Jackson cross-cylinder: the hexagonal cluster, or
 * a random one that New cluster redraws.
 */
export function jcc(state, width, height) {
  const j = state.jcc;
  const ev = jccEval(state);
  const g = ev.gapPx;
  const cx = Math.round(width / 2);
  const cy = Math.round(height / 2);
  const pts = j.pattern === 'random' ? dotCluster(j.seed, g, 6 * g) : hexCluster(g);
  let body = '';
  for (const p of pts) {
    body += `<circle cx="${num(cx + p.x)}" cy="${num(cy + p.y)}" r="${num(g / 2)}" fill="${BLACK}"/>`;
  }
  return svgDoc(width, height, body);
}

// ---------------------------------------------------------------------
// Calibration screen

export const CHECK_LINE_MM = [100, 50, 20];

/** Fixed top-left corner of the calibration rectangle. */
export const CAL_CORNER = {
  x: (width) => Math.round(width * 0.05),
  y: (height, font) => Math.round(font * 3),
};

export function calibration(state, width, height) {
  const cal = state.setup;
  const ref = CARD;
  const w = Math.round(cal.rectWidthPx);
  const h = Math.round((w * ref.heightMm) / ref.widthMm);
  const font = Math.max(20, Math.round(height * 0.025));
  // The top-left corner stays put while the size changes, so the card can
  // be held against it and only the right and bottom edges need matching.
  const x = CAL_CORNER.x(width);
  const y = CAL_CORNER.y(height, font);
  let body = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#dfe8f5" stroke="${BLACK}" stroke-width="1"/>`;
  body += `<line x1="${x + w / 2}" y1="${y}" x2="${x + w / 2}" y2="${y + h}" stroke="#8aa" stroke-width="1"/>`;
  body += `<line x1="${x}" y1="${y + h / 2}" x2="${x + w}" y2="${y + h / 2}" stroke="#8aa" stroke-width="1"/>`;
  body += label(x, y - font, `Put the ${ref.label} (${ref.widthMm} × ${ref.heightMm} mm) in this corner and match the right and bottom edges`, font, 'start', BLACK);

  const pitch = pixelPitch(cal);
  const lineMm = CHECK_LINE_MM.find((mm) => mm / pitch < width * 0.9) || CHECK_LINE_MM[CHECK_LINE_MM.length - 1];
  const lw = Math.round(lineMm / pitch);
  const lx = Math.round((width - lw) / 2);
  const ly = Math.round(y + h + font * 3);
  body += `<rect x="${lx}" y="${ly}" width="${lw}" height="2" fill="${BLACK}"/>`
    + `<rect x="${lx}" y="${ly - 10}" width="2" height="22" fill="${BLACK}"/>`
    + `<rect x="${lx + lw - 2}" y="${ly - 10}" width="2" height="22" fill="${BLACK}"/>`;
  body += label(width / 2, ly + font * 1.4, `${lineMm} mm check line: measure it with a ruler`, font, 'middle', BLACK);
  const info = `Pitch ${pitch.toFixed(4)} mm/px · distance ${(cal.distanceMm / 1000).toFixed(2)} m `
    + `(${vergence(cal.distanceMm).toFixed(2)} D)`;
  body += label(width / 2, ly + font * 3, info, font * 0.8, 'middle', '#444');
  if (calibrationStale(state)) {
    body += label(width / 2, ly + font * 4.5, `Display scaling changed from ${scalingText(cal.dpr)} to ${scalingText(state.display.dpr)}: match the card again`, font * 0.8, 'middle', '#a40000');
  }
  return svgDoc(width, height, body);
}

/** Renders the current view, or null for views drawn in HTML (welcome). */
export function render(state, width, height) {
  switch (state.view) {
    case 'acuity': return acuityChart(state, width, height);
    case 'duochrome': return duochrome(state, width, height);
    case 'dial': return dial(state, width, height);
    case 'jcc': return jcc(state, width, height);
    case 'calibrate': return calibration(state, width, height);
    case 'blank': return svgDoc(width, height, ''); // the charts' white, so light adaptation stays the same
    default: return null;
  }
}
