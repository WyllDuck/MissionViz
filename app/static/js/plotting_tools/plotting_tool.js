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
import { state } from "../state.js";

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
    if (p.type === "globe") return h;
    h +=
      `<div class="prop-head">Data &amp; selection</div>` +
      `<div class="prop-row"><span class="k">selection</span><select id="pp-selmode" title="filter = show only the selected period · highlight = show all data, shade the selection (segment name shown)">` +
      `<option value="filter" ${p.selMode !== "highlight" ? "selected" : ""}>filter to selection</option>` +
      `<option value="highlight" ${p.selMode === "highlight" ? "selected" : ""}>show all + highlight</option></select></div>` +
      `<div class="prop-row"><span class="k">events</span><input type="checkbox" id="pp-events" ${p.showEvents ? "checked" : ""} title="draw event markers on this plot"></div>`;
    return h;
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
    const ev = el.querySelector("#pp-events");
    if (ev)
      ev.addEventListener("change", () => {
        p.showEvents = ev.checked;
        rerender();
      });
  }
}
