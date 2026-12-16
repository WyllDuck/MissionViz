// MissionViz frontend entry point — assembles all the modules.
// One module per visualization area (see AGENTS.md): state, ctxmenu, selection,
// panes, view3d, plot2d, plot3d, timebar, clock, settings, menubar, theme, toolbar.
import { state, assignColors, nextPaneId } from "./state.js";
import { makeProfilePane, renderViewports } from "./panes.js";
import { buildSidePanel, renderPinned, renderProperties, wireSidebar } from "./settings.js";
import { buildMenubar } from "./menubar.js";
import { setTerrain } from "./view3d.js";
import { buildTimeline, renderTimelineRows, toggleCompact } from "./timebar.js";
import { seek, renderHudTopics, wireHud } from "./clock.js";
import { selectOnly, setTrace } from "./selection.js";
import { setBaseMap } from "./view3d.js";
import { applyTheme } from "./theme.js";
import { initTheme } from "./theme.js";
import { wireToolbar, wireFileInput } from "./toolbar.js";
import { loadAllSeries } from "./topicfetch.js";
import { wireWatch, showReloadToast } from "./watch.js";

async function start() {
  const rec = await (await fetch("/api/recording")).json(); // typed catalog, no series
  state.rec = rec;
  await loadAllSeries(rec); // fetch each topic's series (binary, server-decimated)
  state.epoch = Cesium.JulianDate.fromIso8601(rec.epoch);
  state.tView = { t0: 0, t1: rec.duration_s };
  assignColors(rec);
  state.panes = [{ id: nextPaneId(), type: "globe" }];
  const prof = makeProfilePane(); // floating altitude profile, bottom-left over the globe
  if (prof) state.panes.push(prof);
  buildSidePanel(rec);
  buildMenubar();
  renderViewports(); // globe panes add the OSM base layer themselves (initGlobeInto)
  setTerrain(true, true); // terrain with depth when online; ellipsoid fallback offline
  buildTimeline(rec);
  renderPinned();
  renderProperties();
  initTheme();
  wireToolbar();
  wireFileInput();
  wireWatch(); // ⟳ reload button + auto-refresh on .bag change (SSE /api/watch)
  showReloadToast(); // toast after a reload triggered by a bag change
  wireSidebar();
  // HUD starts empty: only topics the user picks in the settings picker appear
  // (the T+ time / vehicle altitude live in the top toolbar, not in the overlay)
  renderHudTopics();
  wireHud(); // HUD drag/minimize/click-to-pick-topics
  document.getElementById("app").classList.toggle("hide-sidebar", !state.showSidebar);
  document.getElementById("app").classList.toggle("compact-tl", state.compactTL);
  state.started = true;
}

// small console/debug handle (also used by automated browser tests)
window.state = state;
window.MV = { state, seek, selectOnly, setTrace, renderTimelineRows, toggleCompact, setBaseMap, applyTheme };

if (window.Cesium) {
  start();
} else {
  window.addEventListener("cesium-ready", start);
}

export { start };
