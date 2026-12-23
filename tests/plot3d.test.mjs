// Pure math and vector-scene tests for the custom 3D plot.
import assert from "node:assert/strict";
import {
  DEFAULT_ROT3, clampRotation, computeLimits, normalizePoints,
  niceStep, axisTicks, formatTick, rotatePoint,
  cubeVertices, cubeEdges, pointOnEdge, convexHull, createCamera, selectAxisEdges,
} from "../app/static/js/plotting_tools/plot3d/plot3dmath.js";
import { AXIS3, buildPlot3dScene } from "../app/static/js/plotting_tools/plot3d/scene3d.js";
import { sceneToSvg, drawPrimitives } from "../app/static/js/plotting_tools/scene.js";

let count = 0;
function test(name, fn) { fn(); count++; console.log(`ok ${name}`); }
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test("rotation defaults and zoom are sanitized", () => {
  assert.deepEqual(clampRotation(), DEFAULT_ROT3);
  assert.deepEqual(clampRotation({ rx: -99, ry: 2, s: 99 }), { rx: -1.45, ry: 2, s: 4 });
  assert.equal(clampRotation({ s: 0 }).s, 0.35);
});

test("auto limits have margins and fixed limits are validated", () => {
  const points = [{ v: [0, 5, -2] }, { v: [10, 5, 2] }];
  const auto = computeLimits(points);
  assert.deepEqual(auto.mins, [-0.5, 4.75, -2.2]);
  assert.deepEqual(auto.maxs, [10.5, 5.25, 2.2]);
  const norm = normalizePoints(points, auto.mins, auto.maxs);
  near(norm[0].v[1], 0); // constant axis stays in the cube center
  const fixed = computeLimits(points, [{ auto: false, min: -5, max: 5 }, { auto: false, min: 9, max: 2 }, null]);
  assert.deepEqual([fixed.mins[0], fixed.maxs[0]], [-5, 5]);
  assert.ok(fixed.mins[1] < 5 && fixed.maxs[1] > 5, "reversed fixed limits fall back to auto");
});

test("nice ticks and labels are stable", () => {
  assert.equal(niceStep(10, 5), 2.5);
  assert.deepEqual(axisTicks(0, 10, 5), [0, 2.5, 5, 7.5, 10]);
  assert.deepEqual(axisTicks(0.13, 0.87, 5), [0.2, 0.4, 0.6000000000000001, 0.8]);
  assert.equal(formatTick(0.3000000000004), "0.3");
  assert.equal(formatTick(12345), "1.23e+4");
});

test("rotation and perspective camera use real 3D coordinates", () => {
  const r = rotatePoint([1, 0, 0], 0, Math.PI / 2);
  near(r[0], 0); near(r[1], 0); near(r[2], -1);
  const vertices = cubeVertices();
  const a = createCamera(800, 600, { rx: -0.55, ry: 0.65, s: 1 });
  const b = createCamera(800, 600, { rx: -0.55, ry: 0.65, s: 2 });
  const width = (camera) => {
    const pts = vertices.map((v) => camera.project(v));
    return Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x));
  };
  near(width(b) / width(a), 2, 1e-8);
  for (const v of vertices) {
    const p = a.project(v);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
  }
});

test("cube has twelve unique edges with four per axis", () => {
  const edges = cubeEdges();
  assert.equal(edges.length, 12);
  assert.equal(new Set(edges.map((e) => [e.v0, e.v1].sort().join("-"))).size, 12);
  for (let axis = 0; axis < 3; axis++) {
    const group = edges.filter((e) => e.axis === axis);
    assert.equal(group.length, 4);
    for (const e of group) {
      const fixed = [0, 1, 2].filter((i) => i !== axis);
      for (const i of fixed) assert.equal(Math.abs(e.p0[i]), 0.5);
      assert.deepEqual(pointOnEdge(e, 0), e.p0);
      assert.deepEqual(pointOnEdge(e, 1), e.p1);
    }
  }
});

test("convex hull finds the square boundary", () => {
  const pts = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: 0.5, y: 0.5 }];
  assert.equal(convexHull(pts).length, 4);
});

