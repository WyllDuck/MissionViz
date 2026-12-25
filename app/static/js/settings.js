// settings.js — the settings panel DISPATCHER only. It never builds feature UI:
// renderProperties() switches on state.inspector.kind and delegates to the module
// that owns the selected target:
//   general -> general.js        (Settings → General settings selects this)
//   tab     -> tabs.js           (selecting a view tab)
//   time    -> timebar.js        (clicking the TIME row)
//   part    -> timebar.js        (part row in the timeline)
//   topic   -> timebar.js        (topic row in the timeline)
//   message -> messageinspect.js (one timeline sample's full ROS text)
//   pane    -> pane.tool.props() (the plot tool's own file in plotting_tools/)
import { state, partColor, partDisplayColor, findPart } from './state.js';
import { renderTimelineRows, renderTimeProps, renderPartProps, renderTopicProps } from './timebar.js';
import { renderTabProps } from './tabs.js';
import { rebuildPlotData } from './plotting_tools/plot2d/plot2d.js';
import {
  renderGeneralInspector, buildSidePanel, renderPinned, updatePinnedValues,
  togglePin, wireGeneral, refreshThemePills, refreshMapPills, refreshDensityPills,
  renderHudTopicList, toggleSidebar,
} from './general.js';
import { renderMessageProps, clearMessageSelection } from './messageinspect.js';

function propRow(k, v) {
  return `<div class="prop-row"><span class="k">${k}</span><span class="v" title="${v}">${v}</span></div>`;
}

// set what the settings panel shows (called by the selection sites in main/tabs/
// timebar/panes — those only set the target, this module dispatches)
function setInspector(t) {
  state.inspector = t;
  if (t.kind !== "message" && state.messageSel) clearMessageSelection();
  if (t.kind !== "pane") {
    state.selPane = null;
    document.querySelectorAll(".pane-head").forEach((h) => h.classList.remove("sel"));
  }
  if (t.kind === "topic" || t.kind === "message") state.selected = { kind: "topic", partId: t.partId, topicName: t.topicName };
  if (t.kind === "part") state.selected = { kind: "part", partId: t.partId };
  renderProperties();
}

// the dispatcher: show ONLY the selected target's settings (general sections are
// hidden unless the general target is selected)
function renderProperties() {
  const el = document.getElementById("props");
  const gen = document.getElementById("sec-general");
  const t = state.inspector || { kind: "general" };
  if (gen) gen.style.display = t.kind === "general" ? "" : "none";
  switch (t.kind) {
    case "tab":
      renderTabProps(el);
      return;
    case "time":
      renderTimeProps(el);
      return;
    case "part":
      renderPartProps(el, t.partId);
      return;
    case "topic":
      renderTopicProps(el, t.partId, t.topicName);
      return;
    case "message":
      renderMessageProps(el, t);
      return;
    case "pane": {
      const p = state.selPane;
      if (p && p.tool && p.tool.props) {
        p.tool.props(el); // the plot tool's own settings UI, from its own file
        return;
      }
      el.innerHTML = '<div class="hint">Click a pane\'s header to edit that view here.</div>';
      return;
    }
    case "general":
    default:
      renderGeneralInspector(el);
  }
}

function saveOverride(key, patch) {
  state.overrides[key] = { ...(state.overrides[key] || {}), ...patch };
  localStorage.setItem("mviz-props", JSON.stringify(state.overrides));
  applyOverrides();
}

function applyOverrides() {
  renderTimelineRows();
  renderPinned();
  renderProperties();
  for (const p of state.panes) {
    if (p.type === "plot" && p.chart) rebuildPlotData(p);
    if (p.type === "plot3d" && p._draw3d) p._draw3d();
    for (const id in p.byPart || {}) {
      const part = findPart(id);
      const c = Cesium.Color.fromCssColorString(partColor(id));
      const mc = Cesium.Color.fromCssColorString(partDisplayColor(part));
      for (const en of p.byPart[id]) {
        // model materials follow the marker/override color; tracks and
        // markers keep the palette color
        if (en.cylinder) en.cylinder.material = new Cesium.ColorMaterialProperty(mc);
        if (en.cone) en.cone.material = new Cesium.ColorMaterialProperty(mc);
        if (en.box) en.box.material = new Cesium.ColorMaterialProperty(mc);
        if (en.ellipsoid) en.ellipsoid.material = new Cesium.ColorMaterialProperty(mc);
        if (en.point) en.point.color = c;
        if (en.polyline && !en._isTF && !en._isHit) en.polyline.material = c;
      }
    }
  }
}

// re-exports so existing importers keep working (the implementations live in general.js)
export {
  setInspector, renderProperties, propRow, saveOverride, applyOverrides, toggleSidebar,
  buildSidePanel, renderPinned, updatePinnedValues, togglePin,
  refreshThemePills, refreshMapPills, refreshDensityPills, renderHudTopicList,
};
export { wireGeneral as wireSidebar };
