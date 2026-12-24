// Per-pane export: PNG/JPG for any pane, CSV for plots, a 2D SVG for 2D plots,
// and a true current-camera vector SVG for the custom 3D plot.
import { state, findTopic, topicColor, sampleIndexAt } from "./state.js";
import { plot3dPoints } from "./plotting_tools/plot3d/plot3d.js";
import { sceneToSvg } from "./plotting_tools/scene.js";
import { downloadFile } from "./tabs.js";
import { forceLightTheme, restoreUserTheme } from "./theme.js";

function paneCanvas(p) {
  if (p.type === "globe" && p.viewer) {
    // Full Viewer render updates entities/data sources (including graticules and
    // other entity geometry) before canvas readback; bare scene.render() can be stale.
    p.viewer.render();
    return p.viewer.canvas;
  }
  if (p.type === "globe" && p._canvasGlobeCanvas) {
    // 2D fallback globe: re-render synchronously so the capture uses the
    // current (export-time light) theme — its rAF loop restores the user
    // theme on the next frame after the export.
    p._canvasGlobeDraw?.();
    return p._canvasGlobeCanvas;
  }
  if (p.chart) return p.chart.canvas;
  if (p._canvas3) return p._canvas3;
  return null;
}

// Composite the globe pane's DOM overlays onto the export canvas. The WebGL
// canvas alone loses everything that lives outside it: the label overlay
// (SVG arrows/diamonds/boxes + HTML label text — vehicle tags and located
// event labels) and the NED widget. Tracks, track-point dots, models, TF
// axes, graticule and info layers are Cesium entities and already in the
// canvas. UI chrome (pane header, tool buttons, view-tab chips) and the
// global draggable HUD are deliberately NOT part of the map export.
function drawGlobeOverlays(ctx, p, base) {
  const canvas = p.viewer?.canvas;
  if (!canvas) return;
  const camRect = canvas.getBoundingClientRect();
  if (!camRect.width || !camRect.height) return;
  const sx = base.width / camRect.width; // device-pixel scale of the capture
  const sy = base.height / camRect.height;
  // overlays may hang off .pane-body (labels) or .pane directly (NED widget)
  const paneEl = canvas.closest(".pane") || canvas.parentElement;
  if (!paneEl) return;
  const overlay = paneEl.querySelector(".globe-labels");
  if (overlay) {
    const oRect = overlay.getBoundingClientRect();
    const ox = (oRect.left - camRect.left) * sx;
    const oy = (oRect.top - camRect.top) * sy;
    // --- SVG geometry: arrows, diamond tips, label boxes ---
    const svg = overlay.querySelector("svg");
    if (svg) {
      for (const el of svg.children) {
        const pts = (el.getAttribute("points") || "")
          .trim().split(/\s+/).filter(Boolean)
          .map((pair) => pair.split(",").map(Number));
        if (!pts.length || pts.some((q) => q.length < 2 || !isFinite(q[0]) || !isFinite(q[1]))) continue;
        ctx.save();
        const opAttr = el.getAttribute("opacity");
        const baseAlpha = opAttr == null ? 1 : parseFloat(opAttr);
        ctx.globalAlpha = baseAlpha;
        ctx.beginPath();
        ctx.moveTo(ox + pts[0][0] * sx, oy + pts[0][1] * sy);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(ox + pts[i][0] * sx, oy + pts[i][1] * sy);
        if (el.tagName.toLowerCase() === "polygon") ctx.closePath();
        const fill = el.getAttribute("fill");
        if (fill && fill !== "none") {
          const foAttr = el.getAttribute("fill-opacity");
          ctx.globalAlpha = baseAlpha * (foAttr == null ? 1 : parseFloat(foAttr));
          ctx.fillStyle = fill;
          ctx.fill();
          ctx.globalAlpha = baseAlpha;
        }
        const stroke = el.getAttribute("stroke");
        if (stroke && stroke !== "none") {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = (parseFloat(el.getAttribute("stroke-width") ?? "1") || 1) * sx;
          ctx.lineJoin = "round";
          ctx.lineCap = "round";
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    // --- HTML label text (bold upright for objects, italic for events) ---
    for (const div of overlay.querySelectorAll(".globe-label")) {
      const r = div.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const cs = getComputedStyle(div);
      ctx.save();
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${parseFloat(cs.fontSize) * sy}px ${cs.fontFamily}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = cs.color;
      ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
      ctx.shadowBlur = 1 * sx;
      ctx.shadowOffsetY = 1 * sy;
      ctx.fillText(div.textContent, (r.left + r.width / 2 - camRect.left) * sx, (r.top + r.height / 2 - camRect.top) * sy);
      ctx.restore();
    }
  }
  // --- NED widget canvas (bottom-left of the pane) ---
  const ned = p.nedCanvas?.isConnected ? p.nedCanvas : paneEl.querySelector("canvas.ned");
  if (ned) {
    const r = ned.getBoundingClientRect();
    if (r.width && r.height)
      ctx.drawImage(ned, (r.left - camRect.left) * sx, (r.top - camRect.top) * sy, r.width * sx, r.height * sy);
  }
}

// PNG/JPG exports always render with LIGHT-theme colors on a white background,
// even while the UI is in night mode. The effective theme is switched to light
// (the stored preference is NOT touched), the pane re-renders, and the pixels
// are composited onto an independent canvas SYNCHRONOUSLY. The user's theme is
// restored in the SAME JavaScript turn — immediately after drawImage and
// BEFORE the async toBlob (try/finally, so errors still restore): the tmp
// canvas already holds the pixels, so no async interval is spent in the wrong
// theme and there is no visible flicker or race.
function exportImage(p, fmt) {
  const base = (state.rec?.name || "missionviz") + "-" + p.type;
  const restore = forceLightTheme();
  let tmp = null;
  let sceneState = null;
  if (p.type === "globe" && p.viewer) {
    // Cesium's default sky box/stars are independent of scene.backgroundColor:
    // without this explicit capture state they remain black in a "light" export.
    const scene = p.viewer.scene;
    sceneState = {
      scene,
      skyBox: scene.skyBox,
      skyShow: scene.skyBox?.show,
      skyAtmosphere: scene.skyAtmosphere,
      atmosphereShow: scene.skyAtmosphere?.show,
      background: Cesium.Color.clone(scene.backgroundColor),
    };
    if (scene.skyBox) scene.skyBox.show = false;
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = false;
    scene.backgroundColor = Cesium.Color.WHITE;
  }
  try {
    const c = paneCanvas(p); // globe: renders the current (now light) frame
    if (!c) return;
    // Both formats are composited onto white: JPEG has no alpha ("JPG stays
    // white"), and PNG exports deliberately get an opaque white background too
    // (only SVG exports stay transparent).
    tmp = document.createElement("canvas");
    tmp.width = c.width;
    tmp.height = c.height;
    const x = tmp.getContext("2d");
    x.fillStyle = "#ffffff";
    x.fillRect(0, 0, tmp.width, tmp.height);
    x.drawImage(c, 0, 0);
    if (p.type === "globe" && p.viewer) drawGlobeOverlays(x, p, tmp); // labels + NED
  } finally {
    if (sceneState) {
      const s = sceneState;
      if (s.skyBox) s.skyBox.show = s.skyShow;
      if (s.skyAtmosphere) s.skyAtmosphere.show = s.atmosphereShow;
      s.scene.backgroundColor = s.background;
    }
    if (restore) restoreUserTheme(); // same turn, before toBlob: redraw user theme
    // Restore the visible globe immediately even when it was already light.
    if (sceneState && p.viewer?.scene === sceneState.scene) p.viewer.render();
  }
  if (fmt === "jpg") {
    tmp.toBlob((b) => b && downloadFile(`${base}.jpg`, b), "image/jpeg", 0.92);
  } else {
    tmp.toBlob((b) => b && downloadFile(`${base}.png`, b), "image/png");
  }
}

function csvCell(v) {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// pane data as rows of {t, ...cols} — used for CSV and SVG
function paneRows(p) {
  if (p.type === "plot3d") {
    const pts = plot3dPoints(p) || [];
    const axes = (p.axes || []);
    return {
      cols: ["t", ...axes.map((a, i) => `axis${i + 1}:${a.partId}/${a.topicName}`)],
      rows: pts.map((pt) => [pt.t, ...pt.v]),
    };
  }
  if (p.mode === "xy" && p.xy) {
    const ds = p.chart ? p.chart.data.datasets[0] : null;
    const pts = ds ? ds.data : [];
    return {
      cols: ["t", `x:${p.xy.x.partId}/${p.xy.x.topicName}`, `y:${p.xy.y.partId}/${p.xy.y.topicName}`],
      rows: pts.map((pt) => [pt.t, pt.x, pt.y]),
    };
  }
  // time plot: first curve's t grid, other curves sampled at those times
  const ser = p.series || [];
  if (!ser.length) return null;
  const cols = ["t"];
  const topics = [];
  for (const s of ser) {
    const t = findTopic(s.partId, s.topicName);
    if (!t || !t.series) continue;
    cols.push(`${s.partId}/${s.topicName}${s.comp ? ":" + s.comp : ""}`);
    topics.push({ t, s });
  }
  if (!topics.length) return null;
  const base = topics[0].t.series;
  const rows = [];
  for (let i = 0; i < base.t.length; i++) {
    const t = base.t[i];
    const row = [t];
    for (const { t: topic, s } of topics) {
      const arr = s.comp ? topic.series[s.comp] : topic.series.v;
      const j = sampleIndexAt(topic, t);
      row.push(j < 0 || !arr ? "" : arr[j]);
    }
    rows.push(row);
  }
  return { cols, rows };
}

function exportCsv(p) {
  const d = paneRows(p);
  if (!d || !d.rows.length) return;
  const lines = [d.cols.map(csvCell).join(","), ...d.rows.map((r) => r.map(csvCell).join(","))];
  downloadFile(`${(state.rec?.name || "missionviz")}-${p.type}.csv`, new Blob([lines.join("\n") + "\n"], { type: "text/csv" }));
}

// Force one synchronous redraw, then serialize the exact retained scene used by
// the canvas. Every vertex already includes the current 3D rotation, perspective
// divide, and zoom; SVG contains absolute vector geometry, never a raster image
// or a root 2D transform substituted for that projection.
function exportPlot3dSvg(p) {
  // Exports must not consider dark mode: force the light theme and
  // synchronously REBUILD the scene via _draw3d(), so every primitive (back
  // panes, grid, axes, tick labels, text) is generated with light-theme
  // colors — merely dropping the background of a dark scene would leave dark
  // grid/text primitives behind. The user theme is restored in the same turn.
  const restore = forceLightTheme();
  let scene;
  try {
    scene = p._draw3d ? p._draw3d() : p._scene3d;
    if (!scene) return;
    // TRANSPARENT background (no opaque white/dark rect): serialize a copy
    // without scene.background — the retained scene is never mutated and the
    // exact current-camera geometry is carried over unchanged.
    scene = { ...scene, background: null };
  } finally {
    if (restore) restoreUserTheme(); // same turn: redraw with the user theme
  }
  const svg = sceneToSvg(scene);
  downloadFile(`${(state.rec?.name || "missionviz")}-${p.type}.svg`, new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
}

// Minimal 2D SVG line/scatter chart from rows {cols, rows} (x = col 1 for XY, else t).
function exportSvg(p) {
  const d = paneRows(p);
  if (!d || !d.rows.length) return;
  const isXY = p.mode === "xy";
  const W = 900, H = 560, m = { l: 64, r: 20, t: 34, b: 46 };
  const xs = d.rows.map((r) => (isXY ? r[1] : r[0]));
  // per-series y columns: col 2..n
  const yCols = d.cols.slice(1).map((_, i) => d.rows.map((r) => r[i + 1]));
  let x0 = Math.min(...xs), x1 = Math.max(...xs);
  if (x1 - x0 < 1e-12) { x0 -= 1; x1 += 1; }
  const allY = yCols.flat();
  let y0 = Math.min(...allY), y1 = Math.max(...allY);
  if (y1 - y0 < 1e-12) { y0 -= 1; y1 += 1; }
  const X = (v) => m.l + ((v - x0) / (x1 - x0)) * (W - m.l - m.r);
  const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * (H - m.t - m.b);
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const tick = (v) => (Math.abs(v) >= 1000 ? v.toExponential(2) : v.toPrecision(4));
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="sans-serif" font-size="11">`;
  // Transparent background: no opaque white/dark rect (SVG supports alpha, so
  // white is only used where transparency is impossible — the raster JPG/PNG).
  s += `<text x="${W / 2}" y="20" text-anchor="middle" font-size="13" font-weight="bold">${esc((state.rec?.name || "") + " — " + p.type + (isXY ? " (X vs Y)" : ""))}</text>`;
  // axes
  s += `<line x1="${m.l}" y1="${m.t}" x2="${m.l}" y2="${H - m.b}" stroke="#999"/><line x1="${m.l}" y1="${H - m.b}" x2="${W - m.r}" y2="${H - m.b}" stroke="#999"/>`;
  for (let i = 0; i <= 5; i++) {
    const xv = x0 + ((x1 - x0) * i) / 5;
    s += `<line x1="${X(xv)}" y1="${H - m.b}" x2="${X(xv)}" y2="${H - m.b + 4}" stroke="#999"/><text x="${X(xv)}" y="${H - m.b + 16}" text-anchor="middle" fill="#666">${tick(xv)}</text>`;
    const yv = y0 + ((y1 - y0) * i) / 5;
    s += `<line x1="${m.l - 4}" y1="${Y(yv)}" x2="${m.l}" y2="${Y(yv)}" stroke="#999"/><text x="${m.l - 7}" y="${Y(yv) + 4}" text-anchor="end" fill="#666">${tick(yv)}</text>`;
  }
  s += `<text x="${(W + m.l - m.r) / 2}" y="${H - 8}" text-anchor="middle" fill="#666">${esc(d.cols[isXY ? 1 : 0])}</text>`;
  // polylines (one per y column)
  const colors = yCols.map((_, i) => {
    const s0 = (p.series || [])[i];
    return s0 ? topicColor(s0.partId, s0.topicName) : "#2563eb";
  });
  yCols.forEach((col, ci) => {
    const pts = d.rows.map((r) => `${X(isXY ? r[1] : r[0]).toFixed(1)},${Y(r[ci + 1]).toFixed(1)}`).join(" ");
    s += `<polyline points="${pts}" fill="none" stroke="${colors[ci % colors.length]}" stroke-width="1.4" opacity="0.9"/>`;
    s += `<text x="${W - m.r}" y="${m.t + 14 + ci * 14}" text-anchor="end" fill="${colors[ci % colors.length]}">${esc(d.cols[ci + 1])}</text>`;
  });
  s += "</svg>";
  downloadFile(`${(state.rec?.name || "missionviz")}-${p.type}.svg`, new Blob([s], { type: "image/svg+xml" }));
}

export function exportPane(p, fmt) {
  if (fmt === "png" || fmt === "jpg") exportImage(p, fmt);
  else if (fmt === "csv") exportCsv(p);
  else if (fmt === "svg") {
    if (p.type === "plot3d") exportPlot3dSvg(p);
    else exportSvg(p);
  }
}
export { paneRows, exportPlot3dSvg, drawGlobeOverlays };
