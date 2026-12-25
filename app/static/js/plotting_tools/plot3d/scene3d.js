// Retained, renderer-independent scene for the custom 3D plot.
import {
  computeLimits, normalizePoints, axisTicks, formatTick,
  cubeVertices, cubeEdges, pointOnEdge, createCamera, selectAxisEdges,
} from "./plot3dmath.js";
import { colorLegendPrimitives } from "../colormap.js";
import { arrowPath, diamondPoints, shapePrimitives, textWidth, eventKey, arrangeLabels, boxEdgeAnchor, labelBoxPoints, darkenColor, LABEL_SLANT } from "../../labelarrow.js";

export const AXIS3 = ["#32d74b", "#448aff", "#ff5252"];

const FACES = [
  { axis: 0, sign: -0.5, ids: [0, 1, 3, 2] },
  { axis: 0, sign: 0.5, ids: [4, 6, 7, 5] },
  { axis: 1, sign: -0.5, ids: [0, 4, 5, 1] },
  { axis: 1, sign: 0.5, ids: [2, 3, 7, 6] },
  { axis: 2, sign: -0.5, ids: [0, 2, 6, 4] },
  { axis: 2, sign: 0.5, ids: [1, 5, 7, 3] },
];

function textPrimitive(text, x, y, options, W, H) {
  const value = String(text);
  const right = options.right ?? W - 4;
  let size = options.size || 10;
  let approximate = value.length * size * 0.54;
  if (approximate > right - 8) {
    size = Math.max(7, (right - 8) / Math.max(1, value.length * 0.54));
    approximate = value.length * size * 0.54;
  }
  let anchor = options.anchor || "start";
  if (anchor === "start") {
    if (x + approximate > right) { anchor = "end"; x = right; }
    x = Math.max(4, x);
  } else if (anchor === "end") {
    if (x - approximate < 4) { anchor = "start"; x = 4; }
    x = Math.min(right, x);
  } else {
    x = Math.max(approximate / 2 + 4, Math.min(right - approximate / 2 - 4, x));
  }
  return {
    type: "text", x, y: Math.max(size, Math.min(H - 4, y)), text: value,
    fill: options.fill, size, weight: options.weight || 400,
    family: options.family, anchor, baseline: options.baseline || "alphabetic",
    opacity: options.opacity, style: options.style,
  };
}

function outwardNormal(edge, center) {
  let dx = edge.mid.x - center.x, dy = edge.mid.y - center.y;
  let length = Math.hypot(dx, dy);
  if (length < 1e-6) {
    dx = -(edge.q1.y - edge.q0.y);
    dy = edge.q1.x - edge.q0.x;
    length = Math.hypot(dx, dy) || 1;
  }
  return { x: dx / length, y: dy / length };
}

function addCube(primitives, camera, mins, maxs, theme) {
  const vertices = cubeVertices();
  const projected = vertices.map((v) => camera.project(v));
  const backFaces = [];
  for (let axis = 0; axis < 3; axis++) {
    const pair = FACES.filter((f) => f.axis === axis).map((face) => ({
      ...face,
      depth: face.ids.reduce((sum, id) => sum + projected[id].z, 0) / face.ids.length,
    }));
    pair.sort((a, b) => a.depth - b.depth);
    backFaces.push(pair[0]); // the far pane of each opposite pair
  }
  backFaces.sort((a, b) => a.depth - b.depth);
  for (const face of backFaces) {
    primitives.push({
      type: "polygon", points: face.ids.map((id) => [projected[id].x, projected[id].y]),
      fill: theme.panel2, opacity: 0.42,
    });
    // Grid lines on the two varying directions of this back pane.
    const varying = [0, 1, 2].filter((i) => i !== face.axis);
    for (const axis of varying) {
      const other = varying.find((i) => i !== axis);
      for (const value of axisTicks(mins[axis], maxs[axis])) {
        const n = (value - mins[axis]) / (maxs[axis] - mins[axis]) - 0.5;
        if (n < -0.5 || n > 0.5) continue;
        const p0 = [0, 0, 0], p1 = [0, 0, 0];
        p0[face.axis] = p1[face.axis] = face.sign;
        p0[axis] = p1[axis] = n;
        p0[other] = -0.5; p1[other] = 0.5;
        const a = camera.project(p0), b = camera.project(p1);
        primitives.push({ type: "line", x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: theme.line, width: 0.55, opacity: 0.42 });
      }
    }
  }
  for (const edge of cubeEdges()) {
    const a = camera.project(edge.p0), b = camera.project(edge.p1);
    primitives.push({ type: "line", x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: theme.line, width: 0.9, opacity: 0.85 });
  }
}

