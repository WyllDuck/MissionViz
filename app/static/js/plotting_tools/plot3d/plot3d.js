import { state, findTopic, sampleScalar, cssVar, topicKey, topicUnitsStr, eventKey, visibleEvents, topicLabel, topicRefLabel } from '../../state.js';
import { showCtx } from '../../ctxmenu.js';
import { renderViewports } from '../../panes.js';
import { PlottingTool, colorForPane, colorRangeOf, driverTitleOf } from '../plotting_tool.js';
import { drawPrimitives } from '../scene.js';
import { DEFAULT_ROT3, clampRotation } from './plot3dmath.js';
import { AXIS3, buildPlot3dScene } from './scene3d.js';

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

function axisLabel(pane, index, full = false) {
  const a = (pane.axes || [])[index];
  if (!a) return `Axis ${index + 1}`;
  const topic = findTopic(a.partId, a.topicName);
  const units = topic ? topicUnitsStr(topic, topicKey(a.partId, a.topicName)) : "";
  const unitText = Array.isArray(units) ? units.join(",") : units;
  const name = full ? `${a.partId} · ${topicRefLabel(a.partId, a.topicName)}` : (topic ? topicLabel(topic) : a.topicName);
  return name + (unitText ? ` [${unitText}]` : "");
}

function buildPlot3dInto(body, pane) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block;touch-action:none";
  body.appendChild(canvas);
  pane._canvas3 = canvas;
  pane._rot = clampRotation(pane._rot || pane.rot3 || DEFAULT_ROT3);
  const draw = () => drawPlot3d(pane);
  pane._draw3d = draw;

  // Pointer capture keeps drag rotation inside this canvas and avoids the old
  // leaked window-level mouse listeners on every pane rebuild.
  let drag = null;      // rotation drag
  let labelDrag = null; // event-label drag {id, key, x, y, orig:{dx,dy}}
  // Hit-test the draggable event labels recorded by the last scene build.
  const hitLabel = (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const labels = pane._scene3d?.eventLabels || [];
    for (let i = labels.length - 1; i >= 0; i--) {
      const L = labels[i];
      if (x >= L.x - 3 && x <= L.x + L.w + 3 && y >= L.y - 3 && y <= L.y + L.h + 3) return L;
    }
    return null;
  };
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const L = hitLabel(e);
    if (L) {
      // start from the RENDERED box position so the label tracks the cursor
      // exactly even when auto-arrangement moved it away from its desired spot
      const off = { dx: L.x - L.tipX, dy: L.y - L.tipY };
      labelDrag = { id: e.pointerId, key: L.key, x: e.clientX, y: e.clientY, orig: { ...off } };
    } else {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, rx: pane._rot.rx, ry: pane._rot.ry };
    }
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (labelDrag && e.pointerId === labelDrag.id) {
      if (!pane._canvas3) return;
      pane.evLabelOff = pane.evLabelOff || {};
      // dragging the label moves the text; the H/V/45° arrow re-anchors to it
      pane.evLabelOff[labelDrag.key] = {
        dx: labelDrag.orig.dx + (e.clientX - labelDrag.x),
        dy: labelDrag.orig.dy + (e.clientY - labelDrag.y),
      };
      draw();
      return;
    }
    if (!drag || e.pointerId !== drag.id || !pane._canvas3) return;
    pane._rot = clampRotation({
      ...pane._rot,
      ry: drag.ry + (e.clientX - drag.x) * 0.01,
      rx: drag.rx + (e.clientY - drag.y) * 0.01,
    });
    draw();
  });
  const endDrag = (e) => {
    if (labelDrag && e.pointerId === labelDrag.id) {
      labelDrag = null;
      import('../../tabs.js').then((m) => m.saveTabs()); // persist label offsets in the view config
    }
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    pane._rot = clampRotation({ ...pane._rot, s: pane._rot.s * (e.deltaY > 0 ? 0.9 : 1.1) });
    draw();
  }, { passive: false });
  canvas.addEventListener("dblclick", (e) => {
    const L = hitLabel(e);
    if (L) { // double-click a label: reset its dragged offset
      if (pane.evLabelOff) delete pane.evLabelOff[L.key];
      import('../../tabs.js').then((m) => m.saveTabs());
      draw();
      return;
    }
    pane._rot = { ...DEFAULT_ROT3 };
    draw();
  });
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const items = [{ info: true, head: true, label: "3D plot — X green · Y blue · Z red; drag rotate · wheel zoom · double-click reset · drag event labels to move them" }];
    (pane.axes || []).forEach((a, i) =>
      items.push({ label: `Remove axis ${i + 1}: ${a.partId}/${a.topicName}`, action: () => { pane.axes.splice(i, 1); renderViewports(); } })
    );
    items.push(
      { label: "Reset 3D view", action: () => { pane._rot = { ...DEFAULT_ROT3 }; draw(); } },
      { label: "Reset event label positions", action: () => { pane.evLabelOff = {}; import('../../tabs.js').then((m) => m.saveTabs()); draw(); } },
      { sep: true },
      { label: "Clear all axes", action: () => { pane.axes = []; renderViewports(); } }
    );
    showCtx(e.clientX, e.clientY, [items]);
  });
  const ro = new ResizeObserver(() => draw());
  ro.observe(body);
  pane._ro3 = ro;
  draw();
}

