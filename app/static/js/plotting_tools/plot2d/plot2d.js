import { state, findTopic, topicKey, topicColor, topicUnitsStr, sampleIndexAt, cssVar, hexToRgba, isPositionTopic, visibleEvents, eventKey } from '../../state.js';
import { seek } from '../../clock.js';
import { showCtx } from '../../ctxmenu.js';
import { renderViewports, closePane } from '../../panes.js';
import { PlottingTool, colorForPane, colorRangeOf, driverTitleOf } from '../plotting_tool.js';
import { colorLegendPrimitives } from '../colormap.js';
import { drawPrimitives } from '../scene.js';
import { saveOverride } from '../../settings.js';
import { arrowPath, diamondPoints, boxEdgeAnchor, arrangeLabels, darkenColor } from '../../labelarrow.js';
const cursorPlugin = {
  id: "cursor",
  afterDraw(chart) {
    if (state.currentT == null || !chart.scales.x || !chart.chartArea) return;
    const { ctx, chartArea } = chart;
    const ring = cssVar("--panel", "#fff");
    ctx.save();
    if (chart.$pane && chart.$pane.mode === "xy") {
      // X-vs-Y plot: no time axis — highlight the point at the current time instead
      for (const ds of chart.data.datasets) {
        if (ds.hidden || !ds.data.length) continue;
        const pts = ds.data;
        let best = -1, bestD = Infinity;
        for (let i = 0; i < pts.length; i++) {
          const d = Math.abs((pts[i].t ?? pts[i].x) - state.currentT);
          if (d < bestD) { bestD = d; best = i; }
        }
        if (best < 0) continue;
        const px = chart.scales.x.getPixelForValue(pts[best].x);
        const py = chart.scales[ds.yAxisID || "y"].getPixelForValue(pts[best].y);
        if (px == null || py == null) continue;
        ctx.beginPath();
        ctx.arc(px, py, 5, 0, 7);
        ctx.fillStyle = ds.borderColor;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = ring;
        ctx.stroke();
      }
      ctx.restore();
      return;
    }
    const x = chart.scales.x.getPixelForValue(state.currentT);
    if (x == null) { ctx.restore(); return; }
    ctx.strokeStyle = cssVar("--danger", "#dc2626");
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, chartArea.top);
    ctx.lineTo(x, chartArea.bottom);
    ctx.stroke();
    // current-data point on every visible curve at the selected time
    for (const ds of chart.data.datasets) {
      if (ds.hidden || !ds.data.length) continue;
      const pts = ds.data;
      let lo = 0, hi = pts.length - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (pts[m].x <= state.currentT) lo = m; else hi = m;
      }
      const i = Math.abs(pts[lo].x - state.currentT) <= Math.abs(pts[hi].x - state.currentT) ? lo : hi;
      const px = chart.scales.x.getPixelForValue(pts[i].x);
      const py = chart.scales[ds.yAxisID || "y"].getPixelForValue(pts[i].y);
      if (px == null || py == null) continue;
      ctx.beginPath();
      ctx.arc(px, py, 4.5, 0, 7);
      ctx.fillStyle = ds.borderColor;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = ring;
      ctx.stroke();
    }
    ctx.restore();
  },
};

