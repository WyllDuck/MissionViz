// PlottingTool — base class for every view/plot tool (plot2d, plot3d, mapview).
//
// The point of the class: specialist tools never call the backend directly and
// never duplicate shared behavior. They get:
//   - this.api.*            one import path to the server (api.js)
//   - this.pane             the pane object they render into (state.panes entry)
//   - shared settings UI    viewOptionsHtml()/wireViewOptions() below (export
//                           buttons, selection mode, events overlay — subclass
//                           adds axis limits via limitsHtml())
// and they implement:
//   - render(bodyEl)        draw the pane
//   - update(t)             per-tick redraw (optional)
//   - props(el)             the settings/inspector UI for THIS tool, shown when
//                           the pane is selected (settings.js only dispatches)
// NOTE: this module must stay acyclic at eval time (subclasses do
// `class X extends PlottingTool`, which runs at module-eval time), so it only
// statically imports api.js and state.js; renderViewports/exportPane are loaded
// lazily inside the handlers below.
import * as api from "../api.js";
import { state, findTopic, sampleScalar, isNumericTopic, topicKey } from "../state.js";
import { LUT_NAMES, colorAt } from "./colormap.js";

function rerender() {
  return import("../panes.js").then((m) => m.renderViewports());
}
function exportPaneLazy(p, fmt) {
  return import("../exportpane.js").then((m) => m.exportPane(p, fmt));
}

export class PlottingTool {
  constructor(pane) {
    this.pane = pane;
    this.api = api; // single backend import path for all tools
  }
  render(_bodyEl) { throw new Error("PlottingTool.render() not implemented"); }
  update(_t) {}
  props(el) {
    el.innerHTML = `<div class="hint">${this.pane.type} tool has no settings UI</div>`;
  }

  // ---- shared settings UI: export buttons + selection mode + events overlay ----
  viewOptionsHtml(p) {
    const canCsvSvg = p.type === "plot" || p.type === "plot3d";
    let h =
      `<div class="prop-head">Export</div>` +
      `<div class="prop-row"><span class="k">file</span><span class="v">` +
      `<button class="mini" data-exp="png" title="export this view as PNG">PNG</button> ` +
      `<button class="mini" data-exp="jpg" title="export this view as JPG (white background)">JPG</button>` +
      (canCsvSvg ? ` <button class="mini" data-exp="csv" title="export the plotted data as CSV">CSV</button> <button class="mini" data-exp="svg" title="export the plot as SVG">SVG</button>` : "") +
      `</span></div>`;
    if (p.type === "globe") return h + this.colorByHtml(p);
    h +=
      `<div class="prop-head">Data &amp; selection</div>` +
      `<div class="prop-row"><span class="k">selection</span><select id="pp-selmode" title="filter = show only the selected period · highlight = show all data, shade the selection (segment name shown)">` +
      `<option value="filter" ${p.selMode !== "highlight" ? "selected" : ""}>filter to selection</option>` +
      `<option value="highlight" ${p.selMode === "highlight" ? "selected" : ""}>show all + highlight</option></select></div>` +
      `<div class="prop-row"><span class="k">events</span><input type="checkbox" id="pp-events" ${p.showEvents ? "checked" : ""} title="draw event markers on this plot"></div>` +
      this.colorByHtml(p);
    return h;
  }