function drawPlot3d(pane) {
  const canvas = pane._canvas3;
  if (!canvas) return null;
  // pane._exportScale is set transiently by the PNG/JPG export to supersample
  // the backing store (restored in the same turn — see exportpane.js)
  const dpr = (window.devicePixelRatio || 1) * (pane._exportScale || 1);
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !H) return null;
  const bw = Math.round(W * dpr), bh = Math.round(H * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const axes = pane.axes || [];
  const rawPoints = axes.length >= 3 ? plot3dPoints(pane) || [] : [];
  const points = rawPoints.map((p) => ({ ...p, color: colorForPane(pane, p.t) || undefined }));
  let message = null;
  if (axes.length < 3) {
    message = [
      `Drop ${3 - axes.length} more numeric topic(s) onto this pane to build the 3D plot`,
      "order = X green · Y blue · Z red · binary/text topics are rejected",
    ];
  } else if (!points.length) message = "no data points in the current time selection";
  const colorBy = pane.colorBy ? {
    config: pane.colorBy,
    range: colorRangeOf(pane),
    title: driverTitleOf(pane),
  } : null;
  const scene = buildPlot3dScene({
    width: W,
    height: H,
    rotation: pane._rot,
    points,
    limits3: pane.limits3 || [],
    labels: [0, 1, 2].map((i) => axisLabel(pane, i)),
    legend: [0, 1, 2].map((i) => axisLabel(pane, i, true)),
    message,
    currentT: state.currentT || 0,
    highlight: pane.selMode === "highlight" && !!state.timeSel,
    timeSel: state.timeSel,
    eventLabelOff: pane.evLabelOff || (pane.evLabelOff = {}),
    // only the events selected in the event tree; each carries its timebar
    // shape + color and a stable key for the draggable label offset
    events: visibleEvents(state.rec?.events || [], pane.evSel ?? null).map((ev) => ({
      ...ev,
      key: eventKey(ev),
      color: state.evStyle[ev.kind]?.color || "#888888",
      shape: state.evStyle[ev.kind]?.shape || "circle",
    })),
    colorBy,
    title: `${state.rec?.name || "MissionViz"} — 3D plot`,
    theme: {
      panel: cssVar("--panel", "#ffffff"),
      panel2: cssVar("--panel2", "#eef1f5"),
      text: cssVar("--text", "#1f2328"),
      dim: cssVar("--dim", "#6b7280"),
      line: cssVar("--line", "#c8cdd4"),
      accent: cssVar("--accent", "#2563eb"),
      danger: cssVar("--danger", "#dc2626"),
    },
  });
  pane._scene3d = scene;
  ctx.fillStyle = scene.background;
  ctx.fillRect(0, 0, W, H);
  drawPrimitives(ctx, scene.primitives);
  return scene;
}

// ---------------- Plot3DTool: rendering and inspector settings ----------------
function limitsHtml3D(p) {
  p.limits3 = p.limits3 || [0, 1, 2].map(() => ({ auto: true, min: undefined, max: undefined }));
  let h = `<div class="prop-head">Axis limits</div>`;
  for (let i = 0; i < 3; i++) {
    const l = p.limits3[i] || (p.limits3[i] = { auto: true, min: undefined, max: undefined });
    const auto = l.auto !== false;
    h +=
      `<div class="prop-row"><span class="k" style="color:${AXIS3[i]};width:auto;flex:0 0 auto" title="${axisLabel(p, i, true)}">axis ${i + 1} min/max</span>` +
      `<label class="chk"><input type="checkbox" data-lim3-auto="${i}" ${auto ? "checked" : ""}> auto</label>` +
      `<input type="number" step="any" class="prop-input lim" data-lim3-min="${i}" placeholder="min" value="${l.min ?? ""}" ${auto ? "disabled" : ""}>` +
      `<input type="number" step="any" class="prop-input lim" data-lim3-max="${i}" placeholder="max" value="${l.max ?? ""}" ${auto ? "disabled" : ""}></div>`;
  }
  return h;
}
function wireLimits3D(el, p) {
  el.querySelectorAll("[data-lim3-auto],[data-lim3-min],[data-lim3-max]").forEach((input) =>
    input.addEventListener("change", () => {
      const autoInput = input.dataset.lim3Auto;
      const minInput = input.dataset.lim3Min;
      const maxInput = input.dataset.lim3Max;
      const i = +(autoInput ?? minInput ?? maxInput);
      const l = (p.limits3[i] = p.limits3[i] || { auto: true });
      if (autoInput !== undefined) l.auto = input.checked;
      else {
        const value = parseFloat(input.value);
        l[minInput !== undefined ? "min" : "max"] = Number.isFinite(value) ? value : undefined;
        l.auto = false;
      }
      if (!l.auto && Number.isFinite(l.min) && Number.isFinite(l.max) && l.max <= l.min) {
        input.setCustomValidity("max must be greater than min");
        input.reportValidity();
        return;
      }
      input.setCustomValidity("");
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
          `<span class="v" title="${a.partId}/${a.topicName}">${axisLabel(p, i, true)}</span>` +
          `<button class="mini" data-rm="${i}" title="remove this axis">✕</button></div>`
      )
      .join("") +
    new PlottingTool(p).viewOptionsHtml(p) +
    limitsHtml3D(p) +
    new PlottingTool(p).eventTreeHtml(p) +
    `<div class="hint">Matplotlib-style cube axes include topic names and units. Drag to rotate, wheel to zoom, double-click to reset. Drag an event label to move it (its arrow follows); double-click the label to reset. SVG export serializes the current projected view as vector geometry.</div>`;
  el.querySelectorAll("[data-rm]").forEach((b) =>
    b.addEventListener("click", () => {
      p.axes.splice(+b.dataset.rm, 1);
      renderViewports();
    })
  );
  new PlottingTool(p).wireViewOptions(el, p);
  wireLimits3D(el, p);
  new PlottingTool(p).wireEventTree(el, p);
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

export { AXIS3, plot3dPoints, axisLabel, buildPlot3dInto, drawPlot3d };
