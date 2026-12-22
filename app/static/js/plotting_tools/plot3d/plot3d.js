import { state, findTopic, sampleScalar, cssVar, hexToRgba } from '../../state.js';
import { showCtx } from '../../ctxmenu.js';
import { renderViewports } from '../../panes.js';
import { PlottingTool, colorForPane } from '../plotting_tool.js';
const AXIS3 = ["#32d74b", "#448aff", "#ff5252"];

function plot3dPoints(pane) {
  const axes = (pane.axes || []).map((a) => findTopic(a.partId, a.topicName)).filter(Boolean);
  if (axes.length < 3) return null;
  const t0 = axes[0].series.t;
  const filter = state.timeSel && pane.selMode !== "highlight"; // highlight keeps all points (flagged inSel)
  const pts = [];
  for (let i = 0; i < t0.length; i++) {
    const t = t0[i];
    if (filter && (t < state.timeSel.t0 - 1e-9 || t > state.timeSel.t1 + 1e-9)) continue;
    const v = axes.map((ax) => sampleScalar(ax, t));
    if (v.some((x) => x == null || !Number.isFinite(x))) continue;
    pts.push({ t, v, inSel: !state.timeSel || (t >= state.timeSel.t0 - 1e-9 && t <= state.timeSel.t1 + 1e-9) });
  }
  return pts;
}

function buildPlot3dInto(body, pane) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block";
  body.appendChild(canvas);
  pane._canvas3 = canvas;
  pane._rot = pane._rot || { rx: -0.55, ry: 0.65, s: 1 };
  const draw = () => drawPlot3d(pane);
  pane._draw3d = draw;
  let drag = null;
  canvas.addEventListener("mousedown", (e) => {
    drag = { x: e.clientX, y: e.clientY, rx: pane._rot.rx, ry: pane._rot.ry };
  });
  window.addEventListener("mousemove", (e) => {
    if (!drag || !pane._canvas3) return;
    pane._rot.ry = drag.ry + (e.clientX - drag.x) * 0.01;
    pane._rot.rx = drag.rx + (e.clientY - drag.y) * 0.01;
    draw();
  });
  window.addEventListener("mouseup", () => (drag = null));
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    pane._rot.s *= e.deltaY > 0 ? 0.9 : 1.1;
    draw();
  }, { passive: false });
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const items = [{ info: true, head: true, label: "3D plot — drop order = axis 1 green, 2 blue, 3 red" }];
    (pane.axes || []).forEach((a, i) =>
      items.push({ label: `Remove axis ${i + 1}: ${a.partId}/${a.topicName}`, action: () => { pane.axes.splice(i, 1); renderViewports(); } })
    );
    items.push({ sep: true }, { label: "Clear all axes", action: () => { pane.axes = []; renderViewports(); } });
    showCtx(e.clientX, e.clientY, [items]);
  });
  const ro = new ResizeObserver(() => draw());
  ro.observe(body);
  pane._ro3 = ro;
  draw();
}

