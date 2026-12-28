// canvas_svg.js — WYSIWYG vector export for Chart.js 2D plots.
//
// Instead of re-drawing a simplified chart from pane state (which lost the
// user's setup: dual axes, limits/zoom, legend, grid, event overlays, cursor,
// scalar bar, point styling, tension curves...), this module RECORDS the exact
// canvas 2D operations Chart.js and the pane plugins perform during a forced
// synchronous chart.draw() and translates them 1:1 into SVG elements. Whatever
// is on screen — every curve bezier, tick label, legend box, event bar, dashed
// selection shade, colorbar — lands in the SVG identically.
//
// Usage: const svg = chartToSvg(chart, { title });  — call around a forced
// redraw under the export theme (see exportpane.js exportPlot2dSvg).

const num = (v) => {
  const n = Number(v);
  return (Math.abs(n) < 1e-9 ? 0 : +n.toFixed(2)).toString();
};

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

// canvas font shorthand -> { style, weight, size, family }
// Handles the full CSS shorthand Chart.js emits, e.g.
// "normal 12px 'Helvetica Neue', 'Helvetica', 'Arial', sans-serif"
// (leading "normal" style/weight keywords must be accepted, not just
// italic/bold — otherwise every label silently falls back to 10px sans-serif).
function parseFont(font) {
  const m = /^(?:(normal|italic|oblique)\s+)?(?:(normal|bold|bolder|lighter|[1-9]00)\s+)?(\d+(?:\.\d+)?)px(?:\s*\/\s*\S+)?\s+(.+)$/.exec(font || "");
  if (!m) return { style: "", weight: 400, size: 10, family: "sans-serif" };
  const style = m[1] && m[1] !== "normal" ? m[1] : "";
  let weight = 400;
  if (m[2]) {
    if (m[2] === "bold" || m[2] === "bolder") weight = 700;
    else if (m[2] === "lighter") weight = 300;
    else if (m[2] !== "normal") weight = parseInt(m[2], 10) || 400;
  }
  return { style, weight, size: parseFloat(m[3]), family: m[4].trim() };
}

const BASELINE = {
  alphabetic: "alphabetic", middle: "central", hanging: "hanging",
  top: "text-before-edge", bottom: "text-after-edge", ideographic: "ideographic",
};
const ALIGN = { start: "start", left: "start", center: "middle", end: "end", right: "end" };

function colorOf(v, fallback) {
  return typeof v === "string" ? v : fallback; // gradients/patterns -> fallback
}

