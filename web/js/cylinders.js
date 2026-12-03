// Two trial cylinders in the trial frame act as one cylinder of any power
// between the difference and the sum of theirs.
//
// In power-vector terms a cylinder C at axis a is the sphere C/2 and the
// cross-cylinder (C/2)(cos 2a, sin 2a). Cross-cylinders add as vectors, so
// the two lenses' vectors must sum to the target's: a triangle with sides
// |C1|/2, |C2|/2 and |C|/2. Its two mirror images give two pairs of axes.
// Thin lenses in contact: the few millimetres between the cells are
// ignored.

const RAD = Math.PI / 180;

/** Axis in trial-frame degrees, 1 to 180. */
function frameAxis(deg) {
  const a = Math.round((((deg % 180) + 180) % 180));
  return a === 0 ? 180 : a;
}

/** Signed cross-cylinder vector of cylinder c at axis a. */
function vector(c, a) {
  return [(c / 2) * Math.cos(2 * a * RAD), (c / 2) * Math.sin(2 * a * RAD)];
}

/** Axis at which cylinder c has the vector v (a minus cylinder points the other way). */
function axisOf(c, v) {
  const twice = Math.atan2(v[1], v[0]) / RAD + (c < 0 ? 180 : 0);
  return twice / 2;
}

/**
 * Axes for lenses c1 and c2 that combine to cylinder cyl at axis, all in
 * dioptres and degrees. Returns null when |cyl| is outside the reachable
 * range, else the pairs [[axis1, axis2], ...], rounded to whole degrees
 * as a trial frame is marked.
 */
export function combineCylinders(cyl, axis, c1, c2) {
  const a = Math.abs(c1) / 2, b = Math.abs(c2) / 2, c = Math.abs(cyl) / 2;
  const eps = 1e-9;
  if (a < eps || b < eps || c < Math.abs(a - b) - eps || c > a + b + eps) return null;
  if (c < eps) {
    // Equal and opposite cross-cylinders: any axis, the other at 90 degrees
    // if the signs match, the same axis if not.
    const a2 = Math.sign(c1) === Math.sign(c2) ? axis + 90 : axis;
    return [[frameAxis(axis), frameAxis(a2)]];
  }
  const t = vector(cyl, axis);
  const dir = Math.atan2(t[1], t[0]);
  // Angle at the target's vertex between it and the first lens's vector.
  const cos = Math.min(1, Math.max(-1, (a * a + c * c - b * b) / (2 * a * c)));
  const phi = Math.acos(cos);
  const pairs = [];
  for (const s of phi < eps ? [1] : [1, -1]) {
    const v1 = [a * Math.cos(dir + s * phi), a * Math.sin(dir + s * phi)];
    const v2 = [t[0] - v1[0], t[1] - v1[1]];
    pairs.push([frameAxis(axisOf(c1, v1)), frameAxis(axisOf(c2, v2))]);
  }
  return pairs;
}

/** The sphere, cylinder and axis of two cylinders together, for checking. */
export function sumCylinders(c1, a1, c2, a2) {
  const v1 = vector(c1, a1), v2 = vector(c2, a2);
  const v = [v1[0] + v2[0], v1[1] + v2[1]];
  const mag = Math.hypot(v[0], v[1]);
  // As a minus cylinder: sphere M + |J|, cylinder -2|J|.
  const m = (c1 + c2) / 2;
  return { sphere: m + mag, cyl: -2 * mag, axis: frameAxis(Math.atan2(v[1], v[0]) / RAD / 2 + 90) };
}
