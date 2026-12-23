// Unit tests for ParaView-style transfer functions — run with Node in CI.
import assert from "node:assert/strict";
import {
  LUT_NAMES, LUTS, INTERPOLATION_SPACES,
  colorAt, colorForValue, normalizeControlPoints, interpolateColor,
  normalizeFraction, valueFromFraction, dataRange, resolveColorRange,
  colorBarTicks, colorLegendPrimitives,
} from "../app/static/js/plotting_tools/colormap.js";

let count = 0;
function test(name, fn) {
  fn();
  count++;
  console.log(`ok ${name}`);
}
const hex = (s) => assert.match(s, /^#[0-9a-f]{6}$/);

test("six presets and interpolation spaces exist", () => {
  assert.equal(LUT_NAMES.length, 6);
  for (const name of LUT_NAMES) assert.ok(Array.isArray(LUTS[name]));
  assert.deepEqual(INTERPOLATION_SPACES, ["rgb", "hsv", "lab"]);
});

test("legacy endpoints and clamping remain compatible", () => {
  assert.equal(colorAt("grayscale", 0, 0, 1), "#000000");
  assert.equal(colorAt("grayscale", 1, 0, 1), "#ffffff");
  assert.equal(colorAt("grayscale", 0.5, 0, 1), "#808080");
  assert.equal(colorAt("rainbow", 0, 0, 1), "#0000ff");
  assert.equal(colorAt("rainbow", 1, 0, 1), "#ff0000");
  assert.equal(colorAt("rainbow", 0.5, 0, 1), "#00ff00");
  assert.equal(colorAt("rainbow", 99, 0, 1), "#ff0000");
  assert.equal(colorAt("rainbow", -5, 0, 1), "#0000ff");
  assert.equal(colorAt("nope", 0, 0, 1), "#0000ff");
  hex(colorAt("heat", 3, 3, 3));
});

test("custom control points are sorted with fixed end points", () => {
  const pts = normalizeControlPoints([[0.8, "#FFFFFF"], [0.2, "#ff0000"], [0.5, "#00ff00"]]);
  assert.deepEqual(pts.map((p) => p[0]), [0, 0.5, 1]);
  assert.equal(pts[0][1], "#ff0000");
  assert.equal(pts[2][1], "#ffffff");
  const mapped = colorForValue(0.5, [0, 1], { points: pts });
  assert.equal(mapped, "#00ff00");
});

test("log mapping uses logarithmic fractions and positive ranges", () => {
  assert.equal(normalizeFraction(10, 1, 100, true), 0.5);
  assert.equal(valueFromFraction(0.5, 1, 100, true), 10);
  assert.equal(colorForValue(10, [1, 100], { map: "grayscale", log: true }), "#808080");
  assert.equal(colorForValue(0, [1, 100], { map: "grayscale", log: true, belowColor: "#123456" }), "#123456");
  assert.deepEqual(dataRange([-2, 0, 1, 10, NaN], true), [1, 10]);
  assert.deepEqual(resolveColorRange({ log: true, autoMode: "never", min: -5, max: 0 }, [-2, 0, 2, 20]), [2, 20]);
});

test("inversion and discrete color counts transform the mapping", () => {
  assert.equal(colorForValue(0, [0, 1], { map: "rainbow", inverted: true }), "#ff0000");
  assert.equal(colorForValue(1, [0, 1], { map: "rainbow", inverted: true }), "#0000ff");
  assert.equal(colorForValue(0.24, [0, 1], { map: "grayscale", steps: 3 }), "#000000");
  assert.equal(colorForValue(0.26, [0, 1], { map: "grayscale", steps: 3 }), "#808080");
  assert.equal(colorForValue(0.9, [0, 1], { map: "grayscale", steps: 3 }), "#ffffff");
});

test("below, above, and NaN colors are explicit and optional", () => {
  const cfg = { map: "grayscale", belowColor: "#010203", aboveColor: "#a0b0c0", nanColor: "#ff00ff" };
  assert.equal(colorForValue(-1, [0, 1], cfg), "#010203");
  assert.equal(colorForValue(2, [0, 1], cfg), "#a0b0c0");
  assert.equal(colorForValue(NaN, [0, 1], cfg), "#ff00ff");
  assert.equal(colorForValue(-1, [0, 1], { map: "grayscale" }), "#000000");
});

test("RGB, HSV, and CIE Lab interpolation preserve endpoints", () => {
  for (const space of INTERPOLATION_SPACES) {
    assert.equal(interpolateColor("#ff0000", "#00ff00", 0, space), "#ff0000");
    assert.equal(interpolateColor("#ff0000", "#00ff00", 1, space), "#00ff00");
    hex(interpolateColor("#ff0000", "#00ff00", 0.5, space));
  }
  assert.equal(interpolateColor("#ff0000", "#00ff00", 0.5, "rgb"), "#808000");
  assert.equal(interpolateColor("#ff0000", "#00ff00", 0.5, "hsv"), "#ffff00");
  assert.notEqual(interpolateColor("#000000", "#ffffff", 0.5, "lab"), "#808080");
});

test("range modes clamp, grow, never, and pad constant data", () => {
  const values = [2, 4, 8];
  assert.deepEqual(resolveColorRange({ autoMode: "clamp" }, values), [2, 8]);
  assert.deepEqual(resolveColorRange({ autoMode: "grow", min: 0, max: 6 }, values), [0, 8]);
  assert.deepEqual(resolveColorRange({ autoMode: "grow", min: 0, max: 10 }, values), [0, 10]);
  assert.deepEqual(resolveColorRange({ autoMode: "never", min: -1, max: 1 }, values), [-1, 1]);
  assert.deepEqual(resolveColorRange({ auto: false, min: 3, max: 5 }, values), [3, 5]);
  const constant = resolveColorRange({ autoMode: "clamp" }, [5, 5]);
  assert.ok(constant[0] < 5 && constant[1] > 5);
  assert.deepEqual(resolveColorRange({ autoMode: "clamp" }, []), [0, 1]);
});

test("scalar-bar ticks and primitives include labels and vector swatches", () => {
  assert.deepEqual(colorBarTicks([1, 100], true, 3).map((t) => t.value), [1, 10, 100]);
  const items = colorLegendPrimitives({
    x: 10, y: 40, width: 14, height: 100, range: [0, 1],
    config: { map: "viridis", nanColor: "#ff00ff" }, title: "vehicle/speed [m/s]",
  });
  assert.ok(items.some((p) => p.type === "text" && p.text.includes("vehicle/speed")));
  assert.ok(items.some((p) => p.type === "text" && p.text === "NaN"));
  const bars = items.filter((p) => p.type === "rect" && p.width === 14 && p.height > 1);
  assert.ok(bars.length >= 60, "gradient contains vector strips");
  assert.ok(items.some((p) => p.type === "rect" && p.width === 14 && p.height === 100 && p.fill === "none"));
});

console.log(`all ${count} colormap tests passed`);