export function chartToSvg(chart, { title } = {}) {
  const ctx = chart.ctx;
  const canvas = chart.canvas;
  const W = chart.width, H = chart.height;           // CSS pixels
  const VW = canvas.width, VH = canvas.height;       // device pixels (viewBox)

  // ---- recording state ----
  const out = [];          // emitted SVG elements, in draw order
  const defs = [];         // <clipPath> definitions
  let matrix = null;       // [a,b,c,d,e,f] current transform (device px)
  const stack = [];        // save() stack: { matrix, style, clip }
  let clip = null;         // active clip-path id
  let clipSeq = 0;
  // path entries: ["M"|"L",x,y] | ["C",x1,y1,x2,y2,x,y] | ["Q",x1,y1,x,y] | ["Z"]
  //             | { arc: { cx, cy, r, a0, a1 } }  (device px, matrix baked in)
  let path = [];
  const style = {
    fill: "#000000", stroke: "#000000", lineWidth: 1, alpha: 1,
    dash: [], cap: "butt", join: "miter",
    font: "10px sans-serif", align: "start", baseline: "alphabetic",
  };

  const apply = (x, y) => {
    const [a, b, c, d, e, f] = matrix;
    return [a * x + c * y + e, b * x + d * y + f];
  };
  // device-pixel radius scale of the current matrix (for arcs)
  const rScale = () => Math.hypot(matrix[0], matrix[1]) || 1;

  const styleAttrs = (kind) => {
    let s = kind === "stroke" ? ` fill="none"` : ` fill="${escapeXml(colorOf(style.fill, "#888888"))}"`;
    if (kind !== "fill") {
      s += ` stroke="${escapeXml(colorOf(style.stroke, "#888888"))}" stroke-width="${num(style.lineWidth)}"`;
      if (style.cap !== "butt") s += ` stroke-linecap="${style.cap}"`;
      if (style.join !== "miter") s += ` stroke-linejoin="${style.join}"`;
      if (style.dash.length) s += ` stroke-dasharray="${style.dash.map(num).join(" ")}"`;
    }
    if (style.alpha !== 1) s += ` opacity="${num(style.alpha)}"`;
    if (clip) s += ` clip-path="url(#${clip})"`;
    return s;
  };

  const arcPoints = (arc) => {
    const steps = Math.max(8, Math.ceil(Math.abs(arc.a1 - arc.a0) / (Math.PI / 16)));
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const a = arc.a0 + ((arc.a1 - arc.a0) * i) / steps;
      pts.push([arc.cx + arc.r * Math.cos(a), arc.cy + arc.r * Math.sin(a)]);
    }
    return pts;
  };
  const pathData = (ops) => {
    const parts = [];
    for (const c of ops) {
      if (c.arc) {
        const pts = arcPoints(c.arc);
        parts.push(`M${num(pts[0][0])} ${num(pts[0][1])}`);
        for (let i = 1; i < pts.length; i++) parts.push(`L${num(pts[i][0])} ${num(pts[i][1])}`);
      } else if (c[0] === "Z") parts.push("Z");
      else if (c[0] === "C") parts.push(`C${num(c[1])} ${num(c[2])} ${num(c[3])} ${num(c[4])} ${num(c[5])} ${num(c[6])}`);
      else if (c[0] === "Q") parts.push(`Q${num(c[1])} ${num(c[2])} ${num(c[3])} ${num(c[4])}`);
      else parts.push(`${c[0]}${num(c[1])} ${num(c[2])}`);
    }
    return parts.join(" ");
  };

  // Bake raw user-space ops (recorded from a Path2D) through the CURRENT
  // matrix: Path2D coordinates are transformed by the CTM at stroke/fill
  // time, unlike default-path ops, which are transformed when issued.
  const bakeOps = (raw) => {
    const baked = [];
    for (const c of raw) {
      if (c.arc) {
        const [cx, cy] = apply(c.arc.cx, c.arc.cy);
        baked.push({ arc: { cx, cy, r: c.arc.r * rScale(), a0: c.arc.a0, a1: c.arc.a1 } });
      } else if (c[0] === "Z") {
        baked.push(c);
      } else if (c[0] === "RECT") {
        const [, x, y, w, h] = c;
        const p0 = apply(x, y), p1 = apply(x + w, y), p2 = apply(x + w, y + h), p3 = apply(x, y + h);
        baked.push(["M", p0[0], p0[1]], ["L", p1[0], p1[1]], ["L", p2[0], p2[1]], ["L", p3[0], p3[1]], ["Z"]);
      } else {
        const b = [c[0]];
        for (let i = 1; i < c.length; i += 2) {
          const [px, py] = apply(c[i], c[i + 1]);
          b.push(px, py);
        }
        baked.push(b);
      }
    }
    return baked;
  };

  const emitPath = (kind, ops) => {
    const use = ops || path;
    if (!use.length) return;
    // single full-circle arc (optionally closed) -> <circle> (crisper than a flattened path)
    const core = use.length === 2 && use[0].arc && use[1][0] === "Z" ? [use[0]] : use;
    if (core.length === 1 && core[0].arc && Math.abs(core[0].arc.a1 - core[0].arc.a0) >= Math.PI * 2 - 1e-6) {
      const a = core[0].arc;
      out.push(`<circle cx="${num(a.cx)}" cy="${num(a.cy)}" r="${num(a.r)}"${styleAttrs(kind)}/>`);
      return;
    }
    out.push(`<path d="${pathData(use)}"${styleAttrs(kind)}/>`);
  };

  const emitText = (text, x, y, doStroke) => {
    const f = parseFont(style.font);
    const ident = matrix[0] === 1 && matrix[1] === 0 && matrix[2] === 0 && matrix[3] === 1;
    let px = x, py = y, transform = "";
    if (ident) {
      const [tx, ty] = apply(x, y);
      px = tx; py = ty;
    } else {
      transform = ` transform="matrix(${matrix.map(num).join(" ")})"`;
      px = 0; py = 0;
    }
    const anchor = ALIGN[style.align] || "start";
    const baseline = BASELINE[style.baseline] || "alphabetic";
    let s = `<text x="${num(px)}" y="${num(py)}"${transform} font-family="${escapeXml(f.family)}" font-size="${num(f.size)}" font-weight="${f.weight}"`;
    if (f.style) s += ` font-style="${f.style}"`;
    if (anchor !== "start") s += ` text-anchor="${anchor}"`;
    if (baseline !== "alphabetic") s += ` dominant-baseline="${baseline}"`;
    if (doStroke) s += ` fill="none" stroke="${escapeXml(colorOf(style.stroke, "#888888"))}" stroke-width="${num(style.lineWidth)}"`;
    else s += ` fill="${escapeXml(colorOf(style.fill, "#888888"))}"`;
    if (style.alpha !== 1) s += ` opacity="${num(style.alpha)}"`;
    if (clip) s += ` clip-path="url(#${clip})"`;
    out.push(`${s}>${escapeXml(text)}</text>`);
  };

  // ---- wrap the context ----
  const orig = {};
  const wrap = (name, fn) => {
    orig[name] = ctx[name].bind(ctx);
    ctx[name] = fn;
  };
  const snapshot = () => ({ matrix: [...matrix], style: { ...style, dash: [...style.dash] }, clip });
  const restoreSnap = (s) => {
    matrix = s.matrix;
    Object.assign(style, s.style);
    style.dash = [...s.style.dash];
    clip = s.clip;
  };

  // ---- Path2D recording ----
  // Chart.js 4 builds dataset lines as Path2D objects and strokes/fills them
  // via ctx.stroke(path)/ctx.fill(path) — for those calls the default path is
  // irrelevant. Worse, the line Path2D is built and CACHED during
  // chart.update() (which internally draws once); later draw() calls reuse
  // that cached object. So the substitution must be installed BEFORE update,
  // and the update must happen inside this recording window.
  const OrigPath2D = window.Path2D;
  let RecPath2D = null;
  if (typeof OrigPath2D === "function") {
    RecPath2D = class extends OrigPath2D {
      constructor(...a) { super(...a); this.__ops = []; }
      moveTo(x, y) { this.__ops.push(["M", x, y]); super.moveTo(x, y); }
      lineTo(x, y) { this.__ops.push(["L", x, y]); super.lineTo(x, y); }
      bezierCurveTo(a, b, c, d, e, f) { this.__ops.push(["C", a, b, c, d, e, f]); super.bezierCurveTo(a, b, c, d, e, f); }
      quadraticCurveTo(a, b, c, d) { this.__ops.push(["Q", a, b, c, d]); super.quadraticCurveTo(a, b, c, d); }
      arc(x, y, r, a0, a1, ccw) { this.__ops.push({ arc: { cx: x, cy: y, r, a0, a1 } }); super.arc(x, y, r, a0, a1, ccw); }
      // ellipse with rotation/rx!=ry cannot be represented exactly — approximate
      // with the larger radius (Chart.js lines/points never use it).
      ellipse(x, y, rx, ry, rot, a0, a1, ccw) {
        this.__ops.push({ arc: { cx: x, cy: y, r: Math.max(rx, ry), a0, a1 } });
        super.ellipse(x, y, rx, ry, rot, a0, a1, ccw);
      }
      rect(x, y, w, h) { this.__ops.push(["RECT", x, y, w, h]); super.rect(x, y, w, h); }
      closePath() { this.__ops.push(["Z"]); super.closePath(); }
      addPath(p, m) { if (p instanceof RecPath2D && !m) this.__ops.push(...p.__ops); super.addPath(p, m); }
    };
    window.Path2D = RecPath2D;
  }
  // ops recorded on a Path2D passed as first argument, baked through the
  // current matrix; null when the call uses the default path.
  const opsArg = (args) => (RecPath2D && args[0] instanceof RecPath2D ? bakeOps(args[0].__ops) : null);

  // Rebuild layout + the cached Path2D line geometry under the substitution.
  // The context is NOT wrapped yet, so this internal redraw is not recorded.
  try {
    chart.update("none");
  } catch (e) {
    if (RecPath2D) window.Path2D = OrigPath2D;
    throw e;
  }

  const t0 = ctx.getTransform();
  matrix = [t0.a, t0.b, t0.c, t0.d, t0.e, t0.f];
  // sync the recording style state with the real context state
  style.fill = ctx.fillStyle;
  style.stroke = ctx.strokeStyle;
  style.lineWidth = ctx.lineWidth;
  style.alpha = ctx.globalAlpha;
  style.font = ctx.font;
  style.align = ctx.textAlign;
  style.baseline = ctx.textBaseline;
  style.cap = ctx.lineCap;
  style.join = ctx.lineJoin;
  style.dash = ctx.getLineDash ? [...ctx.getLineDash()] : [];

  wrap("save", () => { stack.push(snapshot()); orig.save(); });
  wrap("restore", () => { const s = stack.pop(); if (s) restoreSnap(s); orig.restore(); });
  wrap("beginPath", () => { path = []; orig.beginPath(); });
  wrap("closePath", () => { path.push(["Z"]); orig.closePath(); });
  wrap("moveTo", (x, y) => { const [a, b] = apply(x, y); path.push(["M", a, b]); orig.moveTo(x, y); });
  wrap("lineTo", (x, y) => { const [a, b] = apply(x, y); path.push(["L", a, b]); orig.lineTo(x, y); });
  wrap("bezierCurveTo", (a, b, c, d, e, f) => {
    const p1 = apply(a, b), p2 = apply(c, d), p3 = apply(e, f);
    path.push(["C", p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]]);
    orig.bezierCurveTo(a, b, c, d, e, f);
  });
  wrap("quadraticCurveTo", (a, b, c, d) => {
    const p1 = apply(a, b), p2 = apply(c, d);
    path.push(["Q", p1[0], p1[1], p2[0], p2[1]]);
    orig.quadraticCurveTo(a, b, c, d);
  });
  wrap("arc", (x, y, r, a0, a1, ccw) => {
    const [cx, cy] = apply(x, y);
    path.push({ arc: { cx, cy, r: r * rScale(), a0, a1: ccw ? a0 - (a0 - a1) : a1 } });
    orig.arc(x, y, r, a0, a1, ccw);
  });
  wrap("rect", (x, y, w, h) => {
    const p0 = apply(x, y), p1 = apply(x + w, y), p2 = apply(x + w, y + h), p3 = apply(x, y + h);
    path.push(["M", p0[0], p0[1]], ["L", p1[0], p1[1]], ["L", p2[0], p2[1]], ["L", p3[0], p3[1]], ["Z"]);
    orig.rect(x, y, w, h);
  });
  wrap("fill", (...args) => { emitPath("fill", opsArg(args)); orig.fill(...args); });
  wrap("stroke", (...args) => { emitPath("stroke", opsArg(args)); orig.stroke(...args); });
  wrap("fillRect", (x, y, w, h) => {
    const p0 = apply(x, y), p1 = apply(x + w, y + h);
    out.push(`<rect x="${num(Math.min(p0[0], p1[0]))}" y="${num(Math.min(p0[1], p1[1]))}" width="${num(Math.abs(p1[0] - p0[0]))}" height="${num(Math.abs(p1[1] - p0[1]))}"${styleAttrs("fill")}/>`);
    orig.fillRect(x, y, w, h);
  });
  wrap("strokeRect", (x, y, w, h) => {
    const p0 = apply(x, y), p1 = apply(x + w, y + h);
    out.push(`<rect x="${num(Math.min(p0[0], p1[0]))}" y="${num(Math.min(p0[1], p1[1]))}" width="${num(Math.abs(p1[0] - p0[0]))}" height="${num(Math.abs(p1[1] - p0[1]))}"${styleAttrs("stroke")}/>`);
    orig.strokeRect(x, y, w, h);
  });
  wrap("clearRect", (...args) => orig.clearRect(...args)); // canvas reset — not exported
  wrap("fillText", (text, x, y, maxW) => { emitText(text, x, y, false); orig.fillText(text, x, y, maxW); });
  wrap("strokeText", (text, x, y, maxW) => { emitText(text, x, y, true); orig.strokeText(text, x, y, maxW); });
  wrap("clip", (...args) => {
    const id = `mvizclip${++clipSeq}`;
    const ops = opsArg(args) || path;
    // nested clips intersect in canvas — chain them via clip-path on the child
    const inner = clip ? ` clip-path="url(#${clip})"` : "";
    defs.push(`<clipPath id="${id}"><path d="${pathData(ops)}"${inner}/></clipPath>`);
    clip = id;
    orig.clip(...args);
  });
  wrap("setLineDash", (segments) => { style.dash = [...segments]; orig.setLineDash(segments); });
  wrap("translate", (x, y) => {
    const [a, b, c, d, e, f] = matrix;
    matrix = [a, b, c, d, a * x + c * y + e, b * x + d * y + f];
    orig.translate(x, y);
  });
  wrap("rotate", (ang) => {
    const [a, b, c, d, e, f] = matrix;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    matrix = [a * cos + c * sin, b * cos + d * sin, c * cos - a * sin, d * cos - b * sin, e, f];
    orig.rotate(ang);
  });
  wrap("scale", (x, y) => {
    const [a, b, c, d, e, f] = matrix;
    matrix = [a * x, b * x, c * y, d * y, e, f];
    orig.scale(x, y);
  });
  wrap("transform", (a, b, c, d, e, f) => {
    const [a0, b0, c0, d0, e0, f0] = matrix;
    matrix = [a0 * a + c0 * b, b0 * a + d0 * b, a0 * c + c0 * d, b0 * c + d0 * d,
      a0 * e + c0 * f + e0, b0 * e + d0 * f + f0];
    orig.transform(a, b, c, d, e, f);
  });
  wrap("setTransform", (...args) => {
    if (args.length === 1 && args[0] && args[0].a !== undefined) {
      const t = args[0];
      matrix = [t.a, t.b, t.c, t.d, t.e, t.f];
    } else {
      matrix = args.length >= 6 ? args.slice(0, 6) : [1, 0, 0, 1, 0, 0];
    }
    orig.setTransform(...args);
  });

  // style properties are accessors on the prototype — shadow them on the
  // instance so every assignment is mirrored into the recording style state
  const STYLE_PROPS = {
    fillStyle: "fill", strokeStyle: "stroke", lineWidth: "lineWidth", globalAlpha: "alpha",
    lineCap: "cap", lineJoin: "join", font: "font", textAlign: "align", textBaseline: "baseline",
  };
  const proto = Object.getPrototypeOf(ctx);
  for (const [prop, key] of Object.entries(STYLE_PROPS)) {
    const desc = Object.getOwnPropertyDescriptor(proto, prop) || Object.getOwnPropertyDescriptor(ctx, prop);
    if (!desc || !desc.set) continue;
    Object.defineProperty(ctx, prop, {
      configurable: true,
      get() { return desc.get.call(ctx); },
      set(v) { style[key] = v; desc.set.call(ctx, v); },
    });
  }

  // ---- record one exact redraw ----
  try {
    chart.draw();
  } finally {
    for (const [name, fn] of Object.entries(orig)) ctx[name] = fn;
    for (const prop of Object.keys(STYLE_PROPS)) delete ctx[prop]; // prototype accessors take over again
    if (RecPath2D) window.Path2D = OrigPath2D;
  }

  // Visible title strip above the recorded canvas content, matching the
  // on-screen pane header (11.5px semibold, light-theme text color) so the
  // export carries the same plot identity the user sees. The recorded canvas
  // operations are shifted down as one group; without a title the SVG is
  // exactly the canvas size.
  const TITLE_H = 22; // CSS px
  const dprX = W ? VW / W : 1;
  const dprY = H ? VH / H : 1;
  const strip = title ? TITLE_H : 0;
  const ty = strip * dprY;
  const titleEl = title
    ? `<text x="${num(8 * dprX)}" y="${num(15 * dprY)}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif" font-size="${num(11.5 * dprY)}" font-weight="600" fill="#1f2328">${escapeXml(title)}</text>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${num(W)}" height="${num(H + strip)}" viewBox="0 0 ${num(VW)} ${num(VH + ty)}" data-missionviz-vector="true">`
    + (title ? `<title>${escapeXml(title)}</title>` : "")
    + (defs.length ? `<defs>${defs.join("")}</defs>` : "")
    + titleEl
    + (strip ? `<g transform="translate(0 ${num(ty)})">` : "")
    + out.join("")
    + (strip ? `</g>` : "")
    + "</svg>";
}