function drawPlot3d(pane) {
  const canvas = pane._canvas3;
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !H) return;
  if (canvas.width !== Math.round(W * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = cssVar("--panel", "#fff");
  ctx.fillRect(0, 0, W, H);
  // legend: axis order colors
  ctx.font = "11px sans-serif";
  (pane.axes || []).forEach((a, i) => {
    ctx.fillStyle = AXIS3[i];
    ctx.fillText(`${i + 1}· ${a.partId}/${a.topicName}`, 8, 15 + i * 14);
  });
  if ((pane.axes || []).length < 3) {
    ctx.fillStyle = cssVar("--dim", "#888");
    ctx.fillText(
      `Drop ${3 - (pane.axes || []).length} more numeric topic(s) onto this pane to build the 3D plot`,
      8, H / 2 - 6
    );
    ctx.fillText("order = axis 1 green · 2 blue · 3 red (NED-style); binary/text topics are rejected", 8, H / 2 + 10);
    return;
  }
  const pts = plot3dPoints(pane);
  if (!pts || !pts.length) {
    ctx.fillStyle = cssVar("--dim", "#888");
    ctx.fillText("no data points in the current time selection", 8, H / 2);
    return;
  }
  // axis limits: fixed values from pane.limits3 when not auto, else data range
  const L3 = pane.limits3 || [];
  const mins = [0, 1, 2].map((i) => {
    const l = L3[i];
    return l && !l.auto && l.min !== undefined ? l.min : Math.min(...pts.map((p) => p.v[i]));
  });
  const maxs = [0, 1, 2].map((i) => {
    const l = L3[i];
    return l && !l.auto && l.max !== undefined ? l.max : Math.max(...pts.map((p) => p.v[i]));
  });
  const norm = pts.map((p) => ({
    t: p.t,
    inSel: p.inSel,
    v: p.v.map((x, i) => (maxs[i] - mins[i] < 1e-12 ? 0.5 : (x - mins[i]) / (maxs[i] - mins[i]) - 0.5)),
  }));
  const highlight = pane.selMode === "highlight" && state.timeSel;
  const { rx, ry, s } = pane._rot;
  const cy = Math.cos(ry), sy = Math.sin(ry), cx = Math.cos(rx), sx = Math.sin(rx);
  const f = 3.2;
  const proj = (v) => {
    const x1 = v[0] * cy + v[2] * sy;
    let z = -v[0] * sy + v[2] * cy;
    const y1 = v[1] * cx - z * sx;
    z = v[1] * sx + z * cx;
    const k = (f / (f - z)) * s * Math.min(W, H) * 0.42;
    return [W / 2 + x1 * k, H / 2 - y1 * k, z];
  };
  // unit-cube edges colored by axis direction (x green, y blue, z red)
  const cIdx = (x, y, z) => (x + 0.5) * 4 + (y + 0.5) * 2 + (z + 0.5);
  ctx.lineWidth = 1;
  for (const axis of [0, 1, 2]) {
    ctx.strokeStyle = hexToRgba(AXIS3[axis], 0.35);
    for (const a of [-0.5, 0.5]) for (const b of [-0.5, 0.5]) {
      const p0 = [0, 0, 0];
      p0[(axis + 1) % 3] = a;
      p0[(axis + 2) % 3] = b;
      p0[axis] = -0.5;
      const p1 = p0.slice();
      p1[axis] = 0.5;
      const q0 = proj(p0), q1 = proj(p1);
      ctx.beginPath();
      ctx.moveTo(q0[0], q0[1]);
      ctx.lineTo(q1[0], q1[1]);
      ctx.stroke();
    }
  }
  // axis arrows from the center + labels (Matplotlib 3D style)
  ctx.font = "bold 11px sans-serif";
  for (const [axis, col] of [[0, AXIS3[0]], [1, AXIS3[1]], [2, AXIS3[2]]]) {
    const aInfo = pane.axes && pane.axes[axis];
    const label = aInfo ? `${axis + 1}: ${aInfo.topicName}` : `Axis ${axis + 1}`;
    const minVal = mins[axis];
    const maxVal = maxs[axis];
    const midVal = (minVal + maxVal) / 2;

    const d = [0, 0, 0];
    d[axis] = 0.62;
    const q0 = proj([0, 0, 0]), q1 = proj(d);
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(q0[0], q0[1]);
    ctx.lineTo(q1[0], q1[1]);
    ctx.stroke();

    // Matplotlib axis label and ticks
    ctx.font = "bold 11px sans-serif";
    ctx.fillText(label, q1[0] + 4, q1[1] + 4);

    // Ticks at min, mid, max
    for (const [tFrac, tVal] of [[-0.5, minVal], [0, midVal], [0.5, maxVal]]) {
      const pTick = [0, 0, 0];
      pTick[axis] = tFrac;
      const qT = proj(pTick);
      ctx.fillStyle = col;
      ctx.fillRect(qT[0] - 1.5, qT[1] - 1.5, 3, 3);
      
      ctx.fillStyle = cssVar("--dim", "#888");
      ctx.font = "9px monospace";
      const valStr = Math.abs(tVal) >= 1000 || (Math.abs(tVal) < 0.01 && tVal !== 0) ? tVal.toExponential(1) : tVal.toFixed(1);
      ctx.fillText(valStr, qT[0] + 6, qT[1] + 6);
    }
  }
  // trajectory line in time order
  ctx.strokeStyle = cssVar("--dim", "#888");
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 1;
  ctx.beginPath();
  norm.forEach((p, i) => {
    const q = proj(p.v);
    if (i === 0) ctx.moveTo(q[0], q[1]);
    else ctx.lineTo(q[0], q[1]);
  });
  ctx.stroke();
  ctx.globalAlpha = 1;
  // data points, far to near; current-time point highlighted
  const accent = cssVar("--accent", "#2563eb");
  let cur = null, curD = Infinity;
  for (const p of norm) {
    const d = Math.abs(p.t - (state.currentT || 0));
    if (d < curD) { curD = d; cur = p; }
  }
  for (const p of [...norm].sort((a, b) => proj(b.v)[2] - proj(a.v)[2])) {
    const q = proj(p.v);
    // highlight mode: points outside the selected period are dimmed
    ctx.globalAlpha = highlight && !p.inSel ? 0.15 : 1;
    // value-based coloring overrides the accent when pane.colorBy is set
    ctx.fillStyle = highlight && !p.inSel ? cssVar("--dim", "#888") : colorForPane(pane, p.t) || accent;
    ctx.beginPath();
    ctx.arc(q[0], q[1], 2.2, 0, 7);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  // segment name when the selection came from a segment (highlight mode)
  if (highlight && state.timeSel && state.timeSel.name) {
    ctx.fillStyle = cssVar("--accent", "#2563eb");
    ctx.font = "bold 11px sans-serif";
    ctx.fillText(state.timeSel.name, 8, H - 8);
  }
  // event markers: ring the plotted point nearest each event time, in the kind's
  // color, and LABEL it with the event name
  if (pane.showEvents && state.rec) {
    ctx.font = "10px sans-serif";
    for (const ev of state.rec.events) {
      let best = null, bd = Infinity;
      for (const p of norm) {
        const d = Math.abs(p.t - ev.t);
        if (d < bd) { bd = d; best = p; }
      }
      if (!best) continue;
      const q = proj(best.v);
      const st = state.evStyle[ev.kind] || { color: "#888" };
      ctx.strokeStyle = st.color;
      ctx.fillStyle = st.color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(q[0], q[1], 6, 0, 7);
      ctx.stroke();
      ctx.fillText(ev.name || ev.kind || "event", q[0] + 9, q[1] - 7);
    }
  }
  if (cur) {
    const q = proj(cur.v);
    ctx.strokeStyle = cssVar("--danger", "#dc2626");
    ctx.fillStyle = cssVar("--danger", "#dc2626");
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(q[0], q[1], 5.5, 0, 7);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(q[0], q[1], 2, 0, 7);
    ctx.fill();
  }
}

// ---------------- clock ----------------
// clock bounds = the selected period if any, else the full recording;
// range/multiplier follow the playback mode. This is what makes looping

// ---------------- Plot3DTool: this plot type's tool class ----------------
// Owns its rendering AND its settings UI (props) — settings.js only dispatches.

function limitsHtml3D(p) {
  p.limits3 = p.limits3 || [0, 1, 2].map(() => ({ auto: true, min: undefined, max: undefined }));
  let h = `<div class="prop-head">Axis limits</div>`;
  for (let i = 0; i < 3; i++) {
    const l = p.limits3[i] || (p.limits3[i] = { auto: true, min: undefined, max: undefined });
    const auto = l.auto !== false;
    h +=
      `<div class="prop-row"><span class="k" style="color:${AXIS3[i]};width:auto;flex:0 0 auto">axis ${i + 1} min/max</span>` +
      `<label class="chk"><input type="checkbox" data-lim3-auto="${i}" ${auto ? "checked" : ""}> auto</label>` +
      `<input type="number" step="any" class="prop-input lim" data-lim3-min="${i}" placeholder="min" value="${l.min ?? ""}" ${auto ? "disabled" : ""}>` +
      `<input type="number" step="any" class="prop-input lim" data-lim3-max="${i}" placeholder="max" value="${l.max ?? ""}" ${auto ? "disabled" : ""}></div>`;
  }
  return h;
}
function wireLimits3D(el, p) {
  el.querySelectorAll("[data-lim3-auto],[data-lim3-min],[data-lim3-max]").forEach((x) =>
    x.addEventListener("change", () => {
      el.querySelectorAll("[data-lim3-auto]").forEach((c) => {
        const i = +c.dataset.lim3Auto;
        const l = (p.limits3[i] = p.limits3[i] || {});
        l.auto = c.checked;
        l.min = parseFloat(el.querySelector(`[data-lim3-min="${i}"]`)?.value);
        l.max = parseFloat(el.querySelector(`[data-lim3-max="${i}"]`)?.value);
        el.querySelector(`[data-lim3-min="${i}"]`).disabled = c.checked;
        el.querySelector(`[data-lim3-max="${i}"]`).disabled = c.checked;
      });
      renderViewports();
    })
  );
}

function renderPlot3DProps(el, p) {
  el.innerHTML =
    `<div class="prop-head">3D plot — axes in drop order</div>` +
    (p.axes || [])
      .map(
        (a, i) =>
          `<div class="prop-row"><span class="k" style="color:${AXIS3[i]};width:auto;flex:0 0 auto">axis ${i + 1}</span>` +
          `<span class="v" title="${a.partId}/${a.topicName}">${a.partId}/${a.topicName}</span>` +
          `<button class="mini" data-rm="${i}" title="remove this axis">✕</button></div>`
      )
      .join("") +
    new PlottingTool(p).viewOptionsHtml(p) +
    limitsHtml3D(p) +
    `<div class="hint">Drop numeric topics onto the 3D pane to add axes (max 3, order = green/blue/red). Drag to rotate, wheel zooms, right-click the view to remove an axis.</div>`;
  el.querySelectorAll("[data-rm]").forEach((b) =>
    b.addEventListener("click", () => {
      p.axes.splice(+b.dataset.rm, 1);
      renderViewports();
    })
  );
  new PlottingTool(p).wireViewOptions(el, p);
  wireLimits3D(el, p);
}

export class Plot3DTool extends PlottingTool {
  render(body) {
    buildPlot3dInto(body, this.pane);
  }
  update(t) {
    const p = this.pane;
    if (p._draw3d && Math.abs(t - (p._lastT ?? -1)) > 0.05) {
      p._lastT = t;
      p._draw3d();
    }
  }
  props(el) {
    renderPlot3DProps(el, this.pane);
  }
}

export { AXIS3, plot3dPoints, buildPlot3dInto, drawPlot3d };
