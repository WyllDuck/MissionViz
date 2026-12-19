// Unit test for the ParaView-style LUTs — run in CI with node (js-syntax job).
//   node tests/colormap.test.mjs
import { LUT_NAMES, LUTS, colorAt } from "../app/static/js/plotting_tools/colormap.js";

let failures = 0;
function eq(actual, expected, label) {
  if (actual !== expected) {
    console.error(`FAIL ${label}: expected ${expected}, got ${actual}`);
    failures++;
  } else {
    console.log(`ok ${label}`);
  }
}

eq(LUT_NAMES.length, 6, "six LUTs");
for (const name of LUT_NAMES) eq(Array.isArray(LUTS[name]), true, `LUT ${name} exists`);

// endpoints
eq(colorAt("grayscale", 0, 0, 1), "#000000", "grayscale min");
eq(colorAt("grayscale", 1, 0, 1), "#ffffff", "grayscale max");
eq(colorAt("rainbow", 0, 0, 1), "#0000ff", "rainbow min = blue");
eq(colorAt("rainbow", 1, 0, 1), "#ff0000", "rainbow max = red");
eq(colorAt("heat", 1, 0, 1), "#ffffff", "heat max = white");
eq(colorAt("heat", 0, 0, 1), "#000000", "heat min = black");
eq(colorAt("coolwarm", 0, 0, 1), "#3b4cc0", "coolwarm min = blue");
eq(colorAt("coolwarm", 1, 0, 1), "#b40426", "coolwarm max = red");
eq(colorAt("viridis", 1, 0, 1), "#fde725", "viridis max = yellow");
eq(colorAt("magma", 0, 0, 1), "#000004", "magma min = near black");

// clamping outside [min,max]
eq(colorAt("rainbow", 99, 0, 1), "#ff0000", "clamps above max");
eq(colorAt("rainbow", -5, 0, 1), "#0000ff", "clamps below min");

// midpoint interpolation is between the control colors
eq(colorAt("grayscale", 0.5, 0, 1), "#808080", "grayscale midpoint");
eq(colorAt("rainbow", 0.5, 0, 1), "#00ff00", "rainbow midpoint = green");

// unknown LUT falls back to rainbow
eq(colorAt("nope", 0, 0, 1), "#0000ff", "unknown LUT falls back");

// degenerate range does not divide by zero
eq(typeof colorAt("heat", 3, 3, 3), "string", "degenerate range ok");

if (failures) {
  console.error(`${failures} LUT test(s) failed`);
  process.exit(1);
}
console.log("all colormap tests passed");
