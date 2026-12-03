import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  landoltPath, landoltRing, acuityChart, duochrome, dial, dialLayout, jcc, hexCluster, calibration, render,
  acuityGrades, labelColumn, labelStroke, dialFits, jccEval,
} from './charts.js';
import { chartPages, envFromState, evaluateGrade, ISO_SERIES, spacingPx, ringsThatFit } from './geometry.js';

const W = 1920;
const H = 1080;

function baseState() {
  return {
    view: 'acuity',
    setup: { rectWidthPx: 85.6 / 0.277, distanceMm: 5000, brightnessNote: '', green: 148 },
    display: { width: W, height: H, dpr: 1 },
    acuity: { mode: 'chart', grade: 1.0, page: 0, item: 0, seed: 1 },
    duochrome: { grade: 0.5, swap: false },
    dial: { strokeDecimal: 0.32 },
    jcc: { pattern: 'hex', grade: 0.5, seed: 1 },
  };
}

const count = (s, re) => (s.match(re) || []).length;
const ringCount = (svg) => count(svg, /<path fill="#000" d="M/g);

test('Landolt path: outer diameter 5g, inner 3g, gap edges g apart', () => {
  const d = landoltPath(4);
  const nums = d.match(/-?\d+(\.\d+)?/g).map(Number);
  // M xo -h A R R 0 1 0 xo h L xi h A r r 0 1 1 xi -h
  const [xo, mh, R, , , , , , h, , , , r] = nums;
  assert.equal(R, 10);
  assert.equal(r, 6);
  assert.equal(h - mh, 4);
  assert.ok(Math.abs(xo * xo + h * h - R * R) < 0.01);
});

test('Landolt gap: parallel straight edges one stroke apart, turned as a whole', () => {
  // Facing right, the gap is a slot between y = -h and y = +h: both edges
  // run from the inner to the outer circle along a horizontal line, not
  // along radii, so the gap is as wide at the inside as at the outside.
  const g = 4;
  const n = landoltPath(g).match(/-?\d+(\.\d+)?/g).map(Number);
  const [xo1, yo1] = n, [xo2, yo2] = n.slice(7, 9), [xi2, yi2] = n.slice(9, 11), [xi1, yi1] = n.slice(16, 18);
  assert.equal(yo1, yi1, 'upper edge horizontal');
  assert.equal(yo2, yi2, 'lower edge horizontal');
  assert.equal(yo2 - yo1, g, 'gap one stroke wide');
  assert.equal(xo1, xo2); assert.equal(xi1, xi2);
  assert.ok(Math.abs(Math.hypot(xo1, yo1) - 2.5 * g) < 1e-3 && Math.abs(Math.hypot(xi1, yi1) - 1.5 * g) < 1e-3);
  // Obliques rotate this whole shape; nothing is recut per orientation.
  for (const o of [0, 45, 90, 135, 180, 225, 270, 315]) {
    const ring = landoltRing(0, 0, g, o);
    assert.ok(ring.includes(`d="${landoltPath(g)}"`) && ring.includes(`rotate(${o})`));
  }
});

test('controller Landolt icon: a right-facing C with a parallel, horizontal gap', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../controller.html', import.meta.url), 'utf8');
  const d = html.match(/id="icon-landolt"><path[^>]* d="([^"]+)"/)[1];
  const n = d.match(/-?\d+(\.\d+)?/g).map(Number);
  const [xo1, yo1] = n, [xo2, yo2] = n.slice(7, 9), [xi2, yi2] = n.slice(9, 11), [xi1, yi1] = n.slice(16, 18);
  assert.equal(yo1, yi1); assert.equal(yo2, yi2);
  assert.ok(xo1 > 12 && xi1 > 12, 'gap on the right');
  assert.ok(Math.abs((yo1 + yo2) / 2 - 12) < 1e-9, 'gap centred on the horizontal axis');
  const R = n[2], r = n[11];
  assert.ok(Math.abs((yo2 - yo1) - (R - r)) < 1e-9, 'gap as wide as the stroke');
});

test('acuity chart mode draws the rings of the current page', () => {
  const s = baseState();
  const svg = acuityChart(s, W, H);
  const env = envFromState(s);
  const { usable, chart, column } = acuityGrades(s);
  assert.equal(column, labelColumn(usable, env));
  const pages = chartPages(chart, W, H, column);
  const expected = pages[0].reduce((n, r) => n + r.rings, 0);
  assert.equal(ringCount(svg), expected);
  assert.ok(!/logMAR|<text/i.test(svg));
  // Each label is drawn in numerals the size of its line (stroke = gap,
  // height 5 gaps), capped at the 0.8 line's size, in grey. "0.1" is three glyphs.
  const cap = evaluateGrade(ISO_SERIES.find((g) => g.label === '0.8'), env).gapPx;
  const glyphs = new Map();
  for (const row of pages[0]) {
    const g = Math.min(row.ev.gapPx, cap);
    assert.equal(labelStroke(row.ev, env), g);
    glyphs.set(g, (glyphs.get(g) || 0) + row.ev.grade.label.length);
  }
  assert.ok(glyphs.has(cap) && Math.max(...glyphs.keys()) === cap, 'large lines are capped');
  for (const [g, want] of glyphs) {
    assert.equal(count(svg, new RegExp(`stroke="#8a8a8a"[^>]*scale\\(${g}\\)`, 'g')), want, `labels at g=${g}`);
  }
  // Labels sit in the column left of every row.
  for (const row of pages[0]) {
    const left = W / 2 - (row.rings * row.ev.diameterPx + (row.rings - 1) * spacingPx(row.ev)) / 2;
    assert.ok(left >= column, `row ${row.ev.grade.label} clear of the column`);
  }
});