// overlay drawn on top of the plot: the selected period (shaded, with the segment
// name when the selection came from a segment) when the pane is in "highlight"
// mode, plus event markers (vertical lines vs time, or rings on the nearest point
// in X-vs-Y mode) when pane.showEvents is on
const overlayPlugin = {
  id: "paneOverlay",
  afterDraw(chart) {
    const pane = chart.$pane;
    if (!pane || !chart.scales.x || !chart.chartArea) return;
    const x = chart.scales.x;
    const { ctx, chartArea } = chart;
    const accent = cssVar("--accent", "#2563eb");
    if (state.timeSel && pane.selMode === "highlight" && pane.mode !== "xy") {
      const x0 = x.getPixelForValue(state.timeSel.t0);
      const x1 = x.getPixelForValue(state.timeSel.t1);
      if (x0 != null && x1 != null && x1 > x0) {
        ctx.save();
        ctx.fillStyle = hexToRgba(accent, 0.13);
        ctx.fillRect(x0, chartArea.top, x1 - x0, chartArea.bottom - chartArea.top);
        ctx.strokeStyle = hexToRgba(accent, 0.5);
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(x0, chartArea.top, x1 - x0, chartArea.bottom - chartArea.top);
        ctx.setLineDash([]);
        if (state.timeSel.name) {
          ctx.fillStyle = accent;
          ctx.font = "bold 11px sans-serif";
          ctx.fillText(state.timeSel.name, x0 + 5, chartArea.top + 13);
        }
        ctx.restore();
      }
    }
    if (pane.showEvents && state.rec) {
      const evs = visibleEvents(state.rec.events, pane.evSel ?? null);
      if (pane.mode === "xy") {
        // X-vs-Y has no time axis: ring the plotted point nearest each event time
        for (const ds of chart.data.datasets) {
          for (const ev of evs) {
            let best = null, bd = Infinity;
            for (const p of ds.data) {
              const d = Math.abs((p.t ?? p.x) - ev.t);
              if (d < bd) { bd = d; best = p; }
            }
            if (!best) continue;
            const px = x.getPixelForValue(best.x);
            const py = chart.scales[ds.yAxisID || "y"].getPixelForValue(best.y);
            if (px == null || py == null) continue;
            const st = state.evStyle[ev.kind] || { color: "#888" };
            ctx.save();
            ctx.strokeStyle = st.color;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(px, py, 6, 0, 7);
            ctx.stroke();
            ctx.restore();
          }
        }
      } else if (pane.evBars) {
        // Horizontal-bars display: every selected event gets a named bar in
        // its timebar kind color, auto-arranged in rows at the top of the
        // chart so bars never stack on each other; a label-style arrow
        // (H/V/45° segments, diamond tip) ties each bar to its exact time.
        const ox = chartArea.left, oy = chartArea.top;
        const items = [];
        for (const ev of evs) {
          const px = x.getPixelForValue(ev.t);
          if (px == null || px < chartArea.left - 2 || px > chartArea.right + 2) continue;
          const st = state.evStyle[ev.kind] || { color: "#888" };
          const name = ev.name || ev.kind || "event";
          ctx.save();
          ctx.font = "bold 10px sans-serif";
          const w = Math.ceil(ctx.measureText(name).width) + 12;
          ctx.restore();
          const h = 15;
          items.push({
            key: eventKey(ev), name, color: st.color, w, h,
            x: px - ox - w / 2, y: 2, tipX: px - ox, tipY: 1,
          });
        }
        // arrange in chart-area-local coordinates so bars stay inside the plot;
        // extended ring distances so dense clusters find free rows (no stacking)
        const placed = arrangeLabels(items, {
          width: chartArea.width, height: chartArea.height, pad: 2,
          distances: [26, 52, 88, 130, 180, 240, 310, 390, 480],
        });
        for (const it of items) {
          const pos = placed.get(it.key) || { x: it.x, y: it.y };
          const lx = ox + Math.max(1, Math.min(chartArea.width - it.w - 1, pos.x));
          const ly = oy + Math.max(1, Math.min(chartArea.height - it.h - 1, pos.y));
          const tipX = ox + it.tipX, tipY = oy + it.tipY;
          ctx.save();
          // arrow from the bar edge to the exact event time (like the labels)
          const [ax, ay] = boxEdgeAnchor(lx, ly, it.w, it.h, tipX, tipY);
          const pts = arrowPath(ax, ay, tipX, tipY);
          ctx.strokeStyle = it.color;
          ctx.globalAlpha = 0.9;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
          ctx.stroke();
          // diamond at the tip
          ctx.globalAlpha = 1;
          ctx.fillStyle = it.color;
          const d = diamondPoints(tipX, tipY, 3.5);
          ctx.beginPath();
          ctx.moveTo(d[0][0], d[0][1]);
          for (let i = 1; i < d.length; i++) ctx.lineTo(d[i][0], d[i][1]);
          ctx.closePath();
          ctx.fill();
          // the bar: kind color, darker outline, white bold name
          ctx.globalAlpha = 0.85;
          ctx.fillStyle = it.color;
          ctx.fillRect(lx, ly, it.w, it.h);
          ctx.globalAlpha = 1;
          ctx.strokeStyle = darkenColor(it.color, 0.45);
          ctx.lineWidth = 1;
          ctx.strokeRect(lx + 0.5, ly + 0.5, it.w - 1, it.h - 1);
          ctx.fillStyle = "#ffffff";
          ctx.font = "bold 10px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(it.name, lx + it.w / 2, ly + it.h / 2 + 0.5);
          ctx.restore();
        }
      } else {
        let k = 0;
        for (const ev of evs) {
          const px = x.getPixelForValue(ev.t);
          if (px == null || px < chartArea.left - 2 || px > chartArea.right + 2) continue;
          const st = state.evStyle[ev.kind] || { color: "#888" };
          ctx.save();
          ctx.strokeStyle = st.color;
          ctx.globalAlpha = 0.75;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(px, chartArea.top);
          ctx.lineTo(px, chartArea.bottom);
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.fillStyle = st.color;
          ctx.font = "10px sans-serif";
          ctx.fillText(ev.name, px + 3, chartArea.top + 10 + (k++ % 4) * 12);
          ctx.restore();
        }
      }
    }
  },
};