  // ---- value-based point coloring (ParaView-style LUT), shared by all tools ----
  // pane.colorBy = { topic: "part|name", map: "rainbow", auto: true, min, max } | null
  colorByHtml(p) {
    const cb = p.colorBy || null;
    const topics = [];
    for (const part of state.rec.parts)
      for (const t of part.topics)
        if (t.type === "scalar" && isNumericTopic(t)) topics.push(topicKey(part.id, t.name));
    let h = `<div class="prop-head">Color points by value</div>`;
    h +=
      `<div class="prop-row"><span class="k">driver</span><select id="cb-topic" title="color the points by the values of this topic">` +
      `<option value="" ${!cb ? "selected" : ""}>— off —</option>` +
      topics.map((k) => `<option value="${k}" ${cb && cb.topic === k ? "selected" : ""}>${k}</option>`).join("") +
      `</select></div>`;
    if (cb) {
      const auto = cb.auto !== false;
      h +=
        `<div class="prop-row"><span class="k">scheme</span><select id="cb-map" title="ParaView-style color scheme">` +
        LUT_NAMES.map((m) => `<option value="${m}" ${cb.map === m ? "selected" : ""}>${m}</option>`).join("") +
        `</select></div>` +
        `<div class="prop-row"><span class="k">range</span>` +
        `<label class="chk"><input type="checkbox" id="cb-auto" ${auto ? "checked" : ""} title="adapt min/max to the driver data"> auto</label>` +
        `<input type="number" step="any" class="prop-input lim" id="cb-min" placeholder="min" value="${cb.min ?? ""}" ${auto ? "disabled" : ""}>` +
        `<input type="number" step="any" class="prop-input lim" id="cb-max" placeholder="max" value="${cb.max ?? ""}" ${auto ? "disabled" : ""}></div>`;
    }
    return h;
  }
  wireColorBy(el, p) {
    const sel = el.querySelector("#cb-topic");
    if (!sel) return;
    sel.addEventListener("change", () => {
      if (!sel.value) p.colorBy = null;
      else p.colorBy = { topic: sel.value, map: (p.colorBy && p.colorBy.map) || "rainbow", auto: true, min: undefined, max: undefined };
      rerender();
      // re-render the props so the scheme/range controls appear/disappear
      if (state.selPane && state.selPane.tool && state.selPane.tool.props) state.selPane.tool.props(el);
    });
    const map = el.querySelector("#cb-map");
    if (map)
      map.addEventListener("change", () => {
        if (p.colorBy) { p.colorBy.map = map.value; rerender(); }
      });
    const auto = el.querySelector("#cb-auto");
    const mn = el.querySelector("#cb-min");
    const mx = el.querySelector("#cb-max");
    const applyRange = () => {
      if (!p.colorBy) return;
      p.colorBy.auto = auto.checked;
      p.colorBy.min = parseFloat(mn.value);
      p.colorBy.max = parseFloat(mx.value);
      mn.disabled = auto.checked;
      mx.disabled = auto.checked;
      rerender();
    };
    if (auto) auto.addEventListener("change", applyRange);
    if (mn) mn.addEventListener("change", applyRange);
    if (mx) mx.addEventListener("change", applyRange);
  }
  driverTopic(p) { return driverTopicOf(p); }
  colorRange(p) { return colorRangeOf(p); }
  colorFor(p, t) { return colorForPane(p, t); }

  wireViewOptions(el, p) {
    el.querySelectorAll("[data-exp]").forEach((b) =>
      b.addEventListener("click", () => exportPaneLazy(p, b.dataset.exp))
    );
    const sm = el.querySelector("#pp-selmode");
    if (sm)
      sm.addEventListener("change", () => {
        p.selMode = sm.value;
        rerender();
      });
    const ev = el.querySelector("#pp-events");
    if (ev)
      ev.addEventListener("change", () => {
        p.showEvents = ev.checked;
        rerender();
      });
    this.wireColorBy(el, p);
  }
}

// plain exported helpers (tools call these without instantiating the base class)
export function driverTopicOf(pane) {
  if (!pane.colorBy || !pane.colorBy.topic) return null;
  const i = pane.colorBy.topic.indexOf("|");
  return findTopic(pane.colorBy.topic.slice(0, i), pane.colorBy.topic.slice(i + 1));
}
export function colorRangeOf(pane) {
  const cb = pane.colorBy;
  const drv = driverTopicOf(pane);
  if (!cb || !drv || !drv.series || !drv.series.v) return [0, 1];
  if (cb.auto !== false) {
    const v = drv.series.v;
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < v.length; i++) { if (v[i] < mn) mn = v[i]; if (v[i] > mx) mx = v[i]; }
    return [mn, mx];
  }
  return [cb.min ?? 0, cb.max ?? 1];
}
// css color for the driver value at time t (null driver -> null = use default color)
export function colorForPane(pane, t) {
  const cb = pane.colorBy;
  const drv = driverTopicOf(pane);
  if (!cb || !drv) return null;
  const v = sampleScalar(drv, t);
  if (v == null || !Number.isFinite(v)) return null;
  const [mn, mx] = colorRangeOf(pane);
  return colorAt(cb.map || "rainbow", v, mn, mx);
}