function addAxes(primitives, camera, mins, maxs, labels, theme, right) {
  const center = camera.project([0, 0, 0]);
  const selected = selectAxisEdges(camera);
  selected.forEach((edge, axis) => {
    const color = AXIS3[axis];
    primitives.push({ type: "line", x1: edge.q0.x, y1: edge.q0.y, x2: edge.q1.x, y2: edge.q1.y, stroke: color, width: 1.65, opacity: 0.95 });
    const normal = outwardNormal(edge, center);
    const anchor = normal.x > 0.25 ? "start" : normal.x < -0.25 ? "end" : "middle";
    const baseline = normal.y > 0.3 ? "hanging" : normal.y < -0.3 ? "alphabetic" : "middle";
    const ticks = axisTicks(mins[axis], maxs[axis]).map((value) => {
      const f = (value - mins[axis]) / (maxs[axis] - mins[axis]);
      return { value, q: camera.project(pointOnEdge(edge, Math.max(0, Math.min(1, f)))) };
    }).filter((tick) => Number.isFinite(tick.q.x) && Number.isFinite(tick.q.y));
    let minSpacing = Infinity;
    for (let i = 1; i < ticks.length; i++) minSpacing = Math.min(minSpacing, Math.hypot(ticks[i].q.x - ticks[i - 1].q.x, ticks[i].q.y - ticks[i - 1].q.y));
    const labelEvery = Math.max(1, Math.ceil(36 / minSpacing));
    ticks.forEach(({ value, q }, i) => {
      primitives.push({
        type: "line", x1: q.x, y1: q.y,
        x2: q.x + normal.x * 5, y2: q.y + normal.y * 5,
        stroke: color, width: 1,
      });
      // Keep every tick mark, but thin labels on nearly edge-on axes.
      if (i % labelEvery !== 0) return;
      primitives.push(textPrimitive(formatTick(value), q.x + normal.x * 12, q.y + normal.y * 12 + (baseline === "middle" ? 3 : 0), {
        fill: theme.dim, size: 9, family: "monospace", anchor, baseline, right,
      }, camera.width, camera.height));
    });
    const label = labels[axis] || `Axis ${axis + 1}`;
    primitives.push(textPrimitive(label, edge.mid.x + normal.x * 40, edge.mid.y + normal.y * 40, {
      fill: color, size: 11, weight: 700, anchor, baseline: "middle", right,
    }, camera.width, camera.height));
  });
  return selected;
}

function addData(primitives, camera, points, options, theme, scene) {
  const projected = points.map((p) => ({ ...p, q: camera.project(p.v) }));
  if (projected.length > 1) {
    primitives.push({
      type: "polyline", points: projected.map((p) => [p.q.x, p.q.y]),
      fill: "none", stroke: theme.dim, width: 1.1, opacity: 0.55,
    });
  }
  // Larger camera z is nearer: paint far points first.
  const ordered = projected.slice().sort((a, b) => a.q.z - b.q.z);
  const highlight = !!options.highlight;
  for (const p of ordered) {
    const dimmed = highlight && !p.inSel;
    primitives.push({
      type: "circle", cx: p.q.x, cy: p.q.y, r: 2.35,
      fill: dimmed ? theme.dim : p.color || theme.accent,
      stroke: theme.panel, strokeWidth: 0.35, opacity: dimmed ? 0.18 : 1,
    });
  }
  // events selected in the pane's event tree (the tree is the only control)
  if ((options.events || []).length) {
    const offs = options.eventLabelOff || {};
    const right = options.labelRight ?? camera.width - 4;
    const labels = [];
    for (const event of options.events || []) {
      let best = null, distance = Infinity;
      for (const p of projected) {
        const d = Math.abs(p.t - event.t);
        if (d < distance) { distance = d; best = p; }
      }
      if (!best) continue;
      // skip events whose marker projects outside the canvas: their labels
      // would clamp to the edge and pile up there
      if (best.q.x < -8 || best.q.x > camera.width + 8 || best.q.y < -8 || best.q.y > camera.height + 8) continue;
      const color = event.color || theme.dim;
      // The marker is the shape chosen for this event kind in the timebar.
      primitives.push(...shapePrimitives(event.shape || "circle", best.q.x, best.q.y, 6.5, color, 1.4));
      const key = event.key || eventKey(event);
      const off = offs[key] || { dx: 18, dy: -18 };
      const text = event.name || event.kind || "event";
      const size = 10.5, padX = 5, padY = 3;
      const h = size + padY * 2;
      // Event labels are parallelograms (distinct from the rectangular object
      // tags on the globe): the top edge is shifted right by `slant` pixels.
      const slant = Math.round(h * LABEL_SLANT);
      const w = textWidth(text, size) + padX * 2 + slant;
      // desired box top-left = tip + offset (user-draggable), clamped to the plot
      const lx = Math.max(2, Math.min(Math.max(2, right - w), best.q.x + off.dx));
      const ly = Math.max(2, Math.min(camera.height - h - 2, best.q.y + off.dy));
      labels.push({ key, text, color, size, w, h, slant, x: lx, y: ly, tipX: best.q.x, tipY: best.q.y, fixed: !!offs[key] });
    }
    // Automatic arrangement: resolve overlaps so every label stays visible and readable.
    const placed = arrangeLabels(labels, { width: Math.min(right, camera.width), height: camera.height });
    for (const L of labels) {
      const pos = placed.get(L.key) || { x: L.x, y: L.y };
      const lx = pos.x, ly = pos.y;
      // Arrow from the box edge nearest the tip: H/V + 45° segments, diamond at the tip.
      const [ax, ay] = boxEdgeAnchor(lx, ly, L.w, L.h, L.tipX, L.tipY, L.slant);
      primitives.push({ type: "polyline", points: arrowPath(ax, ay, L.tipX, L.tipY), fill: "none", stroke: L.color, width: 1.1, opacity: 0.9 });
      primitives.push({ type: "polygon", points: diamondPoints(L.tipX, L.tipY, 3.6), fill: L.color });
      // Event label: translucent color parallelogram with a darker outline and
      // white italic letters (object tags elsewhere are plain rectangles).
      primitives.push({
        type: "polygon", points: labelBoxPoints(lx, ly, L.w, L.h, L.slant),
        fill: L.color, opacity: 0.65,
        stroke: darkenColor(L.color, 0.45), strokeWidth: 1.3,
      });
      primitives.push(textPrimitive(L.text, lx + L.w / 2, ly + L.h / 2, {
        fill: "#ffffff", style: "italic", size: L.size, weight: 600, anchor: "middle", baseline: "middle", right,
      }, camera.width, camera.height));
      if (scene) scene.eventLabels.push({ key: L.key, text: L.text, x: lx, y: ly, w: L.w, h: L.h, tipX: L.tipX, tipY: L.tipY, color: L.color });
    }
  }
  let current = null, distance = Infinity;
  for (const p of projected) {
    const d = Math.abs(p.t - (options.currentT || 0));
    if (d < distance) { distance = d; current = p; }
  }
  if (current) {
    primitives.push({ type: "circle", cx: current.q.x, cy: current.q.y, r: 6, fill: "none", stroke: theme.danger, width: 1.6 });
    primitives.push({ type: "circle", cx: current.q.x, cy: current.q.y, r: 2, fill: theme.danger });
  }
  if (highlight && options.timeSel?.name) {
    primitives.push(textPrimitive(options.timeSel.name, 8, camera.height - 8, {
      fill: theme.accent, size: 11, weight: 700, anchor: "start",
    }, camera.width, camera.height));
  }
  return projected;
}