test('every usable line has its label in every mode, clear of its rings', () => {
  for (const distanceMm of [5000, 2000, 1000]) {
    const s = baseState();
    s.setup.distanceMm = distanceMm;
    const env = envFromState(s);
    const { evs, usable, column } = acuityGrades(s);
    assert.ok(usable.length > 0);
    // A grade that met the pixel limits but has no room for its label
    // below the rings is not showable, with its own reason.
    for (const ev of evs.filter((e) => e.reason === 'label')) {
      assert.ok(ev.diameterPx + 12 * labelStroke(ev, env) > H, `${ev.grade.label} at ${distanceMm}`);
    }
    for (const mode of ['line', 'single']) {
      for (const ev of usable) {
        s.acuity.mode = mode;
        s.acuity.grade = ev.grade.decimal;
        const svg = acuityChart(s, W, H);
        const g = labelStroke(ev, env);
        assert.equal(count(svg, new RegExp(`stroke="#8a8a8a"[^>]*scale\\(${g}\\)`, 'g')), ev.grade.label.length, `${mode} ${ev.grade.label} at ${distanceMm}`);
        const n = ringCount(svg);
        assert.ok(n >= 1);
        // The label never costs rings: the row has as many as the full
        // width allows (up to 5). A left label is clear of the row; a
        // bottom one is one label height below it.
        if (mode === 'line') assert.equal(n, Math.min(5, ev.grade.presentations, ringsThatFit(ev, W)), `${ev.grade.label} at ${distanceMm}`);
        if (ev.labelAt[mode] === 'left') {
          const left = W / 2 - (n * ev.diameterPx + (n - 1) * spacingPx(ev)) / 2;
          assert.ok(left >= ev.labelColumn - 1, `${mode} ${ev.grade.label} at ${distanceMm} clear of the label`);
        } else {
          assert.ok(ev.lineTop + ev.diameterPx + 12 * g <= H, `${ev.grade.label} at ${distanceMm} label on screen`);
        }
      }
    }
  }
});

test('acuity line mode shows the presentations of one grade; single mode one ring', () => {
  const s = baseState();
  s.acuity.mode = 'line';
  s.acuity.grade = 0.5;
  assert.equal(ringCount(acuityChart(s, W, H)), 5);
  s.acuity.mode = 'single';
  assert.equal(ringCount(acuityChart(s, W, H)), 1);
});

test('unusable grade draws nothing', () => {
  const s = baseState();
  s.acuity.mode = 'line';
  s.acuity.grade = 1.6; // outside tolerance on this monitor at 5 m
  assert.equal(ringCount(acuityChart(s, W, H)), 0);
});

test('rings sit on whole pixels', () => {
  const s = baseState();
  s.acuity.mode = 'line';
  s.acuity.grade = 1.0; // g = 5, centre offset 12.5
  const svg = acuityChart(s, W, H);
  for (const m of svg.matchAll(/translate\(([\d.]+) ([\d.]+)\) rotate/g)) {
    assert.equal((Number(m[1]) - 12.5) % 1, 0);
    assert.equal((Number(m[2]) - 12.5) % 1, 0);
  }
});

test('no chart is mirrored', () => {
  const s = baseState();
  for (const v of ['acuity', 'duochrome', 'dial', 'jcc', 'calibrate']) {
    s.view = v;
    assert.ok(!render(s, W, H).includes('scale(-1 1)'));
  }
});

test('duochrome: concentric rings centred on the red-green border, swap keeps colours', () => {
  const s = baseState();
  const svg = duochrome(s, W, H);
  assert.equal(count(svg, /fill-rule="evenodd"/g), 2);
  // Stroke and gap of a 0.5 ring at 5 m on a 0.277 mm display: 2 arcmin = 10 px.
  const m = svg.match(/M([\d.]+) ([\d.]+)a25 25 0 1 0 50 0/);
  assert.ok(m, 'inner ring of radius 2.5g = 25 px');
  assert.equal(Number(m[1]) + 25, W / 2);
  assert.ok(svg.indexOf('rgb(255,0,0)') < svg.indexOf('rgb(0,148,0)'), 'red on the left');
  s.duochrome.swap = true;
  s.setup.green = 180;
  const swapped = duochrome(s, W, H);
  assert.ok(swapped.indexOf('rgb(0,180,0)') < swapped.indexOf('rgb(255,0,0)'));
});

