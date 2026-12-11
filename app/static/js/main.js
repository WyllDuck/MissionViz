// MissionViz frontend entry point — assembles all the modules.
// One module per visualization area (see AGENTS.md): state, ctxmenu, selection,
// panes, view3d, plot2d, plot3d, timebar, clock, settings, menubar, theme, toolbar.
import { state, assignColors, nextPaneId } from "./state.js";
import { makeProfilePane, renderViewports } from "./panes.js";
import { buildSidePanel, renderPinned, renderProperties, wireSidebar } from "./settings.js";
import { buildMenubar } from "./menubar.js";
import { setTerrain } from "./view3d.js";
import { buildTimeline, renderTimelineRows, toggleCompact } from "./timebar.js";
import { seek, renderHudTopics } from "./clock.js";
import { selectOnly, setTrace } from "./selection.js";
import { setBaseMap } from "./view3d.js";
import { applyTheme } from "./theme.js";
import { initTheme } from "./theme.js";
import { wireToolbar, wireFileInput } from "./toolbar.js";
import { toggleSidebar } from "./settings.js";

async function start() {
  const rec = await (await fetch("/api/recording")).json();
  state.rec = rec;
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
  wireSidebar();
  // default HUD content: the vehicle's position (or the first non-Earth part), if any
  if (!state.hudTopics.length) {
    const p =
      rec.parts.find((x) => x.id === "vehicle" && x.topics.some((t) => t.type === "position_lla")) ||
      rec.parts.find((x) => x.id !== "earth" && x.topics.some((t) => t.type === "position_lla"));
    if (p) {
      state.hudTopics = [p.id + "|position"];
      localStorage.setItem("mviz-hud", JSON.stringify(state.hudTopics));
    }
  }
  renderHudTopics();
  // clicking the HUD box opens the settings panel at the HUD topic picker
  document.getElementById("hud").addEventListener("click", () => {
    if (!state.showSidebar) toggleSidebar(true);
    const sec = document.getElementById("sec-hud");
    if (sec) {
      sec.scrollIntoView({ behavior: "smooth", block: "center" });
      sec.classList.add("flash");
      setTimeout(() => sec.classList.remove("flash"), 1300);
    }
  });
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