export function buildPlot3dScene(options) {
  const W = Math.max(1, options.width), H = Math.max(1, options.height);
  const theme = {
    panel: options.theme?.panel || "#ffffff",
    panel2: options.theme?.panel2 || "#eef1f5",
    text: options.theme?.text || "#1f2328",
    dim: options.theme?.dim || "#6b7280",
    line: options.theme?.line || "#c8cdd4",
    accent: options.theme?.accent || "#2563eb",
    danger: options.theme?.danger || "#dc2626",
  };
  const scene = {
    width: W, height: H, background: theme.panel,
    title: options.title || "MissionViz 3D plot", primitives: [],
    eventLabels: [], // hit-test targets for draggable event labels (filled by addData)
  };
  const labels = options.labels || [];
  const legend = options.legend || labels;
  const messages = options.message ? (Array.isArray(options.message) ? options.message : [options.message]) : [];
  if (messages.length || !options.points?.length) {
    const lines = messages.length ? messages : ["no data points in the current time selection"];
    lines.forEach((line, i) => scene.primitives.push(textPrimitive(line, 10, H / 2 + (i - (lines.length - 1) / 2) * 16, {
      fill: theme.dim, size: 11, anchor: "start",
    }, W, H)));
  } else {
    const { mins, maxs } = computeLimits(options.points, options.limits3 || []);
    const normalized = normalizePoints(options.points, mins, maxs);
    const colorLegend = options.colorBy && options.colorBy.config.showLegend !== false;
    const labelRight = colorLegend ? W - 110 : W - 4;
    const camera = createCamera(W, H, options.rotation, {
      left: 68, right: colorLegend ? 170 : 68, top: 52, bottom: 70,
    });
    scene.camera = camera;
    scene.limits = { mins, maxs };
    addCube(scene.primitives, camera, mins, maxs, theme);
    scene.axisEdges = addAxes(scene.primitives, camera, mins, maxs, labels, theme, labelRight);
    scene.projectedPoints = addData(scene.primitives, camera, normalized, { ...options, labelRight }, theme, scene);
    if (colorLegend) {
      const height = Math.max(64, Math.min(170, H - 170));
      scene.primitives.push(...colorLegendPrimitives({
        x: W - 100, y: (H - height) / 2 + 14, width: 12, height,
        range: options.colorBy.range,
        config: options.colorBy.config,
        title: options.colorBy.title,
        textColor: theme.dim,
        borderColor: theme.line,
      }));
    }
  }
  // Full topic paths remain available even though the cube titles are concise.
  legend.slice(0, 3).forEach((label, i) => scene.primitives.push(textPrimitive(`${i + 1}· ${label}`, 8, 15 + i * 14, {
    fill: AXIS3[i], size: 10.5, weight: 600, anchor: "start",
  }, W, H)));
  return scene;
}