test('duochrome numerals: 6 on red and 9 on green, stroke g, 5g beyond the rings', () => {
  const s = baseState();
  const nums = (svg) => [...svg.matchAll(/<path fill="none"[^>]*translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\)( rotate)?/g)]
    .map((m) => ({ x: Number(m[1]), y: Number(m[2]), g: Number(m[3]), turned: !!m[4] }));
  const n = nums(duochrome(s, W, H));
  assert.equal(n.length, 2);
  // Red is on the left: the 6 (upright) is left, the 9 (turned) right.
  assert.deepEqual(n.map((p) => p.turned), [false, true]);
  assert.ok(n.every((p) => p.g === 10));
  assert.equal(n[1].x, W / 2 + 45 + 50);
  assert.equal(W / 2 - (n[0].x + 40), 95);
  // Swapped, the 6 follows the red to the right.
  s.duochrome.swap = true;
  assert.deepEqual(nums(duochrome(s, W, H)).map((p) => p.turned), [true, false]);
});

test('clock dial: 36 bars of the stroke of the chosen grade', () => {
  const s = baseState();
  s.dial.strokeDecimal = 0.5;
  const svg = dial(s, W, H);
  assert.equal(count(svg, /<line /g), 36);
  assert.ok(!/<text/.test(svg), 'numerals are drawn as strokes, not text');
  // 0.5 ring stroke is 1.995 arcmin = 2.90 mm at 5 m = 10.47 px.
  const l = dialLayout(s, W, H);
  assert.ok(l.fits && l.s === 10);
  assert.ok(svg.includes(`stroke-width="${l.s}"`));
  assert.equal(l.R, 38 * l.s);
  assert.ok(Math.abs(l.r / l.R - 0.3) < 0.01);
  // Neighbouring bars start one stroke apart at the clear centre.
  assert.ok(Math.abs(2 * Math.PI * l.r / 36 - 2 * l.s) < 1e-9);
  // Twelve numbers: 1 to 9 one numeral, 10 to 12 two: 15 numerals.
  assert.equal(count(svg, /<path fill="none"/g), 15);
  assert.ok(l.labelR(12) + 2.5 * l.s < H / 2, 'numerals on the screen');
  // Every number's nearest edge is 5 strokes beyond the bar tips.
  assert.ok(Math.abs(l.labelR(12) - (l.R + 7.5 * l.s)) < 1e-9);
  assert.ok(Math.abs(l.labelR(3) - (l.R + 7 * l.s)) < 1e-9);
});

test('clock dial too large for the screen: the largest grade that fits', () => {
  const s = baseState();
  s.dial.strokeDecimal = 0.2; // 5 arcmin bars: R = 190 arcmin, far beyond 1080 px at 5 m
  const l = dialLayout(s, W, H);
  assert.equal(l.fits, false);
  assert.ok(l.grade.decimal > 0.2);
  assert.ok(dialFits(s, l.grade.decimal, W, H));
});

test('hexagonal cluster: 19 dots on a hexagonal lattice, one dot width apart', () => {
  const g = 10;
  const pts = hexCluster(g);
  assert.equal(pts.length, 19);
  const near = pts.filter((p) => Math.abs(Math.hypot(p.x, p.y) - 2 * g) < 1e-9);
  assert.equal(near.length, 6);
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      assert.ok(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) >= 2 * g - 1e-9, `${i}-${j}`);
    }
  }
});

test('JCC target size is chosen directly', () => {
  const s = baseState();
  assert.equal(jccEval(s).grade.label, '0.5');
  assert.equal(jccEval(s).gapPx, 10); // 2 arcmin at 5 m on 0.277 mm pixels
  s.jcc.grade = 0.32;
  assert.equal(jccEval(s).grade.label, '0.32');
  assert.equal(count(jcc(s, W, H), /<circle /g), 19);
  s.jcc.pattern = 'random';
  assert.ok(count(jcc(s, W, H), /<circle /g) >= 10);
});

test('calibration screen: rectangle of the set width with card proportions', () => {
  const s = baseState();
  s.setup.rectWidthPx = 400;
  const svg = calibration(s, W, H);
  assert.ok(svg.includes(`width="400" height="${Math.round(400 * 53.98 / 85.6)}"`));
  assert.ok(svg.includes('100 mm check line'));
  // The top-left corner does not move when the width changes.
  const corner = (svg) => svg.match(/<rect x="(\d+)" y="(\d+)" width="\d+" height="\d+" fill="#dfe8f5"/).slice(1).join(',');
  s.setup.rectWidthPx = 900;
  assert.equal(corner(calibration(s, W, H)), corner(svg));
});

test('render dispatches on the view', () => {
  const s = baseState();
  s.view = 'welcome';
  assert.equal(render(s, W, H), null);
  s.view = 'blank';
  assert.ok(render(s, W, H).includes('fill="#fff"') && !render(s, W, H).includes('#000'), 'blank is the charts\' white');
  for (const v of ['acuity', 'duochrome', 'dial', 'jcc', 'calibrate']) {
    s.view = v;
    assert.ok(render(s, W, H).startsWith('<svg'));
  }
});

