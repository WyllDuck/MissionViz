// Per-pane export: PNG/JPG for any pane, CSV for plots, a WYSIWYG vector SVG
// for 2D plots (exact canvas-operation recording, see plotting_tools/plot2d/
// canvas_svg.js), and a true current-camera vector SVG for the custom 3D plot.
import { state, findTopic, sampleIndexAt, refLabel, showHint } from "./state.js";
import { plot3dPoints } from "./plotting_tools/plot3d/plot3d.js";
import { sceneToSvg } from "./plotting_tools/scene.js";
import { chartToSvg } from "./plotting_tools/plot2d/canvas_svg.js";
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
//
// Exports are also SUPERSAMPLED: every raster export re-renders at
// EXPORT_SCALE× the on-screen pixel density (a true re-render at the higher
// backing resolution — vector-crisp text/lines, never an upscaled blur), then
// the render state is restored in the same turn. Each renderer has a density
// hook: Chart.js via helpers.retinaScale, Cesium via viewer.resolutionScale,
// the custom 3D plot and the 2D canvas globe via pane._exportScale. The scale
// is capped so very large HiDPI panes cannot exhaust canvas memory.
const EXPORT_SCALE = 2;        // supersample factor on top of the screen density
const MAX_EXPORT_PIXELS = 36e6; // ~6000×6000 cap for the transient canvases

function exportScaleFor(wCss, hCss, dpr) {
  const base = Math.max(1, wCss * hCss * dpr * dpr);
  return Math.max(1, Math.min(EXPORT_SCALE, Math.sqrt(MAX_EXPORT_PIXELS / base)));
}

function exportImage(p, fmt) {
  const base = (state.rec?.name || "missionviz") + "-" + p.type;
  const restore = forceLightTheme();
  const dpr = window.devicePixelRatio || 1;
  let tmp = null;
  let sceneState = null;
  let chartRatio = null;   // Chart.js pixel ratio to restore
  let globeScale = null;   // Cesium resolutionScale to restore
  let hadExportScale = false;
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
    // --- supersample setup: re-render at EXPORT_SCALE× the screen density ---
    let scale = 1;
    if (p.type === "plot" && p.chart) scale = exportScaleFor(p.chart.width, p.chart.height, dpr);
    else if (p.type === "globe" && p.viewer) scale = exportScaleFor(p.viewer.canvas.clientWidth, p.viewer.canvas.clientHeight, dpr);
    else if (p._canvas3) scale = exportScaleFor(p._canvas3.clientWidth, p._canvas3.clientHeight, dpr);
    else if (p._canvasGlobeCanvas) scale = exportScaleFor(p._canvasGlobeCanvas.clientWidth, p._canvasGlobeCanvas.clientHeight, Math.min(2, dpr));
    if (scale > 1.01) {
      if (p.type === "plot" && p.chart && window.Chart?.helpers?.retinaScale) {
        chartRatio = p.chart.currentDevicePixelRatio || dpr;
        Chart.helpers.retinaScale(p.chart, chartRatio * scale);
        p.chart.draw(); // synchronous redraw at the higher backing resolution
      } else if (p.type === "globe" && p.viewer) {
        globeScale = p.viewer.resolutionScale || 1;
        p.viewer.resolutionScale = globeScale * scale;
        p.viewer.resize();
      } else if (p._canvas3 && p._draw3d) {
        hadExportScale = true;
        p._exportScale = scale;
        p._draw3d(); // repaint the 3D scene at the higher backing density
      } else if (p._canvasGlobeDraw) {
        hadExportScale = true;
        p._exportScale = scale; // paneCanvas re-runs _canvasGlobeDraw itself
      }
    }
    const c = paneCanvas(p); // globe: renders the current (now light, hi-res) frame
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
    if (p.type === "globe" && p.viewer) drawGlobeOverlays(x, p, tmp); // labels + NED (scale-aware)
  } finally {
    // restore the render density BEFORE the theme restore redraws at normal
    // density — all in this same turn, so nothing intermediate is painted
    if (chartRatio != null && p.chart && window.Chart?.helpers?.retinaScale) {
      Chart.helpers.retinaScale(p.chart, chartRatio);
      p.chart.update("none");
    }
    if (globeScale != null && p.viewer) {
      p.viewer.resolutionScale = globeScale;
      p.viewer.resize();
    }
    if (hadExportScale) {
      delete p._exportScale;
      if (p._draw3d) p._draw3d();
      else if (p._canvasGlobeDraw) p._canvasGlobeDraw();
    }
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
    tmp.toBlob((b) => b && downloadFile(`${base}.jpg`, b), "image/jpeg", 0.95);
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
      cols: ["t", ...axes.map((a, i) => `axis${i + 1}:${refLabel(a)}`)],
      rows: pts.map((pt) => [pt.t, ...pt.v]),
    };
  }
  if (p.mode === "xy" && p.xy) {
    const ds = p.chart ? p.chart.data.datasets[0] : null;
    const pts = ds ? ds.data : [];
    return {
      cols: ["t", `x:${refLabel(p.xy.x)}`, `y:${refLabel(p.xy.y)}`],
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
    cols.push(refLabel(s));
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

// WYSIWYG 2D vector SVG: record the exact canvas operations of a forced
// synchronous redraw (Chart.js core + cursor/overlay/colorbar plugins) and
// translate them 1:1 to SVG — the export is identical to the on-screen plot:
// same size, axes (incl. dual y), limits/zoom, grid, ticks, titles, legend,
// curve colors/widths/tension/stepped lines, data points, current-time cursor,
// event lines/bars, selection shading, and the ParaView scalar bar.
// Like the PNG/JPG and 3D-SVG exports, colors are light-theme normalized
// (forceLightTheme + synchronous redraw + restore in the same turn); the SVG
// background stays transparent (SVG supports alpha).
function exportPlot2dSvg(p) {
  const chart = p.chart;
  if (!chart || !chart.ctx) {
    showHint("nothing to export — the plot has not rendered yet");
    return;
  }
  const base = (state.rec?.name || "missionviz") + "-plot";
  // Same title text as the on-screen pane header (plotTitle in panes.js).
  const title = p.mode === "xy" && p.xy
    ? `${refLabel(p.xy.y)}  vs  ${refLabel(p.xy.x)}`
    : (p.series || []).map((s) => refLabel(s)).join("  ") || "2D plot";
  const restore = forceLightTheme();
  try {
    // chartToSvg performs the light-theme update + recorded redraw itself
    // (the update must run under its Path2D substitution — Chart.js caches
    // the dataset line geometry there).
    const svg = chartToSvg(chart, { title });
    downloadFile(`${base}.svg`, new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  } finally {
    if (restore) restoreUserTheme(); // same turn: redraw with the user theme
    chart.update("none");
  }
}

export function exportPane(p, fmt) {
  if (fmt === "png" || fmt === "jpg") exportImage(p, fmt);
  else if (fmt === "csv") exportCsv(p);
  else if (fmt === "svg") {
    if (p.type === "plot3d") exportPlot3dSvg(p);
    else if (p.type === "plot") exportPlot2dSvg(p);
    else showHint("SVG export is available for 2D and 3D plots (use PNG/JPG for the globe)");
  }
}
export { paneRows, exportPlot3dSvg, exportPlot2dSvg, drawGlobeOverlays };
