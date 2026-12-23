// ParaView-style scalar color transfer functions.
//
// A color map is a sorted list of normalized [position, "#rrggbb"] control
// points. The data range maps values onto those positions; optional log mapping,
// interpolation space, inversion, discretization, and out-of-range colors follow
// the behavior described in ParaView's "Color maps and transfer functions"
// reference: https://docs.paraview.org/en/latest/ReferenceManual/colorMapping.html

export const LUT_NAMES = ["rainbow", "grayscale", "heat", "coolwarm", "viridis", "magma"];
export const LUT_LABELS = {
  rainbow: "Rainbow",
  grayscale: "Grayscale",
  heat: "Heat",
  coolwarm: "Cool to Warm",
  viridis: "Viridis",
  magma: "Magma",
};
export const INTERPOLATION_SPACES = ["rgb", "hsv", "lab"];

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

const clamp01 = (x) => Math.max(0, Math.min(1, x));

export function hexToRgb(h) {
  const s = String(h || "#000000").replace("#", "");
  const full = s.length === 3 ? s.split("").map((c) => c + c).join("") : s;
  const n = parseInt(full.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(rgb) {
  return "#" + rgb.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0")).join("");
}

// Used by the transfer-function editor. End points stay at 0 and 1: editing the
// data range rescales the whole function, just like ParaView's rescale buttons.
export function normalizeControlPoints(points) {
  let pts = (points || [])
    .filter((p) => Array.isArray(p) && Number.isFinite(+p[0]) && /^#[0-9a-f]{6}$/i.test(p[1]))
    .map((p) => [clamp01(+p[0]), p[1].toLowerCase()])
    .sort((a, b) => a[0] - b[0]);
  if (!pts.length) pts = LUTS.rainbow.map((p) => p.slice());
  if (pts.length === 1) pts = [pts[0].slice(), pts[0].slice()];
  pts[0][0] = 0;
  pts[pts.length - 1][0] = 1;
  return pts;
}

function rgbToHsv(rgb) {
  const [r, g, b] = rgb.map((x) => x / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = 60 * (((g - b) / d) % 6);
    else if (mx === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return [h, mx ? d / mx : 0, mx];
}

function hsvToRgb(hsv) {
  const [h, s, v] = hsv;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

function srgbLinear(x) {
  x /= 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}
function linearSrgb(x) {
  x = Math.max(0, Math.min(1, x));
  return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
}
function rgbToLab(rgb) {
  const [r, g, b] = rgb.map(srgbLinear);
  let x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
  let y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  let z = (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  x = f(x); y = f(y); z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
function labToRgb(lab) {
  const [L, a, b] = lab;
  const y = (L + 16) / 116, x = y + a / 500, z = y - b / 200;
  const f = (t) => {
    const t3 = t * t * t;
    return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787;
  };
  const X = f(x) * 0.95047, Y = f(y), Z = f(z) * 1.08883;
  return [
    linearSrgb(X * 3.2404542 + Y * -1.5371385 + Z * -0.4985314),
    linearSrgb(X * -0.969266 + Y * 1.8760108 + Z * 0.041556),
    linearSrgb(X * 0.0556434 + Y * -0.2040259 + Z * 1.0572252),
  ];
}

export function interpolateColor(c0, c1, t, space = "rgb") {
  const a = hexToRgb(c0), b = hexToRgb(c1);
  if (space === "hsv") {
    const A = rgbToHsv(a), B = rgbToHsv(b);
    const dh = ((B[0] - A[0] + 540) % 360) - 180;
    return rgbToHex(hsvToRgb([(A[0] + dh * t + 360) % 360, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t]));
  }
  if (space === "lab") {
    const A = rgbToLab(a), B = rgbToLab(b);
    return rgbToHex(labToRgb(A.map((x, i) => x + (B[i] - x) * t)));
  }
  return rgbToHex(a.map((x, i) => x + (b[i] - x) * t));
}

// Fraction through the transfer function. ±Infinity denotes below/above range;
// NaN denotes a non-finite input value.
export function normalizeFraction(value, min, max, log = false) {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) return NaN;
  if (max <= min) return value === min ? 0 : value < min ? -Infinity : Infinity;
  if (log && min > 0) {
    if (value <= 0) return -Infinity;
    return (Math.log10(value) - Math.log10(min)) / (Math.log10(max) - Math.log10(min));
  }
  return (value - min) / (max - min);
}

export function valueFromFraction(f, min, max, log = false) {
  if (log && min > 0 && max > min) return Math.pow(10, Math.log10(min) + f * (Math.log10(max) - Math.log10(min)));
  return min + f * (max - min);
}

function lutColor(lut, f, space) {
  if (f <= lut[0][0]) return lut[0][1];
  if (f >= lut[lut.length - 1][0]) return lut[lut.length - 1][1];
  let i = 0;
  while (i < lut.length - 2 && f > lut[i + 1][0]) i++;
  const [p0, c0] = lut[i], [p1, c1] = lut[i + 1];
  const t = p1 > p0 ? (f - p0) / (p1 - p0) : 0;
  return interpolateColor(c0, c1, t, space);
}

// Map one scalar through a transfer function. `config` is the persisted
// pane.colorBy object; unknown fields are ignored for backward compatibility.
export function colorForValue(value, range, config = {}) {
  const [min, max] = range;
  let f = normalizeFraction(value, min, max, !!config.log);
  if (Number.isNaN(f)) return config.nanColor || "#808080";
  if (f < 0 && config.belowColor) return config.belowColor;
  if (f > 1 && config.aboveColor) return config.aboveColor;
  f = clamp01(f);
  if (config.inverted) f = 1 - f;
  const steps = Math.max(0, Math.floor(+config.steps || 0));
  if (steps > 1) f = Math.round(f * (steps - 1)) / (steps - 1);
  const lut = config.points?.length ? config.points : LUTS[config.map] || LUTS.rainbow;
  return lutColor(lut, f, config.interpolation || "rgb");
}

// Backward-compatible simple API used by older callers and unit tests.
export function colorAt(mapName, v, min, max, options = {}) {
  return colorForValue(v, [min, max], { ...options, map: mapName });
}

export function dataRange(values, log = false) {
  let mn = Infinity, mx = -Infinity;
  for (const value of values || []) {
    if (!Number.isFinite(value) || (log && value <= 0)) continue;
    if (value < mn) mn = value;
    if (value > mx) mx = value;
  }
  return mn === Infinity ? null : [mn, mx];
}

// ParaView-like range modes: clamp to the data, grow without shrinking, or never
// automatically rescale. The old boolean `auto` remains readable.
export function resolveColorRange(config, values) {
  const data = dataRange(values, !!config.log);
  const mode = config.autoMode || (config.auto === false ? "never" : "clamp");
  const manual = Number.isFinite(config.min) && Number.isFinite(config.max) && config.max > config.min
    ? [config.min, config.max]
    : null;
  let range;
  if (mode === "never") range = manual || data || [0, 1];
  else if (mode === "grow" && manual) {
    range = data ? [Math.min(manual[0], data[0]), Math.max(manual[1], data[1])] : manual;
  } else range = data || manual || [0, 1];

  // Log mapping requires a positive, non-zero range. ParaView similarly fixes
  // invalid ranges; here we prefer the positive data range, then a safe default.
  if (config.log && (!(range[0] > 0) || !(range[1] > 0))) range = data || [1, 10];
  if (!(range[1] > range[0])) {
    const pad = Math.abs(range[0]) * 1e-6 || 0.5;
    range = [range[0] - pad, range[1] + pad];
  }
  if (config.log && range[0] <= 0) range = data || [1, 10];
  return range;
}

export function colorBarTicks(range, log = false, count = 5) {
  const n = Math.max(2, Math.floor(count));
  return Array.from({ length: n }, (_, i) => {
    const f = i / (n - 1);
    return { f, value: valueFromFraction(f, range[0], range[1], log) };
  });
}

// Scene primitives for a vertical scalar bar. The canvas and SVG renderers both
// consume these descriptors, so the legend is vector geometry in SVG exports.
export function colorLegendPrimitives({ x, y, width = 14, height = 150, range, config, title = "", textColor = "#666", borderColor = "#999" }) {
  const out = [];
  const allLines = String(title).match(/.{1,18}(?:\s+|$)|.{1,18}/g) || [""];
  const lines = allLines.slice(0, 3);
  if (allLines.length > 3) lines[2] = lines[2].slice(0, 17) + "…";
  const titleY = y - 13 - (lines.length - 1) * 12;
  lines.forEach((line, i) => out.push({ type: "text", x, y: titleY + i * 12, text: line.trim(), fill: textColor, size: 10, weight: 600 }));
  const n = 64;
  for (let i = 0; i < n; i++) {
    const f = 1 - (i + 0.5) / n;
    const value = valueFromFraction(f, range[0], range[1], !!config.log);
    out.push({ type: "rect", x, y: y + (i * height) / n, width, height: height / n + 0.5, fill: colorForValue(value, range, config) });
  }
  out.push({ type: "rect", x, y, width, height, fill: "none", stroke: borderColor, strokeWidth: 1 });
  for (const tick of colorBarTicks(range, !!config.log)) {
    const ty = y + (1 - tick.f) * height;
    out.push({ type: "line", x1: x + width, y1: ty, x2: x + width + 4, y2: ty, stroke: borderColor, width: 1 });
    const value = Math.abs(tick.value) >= 1000 || (Math.abs(tick.value) < 0.01 && tick.value !== 0)
      ? tick.value.toExponential(1)
      : Number(tick.value.toFixed(3)).toString();
    out.push({ type: "text", x: x + width + 7, y: ty + 3, text: value, fill: textColor, size: 9, family: "monospace" });
  }
  let sy = y + height + 12;
  for (const [label, color] of [["below", config.belowColor], ["above", config.aboveColor], ["NaN", config.nanColor]]) {
    if (!color) continue;
    out.push({ type: "rect", x, y: sy - 8, width: 9, height: 9, fill: color, stroke: borderColor, strokeWidth: 0.5 });
    out.push({ type: "text", x: x + 13, y: sy, text: label, fill: textColor, size: 9 });
    sy += 12;
  }
  return out;
}
