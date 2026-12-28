// MissionViz frontend entry point — assembles all the modules.
// One module per visualization area (see AGENTS.md): state, ctxmenu, selection,
// panes, view3d, plot2d, plot3d, timebar, clock, settings, menubar, theme, toolbar.
import { state, assignColors, nextPaneId, PALETTE, showHint } from "./state.js";
import { makeProfilePane, renderViewports } from "./panes.js";
import { loadTabs, renderTabbar, wireViewConfigInput, ensureConsoleTab } from "./tabs.js";
import { renderConsole, consoleLog } from "./console.js";
import { buildSidePanel, renderPinned, renderProperties, wireSidebar, setInspector, toggleSidebar } from "./settings.js";
import { buildMenubar } from "./menubar.js";
import { setTerrain } from "./plotting_tools/mapview/view3d.js";
import { buildTimeline, renderTimelineRows, toggleCompact } from "./timebar.js";
import { seek, renderHudTopics, wireHud } from "./clock.js";
import { selectOnly, setTrace } from "./selection.js";
import { setBaseMap } from "./plotting_tools/mapview/view3d.js";
import { applyTheme } from "./theme.js";
import { initTheme } from "./theme.js";
import { wireToolbar, wireFileInput } from "./toolbar.js";
import { fetchCatalog, loadAllSeries } from "./api.js";
import { wireWatch } from "./watch.js";
import { setup as setupDocShot } from "./docshots.js";

async function start() {
  const rec = await fetchCatalog(); // typed catalog, no series
  state.rec = rec;
  await loadAllSeries(rec); // fetch each topic's series (binary, server-decimated)
  state.epoch = Cesium.JulianDate.fromIso8601(rec.epoch);
  state.tView = { t0: 0, t1: rec.duration_s };
  assignColors(rec);
  // Console tab = operation terminal: log the load (survives in sessionStorage)
  consoleLog("ok", `Loaded recording "${rec.name}" — schema ${rec.schema_version || "?"}, ${rec.parts.length} objects, ${(rec.topics || []).length} topics, ${(rec.events || []).length} events, ${(rec.parse_errors || []).length} parse errors`);
  if ((rec.parse_errors || []).length)
    consoleLog("warn", `${rec.parse_errors.length} bag parse error${rec.parse_errors.length === 1 ? "" : "s"} — see the parse report below`);
  // view tabs: restore the saved layout, else one default tab with globe + profile plot
  const stored = loadTabs();
  if (stored) {
    state.tabs = stored;
  } else {
    state.tabs = [{ name: "Tab 1", color: PALETTE[0], panes: [{ id: nextPaneId(), type: "globe" }] }];
    const prof = makeProfilePane(); // floating altitude profile, bottom-left over the globe
    if (prof) state.tabs[0].panes.push(prof);
  }
  ensureConsoleTab(); // permanent rightmost Console tab (parse-error report)
  state.activeTab = Math.min(state.activeTab, state.tabs.length - 1);
  state.panes = state.tabs[state.activeTab].panes; // live reference to the active tab's panes
  renderTabbar();
  renderConsole();
  if ((rec.parse_errors || []).length) {
    showHint(`${rec.parse_errors.length} bag parse error${rec.parse_errors.length === 1 ? "" : "s"} — see the Console tab (rightmost)`);
  }
  buildSidePanel(rec);
  buildMenubar();

  // Wire the non-3D interface before optional visualizations. A WebGL/Cesium
  // failure must not leave the toolbar, timeline, or settings without handlers.
  initTheme();
  wireToolbar();
  wireFileInput();
  wireViewConfigInput();
  wireWatch(); // ⟳ reload button + auto-refresh on .bag change (SSE /api/watch)
  wireSidebar();

  buildTimeline(rec);
  renderPinned();
  renderProperties();
  // General is the initial inspector target; Settings → General settings returns here.
  setInspector({ kind: "general" });
  // HUD starts empty: only topics the user picks in the settings picker appear
  // (the T+ time / playback rate live in the bottom status bar, not in the overlay)
  renderHudTopics();
  wireHud(); // HUD drag/minimize/click-to-pick-topics
  document.getElementById("app").classList.toggle("hide-sidebar", !state.showSidebar);
  document.getElementById("app").classList.toggle("compact-tl", state.compactTL);

  // The globe is optional: a browser without working WebGL must not prevent
  // the timeline, plots, toolbar, or inspector from initializing.
  try {
    renderViewports(); // globe panes add the OSM base layer themselves
    if (state.panes.some((p) => p.type === "globe" && p.viewer)) {
      setTerrain(true, true); // terrain with depth when online; ellipsoid fallback offline
    }
  } catch (err) {
    console.warn("3D view initialization failed; continuing without it:", err);
    consoleLog("warn", "3D view initialization failed: " + (err?.message || err));
    showHint("3D view unavailable — timeline, plots, and settings are still available");
  }
  state.started = true;
}

// small console/debug handle (also used by automated browser tests)
window.state = state;
window.MV = { state, seek, selectOnly, setTrace, renderTimelineRows, toggleCompact, setBaseMap, applyTheme,
  // deterministic UI states for the documentation screenshots — driven by
  // scripts/make_doc_images.py (see app/static/js/docshots.js)
  docShots: { setup: setupDocShot } };

function reportStartupError(err) {
  console.error("MissionViz startup failed:", err);
  consoleLog("error", "Startup failed: " + (err?.message || err));
  const status = document.getElementById("status");
  if (status) status.textContent = "Startup failed: " + (err?.message || err);
  showHint("MissionViz could not finish startup — see the Console tab (rightmost)");
}

if (window.Cesium) {
  start().catch(reportStartupError);
} else {
  window.addEventListener("cesium-ready", () => start().catch(reportStartupError));
}

export { start };
