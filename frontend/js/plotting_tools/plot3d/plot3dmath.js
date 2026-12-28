// Dependency-free math for the custom 3D plot. Coordinates are normalized to a
// cube centered at the origin; the same camera projects canvas and SVG geometry.

export const DEFAULT_ROT3 = Object.freeze({ rx: -0.55, ry: 0.65, s: 1 });

export function clampRotation(rot = {}) {
  const rx = Number.isFinite(rot.rx) ? rot.rx : DEFAULT_ROT3.rx;
  const ry = Number.isFinite(rot.ry) ? rot.ry : DEFAULT_ROT3.ry;
  const s = Number.isFinite(rot.s) ? rot.s : 1;
  return { rx: Math.max(-1.45, Math.min(1.45, rx)), ry, s: Math.max(0.35, Math.min(4, s)) };
}

export function computeLimits(points, limits3 = []) {
  const mins = [], maxs = [];
  for (let axis = 0; axis < 3; axis++) {
    const fixed = limits3[axis];
    const useFixed = fixed && fixed.auto === false && Number.isFinite(fixed.min) && Number.isFinite(fixed.max) && fixed.max > fixed.min;
    if (useFixed) {
      mins.push(fixed.min);
      maxs.push(fixed.max);
      continue;
    }
    let mn = Infinity, mx = -Infinity;
    for (const p of points) {
      const v = p.v[axis];
      if (!Number.isFinite(v)) continue;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    if (mn === Infinity) { mn = 0; mx = 1; }
    // Matplotlib's default margin keeps trajectories off the cube walls.
    const pad = (mx - mn) * 0.05 || Math.abs(mn) * 0.05 || 0.5;
    mins.push(mn - pad);
    maxs.push(mx + pad);
  }
  return { mins, maxs };
}

export function normalizePoints(points, mins, maxs) {
  return points.map((p) => ({
    ...p,
    v: p.v.map((x, i) => (x - mins[i]) / (maxs[i] - mins[i]) - 0.5),
  }));
}

export function niceStep(range, targetCount = 5) {
  const raw = Math.abs(range) / Math.max(1, targetCount - 1);
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / power;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * power;
}

export function axisTicks(min, max, targetCount = 5) {
  if (!(max > min)) return [min];
  const step = niceStep(max - min, targetCount);
  const first = Math.ceil((min - step * 1e-9) / step) * step;
  const out = [];
  for (let v = first, i = 0; v <= max + step * 1e-9 && i < 100; v = first + ++i * step) {
    out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  }
  return out.length >= 2 ? out : [min, max];
}

export function formatTick(value) {
  const a = Math.abs(value);
  if (a >= 1e4 || (a > 0 && a < 1e-3)) return value.toExponential(2);
  return Number(value.toFixed(6)).toString();
}

export function rotatePoint(v, rx, ry) {
  const cy = Math.cos(ry), sy = Math.sin(ry), cx = Math.cos(rx), sx = Math.sin(rx);
  const x1 = v[0] * cy + v[2] * sy;
  const zr = -v[0] * sy + v[2] * cy;
  const y1 = v[1] * cx - zr * sx;
  const z = v[1] * sx + zr * cx;
  return [x1, y1, z];
}

function rawProject(v, rotation) {
  const r = rotatePoint(v, rotation.rx, rotation.ry);
  const focal = 3.2;
  const perspective = focal / Math.max(0.5, focal - r[2]);
  return { x: r[0] * perspective, y: r[1] * perspective, z: r[2] };
}

export function cubeVertices() {
  const out = [];
  for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) out.push([x, y, z]);
  return out;
}

export function cubeEdges() {
  const vertices = cubeVertices();
  const index = new Map(vertices.map((v, i) => [v.join(","), i]));
  const edges = [];
  for (let axis = 0; axis < 3; axis++) {
    const j = (axis + 1) % 3, k = (axis + 2) % 3;
    for (const a of [-0.5, 0.5]) for (const b of [-0.5, 0.5]) {
      const p0 = [0, 0, 0], p1 = [0, 0, 0];
      p0[j] = p1[j] = a;
      p0[k] = p1[k] = b;
      p0[axis] = -0.5;
      p1[axis] = 0.5;
      edges.push({ axis, a, b, p0, p1, v0: index.get(p0.join(",")), v1: index.get(p1.join(",")) });
    }
  }
  return edges;
}

