// Pure node tests for the vector-SVG export background contract (scene.js):
// SVG exports must carry a transparent background (no opaque white/dark rect)
// while preserving the exact scene geometry. exportpane.js implements this by
// serializing a copy of the retained scene with `background` dropped
// ({ ...scene, background: null }); these tests pin that mechanism and guard
// the default sceneToSvg behavior (opaque background rect) for other callers.
import assert from "node:assert/strict";
import { sceneToSvg } from "../app/static/js/plotting_tools/scene.js";

let count = 0;
function test(name, fn) { fn(); count++; console.log(`ok ${name}`); }

// A small retained-scene stand-in with a NIGHT-panel background: the export
// must not leak an opaque dark (or white) rect into the SVG.
function makeScene(background = "#23262b") {
  return {
    width: 900,
    height: 650,
    background,
    title: "MissionViz — 3D plot",
    primitives: [
      { type: "line", x1: 1, y1: 2, x2: 30, y2: 40, stroke: "#cccccc", strokeWidth: 0.9 },
      { type: "polyline", points: [[1, 2], [3, 4], [5, 6]], fill: "none", stroke: "#2563eb", width: 1.1 },
      { type: "polygon", points: [[0, 0], [10, 0], [10, 10]], fill: "#eef1f5", opacity: 0.42 },
      { type: "circle", cx: 50, cy: 60, r: 6, fill: "none", stroke: "#dc2626", width: 1.6 },
      { type: "rect", x: 700, y: 80, width: 12, height: 200, fill: "#2563eb" }, // scalar bar
      { type: "text", x: 5, y: 6, text: "A & <B>", fill: "#666666", size: 11 },
    ],
  };
}

// the exact mechanism exportpane.js exportPlot3dSvg() uses for transparency
const asExportCopy = (scene) => ({ ...scene, background: null });

const countTag = (svg, tag) => (svg.match(new RegExp(`<${tag}\\b`, "g")) || []).length;

test("default sceneToSvg keeps the opaque background rect (backward compatible)", () => {
  const scene = makeScene();
  const svg = sceneToSvg(scene);
  const rects = countTag(svg, "rect");
  // 1 scalar-bar rect primitive + 1 background rect
  assert.equal(rects, 2);
  assert.ok(svg.includes('<rect x="0" y="0" width="900" height="650" fill="#23262b"/>'));
});

test("export copy omits the background rect entirely", () => {
  const svg = sceneToSvg(asExportCopy(makeScene()));
  // only the scalar-bar rect primitive remains; no full-canvas rect
  assert.equal(countTag(svg, "rect"), 1);
  assert.ok(!svg.includes('fill="#23262b"'), "night panel color must not appear");
  assert.ok(!svg.includes('width="900" height="650" fill='), "no full-canvas opaque rect");
});

test("export copy preserves the exact geometry of the default export", () => {
  const scene = makeScene();
  const full = sceneToSvg(scene);
  const transparent = sceneToSvg(asExportCopy(scene));
  const backgroundRect = '<rect x="0" y="0" width="900" height="650" fill="#23262b"/>';
  assert.ok(full.includes(backgroundRect));
  // Removing nothing but the background rect must yield byte-identical output:
  // every vertex/coordinate of the current-view scene is preserved exactly.
  assert.equal(full.replace(backgroundRect, ""), transparent);
  // the copy must not mutate the retained scene (canvas still paints its background)
  assert.equal(scene.background, "#23262b");
});

test("export copy works for light backgrounds and missing backgrounds", () => {
  const svgLight = sceneToSvg(asExportCopy(makeScene("#ffffff")));
  assert.ok(!svgLight.includes('fill="#ffffff"'), "white background rect must be omitted too");
  assert.equal(countTag(svgLight, "rect"), 1);

  const noBg = makeScene(undefined);
  delete noBg.background;
  assert.equal(sceneToSvg(noBg), sceneToSvg(asExportCopy(noBg)),
    "without a scene background the copy is identical");
});

test("transparent SVG stays pure vector geometry (no raster, no root transform)", () => {
  const svg = sceneToSvg(asExportCopy(makeScene()));
  assert.ok(svg.includes('data-missionviz-vector="true"'));
  assert.ok(!svg.includes("<image"));
  assert.ok(!svg.includes("transform="));
  assert.ok(svg.includes('width="900" height="650" viewBox="0 0 900 650"'));
});

test("escaping and per-primitive rects are unaffected by the export copy", () => {
  const svg = sceneToSvg(asExportCopy(makeScene()));
  assert.ok(svg.includes("A &amp; &lt;B&gt;"));
  assert.ok(svg.includes('<rect x="700" y="80" width="12" height="200" fill="#2563eb"/>'),
    "scene rect primitives (e.g. the scalar bar) are still serialized");
  assert.ok(svg.includes("<title>MissionViz — 3D plot</title>"));
});

console.log(`\n${count} theme_export tests passed`);