// ParaView-style scalar bar, drawn in the reserved right margin. The same
// primitive descriptors are used by the 3D canvas and vector SVG renderer.
const colorbarPlugin = {
  id: "colorbar",
  afterDraw(chart) {
    const pane = chart.$pane;
    if (!pane?.colorBy || pane.colorBy.showLegend === false) return;
    const W = chart.width, H = chart.height;
    if (!W || !H) return;
    const height = Math.max(64, Math.min(170, H - 150));
    const primitives = colorLegendPrimitives({
      x: W - 100,
      y: (H - height) / 2 + 12,
      width: 12,
      height,
      range: colorRangeOf(pane),
      config: pane.colorBy,
      title: driverTitleOf(pane),
      textColor: cssVar("--dim", "#6b7280"),
      borderColor: cssVar("--line", "#d8dce2"),
    });
    drawPrimitives(chart.ctx, primitives);
  },
};

// apply pane.limits ({x:{auto,min,max}, y:{...}, y1:{...}}): fixed min/max when not auto
function applyLimits(chart, pane) {
  const L = pane.limits || {};
  for (const ax of ["x", "y", "y1"]) {
    const sc = chart.options.scales[ax];
    if (!sc) continue;
    const l = L[ax];
    if (l && !l.auto && l.min !== undefined && l.max !== undefined) {
      sc.min = l.min;
      sc.max = l.max;
    } else if (ax === "x" && pane.mode !== "xy" && state.timeSel && pane.selMode === "filter") {
      sc.min = state.timeSel.t0;
      sc.max = state.timeSel.t1;
    } else {
      sc.min = undefined;
      sc.max = undefined;
    }
  }
}

