// PlottingTool — base class for every view/plot tool (plot2d, plot3d, mapview).
// Specialist tools get one backend import path, shared export/selection/event
// options, and ParaView-style scalar color mapping. This module must stay acyclic
// at eval time: panes.js and exportpane.js are loaded lazily inside handlers.
import * as api from "../api.js";
import { state, findTopic, sampleScalar, topicKey, topicUnitsStr, shapeSVG, eventKey, topicRefLabel, splitTopicKey } from "../state.js";
import {
  LUT_NAMES, LUT_LABELS, LUTS, INTERPOLATION_SPACES,
  normalizeControlPoints, normalizeFraction, valueFromFraction,
  resolveColorRange, colorForValue,
} from "./colormap.js";

function rerender() {
  return import("../panes.js").then((m) => m.renderViewports());
}
function exportPaneLazy(p, fmt) {
  return import("../exportpane.js").then((m) => m.exportPane(p, fmt));
}
function esc(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function rangeMode(cb) {
  return cb.autoMode || (cb.auto === false ? "never" : "clamp");
}
function fmtValue(v) {
  return Number.isFinite(v) ? Number(v.toFixed(6)).toString() : "";
}
function isColorDriverTopic(topic) {
  const values = topic?.type === "scalar" ? topic.series?.v : null;
  return !!values?.length && values.some((v) => typeof v === "number" && Number.isFinite(v));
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
      (canCsvSvg ? ` <button class="mini" data-exp="csv" title="export the plotted data as CSV">CSV</button> <button class="mini" data-exp="svg" title="${p.type === "plot3d" ? "export the current 3D view as vector SVG" : "export the plot as SVG"}">SVG</button>` : "") +
      `</span></div>`;
    if (p.type === "globe") return h + this.colorByHtml(p);
    h +=
      `<div class="prop-head">Data &amp; selection</div>` +
      `<div class="prop-row"><span class="k">selection</span><select id="pp-selmode" title="filter = show only the selected period · highlight = show all data, shade the selection (segment name shown)">` +
      `<option value="filter" ${p.selMode !== "highlight" ? "selected" : ""}>filter to selection</option>` +
      `<option value="highlight" ${p.selMode === "highlight" ? "selected" : ""}>show all + highlight</option></select></div>` +
      this.colorByHtml(p);
    return h;
  }

  // ---- ParaView-style scalar transfer function editor ----
  // pane.colorBy = { topic, map, points?, interpolation, log, inverted, steps,
  //                  autoMode: "clamp"|"grow"|"never", min, max,
  //                  belowColor?, aboveColor?, nanColor?, showLegend } | null
  colorByHtml(p) {
    const cb = p.colorBy || null;
    const topics = [];
    for (const part of state.rec.parts)
      for (const t of part.topics)
        if (isColorDriverTopic(t)) topics.push(topicKey(part.id, t.name));
    let h = `<div class="prop-head">Color mapping (ParaView)</div>`;
    h +=
      `<div class="prop-row"><span class="k">driver</span><select id="cb-topic" title="color points by the values of this scalar topic">` +
      `<option value="" ${!cb ? "selected" : ""}>— off —</option>` +
      topics.map((k) => {
        const { part, topic } = splitTopicKey(k);
        return `<option value="${esc(k)}" ${cb && cb.topic === k ? "selected" : ""}>${esc(part + " · " + topicRefLabel(part, topic))}</option>`;
      }).join("") +
      `</select></div>`;
    if (!cb) return h;

    const map = cb.map || "rainbow";
    const mode = rangeMode(cb);
    const range = colorRangeOf(p);
    const points = normalizeControlPoints(cb.points || LUTS[map] || LUTS.rainbow);
    const pointValue = (f) => valueFromFraction(f, range[0], range[1], !!cb.log);
    h +=
      `<div class="prop-row"><span class="k">preset</span><select id="cb-map" title="ParaView color preset">` +
      LUT_NAMES.map((m) => `<option value="${m}" ${map === m ? "selected" : ""}>${LUT_LABELS[m] || m}</option>`).join("") +
      `</select><button class="mini" id="cb-invert" aria-pressed="${!!cb.inverted}" title="invert the color transfer function">Invert</button></div>` +
      `<div class="prop-row"><span class="k">interpolate</span><select id="cb-interpolation" title="color space used between control points">` +
      INTERPOLATION_SPACES.map((s) => `<option value="${s}" ${(cb.interpolation || "rgb") === s ? "selected" : ""}>${s === "lab" ? "CIE Lab" : s.toUpperCase()}</option>`).join("") +
      `</select></div>` +
      `<div class="prop-row"><span class="k">mapping</span><label class="chk"><input type="checkbox" id="cb-log" ${cb.log ? "checked" : ""} title="logarithmic mapping; uses positive values only"> log scale</label>` +
      `<input type="number" class="prop-input lim" id="cb-steps" min="0" max="256" step="1" value="${Math.max(0, +cb.steps || 0)}" title="number of discrete colors; 0 = smooth"> colors</div>` +
      `<div class="prop-row"><span class="k">range</span><select id="cb-range-mode" title="clamp = exact data range · grow = expand only · never = manual range">` +
      `<option value="clamp" ${mode === "clamp" ? "selected" : ""}>clamp to data</option>` +
      `<option value="grow" ${mode === "grow" ? "selected" : ""}>grow only</option>` +
      `<option value="never" ${mode === "never" ? "selected" : ""}>never (manual)</option>` +
      `</select><button class="mini" id="cb-rescale" title="rescale the transfer function to the driver data range">Rescale</button></div>` +
      `<div class="prop-row"><span class="k">min / max</span>` +
      `<input type="number" step="any" class="prop-input lim" id="cb-min" value="${fmtValue(cb.min ?? range[0])}" ${mode !== "never" ? "disabled" : ""}>` +
      `<input type="number" step="any" class="prop-input lim" id="cb-max" value="${fmtValue(cb.max ?? range[1])}" ${mode !== "never" ? "disabled" : ""}></div>` +
      `<canvas id="cb-preview" class="cm-preview" width="260" height="32" aria-label="color transfer function preview"></canvas>` +
      `<div class="prop-head">Transfer function control points</div>` +
      `<div class="cm-point-head"><span>data value</span><span>color</span><span></span></div><div id="cb-points">` +
      points.map((pt, i) =>
        `<div class="cm-point-row" data-point="${i}">` +
        `<input type="number" step="any" class="prop-input" data-cp-value="${i}" value="${fmtValue(pointValue(pt[0]))}" ${i === 0 || i === points.length - 1 ? "disabled" : ""} title="${i === 0 || i === points.length - 1 ? "end points define the range; edit min/max above" : "move this control point"}">` +
        `<input type="color" data-cp-color="${i}" value="${pt[1]}" title="control point color">` +
        `<button class="mini" data-cp-delete="${i}" ${i === 0 || i === points.length - 1 ? "disabled" : ""} title="delete control point">✕</button></div>`
      ).join("") +
      `</div><div class="prop-row"><span class="k"></span><button class="mini" id="cb-add-point" title="insert a control point in the largest gap">+ point</button>` +
      `<button class="mini" id="cb-reset-points" title="discard custom points and reload the preset">Reset preset</button></div>`;

    const special = (prop, label) => {
      const id = prop.replace("Color", "");
      const color = cb[prop] || (prop === "nanColor" ? "#808080" : prop === "belowColor" ? "#3b4cc0" : "#b40426");
      return `<div class="prop-row"><span class="k">${label}</span><label class="chk"><input type="checkbox" id="cb-${id}-on" ${cb[prop] ? "checked" : ""}> use</label>` +
        `<input type="color" id="cb-${id}-color" value="${color}" ${cb[prop] ? "" : "disabled"} title="${label} color"></div>`;
    };
    h += special("belowColor", "below range") + special("aboveColor", "above range") + special("nanColor", "NaN");
    if (p.type !== "globe")
      h += `<div class="prop-row"><span class="k">legend</span><label class="chk"><input type="checkbox" id="cb-show-legend" ${cb.showLegend !== false ? "checked" : ""}> scalar bar on plot</label></div>`;
    h += `<div class="hint">Control points use the mapped data range. Log scale uses positive, non-zero values. End points stay at the range bounds; Rescale adjusts the whole function.</div>`;
    return h;
  }

  wireColorBy(el, p) {
    const sel = el.querySelector("#cb-topic");
    if (!sel) return;
    const drawPreview = () => {
      const canvas = el.querySelector("#cb-preview");
      if (!canvas || !p.colorBy) return;
      const ctx = canvas.getContext("2d");
      const range = colorRangeOf(p);
      const n = 130;
      for (let i = 0; i < n; i++) {
        const f = i / (n - 1);
        const value = valueFromFraction(f, range[0], range[1], !!p.colorBy.log);
        ctx.fillStyle = colorForValue(value, range, p.colorBy);
        ctx.fillRect((i * canvas.width) / n, 0, canvas.width / n + 1, canvas.height);
      }
    };
    const refresh = (structure = false) => {
      const pending = rerender();
      if (structure && state.selPane?.tool?.props) state.selPane.tool.props(el);
      else drawPreview();
      return pending;
    };
    const cb = () => p.colorBy;

    sel.addEventListener("change", () => {
      if (!sel.value) p.colorBy = null;
      else {
        const old = p.colorBy;
        p.colorBy = {
          topic: sel.value,
          map: old?.map || "rainbow",
          interpolation: old?.interpolation || "rgb",
          autoMode: "clamp", auto: true,
          log: false, steps: 0, showLegend: true,
        };
      }
      refresh(true);
    });
    if (!p.colorBy) return;

    el.querySelector("#cb-map")?.addEventListener("change", (e) => {
      cb().map = e.target.value;
      cb().points = null;
      cb().inverted = false;
      refresh(true);
    });
    el.querySelector("#cb-invert")?.addEventListener("click", (e) => {
      cb().inverted = !cb().inverted;
      e.currentTarget.setAttribute("aria-pressed", String(!!cb().inverted));
      refresh(false);
    });
    el.querySelector("#cb-interpolation")?.addEventListener("change", (e) => {
      cb().interpolation = e.target.value;
      refresh(false);
    });
    el.querySelector("#cb-log")?.addEventListener("change", (e) => {
      cb().log = e.target.checked;
      if (cb().log) { cb().autoMode = "clamp"; cb().auto = true; }
      refresh(true);
    });
    el.querySelector("#cb-steps")?.addEventListener("change", (e) => {
      cb().steps = Math.max(0, Math.min(256, Math.floor(+e.target.value || 0)));
      refresh(false);
    });
    el.querySelector("#cb-range-mode")?.addEventListener("change", (e) => {
      const current = colorRangeOf(p);
      cb().autoMode = e.target.value;
      cb().auto = cb().autoMode !== "never";
      if (cb().autoMode !== "clamp") { cb().min = current[0]; cb().max = current[1]; }
      refresh(true);
    });
    el.querySelector("#cb-rescale")?.addEventListener("click", () => {
      cb().autoMode = "clamp";
      cb().auto = true;
      cb().min = undefined;
      cb().max = undefined;
      refresh(true);
    });
    const applyManualRange = () => {
      const mn = el.querySelector("#cb-min"), mx = el.querySelector("#cb-max");
      const lo = parseFloat(mn.value), hi = parseFloat(mx.value);
      mx.setCustomValidity(Number.isFinite(lo) && Number.isFinite(hi) && hi <= lo ? "max must be greater than min" : "");
      if (!mx.checkValidity()) { mx.reportValidity(); return; }
      cb().autoMode = "never";
      cb().auto = false;
      cb().min = lo;
      cb().max = hi;
      refresh(true);
    };
    el.querySelector("#cb-min")?.addEventListener("change", applyManualRange);
    el.querySelector("#cb-max")?.addEventListener("change", applyManualRange);

    const ensurePoints = () => (cb().points = normalizeControlPoints(cb().points || LUTS[cb().map] || LUTS.rainbow));
    el.querySelectorAll("[data-cp-color]").forEach((input) => input.addEventListener("change", () => {
      const pts = ensurePoints();
      pts[+input.dataset.cpColor][1] = input.value;
      refresh(false);
    }));
    el.querySelectorAll("[data-cp-value]").forEach((input) => input.addEventListener("change", () => {
      const pts = ensurePoints();
      const i = +input.dataset.cpValue;
      if (i <= 0 || i >= pts.length - 1) return;
      const range = colorRangeOf(p);
      let f = normalizeFraction(parseFloat(input.value), range[0], range[1], !!cb().log);
      if (!Number.isFinite(f)) { refresh(true); return; }
      f = Math.max(pts[i - 1][0] + 1e-6, Math.min(pts[i + 1][0] - 1e-6, f));
      pts[i][0] = f;
      refresh(true);
    }));
    el.querySelectorAll("[data-cp-delete]").forEach((button) => button.addEventListener("click", () => {
      const pts = ensurePoints();
      const i = +button.dataset.cpDelete;
      if (i > 0 && i < pts.length - 1) pts.splice(i, 1);
      refresh(true);
    }));
    el.querySelector("#cb-add-point")?.addEventListener("click", () => {
      const pts = ensurePoints();
      let at = 1, gap = -1;
      for (let i = 0; i < pts.length - 1; i++) {
        const d = pts[i + 1][0] - pts[i][0];
        if (d > gap) { gap = d; at = i + 1; }
      }
      const f = (pts[at - 1][0] + pts[at][0]) / 2;
      const range = colorRangeOf(p);
      const value = valueFromFraction(f, range[0], range[1], !!cb().log);
      const color = colorForValue(value, range, { ...cb(), points: pts, inverted: false, steps: 0 });
      pts.splice(at, 0, [f, color]);
      refresh(true);
    });
    el.querySelector("#cb-reset-points")?.addEventListener("click", () => {
      cb().points = null;
      refresh(true);
    });

    for (const [prop, id] of [["belowColor", "below"], ["aboveColor", "above"], ["nanColor", "nan"]]) {
      const on = el.querySelector(`#cb-${id}-on`);
      const color = el.querySelector(`#cb-${id}-color`);
      if (!on || !color) continue;
      const apply = () => {
        cb()[prop] = on.checked ? color.value : null;
        color.disabled = !on.checked;
        refresh(false);
      };
      on.addEventListener("change", apply);
      color.addEventListener("change", apply);
    }
    el.querySelector("#cb-show-legend")?.addEventListener("change", (e) => {
      cb().showLegend = e.target.checked;
      refresh(false);
    });
    drawPreview();
  }

  driverTopic(p) { return driverTopicOf(p); }
  colorRange(p) { return colorRangeOf(p); }
  colorFor(p, t) { return colorForPane(p, t); }
  driverTitle(p) { return driverTitleOf(p); }

  // ---- event controls: the single home for a pane's event settings ---------
  // One identical tree in every view (2D plot, 3D plot, map): "visualize all"
  // at the top, folders toggle a whole kind, leaves toggle single events.
  // There is deliberately NO master show/hide checkbox — the tree checkboxes
  // are the only control. The selection is PER PANE (pane.evSel: null = all
  // events this pane can visualize, else eventKey[]) so each window visualizes
  // its own events; it persists in the view-tab config (tabs.js PANE_FIELDS).
  // The map can only place events that carry a recorded location, so its tree
  // lists located events only; time-based plots list every event.
  paneEvents(p) {
    const evs = state.rec?.events || [];
    return p.type === "globe" ? evs.filter((e) => e.position) : evs;
  }

  eventTreeHtml(p) {
    const evs = this.paneEvents(p);
    if (!evs.length) {
      return p.type === "globe" && state.rec?.events?.length
        ? `<div class="prop-head">Events in this view</div>` +
          `<div class="hint">No event in this recording carries a location — only located events can be shown on the map.</div>`
        : "";
    }
    const set = p.evSel == null ? null : new Set(p.evSel);
    const allKeys = evs.map(eventKey);
    const allOn = set == null || allKeys.every((k) => set.has(k));
    const kindSet = [...new Set(evs.map((e) => e.kind || "event"))];
    const kinds = [
      ...state.evOrder.filter((k) => kindSet.includes(k)),
      ...kindSet.filter((k) => !state.evOrder.includes(k)),
    ];
    let h =
      `<div class="prop-head">Events in this view</div>` +
      (p.type === "plot"
        ? `<div class="prop-row"><span class="k">display</span><select id="pp-evdisplay" title="vertical lines at each event time, or named horizontal bars auto-arranged with arrows to their exact time">` +
          `<option value="lines" ${!p.evBars ? "selected" : ""}>vertical lines</option>` +
          `<option value="bars" ${p.evBars ? "selected" : ""}>horizontal bars</option></select></div>`
        : "") +
      `<div class="evt-tree">` +
      `<label class="chk evt-all" title="show every event in this view"><input type="checkbox" id="evt-all" ${allOn ? "checked" : ""}> visualize all</label>`;
    for (const k of kinds) {
      const kevs = evs.filter((e) => (e.kind || "event") === k);
      const keys = kevs.map(eventKey);
      const n = set ? keys.filter((key) => set.has(key)).length : keys.length;
      const st = state.evStyle[k] || {};
      const color = st.color || "#888888";
      h +=
        `<div class="evt-folder">` +
        `<label class="chk evt-folder-head" title="toggle every '${esc(k)}' event">` +
        `<input type="checkbox" data-ev-kind="${esc(k)}" ${n === keys.length ? "checked" : ""}>` +
        `<span class="swatch" style="background:${esc(color)}"></span>${shapeSVG(st.shape || "circle", color, 11)}<span class="evt-kind">${esc(k)}</span></label>` +
        `<div class="evt-kids">` +
        kevs.map((ev) => {
          const key = eventKey(ev);
          const on = set == null || set.has(key);
          return `<label class="chk evt-leaf" title="${esc(ev.name)} @ T+${Number(ev.t).toFixed(1)}s${ev.position ? " — located event" : ""}">` +
            `<input type="checkbox" data-ev-key="${esc(key)}" ${on ? "checked" : ""}>` +
            `<span class="evt-name">${esc(ev.name)}</span><span class="dim">T+${Number(ev.t).toFixed(1)}s</span>` +
            `${ev.position ? '<span class="evt-loc" title="located event (shown on the 3D view)">◎</span>' : ""}</label>`;
        }).join("") +
        `</div></div>`;
    }
    h += `</div><div class="hint">` +
      (p.type === "globe"
        ? `Only events with a recorded location can be shown on the map. `
        : ``) +
      `Events are grouped by their timebar kind (folder). Uncheck events to hide them in this view; “visualize all” at the top restores every event. Drag the labels in the 3D plot to declutter them.</div>`;
    return h;
  }

  // In-place refresh after an events toggle: redraw from pane state WITHOUT
  // renderViewports() — rebuilding viewports would destroy the Cesium viewer
  // and reset the globe camera perspective.
  refreshEventViews() {
    for (const q of state.panes) {
      if (q.type === "plot3d" && q._draw3d) q._draw3d();
      else if (q.type === "plot" && q.chart) q.chart.update("none");
    }
    import("./mapview/view3d.js").then((m) => {
      for (const q of state.panes) if (q.type === "globe") m.updateLabelOverlay(q);
    });
  }

  wireEventTree(el, p) {
    const evs = this.paneEvents(p);
    if (!evs.length) return;
    // 2D plots only: event display style (vertical lines / horizontal bars)
    const disp = el.querySelector("#pp-evdisplay");
    if (disp)
      disp.addEventListener("change", () => {
        p.evBars = disp.value === "bars";
        this.refreshEventViews();
        import("../tabs.js").then((m) => m.saveTabs());
      });
    const syncBoxes = () => {
      const set = p.evSel == null ? null : new Set(p.evSel);
      el.querySelectorAll("[data-ev-key]").forEach((b) => {
        b.checked = set == null || set.has(b.dataset.evKey);
      });
      el.querySelectorAll("[data-ev-kind]").forEach((b) => {
        const keys = evs.filter((e) => (e.kind || "event") === b.dataset.evKind).map(eventKey);
        const n = set ? keys.filter((key) => set.has(key)).length : keys.length;
        b.checked = n === keys.length;
        b.indeterminate = n > 0 && n < keys.length;
      });
      const all = el.querySelector("#evt-all");
      if (all) {
        const keys = evs.map(eventKey);
        const n = set ? keys.filter((k) => set.has(k)).length : keys.length;
        all.checked = n >= keys.length;
        all.indeterminate = n > 0 && n < keys.length;
      }
    };
    const apply = () => {
      const boxes = [...el.querySelectorAll("[data-ev-key]")];
      const sel = new Set(boxes.filter((b) => b.checked).map((b) => b.dataset.evKey));
      const allKeys = evs.map(eventKey);
      p.evSel = allKeys.every((k) => sel.has(k)) ? null : [...sel];
      syncBoxes(); // keep "visualize all" + folder states in sync immediately
      this.refreshEventViews(); // in-place redraw — never rebuild viewports (camera stays)
      import("../tabs.js").then((m) => m.saveTabs()); // persist the per-pane selection
    };
    el.querySelectorAll("[data-ev-key]").forEach((b) => b.addEventListener("change", apply));
    el.querySelectorAll("[data-ev-kind]").forEach((b) => b.addEventListener("change", () => {
      const k = b.dataset.evKind;
      el.querySelectorAll("[data-ev-key]").forEach((x) => {
        if (x.dataset.evKey.startsWith(k + "|")) x.checked = b.checked;
      });
      apply();
    }));
    el.querySelector("#evt-all")?.addEventListener("change", (e) => {
      el.querySelectorAll("[data-ev-key]").forEach((x) => { x.checked = e.target.checked; });
      apply();
    });
    syncBoxes();
  }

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
  const values = drv.series.v;
  let key = [cb.topic, rangeMode(cb), cb.auto, cb.min, cb.max, cb.log].join("|");
  if (pane._colorRangeValues === values && pane._colorRangeKey === key && pane._colorRange) return pane._colorRange;
  const range = resolveColorRange(cb, values);
  if (rangeMode(cb) === "grow") {
    cb.min = range[0]; cb.max = range[1];
    key = [cb.topic, rangeMode(cb), cb.auto, cb.min, cb.max, cb.log].join("|");
  }
  pane._colorRangeValues = values;
  pane._colorRangeKey = key;
  pane._colorRange = range;
  return range;
}
export function driverTitleOf(pane) {
  const cb = pane.colorBy;
  const drv = driverTopicOf(pane);
  if (!cb || !drv) return "";
  const units = topicUnitsStr(drv, cb.topic);
  const { part, topic } = splitTopicKey(cb.topic);
  return part + " · " + topicRefLabel(part, topic) + (units ? ` [${Array.isArray(units) ? units.join(",") : units}]` : "");
}
// CSS color for the driver value at time t (null driver -> null = default color).
export function colorForPane(pane, t) {
  const cb = pane.colorBy;
  const drv = driverTopicOf(pane);
  if (!cb || !drv || !drv.series) return null;
  const v = sampleScalar(drv, t);
  if (v == null) return null;
  if (!Number.isFinite(v)) return cb.nanColor || null;
  return colorForValue(v, colorRangeOf(pane), cb);
}