export function pointOnEdge(edge, f) {
  return edge.p0.map((x, i) => x + (edge.p1[i] - x) * f);
}

// Monotonic-chain convex hull, returned as indices into the input points.
export function convexHull(points) {
  const ids = points.map((_, i) => i).sort((a, b) => points[a].x - points[b].x || points[a].y - points[b].y);
  if (ids.length <= 3) return ids;
  const cross = (o, a, b) => (points[a].x - points[o].x) * (points[b].y - points[o].y) - (points[a].y - points[o].y) * (points[b].x - points[o].x);
  const lower = [];
  for (const i of ids) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop();
    lower.push(i);
  }
  const upper = [];
  for (let i = ids.length - 1; i >= 0; i--) {
    const id = ids[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], id) <= 0) upper.pop();
    upper.push(id);
  }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

export function createCamera(width, height, rot = {}, margins = {}) {
  const rotation = clampRotation(rot);
  const W = Math.max(1, width), H = Math.max(1, height);
  const left = Math.min(margins.left ?? 64, W * 0.22);
  const right = Math.min(margins.right ?? 64, W * 0.28);
  const top = Math.min(margins.top ?? 48, H * 0.2);
  const bottom = Math.min(margins.bottom ?? 64, H * 0.24);
  const availW = Math.max(24, W - left - right), availH = Math.max(24, H - top - bottom);
  const vertices = cubeVertices();
  const raw = vertices.map((v) => rawProject(v, rotation));
  const xs = raw.map((p) => p.x), ys = raw.map((p) => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const fit = Math.min(availW / Math.max(1e-9, maxX - minX), availH / Math.max(1e-9, maxY - minY));
  const scale = fit * rotation.s;
  const cx = left + availW / 2 - ((minX + maxX) / 2) * scale;
  const cy = top + availH / 2 + ((minY + maxY) / 2) * scale;
  const project = (v) => {
    const p = rawProject(v, rotation);
    return { x: cx + p.x * scale, y: cy - p.y * scale, z: p.z };
  };
  return { project, rotation, scale, width: W, height: H };
}

// Choose emphasized axes on the projected cube's outer hull, not through its
// center. Among hull edges parallel to an axis, prefer near/lower edges for X/Y
// and near outer vertical edges for Z, similar to matplotlib's mplot3d box.
export function selectAxisEdges(camera) {
  const vertices = cubeVertices();
  const projected = vertices.map((v) => camera.project(v));
  const hull = convexHull(projected);
  const hullEdges = new Set();
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    hullEdges.add([Math.min(a, b), Math.max(a, b)].join("-"));
  }
  const selected = [];
  for (let axis = 0; axis < 3; axis++) {
    const candidates = cubeEdges().filter((e) => e.axis === axis).map((e) => {
      const q0 = projected[e.v0], q1 = projected[e.v1];
      const key = [Math.min(e.v0, e.v1), Math.max(e.v0, e.v1)].join("-");
      return {
        ...e, q0, q1,
        mid: { x: (q0.x + q1.x) / 2, y: (q0.y + q1.y) / 2, z: (q0.z + q1.z) / 2 },
        length: Math.hypot(q1.x - q0.x, q1.y - q0.y),
        outer: hullEdges.has(key),
      };
    });
    const outer = candidates.filter((e) => e.outer);
    const pool = outer.length ? outer : candidates;
    pool.sort((a, b) => {
      const score = (e) => e.mid.z * 0.8 + Math.min(1, e.length / 120) * 0.35 +
        (axis < 2 ? (e.mid.y / camera.height) * 0.9 : -Math.abs(e.mid.x / camera.width - 0.5) * 0.15);
      return score(b) - score(a);
    });
    selected.push(pool[0]);
  }
  return selected;
}