// one dataset per pane.series entry; a selected period restricts the data shown.
// pane.mode === "xy": two selected topics plotted against each other — x = topic X
// values, y = topic Y sampled at X's timestamps (each point keeps its t for seek).
function xyLabel(s) {
  return `${s.partId}/${s.topicName}${s.comp ? ":" + s.comp : ""}`;
}
function plotDatasets(pane) {
  const out = [];
  if (pane.mode === "xy" && pane.xy) {
    const X = findTopic(pane.xy.x.partId, pane.xy.x.topicName);
    const Y = findTopic(pane.xy.y.partId, pane.xy.y.topicName);
    if (!X || !Y || !X.series || !Y.series) return out;
    const xArr = pane.xy.x.comp ? X.series[pane.xy.x.comp] : X.series.v;
    const yArr = pane.xy.y.comp ? Y.series[pane.xy.y.comp] : Y.series.v;
    if (!xArr || !yArr) return out;
    const data = [];
    for (let i = 0; i < X.series.t.length; i++) {
      const t = X.series.t[i];
      if (state.timeSel && pane.selMode !== "highlight" && (t < state.timeSel.t0 - 1e-9 || t > state.timeSel.t1 + 1e-9)) continue;
      const j = sampleIndexAt(Y, t);
      if (j < 0) continue;
      data.push({ x: xArr[i], y: yArr[j], t });
    }
    const color = topicColor(pane.xy.y.partId, pane.xy.y.topicName);
    out.push({
      label: `${xyLabel(pane.xy.y)}  vs  ${xyLabel(pane.xy.x)}`,
      data,
      borderColor: color,
      backgroundColor: color,
      borderWidth: 1.5,
      pointRadius: pane.showPoints === false && !pane.colorBy ? 0 : 2.5,
      pointHoverRadius: 5,
      tension: 0.1,
      stepped: false,
      yAxisID: "y",
    });
    if (pane.colorBy) {
      const cols = data.map((d) => colorForPane(pane, d.t ?? d.x) || color);
      out[0].pointBackgroundColor = cols;
      out[0].pointBorderColor = cols;
    }
    return out;
  }
  for (const s of pane.series || []) {
    const topic = findTopic(s.partId, s.topicName);
    if (!topic || (!isPositionTopic(topic) && topic.type !== "scalar")) continue; // text/TF/vector topics are not scalar curves
    if (topic.type === "scalar" && (topic.series.v || []).some((x) => typeof x !== "number")) continue;
    const key = topicKey(s.partId, s.topicName);
    const color = topicColor(s.partId, s.topicName);
    const ser = topic.series;
    let arr, label;
    if (isPositionTopic(topic)) {
      arr = s.comp === "lat" ? ser.lat : s.comp === "lon" ? ser.lon : ser.alt;
      label = `${s.partId}/${topic.name}:${s.comp || "alt"} (${s.comp === "lat" || s.comp === "lon" ? "deg" : "m"})`;
    } else {
      arr = ser.v;
      label = `${s.partId}/${topic.name} (${topicUnitsStr(topic, key)})`;
    }
    let data = ser.t.map((tv, i) => ({ x: tv, y: arr[i] }));
    // selMode "filter" restricts the data to the selected period; "highlight" keeps
    // everything and the overlay plugin shades the selection instead
    if (state.timeSel && pane.selMode !== "highlight")
      data = data.filter((d) => d.x >= state.timeSel.t0 - 1e-9 && d.x <= state.timeSel.t1 + 1e-9);
    out.push({
      label,
      hidden: !!s.hidden,
      data,
      borderColor: color,
      backgroundColor: color,
      borderWidth: 1.5,
      pointRadius: pane.showPoints === false && !pane.colorBy ? 0 : 2.5, // data points visible in the plot
      pointHoverRadius: 5,
      tension: 0.1,
      // sparse/step topics (sample only on change) render as a step line
      stepped: topic.interp === "step" || topic.const ? "before" : false,
      yAxisID: s.axis || "y",
    });
  }
  // value-based point coloring: each point gets the LUT color of the driver topic
  // at that point's time (driver sampled at d.t, or d.x in time mode)
  if (pane.colorBy) {
    for (const ds of out) {
      const cols = ds.data.map((d) => colorForPane(pane, d.t ?? d.x) || ds.borderColor);
      ds.pointBackgroundColor = cols;
      ds.pointBorderColor = cols;
    }
  }
  return out;
}

function buildPlotInto(body, pane) {
  if (typeof Chart === "undefined") {
    body.textContent = "Chart.js failed to load";
    return;
  }
  const canvas = document.createElement("canvas");
  body.appendChild(canvas);
  const text = cssVar("--text", "#1f2328");
  const dim = cssVar("--dim", "#6b7280");
  const line = cssVar("--line", "#d8dce2");
  const isXY = pane.mode === "xy" && pane.xy;
  const xTitle = isXY ? xyLabel(pane.xy.x) : "t (s)";
  pane._mk = () => plotDatasets(pane);
  pane.chart = new Chart(canvas, {
    type: "line",
    data: { datasets: pane._mk() },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { right: pane.colorBy && pane.colorBy.showLegend !== false ? 122 : 0 } },
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { labels: { color: text, boxWidth: 12 } } },
      scales: {
        x: {
          type: "linear",
          title: { display: true, text: xTitle, color: dim },
          ticks: { color: dim },
          grid: { color: line },
        },
        y: { ticks: { color: dim }, grid: { color: line }, title: { display: isXY, text: isXY ? xyLabel(pane.xy.y) : undefined, color: dim } },
        y1: {
          display: pane._mk().some((d) => d.yAxisID === "y1"),
          position: "right",
          grid: { drawOnChartArea: false, color: line },
          ticks: { color: dim },
          title: { display: true, text: "y2", color: dim },
        },
      },
      onClick: (evt, _els, chart) => {
        const v = chart.scales.x.getValueForPixel(evt.x);
        if (v == null) return;
        if (isXY) {
          // X-vs-Y: click seeks to the time of the nearest point
          let best = null, bestD = Infinity;
          for (const ds of chart.data.datasets) {
            for (const p of ds.data) {
              const d = Math.abs(p.x - v);
              if (d < bestD) { bestD = d; best = p; }
            }
          }
          if (best && best.t != null) seek(best.t);
        } else {
          seek(v);
        }
      },
    },
    plugins: [cursorPlugin, overlayPlugin, colorbarPlugin],
  });
  pane.chart.$pane = pane;
  applyLimits(pane.chart, pane);
  pane.chart.update("none");
  // right-click a curve → remove it / move it to the other y-axis
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const chart = pane.chart;
    if (!chart || !chart.chartArea || !chart.scales.x) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const tx = chart.scales.x.getValueForPixel(px);
    if (tx == null) return;
    // nearest visible dataset at that x (by vertical pixel distance)
    let best = -1;
    let bestD = 30;
    chart.data.datasets.forEach((ds, i) => {
      if (ds.hidden) return;
      const pts = ds.data;
      if (!pts.length) return;
      let lo = 0, hi = pts.length - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (pts[m].x <= tx) lo = m; else hi = m;
      }
      for (const k of [lo, hi]) {
        if (k < 0 || k >= pts.length) continue;
        const ypix = chart.scales[ds.yAxisID || "y"].getPixelForValue(pts[k].y);
        const d = Math.abs(ypix - py);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    });
    if (best < 0) return;
    const idx = best;
    const ds = chart.data.datasets[idx];
    const s = (pane.series || [])[idx];
    if (pane.mode === "xy") {
      showCtx(e.clientX, e.clientY, [
        [
          { info: true, head: true, label: ds.label },
          { label: "Close this X-vs-Y plot", action: () => closePane(pane) },
        ],
      ]);
      return;
    }
    showCtx(e.clientX, e.clientY, [
      [
        { info: true, head: true, label: ds.label },
        { label: "Remove curve", action: () => { pane.series.splice(idx, 1); renderViewports(); } },
        {
          label: ds.yAxisID === "y1" ? "Move to left axis (y)" : "Move to right axis (y2)",
          action: () => { if (s) s.axis = ds.yAxisID === "y1" ? "y" : "y1"; renderViewports(); },
        },
      ],
    ]);
  });
}

