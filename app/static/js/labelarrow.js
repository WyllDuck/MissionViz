// Pure label/arrow geometry shared by the 3D-plot scene, the globe HTML label
// overlay, and the node tests. No DOM / Cesium imports.
//
// A label is a translucent white text block; a leader ("arrow") connects the
// label anchor to the labelled point. Arrow segments are only horizontal,
// vertical, or exactly 45° diagonals, and the arrow tip carries a diamond.

// Stable key for one event (kind + name + time), used for per-label offsets
// and the event-visibility selection tree.
export function eventKey(ev) {
  return `${ev.kind || "event"}|${ev.name}|${ev.t}`;
}

// evSel: null -> visualize all events; otherwise an iterable of eventKey
// values to visualize. Returns the filtered list (input order preserved).
export function visibleEvents(events, evSel) {
  const list = events || [];
  if (evSel == null) return list.slice();
  const set = evSel instanceof Set ? evSel : new Set(evSel);
  return list.filter((ev) => set.has(eventKey(ev)));
}

// Leader path from the label anchor (x0, y0) to the arrow tip (x1, y1).
// At most one 45° segment followed by one horizontal/vertical segment, so
// every segment is axis-aligned or exactly diagonal. Degenerate cases
// (same point, pure horizontal/vertical) collapse to a single segment.
export function arrowPath(x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0;
  if (!dx && !dy) return [[x0, y0], [x1, y1]];
  const m = Math.min(Math.abs(dx), Math.abs(dy));
  const sx = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const sy = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const pts = [[x0, y0]];
  if (m > 1e-9) pts.push([x0 + sx * m, y0 + sy * m]); // 45° part
  const lx = pts[pts.length - 1][0], ly = pts[pts.length - 1][1];
  if (Math.abs(x1 - lx) > 1e-9 || Math.abs(y1 - ly) > 1e-9) pts.push([x1, y1]); // H/V part
  return pts;
}

// Diamond centred at (cx, cy) — the arrow tip marker.
export function diamondPoints(cx, cy, r) {
  return [[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy]];
}

function polyPoints(n, cx, cy, r, rot) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i * 2 * Math.PI) / n;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

// Polygon vertices for the timebar event shapes (SHAPES in state.js), centred
// at (cx, cy) with circumradius r. Returns null for "circle" (draw as a circle
// primitive) and "cross" (draw as two perpendicular bars).
export function shapePoints(shape, cx, cy, r) {
  switch (shape) {
    case "square":
      return [[cx - r, cy - r], [cx + r, cy - r], [cx + r, cy + r], [cx - r, cy + r]];
    case "triangle":
      return polyPoints(3, cx, cy, r, -Math.PI / 2);
    case "diamond":
      return diamondPoints(cx, cy, r);
    case "star": {
      const pts = [];
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rr = i % 2 ? r * 0.45 : r;
        pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
      }
      return pts;
    }
    case "pentagon":
      return polyPoints(5, cx, cy, r, -Math.PI / 2);
    case "hexagon":
      return polyPoints(6, cx, cy, r, 0);
    case "circle":
    case "cross":
    default:
      return null;
  }
}

// Scene primitives (see plotting_tools/scene.js) for one event shape marker.
export function shapePrimitives(shape, cx, cy, r, color, width) {
  if (shape === "circle" || !shape) {
    return [{ type: "circle", cx, cy, r, fill: "none", stroke: color, width: width || 1.4 }];
  }
  if (shape === "cross") {
    return [
      { type: "line", x1: cx - r, y1: cy, x2: cx + r, y2: cy, stroke: color, width: width || 1.4 },
      { type: "line", x1: cx, y1: cy - r, x2: cx, y2: cy + r, stroke: color, width: width || 1.4 },
    ];
  }
  const pts = shapePoints(shape, cx, cy, r);
  if (!pts) return [];
  return [{ type: "polygon", points: pts, fill: "none", stroke: color, width: width || 1.4 }];
}

// Approximate text width used for clamping / hit-testing (matches the 0.54
// factor used by the 3D scene's text primitive).
export function textWidth(text, size) {
  return String(text ?? "").length * (size || 10) * 0.54;
}

// Label box shapes: objects (vehicles, satellites…) get a plain rectangle;
// events get a parallelogram with a darker outline so the two kinds are
// visually distinct at a glance. LABEL_SLANT is the horizontal offset of the
// top edge relative to the bottom edge, as a fraction of the box height
// (~19°, matching the italic slant of the event text).
export const LABEL_SLANT = 0.35;

// Polygon points of a label box. slant = 0 -> rectangle; slant > 0 ->
// parallelogram whose top edge is shifted right by `slant` pixels (the whole
// shape stays inside the x,y,w,h bounding box).
export function labelBoxPoints(x, y, w, h, slant = 0) {
  const s = Math.max(0, Math.min(slant || 0, w / 2));
  if (!s) return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  return [[x + s, y], [x + w, y], [x + w - s, y + h], [x, y + h]];
}

