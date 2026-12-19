// colormap.js — ParaView-style color lookup tables (LUTs) for value-based point
// coloring. Each LUT is a list of [position 0..1, "#rrggbb"] control points;
// colorAt() interpolates linearly between them (clamped to [min, max]).
//
// LUTs: ParaView classics "Rainbow" (blue→cyan→green→yellow→red), "Grayscale",
// "Heat" (black→red→yellow→white), "Cool to Warm", plus Viridis and Magma.

export const LUT_NAMES = ["rainbow", "grayscale", "heat", "coolwarm", "viridis", "magma"];

export const LUTS = {
  rainbow: [
    [0.0, "#0000ff"],
    [0.25, "#00ffff"],
    [0.5, "#00ff00"],
    [0.75, "#ffff00"],
    [1.0, "#ff0000"],
  ],
  grayscale: [
    [0.0, "#000000"],
    [1.0, "#ffffff"],
  ],
  heat: [
    [0.0, "#000000"],
    [0.35, "#ff0000"],
    [0.7, "#ffff00"],
    [1.0, "#ffffff"],
  ],
  coolwarm: [
    [0.0, "#3b4cc0"],
    [0.5, "#f7f7f7"],
    [1.0, "#b40426"],
  ],
  viridis: [
    [0.0, "#440154"],
    [0.25, "#3b528b"],
    [0.5, "#21918c"],
    [0.75, "#5ec962"],
    [1.0, "#fde725"],
  ],
  magma: [
    [0.0, "#000004"],
    [0.33, "#51127c"],
    [0.66, "#b73779"],
    [1.0, "#fcfdbf"],
  ],
};

function hexToRgb(h) {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

// value -> "#rrggbb" for the given LUT, with v clamped into [min, max]
export function colorAt(mapName, v, min, max) {
  const lut = LUTS[mapName] || LUTS.rainbow;
  if (!(max > min)) max = min + 1;
  const f = Math.max(0, Math.min(1, (v - min) / (max - min)));
  let i = 0;
  while (i < lut.length - 2 && f > lut[i + 1][0]) i++;
  const [p0, c0] = lut[i];
  const [p1, c1] = lut[i + 1];
  const span = p1 - p0;
  const g = span > 0 ? (f - p0) / span : 0;
  const a = hexToRgb(c0);
  const b = hexToRgb(c1);
  const rgb = a.map((x, k) => Math.round(x + (b[k] - x) * g));
  return "#" + rgb.map((x) => x.toString(16).padStart(2, "0")).join("");
}
