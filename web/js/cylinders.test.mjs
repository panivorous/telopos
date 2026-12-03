import { test } from 'node:test';
import assert from 'node:assert/strict';
import { combineCylinders, sumCylinders } from './cylinders.js';

const axisDiff = (x, y) => { const d = Math.abs(x - y) % 180; return Math.min(d, 180 - d); };

test('two cylinders reach every power from their difference to their sum', () => {
  for (const [c1, c2] of [[-0.5, -0.25], [-1, -0.75], [-2, -0.5], [-0.25, -0.25]]) {
    for (let cyl = -0.25; cyl >= -3; cyl -= 0.25) {
      for (const axis of [5, 45, 90, 137, 180]) {
        const r = combineCylinders(cyl, axis, c1, c2);
        const reachable = Math.abs(cyl) >= Math.abs(c1 - c2) - 1e-9 && Math.abs(cyl) <= Math.abs(c1 + c2) + 1e-9;
        assert.equal(r !== null, reachable, `${cyl} from ${c1} and ${c2}`);
        if (!r) continue;
        for (const [a1, a2] of r) {
          assert.ok(a1 >= 1 && a1 <= 180 && a2 >= 1 && a2 <= 180);
          // Whole-degree axes leave at most a few hundredths of a dioptre.
          const got = sumCylinders(c1, a1, c2, a2);
          assert.ok(Math.abs(got.cyl - cyl) < 0.03, `${cyl}x${axis}: ${c1}x${a1} + ${c2}x${a2} gives ${got.cyl}`);
          assert.ok(Math.abs(got.sphere - (c1 + c2 - cyl) / 2) < 0.03);
          if (Math.abs(cyl) > 0.2) assert.ok(axisDiff(got.axis, axis) <= 2, `${cyl}x${axis}: axis ${got.axis}`);
        }
      }
    }
  }
});

test('the sum and the difference: axes together, then crossed', () => {
  assert.deepEqual(combineCylinders(-0.75, 30, -0.5, -0.25), [[30, 30]]);
  assert.deepEqual(combineCylinders(-0.25, 30, -0.5, -0.25), [[30, 120]]);
});

test('-0.5 and -0.25 make -0.5 x 90 with two mirror pairs', () => {
  const r = combineCylinders(-0.5, 90, -0.5, -0.25);
  assert.equal(r.length, 2);
  // The pairs are mirror images about the target axis.
  const [[a1, a2], [b1, b2]] = r;
  assert.equal(axisDiff(a1, 90), axisDiff(b1, 90));
  assert.equal(axisDiff(a2, 90), axisDiff(b2, 90));
});

test('a plus and a minus cylinder combine too', () => {
  const r = combineCylinders(-1, 20, -0.75, 0.5);
  assert.ok(r);
  for (const [a1, a2] of r) {
    const got = sumCylinders(-0.75, a1, 0.5, a2);
    assert.ok(Math.abs(got.cyl + 1) < 0.03 && axisDiff(got.axis, 20) <= 2);
  }
});

test('out of range or missing lenses give null', () => {
  assert.equal(combineCylinders(-1, 90, -0.5, -0.25), null);
  assert.equal(combineCylinders(-0.25, 90, -1, -0.5), null);
  assert.equal(combineCylinders(-0.25, 90, 0, -0.25), null);
});
