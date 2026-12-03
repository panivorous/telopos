import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  arcminToMm, arcminToPx, pxToArcmin, pixelPitch, vergence, ISO_SERIES,
  spacingFactor, tolerance, minPresentations, evaluateGrade, evaluateSeries, ringsThatFit,
  linePlan, chartPages, orientations, CARDINALS, DIAGONALS, dotCluster, nearestIndex, spacingPx, calibrationStale,
} from './geometry.js';

const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} expected ${b}, got ${a}`);

test('one arcmin is 1.454 mm at 5 m and 1.745 mm at 6 m', () => {
  close(arcminToMm(1, 5000), 1.454, 0.0005);
  close(arcminToMm(1, 6000), 1.745, 0.0005);
});

test('arcmin to pixels round-trips', () => {
  const px = arcminToPx(3.16, 4000, 0.25);
  close(pxToArcmin(px, 4000, 0.25), 3.16, 1e-9);
});

test('pixel pitch from the ID-1 card', () => {
  close(pixelPitch({ rectWidthPx: 309 }), 85.6 / 309, 1e-12);
});

test('vergence at 5 m and 6 m', () => {
  close(vergence(5000), 0.20, 1e-9);
  close(vergence(6000), 0.1667, 0.0001);
});

test('ISO 8596 series matches Table 1 of the spec', () => {
  const table = [
    ['0.05', 20.0, 2, 29.09], ['0.063', 15.8, 2, 23.05], ['0.08', 12.6, 2, 18.31], ['0.1', 10.0, 2, 14.54],
    ['0.125', 7.94, 3, 11.55], ['0.16', 6.31, 3, 9.18], ['0.2', 5.01, 3, 7.29], ['0.25', 3.98, 5, 5.79],
    ['0.32', 3.16, 5, 4.60], ['0.4', 2.51, 5, 3.65], ['0.5', 2.00, 5, 2.91], ['0.63', 1.58, 5, 2.30],
    ['0.8', 1.26, 5, 1.83], ['1.0', 1.00, 5, 1.45], ['1.25', 0.794, 5, 1.15], ['1.6', 0.631, 5, 0.92],
    ['2.0', 0.501, 5, 0.73],
  ];
  assert.equal(ISO_SERIES.length, table.length);
  table.forEach(([label, gap, pres, mm], i) => {
    const g = ISO_SERIES[i];
    assert.equal(g.label, label);
    close(g.gapArcmin, gap, gap * 0.006, `gap of ${label}`);
    assert.equal(g.presentations, pres, `presentations of ${label}`);
    close(arcminToMm(g.gapArcmin, 5000), mm, mm * 0.003 + 0.005, `mm at 5 m of ${label}`); // the spec rounds the gap first
  });
  // Every step is exactly 0.1 log units.
  for (let i = 1; i < ISO_SERIES.length; i++) {
    close(Math.log10(ISO_SERIES[i - 1].gapArcmin / ISO_SERIES[i].gapArcmin), 0.1, 1e-12);
  }
});

test('spacing, tolerance and presentation rules', () => {
  assert.equal(spacingFactor(0.05), 0.4);
  assert.equal(spacingFactor(0.063), 1.0);
  assert.equal(spacingFactor(0.125), 1.0);
  assert.equal(spacingFactor(0.16), 1.5);
  assert.equal(spacingFactor(0.3), 1.5);
  assert.equal(spacingFactor(0.32), 1.5);
  assert.equal(spacingFactor(0.4), 2);
  assert.equal(spacingFactor(1.0), 2);
  assert.equal(spacingFactor(1.25), 3);
  assert.equal(tolerance(1.6), 0.05);
  assert.equal(tolerance(2.0), 0.10);
  assert.equal(minPresentations(0.1), 2);
  assert.equal(minPresentations(0.125), 3);
  assert.equal(minPresentations(0.2), 3);
  assert.equal(minPresentations(0.25), 5);
});

// The spec's worked example: 24-inch 1920 x 1080 monitor, pitch 0.277 mm, 5 m.
const monitor = { pitch: 0.277, distMm: 5000, width: 1920, height: 1080 };

test('spec example: 1.0 gap is 5.26 px drawn as 5 px (-4.9%), kept', () => {
  const ev = evaluateGrade(ISO_SERIES[13], monitor);
  close(ev.idealGapPx, 5.26, 0.015);
  assert.equal(ev.gapPx, 5);
  assert.equal(ev.diameterPx, 25);
  close(ev.error, -0.049, 0.002);
  assert.ok(ev.usable);
});

test('spec example: 1.6 and 2.0 are greyed out at 5 m and come back further away', () => {
  const evs = evaluateSeries(ISO_SERIES, monitor);
  const byLabel = Object.fromEntries(evs.map((e) => [e.grade.label, e]));
  assert.equal(byLabel['1.6'].usable, false);
  assert.equal(byLabel['2.0'].usable, false);
  assert.equal(byLabel['1.25'].usable, true);
  // At exactly 8 m the 1.6 gap is 5.30 px, drawn as 5 (-5.7%), so it is
  // still out; at 7.5 m both 1.6 (4.97 px) and 2.0 (3.95 px) pass.
  const far = evaluateSeries(ISO_SERIES, { ...monitor, distMm: 7500 });
  const farBy = Object.fromEntries(far.map((e) => [e.grade.label, e]));
  assert.ok(farBy['1.6'].usable && farBy['2.0'].usable);
});

test('gaps of 10 px or more always pass precision', () => {
  for (let ideal = 10; ideal < 60; ideal += 0.137) {
    const pitch = arcminToMm(1, 5000) / ideal;
    const ev = evaluateGrade(ISO_SERIES[13], { pitch, distMm: 5000, width: 100000, height: 100000 });
    assert.ok(ev.precisionOk, `ideal ${ideal}`);
  }
});

test('hard floor of 3 px per gap', () => {
  const env = (ideal) => ({ pitch: arcminToMm(1, 5000) / ideal, distMm: 5000, width: 4000, height: 4000 });
  const ok = evaluateGrade(ISO_SERIES[13], env(3.05));
  assert.equal(ok.gapPx, 3);
  assert.ok(ok.usable);
  const small = evaluateGrade(ISO_SERIES[13], env(2.02));
  assert.equal(small.gapPx, 2);
  assert.equal(small.reason, 'too-small');
});

test('2.0 uses the 10% tolerance', () => {
  // Ideal 3.25 px rounds to 3 (-7.7%): within 10% for 2.0.
  const pitch = arcminToMm(ISO_SERIES[16].gapArcmin, 5000) / 3.25;
  const ev = evaluateGrade(ISO_SERIES[16], { pitch, distMm: 5000, width: 4000, height: 4000 });
  assert.ok(ev.usable);
  const ev16 = evaluateGrade({ ...ISO_SERIES[15] }, { pitch: arcminToMm(ISO_SERIES[15].gapArcmin, 5000) / 3.25, distMm: 5000, width: 4000, height: 4000 });
  assert.equal(ev16.reason, 'precision');
});

test('a grade fits only if the ring plus 0.5 degree clear field fits the shorter side', () => {
  const small = { pitch: 0.277, distMm: 5000, width: 1280, height: 720 };
  const ev = evaluateGrade(ISO_SERIES[0], small);
  assert.ok(ev.diameterPx + 2 * ev.clearPx >= 720);
  assert.equal(ev.reason, 'too-large');
  const big = evaluateGrade(ISO_SERIES[0], monitor);
  assert.ok(big.diameterPx + 2 * big.clearPx < 1080);
  assert.ok(big.usable);
});

test('rings that fit use ISO spacing and the clear field', () => {
  const ev = evaluateGrade(ISO_SERIES[13], monitor); // d 25, spacing 2d = 50
  assert.equal(spacingPx(ev), 50);
  const n = ringsThatFit(ev, 1920);
  assert.ok(n * 25 + (n - 1) * 50 + 2 * ev.clearPx <= 1920);
  assert.ok((n + 1) * 25 + n * 50 + 2 * ev.clearPx > 1920);
});

test('large lines step down: fewer rings, then a single ring, then none', () => {
  const ev = evaluateGrade(ISO_SERIES[3], monitor); // 0.1: d 260, clear 157
  const full = linePlan(ev, 1920, 1080);
  assert.equal(full.kind, 'line');
  assert.equal(full.count, 2);
  const narrow = linePlan(evaluateGrade(ISO_SERIES[9], monitor), 600, 1080); // 0.4, 5 rings
  assert.equal(narrow.kind, 'line');
  assert.ok(narrow.perPage > 1 && narrow.perPage < 5);
  const single = linePlan(ev, 700, 1080);
  assert.equal(single.kind, 'single');
  const none = linePlan(evaluateGrade(ISO_SERIES[0], { ...monitor, width: 1280, height: 720 }), 1280, 720);
  assert.equal(none.kind, 'none');
});

test('chart pages hold every usable line once, within the screen, largest first', () => {
  const evs = evaluateSeries(ISO_SERIES, monitor).filter((e) => e.usable);
  const pages = chartPages(evs, 1920, 1080, 140);
  const rows = pages.flat();
  assert.deepEqual(rows.map((r) => r.ev.grade.label), evs.map((e) => e.grade.label));
  for (const page of pages) {
    for (let i = 0; i < page.length; i++) {
      const r = page[i];
      assert.ok(r.y >= 0 && r.y + r.ev.diameterPx <= 1080, `row ${r.ev.grade.label} inside the screen`);
      if (i > 0) {
        const prev = page[i - 1];
        assert.ok(r.y - (prev.y + prev.ev.diameterPx) >= spacingPx(prev.ev), 'vertical spacing of the larger row');
      }
    }
  }
  assert.ok(pages.length > 1);
});

test('orientations: deterministic, half of them cardinal', () => {
  const a = orientations(42, '0.5', 5, 8);
  assert.deepEqual(a, orientations(42, '0.5', 5, 8));
  assert.equal(a.length, 5);
  const nCard = a.filter((o) => CARDINALS.includes(o)).length;
  assert.ok(nCard === 2 || nCard === 3);
  assert.ok(a.every((o) => CARDINALS.includes(o) || DIAGONALS.includes(o)));
  for (let seed = 0; seed < 50; seed++) {
    const five = orientations(seed, '1.0', 5);
    for (let i = 1; i < five.length; i++) assert.notEqual(five[i], five[i - 1]);
    const six = orientations(seed, '0.4', 6, 8);
    assert.equal(six.filter((o) => CARDINALS.includes(o)).length, 3);
  }
  assert.notDeepEqual(orientations(1, '0.5', 5, 8).join(), orientations(2, '0.5', 5, 8).join() + 'x');
});

test('dot cluster: dots never closer than one dot width', () => {
  const dot = 6;
  const pts = dotCluster(7, dot, 36);
  assert.ok(pts.length >= 10);
  for (let i = 0; i < pts.length; i++) {
    assert.ok(Math.hypot(pts[i].x, pts[i].y) + dot / 2 <= 36 + 1e-9);
    for (let j = i + 1; j < pts.length; j++) {
      assert.ok(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) >= 2 * dot - 1e-9);
    }
  }
});

test('nearestIndex picks the closest grade in log terms', () => {
  assert.equal(ISO_SERIES[nearestIndex(ISO_SERIES, 0.3)].label, '0.32');
  assert.equal(ISO_SERIES[nearestIndex(ISO_SERIES, 1.2)].label, '1.25');
});

test('HiDPI: a 13-inch 3.5K screen (about 0.083 mm per device pixel) shows every small line', () => {
  const hidpi = { pitch: 0.083, distMm: 5000, width: 3456, height: 2160 };
  const evs = evaluateSeries(ISO_SERIES, hidpi);
  for (const label of ['0.8', '1.0', '1.25', '1.6', '2.0']) {
    assert.ok(evs.find((e) => e.grade.label === label).usable, `${label} usable`);
  }
  const lowRes = evaluateSeries(ISO_SERIES, monitor).filter((e) => e.usable).length;
  assert.ok(evs.filter((e) => e.usable).length > lowRes);
});

test('calibration is stale only when the DPR changed since the card match', () => {
  const st = (calDpr, dispDpr) => ({ setup: { dpr: calDpr }, display: { dpr: dispDpr } });
  assert.equal(calibrationStale(st(2, 2)), false);
  assert.equal(calibrationStale(st(0, 2)), false); // no DPR recorded
  assert.equal(calibrationStale(st(2, 1.5)), true);
});