// Darker shade of a #rgb/#rrggbb color (used for the event-box outline).
// Non-hex colors are returned unchanged.
export function darkenColor(color, amount = 0.45) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color || "").trim());
  if (!m) return color;
  let hex = m[1];
  if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
  const f = 1 - Math.max(0, Math.min(1, amount));
  const ch = (i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * f)
    .toString(16).padStart(2, "0");
  return `#${ch(0)}${ch(2)}${ch(4)}`;
}

// Nearest point on a label box's border to the anchor point (tx, ty) — where
// the arrow attaches to the label. If the anchor is inside the box, the edge
// midpoint facing it is used. `slant` (see labelBoxPoints) makes the left and
// right edges slanted so the arrow meets the visible parallelogram edge.
export function boxEdgeAnchor(x, y, w, h, tx, ty, slant = 0) {
  const s = Math.max(0, Math.min(slant || 0, w / 2));
  const f = h > 0 ? Math.max(0, Math.min(1, (ty - y) / h)) : 0;
  const xL = x + s * (1 - f), xR = x + w - s * f; // edge x at the anchor height
  const inside = tx > xL && tx < xR && ty > y && ty < y + h;
  if (inside) {
    const dl = tx - xL, dr = xR - tx, dt = ty - y, db = y + h - ty;
    const m = Math.min(dl, dr, dt, db);
    if (m === dl) return [xL, ty];
    if (m === dr) return [xR, ty];
    if (m === dt) return [Math.max(x + s, Math.min(x + w, tx)), y];
    return [Math.max(x, Math.min(x + w - s, tx)), y + h];
  }
  const cy = Math.max(y, Math.min(y + h, ty));
  if (cy === y) return [Math.max(x + s, Math.min(x + w, tx)), y];
  if (cy === y + h) return [Math.max(x, Math.min(x + w - s, tx)), y + h];
  return [Math.max(xL, Math.min(xR, tx)), cy];
}

// Automatic label arrangement: keep every label visible and readable by
// placing each box on the first candidate spot that overlaps nothing already
// placed. Candidates are the desired position (tip + user offset) first, then
// rings of spots around the anchor tip (N/S/E/W + diagonals at growing
// distances). Items marked `fixed` (user-dragged) keep their desired position
// and act as obstacles for the others. Returns a Map key -> {x, y}.
// Items: [{ key, x, y, w, h, tipX?, tipY?, fixed? }] (desired top-left).
// `distances` overrides the candidate ring radii (default [26, 52, 88, 130]);
// dense clusters (e.g. 2D-plot event bars) pass a longer list so bars find a
// free row instead of falling back to an overlapping spot.
export function arrangeLabels(items, { width, height, pad = 2, distances } = {}) {
  const rings = distances || [26, 52, 88, 130];
  const placed = [];
  const out = new Map();
  const clampX = (x, w) => Math.max(pad, Math.min(Math.max(pad, width - w - pad), x));
  const clampY = (y, h) => Math.max(pad, Math.min(Math.max(pad, height - h - pad), y));
  const hits = (x, y, w, h) => placed.some((p) =>
    Math.min(x + w, p.x + p.w) - Math.max(x, p.x) > -pad &&
    Math.min(y + h, p.y + p.h) - Math.max(y, p.y) > -pad);
  // fixed (user-dragged) labels are placed first so the rest flow around them
  const ordered = [...(items || [])].sort((a, b) => (b.fixed ? 1 : 0) - (a.fixed ? 1 : 0));
  for (const it of ordered) {
    const w = it.w, h = it.h;
    const desired = [clampX(it.x, w), clampY(it.y, h)];
    let spot = desired;
    if (!it.fixed && hits(desired[0], desired[1], w, h)) {
      const tx = it.tipX ?? it.x, ty = it.tipY ?? it.y;
      spot = null;
      for (const d of rings) {
        const cands = [
          [tx - w / 2, ty - d - h],       // N (vertical stack, like the mock)
          [tx - w / 2, ty + d],           // S
          [tx + d, ty - h / 2],           // E
          [tx - d - w, ty - h / 2],       // W
          [tx + d * 0.7, ty - d * 0.7 - h],     // NE
          [tx - d * 0.7 - w, ty - d * 0.7 - h], // NW
          [tx + d * 0.7, ty + d * 0.7],         // SE
          [tx - d * 0.7 - w, ty + d * 0.7],     // SW
        ];
        for (const c of cands) {
          const cx = clampX(c[0], w), cy = clampY(c[1], h);
          if (!hits(cx, cy, w, h)) { spot = [cx, cy]; break; }
        }
        if (spot) break;
      }
      if (!spot) spot = desired; // dense cluster: keep desired (best effort)
    }
    placed.push({ x: spot[0], y: spot[1], w, h });
    out.set(it.key, { x: spot[0], y: spot[1] });
  }
  return out;
}