// re-filter/re-color plot data without rebuilding the pane (called on selection change)
function rebuildPlotData(p) {
  if (!p.chart || !p._mk) return;
  p.chart.data.datasets = p._mk();
  p.chart.options.scales.y1.display = p.chart.data.datasets.some((d) => d.yAxisID === "y1");
  applyLimits(p.chart, p);
  p.chart.update("none");
}

function refreshChartTheme() {
  const text = cssVar("--text", "#1f2328");
  const dim = cssVar("--dim", "#6b7280");
  const line = cssVar("--line", "#d8dce2");
  for (const p of state.panes) {
    if (!p.chart) continue;
    p.chart.options.plugins.legend.labels.color = text;
    p.chart.options.scales.x.title.color = dim;
    p.chart.options.scales.x.ticks.color = dim;
    p.chart.options.scales.x.grid.color = line;
    p.chart.options.scales.y.ticks.color = dim;
    p.chart.options.scales.y.grid.color = line;
    if (p.chart.options.scales.y1) {
      p.chart.options.scales.y1.ticks.color = dim;
      p.chart.options.scales.y1.title.color = dim;
      p.chart.options.scales.y1.grid.color = line;
    }
    p.chart.update("none");
  }
}

// ---------------- 3D plot pane: 3 numeric topics dropped in order ----------------

// ---------------- Plot2DTool: this plot type's tool class ----------------
// Owns its rendering AND its settings UI (props) — settings.js only dispatches.

function limitsHtml2D(p) {
  p.limits = p.limits || {};
  let h = `<div class="prop-head">Axis limits</div>`;
  for (const ax of ["x", "y", "y1"]) {
    const l = p.limits[ax] || (p.limits[ax] = { auto: true, min: undefined, max: undefined });
    const auto = l.auto !== false;
    h +=
      `<div class="prop-row"><span class="k">${ax === "y1" ? "y2" : ax} min/max</span>` +
      `<label class="chk"><input type="checkbox" data-lim-auto="${ax}" ${auto ? "checked" : ""}> auto</label>` +
      `<input type="number" step="any" class="prop-input lim" data-lim-min="${ax}" placeholder="min" value="${l.min ?? ""}" ${auto ? "disabled" : ""}>` +
      `<input type="number" step="any" class="prop-input lim" data-lim-max="${ax}" placeholder="max" value="${l.max ?? ""}" ${auto ? "disabled" : ""}></div>`;
  }
  return h;
}
function wireLimits2D(el, p) {
  el.querySelectorAll("[data-lim-auto],[data-lim-min],[data-lim-max]").forEach((x) =>
    x.addEventListener("change", () => {
      el.querySelectorAll("[data-lim-auto]").forEach((c) => {
        const ax = c.dataset.limAuto;
        const l = (p.limits[ax] = p.limits[ax] || {});
        l.auto = c.checked;
        l.min = parseFloat(el.querySelector(`[data-lim-min="${ax}"]`)?.value);
        l.max = parseFloat(el.querySelector(`[data-lim-max="${ax}"]`)?.value);
        el.querySelector(`[data-lim-min="${ax}"]`).disabled = c.checked;
        el.querySelector(`[data-lim-max="${ax}"]`).disabled = c.checked;
      });
      renderViewports();
    })
  );
}