test("emphasized axes stay on outer cube edges across rotations", () => {
  for (const rot of [DEFAULT_ROT3, { rx: 0, ry: 0, s: 1 }, { rx: 1.2, ry: 2.3, s: 1 }, { rx: -1.1, ry: -0.8, s: 1.4 }]) {
    const camera = createCamera(900, 650, rot, { left: 70, right: 120, top: 50, bottom: 70 });
    const selected = selectAxisEdges(camera);
    assert.equal(selected.length, 3);
    selected.forEach((edge, axis) => {
      assert.equal(edge.axis, axis);
      for (const i of [0, 1, 2].filter((i) => i !== axis)) assert.equal(Math.abs(edge.p0[i]), 0.5);
      assert.ok(Number.isFinite(edge.mid.x) && Number.isFinite(edge.mid.y));
    });
    if (rot === DEFAULT_ROT3) assert.ok(selected.every((e) => e.outer), "default view uses hull edges");
  }
});

function sceneOptions(rotation = DEFAULT_ROT3) {
  return {
    width: 900, height: 650, rotation,
    points: [
      { t: 0, v: [0, 10, 100], inSel: true, color: "#111111" },
      { t: 1, v: [5, 20, 200], inSel: true, color: "#222222" },
      { t: 2, v: [10, 30, 300], inSel: false, color: "#333333" },
    ],
    labels: ["alt [m]", "speed [m/s]", "thrust [N]"],
    legend: ["vehicle/alt [m]", "vehicle/speed [m/s]", "vehicle/thrust [N]"],
    currentT: 1,
    highlight: true,
    timeSel: { name: "Seg <1>" },
    showEvents: true,
    events: [{ t: 1, name: "A & <B>", color: "#ff00ff" }],
    colorBy: { config: { map: "viridis", showLegend: true }, range: [10, 30], title: "driver [m/s]" },
    theme: { panel: "#ffffff", panel2: "#eef1f5", text: "#111111", dim: "#666666", line: "#cccccc", accent: "#2563eb", danger: "#dc2626" },
  };
}

test("retained scene has back panes, boundary axes, units, and data", () => {
  const scene = buildPlot3dScene(sceneOptions());
  assert.equal(scene.primitives.filter((p) => p.type === "polygon").length, 3);
  assert.equal(scene.axisEdges.length, 3);
  scene.axisEdges.forEach((edge, axis) => {
    assert.equal(edge.axis, axis);
    for (const i of [0, 1, 2].filter((i) => i !== axis)) assert.equal(Math.abs(edge.p0[i]), 0.5);
  });
  const texts = scene.primitives.filter((p) => p.type === "text").map((p) => p.text);
  for (const label of ["alt [m]", "speed [m/s]", "thrust [N]"]) assert.ok(texts.includes(label));
  assert.equal(scene.projectedPoints.length, 3);
  assert.ok(scene.primitives.some((p) => p.type === "polyline"));
  assert.equal(AXIS3.length, 3);
});

test("SVG serializes every scene primitive as escaped vector geometry", () => {
  const scene = buildPlot3dScene(sceneOptions());
  const svg = sceneToSvg(scene);
  assert.ok(svg.includes('width="900" height="650" viewBox="0 0 900 650"'));
  assert.ok(svg.includes('data-missionviz-vector="true"'));
  assert.ok(!svg.includes("<image"));
  assert.ok(!svg.includes("transform="));
  assert.ok(svg.includes("A &amp; &lt;B&gt;"));
  assert.ok(svg.includes("Seg &lt;1&gt;"));
  for (const type of ["line", "polyline", "polygon", "circle", "rect", "text"]) {
    const expected = scene.primitives.filter((p) => p.type === type).length + (type === "rect" ? 1 : 0); // background
    const actual = (svg.match(new RegExp(`<${type}\\b`, "g")) || []).length;
    assert.equal(actual, expected, `${type} primitive count`);
  }
});

test("rotation and zoom change absolute SVG coordinates", () => {
  const a = buildPlot3dScene(sceneOptions());
  const b = buildPlot3dScene(sceneOptions({ ...DEFAULT_ROT3, ry: DEFAULT_ROT3.ry + 0.4 }));
  const c = buildPlot3dScene(sceneOptions({ ...DEFAULT_ROT3, s: 1.4 }));
  const trajectory = (scene) => scene.primitives.find((p) => p.type === "polyline" && p.width === 1.1).points;
  assert.notDeepEqual(trajectory(a), trajectory(b));
  assert.notDeepEqual(trajectory(a), trajectory(c));
  assert.ok(!sceneToSvg(b).includes("transform="));
});

