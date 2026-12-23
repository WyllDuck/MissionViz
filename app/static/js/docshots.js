// Deterministic UI states for the documentation screenshots (docs/images/).
// Driven by scripts/make_doc_images.py (Playwright) through window.MV.docShots;
// CI recomputes the images on every push (.github/workflows/doc-images.yml).
// Each setup puts the REAL app into one exact, reproducible state — fixed
// playback time, fixed pane layout, light theme, bare ellipsoid — so a code
// change shows up in the docs images without anyone taking screenshots by hand.
// The driver script blocks all external requests (tiles/terrain/Overpass), so
// no network-dependent layer can leak into a capture. Nothing here fetches
// data: the catalog and series are already loaded by main.js at startup.
import { state, nextPaneId, globePanes } from "./state.js";
import { renderViewports, autoLayout } from "./panes.js";
import { seek } from "./clock.js";
import { applyTheme } from "./theme.js";
import { frameGlobe } from "./selection.js";
import { setBaseMap, setTerrain } from "./plotting_tools/mapview/view3d.js";

function hideToast() {
  const t = document.getElementById("toast");
  if (t) t.classList.remove("show");
}

// Shared deterministic baseline. Called AFTER any renderViewports() because
// rebuilding panes creates fresh viewers/charts that need the theme re-applied.
function baseline() {
  applyTheme("light");
  setBaseMap("bare", true); // no imagery layer: external tiles are blocked anyway
  setTerrain(false, true); // ellipsoid, no ArcGIS terrain request
  if (window.Chart) Chart.defaults.animation = false; // no load animations
  hideToast();
}

// Replace the active tab's panes in place (state.panes IS the tab's array).
// specs use the same shapes the UI builds on drop: {type:"globe"} |
// {type:"plot", series:[{partId,topicName,comp?,axis?,hidden?}]} |
// {type:"plot3d", axes:[{partId,topicName}]}.
function setPanes(specs) {
  state.panes.splice(0, state.panes.length, ...specs.map((s) => ({ id: nextPaneId(), ...s })));
  autoLayout();
  renderViewports();
  baseline();
}

function globePane() {
  return state.panes.find((p) => p.type === "globe" && p.viewer) || null;
}

// Captures must not advance during the render settle delay, so pause every
// real/fallback clock and record the same intended state used by rewireClock().
function pauseClocks() {
  state.playing = false;
  const clocks = new Set();
  if (state.master?.clock) clocks.add(state.master.clock);
  if (state.fallbackClock) clocks.add(state.fallbackClock);
  for (const p of globePanes()) if (p.viewer) clocks.add(p.viewer.clock);
  for (const c of clocks) c.shouldAnimate = false;
}

function pauseAt(t) {
  pauseClocks();
  seek(t);
  pauseClocks();
  hideToast();
}

// One entry per figure in docs/user-guide.md section 9. Times match the
// figures' captions; change them here, not in the driver script.
const SHOTS = {
  // Figure 1 — main console: default tab (globe + floating altitude profile),
  // whole-globe camera (the demo tracks cross the dateline, so framing their
  // naive lon/lat bounding rectangle would span almost 360°), paused at T+480.2 s.
  async overview() {
    baseline();
    pauseAt(480.2);
    const g = globePane();
    if (g) frameGlobe(g.viewer);
    hideToast();
  },

  // Figure 2 — 2D multi-curve plot with dual Y axes: altitude (m, left) and
  // speed (m/s, right y1 axis) of the vehicle, cursor at T+480.2 s.
  async plot2d() {
    setPanes([
      { type: "globe" },
      {
        type: "plot",
        series: [
          { partId: "vehicle", topicName: "position", comp: "alt" },
          { partId: "vehicle", topicName: "speed", axis: "y1" },
        ],
      },
    ]);
    pauseAt(480.2);
    hideToast();
  },

  // Figure 3 — timeline: default rows (parts expanded, Earth first), segments,
  // event sublevels, playhead pill at T+329.9 s.
  async timeline() {
    baseline();
    pauseAt(329.9);
    hideToast();
  },

  // Figure 4 — 3D plot: three numeric topics as green/blue/red cube-boundary
  // axes (drop order) with names/units, current-time ring at T+480.2 s.
  async plot3d() {
    setPanes([
      { type: "globe" },
      {
        type: "plot3d",
        axes: [
          { partId: "vehicle", topicName: "alt" },
          { partId: "vehicle", topicName: "speed" },
          { partId: "vehicle", topicName: "stage2/thrust" },
        ],
      },
    ]);
    pauseAt(480.2);
    hideToast();
  },
};

// Entry point called from the driver: await window.MV.docShots.setup("overview")
async function setup(name) {
  const fn = SHOTS[name];
  if (!fn) throw new Error(`unknown doc shot "${name}" (have: ${Object.keys(SHOTS).join(", ")})`);
  await fn();
  // let Cesium render a few frames and the plots settle before the capture
  await new Promise((r) => setTimeout(r, 500));
  hideToast();
}

export { setup, SHOTS };