// the settings UI for a 2D plot pane — lives here, in the plot tool's own file
function renderPlot2DProps(el, p) {
  const rows = (p.series || [])
    .map((s, i) => {
      const key = topicKey(s.partId, s.topicName);
      return (
        `<div class="prop-row"><span class="k">curve ${i + 1}</span>` +
        `<input type="color" data-c="${i}" value="${topicColor(s.partId, s.topicName)}" title="curve color">` +
        `<select data-a="${i}" title="y-axis"><option value="y" ${!s.axis || s.axis === "y" ? "selected" : ""}>left y</option><option value="y1" ${s.axis === "y1" ? "selected" : ""}>right y2</option></select>` +
        `<button class="mini" data-rm="${i}" title="remove this curve">✕</button></div>` +
        `<div class="prop-row"><span class="k"></span><span class="v" title="${key}">${s.partId}/${s.topicName}${s.comp ? ":" + s.comp : ""}</span></div>`
      );
    })
    .join("");
  // shared options (export / selection mode / events) come from the PlottingTool base
  el.innerHTML =
    `<div class="prop-head">${plotTitleOf(p) || "plot pane"}</div>` +
    rows +
    `<div class="prop-row"><span class="k">points</span><input type="checkbox" id="pp-points" ${p.showPoints === false ? "" : "checked"} title="show data points on the curves"></div>` +
    new PlottingTool(p).viewOptionsHtml(p) +
    limitsHtml2D(p) +
    new PlottingTool(p).eventTreeHtml(p) +
    `<div class="hint">Right-click a curve in the plot to remove it or move it to the other axis. Click a part/topic row in the timeline to inspect it instead.</div>`;
  el.querySelectorAll('input[type="color"]').forEach((inp) =>
    inp.addEventListener("change", () => {
      const s = p.series[+inp.dataset.c];
      if (s) saveOverride(topicKey(s.partId, s.topicName), { color: inp.target.value });
    })
  );
  el.querySelectorAll("select[data-a]").forEach((sel) =>
    sel.addEventListener("change", () => {
      const s = p.series[+sel.dataset.a];
      if (s) {
        s.axis = sel.value;
        renderViewports();
      }
    })
  );
  el.querySelectorAll("[data-rm]").forEach((b) =>
    b.addEventListener("click", () => {
      p.series.splice(+b.dataset.rm, 1);
      renderViewports();
    })
  );
  const pp = el.querySelector("#pp-points");
  if (pp)
    pp.addEventListener("change", () => {
      p.showPoints = pp.checked;
      renderViewports();
    });
  new PlottingTool(p).wireViewOptions(el, p);
  new PlottingTool(p).wireEventTree(el, p);
  wireLimits2D(el, p);
}
function plotTitleOf(p) {
  if (p.mode === "xy" && p.xy)
    return `${p.xy.y.partId}/${p.xy.y.topicName}${p.xy.y.comp ? ":" + p.xy.y.comp : ""}  vs  ${p.xy.x.partId}/${p.xy.x.topicName}${p.xy.x.comp ? ":" + p.xy.x.comp : ""}`;
  return (p.series || []).map((s) => `${s.partId}/${s.topicName}${s.comp ? ":" + s.comp : ""}`).join("  ");
}

export class Plot2DTool extends PlottingTool {
  render(body) {
    buildPlotInto(body, this.pane);
  }
  update(t) {
    const p = this.pane;
    if (p.chart && Math.abs(t - (p._lastT ?? -1)) > 0.05) {
      p._lastT = t;
      p.chart.update("none");
    }
  }
  props(el) {
    renderPlot2DProps(el, this.pane);
  }
}

export { cursorPlugin, overlayPlugin, colorbarPlugin, plotDatasets, buildPlotInto, rebuildPlotData, refreshChartTheme };