test("points paint far-to-near and current/event rings are retained", () => {
  const scene = buildPlot3dScene(sceneOptions());
  const circles = scene.primitives.filter((p) => p.type === "circle" && p.r === 2.35);
  assert.equal(circles.length, 3);
  const depths = circles.map((c) => scene.projectedPoints.find((p) => Math.abs(p.q.x - c.cx) < 1e-6 && Math.abs(p.q.y - c.cy) < 1e-6).q.z);
  assert.deepEqual(depths, depths.slice().sort((a, b) => a - b));
  assert.ok(scene.primitives.some((p) => p.type === "circle" && p.r === 6 && p.stroke === "#dc2626"));
  assert.ok(scene.primitives.some((p) => p.type === "circle" && p.r === 6.5 && p.stroke === "#ff00ff"));
});

test("scalar bar is part of the same vector scene", () => {
  const scene = buildPlot3dScene(sceneOptions());
  assert.ok(scene.primitives.some((p) => p.type === "text" && p.text.includes("driver")));
  assert.ok(scene.primitives.filter((p) => p.type === "rect" && p.width === 12 && p.height > 1).length >= 60);
  for (const label of ["alt [m]", "speed [m/s]", "thrust [N]"]) {
    const title = scene.primitives.find((p) => p.type === "text" && p.text === label);
    assert.ok(title.x <= scene.width - 110, `${label} stays left of the scalar bar`);
  }
  const cubeRight = Math.max(...cubeVertices().map((v) => scene.camera.project(v).x));
  assert.ok(cubeRight <= scene.width - 170 + 1e-6, "cube reserves a separate scalar-bar/label margin");
  const without = sceneOptions();
  without.colorBy.config.showLegend = false;
  const sceneWithout = buildPlot3dScene(without);
  assert.ok(!sceneWithout.primitives.some((p) => p.type === "text" && p.text.includes("driver")));
});

test("canvas painter and SVG serializer consume identical primitives", () => {
  const primitives = [
    { type: "line", x1: 1, y1: 2, x2: 3, y2: 4, stroke: "#000000", width: 1 },
    { type: "circle", cx: 5, cy: 6, r: 2, fill: "#ff0000" },
    { type: "rect", x: 7, y: 8, width: 9, height: 10, fill: "#00ff00", stroke: "#000000" },
    { type: "text", x: 11, y: 12, text: "x < y", fill: "#000000", size: 10 },
  ];
  const calls = [];
  const ctx = {
    save() {}, restore() {}, setLineDash() {}, beginPath() {}, stroke() {}, fill() {},
    strokeRect(x, y, w, h) { calls.push(["strokeRect", this.lineWidth, x, y, w, h]); },
    moveTo: (x, y) => calls.push(["moveTo", x, y]),
    lineTo: (x, y) => calls.push(["lineTo", x, y]),
    arc: (x, y, r) => calls.push(["arc", x, y, r]),
    fillRect: (x, y, w, h) => calls.push(["fillRect", x, y, w, h]),
    fillText: (text, x, y) => calls.push(["fillText", text, x, y]),
  };
  drawPrimitives(ctx, primitives);
  assert.deepEqual(calls[0], ["moveTo", 1, 2]);
  assert.deepEqual(calls[1], ["lineTo", 3, 4]);
  assert.ok(calls.some((c) => c[0] === "arc" && c[1] === 5 && c[2] === 6 && c[3] === 2));
  assert.ok(calls.some((c) => c[0] === "fillRect" && c[1] === 7 && c[2] === 8));
  assert.ok(calls.some((c) => c[0] === "strokeRect" && c[1] === 1), "rect geometry width is not reused as stroke width");
  assert.ok(calls.some((c) => c[0] === "fillText" && c[1] === "x < y"));
  const svg = sceneToSvg({ width: 20, height: 20, primitives });
  assert.ok(svg.includes('<line x1="1" y1="2" x2="3" y2="4"'));
  assert.ok(svg.includes("x &lt; y"));
});

test("empty and incomplete plots retain an exportable information scene", () => {
  const options = sceneOptions();
  options.points = [];
  options.message = "Drop 3 more numeric topics";
  const scene = buildPlot3dScene(options);
  assert.ok(scene.primitives.some((p) => p.type === "text" && p.text === "Drop 3 more numeric topics"));
  assert.ok(sceneToSvg(scene).includes("Drop 3 more numeric topics"));
});

console.log(`all ${count} plot3d math/scene tests passed`);
