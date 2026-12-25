/* global Cesium */
// Deterministic UI states for the documentation screenshots (docs/images/).
// Driven by scripts/make_doc_images.py (Playwright) through window.MV.docShots;
// CI recomputes the images on every push to master/main and on manual dispatch
// (.github/workflows/doc-images.yml).
// Each setup puts the REAL app into one exact, reproducible state — fixed
// playback time, fixed pane layout, fixed theme, bare ellipsoid — so a code
// change shows up in the docs images without anyone taking screenshots by hand.
// The driver script blocks all external requests (tiles/terrain/Overpass), so
// no network-dependent layer can leak into a capture. Setups use the recording
// already loaded by main.js; the raw-topic and single-message shots additionally
// await the real backend text endpoints for their explicit inspection views.
//
// The shot list (name -> file/viewport/capture/theme/readiness) lives in
// scripts/doc_images_manifest.json; the setup name there equals the key in
// SHOTS below. The four original user-guide figures keep their names, files,
// and basic setups; the remaining shots cover the wiki guides.
import { state, nextPaneId, globePanes, findTopic } from "./state.js";
import { renderViewports, autoLayout, floatPane } from "./panes.js";
import { seek, renderHudTopics } from "./clock.js";
import { applyTheme } from "./theme.js";
import { frameGlobe, selectOnly, setShowTF, partPositionAt } from "./selection.js";
import { setBaseMap, setTerrain, setGraticule, setInfoLayer } from "./plotting_tools/mapview/view3d.js";
import { setTView, renderTimeSel, renderTimelineRows, invalidateTimelineMap, toggleTopicCircle } from "./timebar.js";
import { setInspector, renderPinned } from "./settings.js";
import { addTab, switchTab } from "./tabs.js";

function hideToast() {
  const t = document.getElementById("toast");
  if (t) t.classList.remove("show");
}

// The HUD overlay floats over the viewports; with no topics picked it is just
// an empty "MissionViz" chip that can cover captured content. Hide it through
// the same DOM switches the minimize button uses — never when it has content
// (the pins-hud shot shows it on purpose).
function hideEmptyHud() {
  if (state.hudTopics.length) return;
  const hud = document.getElementById("hud");
  if (hud) hud.style.display = "none";
  const pill = document.getElementById("hud-pill");
  if (pill) pill.style.display = "none";
}

// UI-focused captures hide marker point+label and track sample-dot entities
// after the final seek. Coincident demo points otherwise obscure the panel and
// introduce depth-order raster variation; track polylines, models, graticule,
// and the real UI stay.
function hideGlobePointEntities() {
  for (const p of globePanes()) {
    for (const entities of Object.values(p.byPart || {})) {
      for (const en of entities) if (en._isMarker || en._isTrackPt) en.show = false;
    }
  }
}

// Shared deterministic baseline. Called AFTER any renderViewports() because
// rebuilding panes creates fresh viewers/charts that need the theme re-applied.
function baseline(theme = "light") {
  applyTheme(theme);
  setBaseMap("bare", true); // no imagery layer: external tiles are blocked anyway
  setTerrain(false, true); // ellipsoid, no ArcGIS terrain request
  setGraticule(true); // reapply the real layer so every capture has the same fresh entity state
  if (window.Chart) Chart.defaults.animation = false; // no load animations
  hideToast();
}

// Replace the active tab's panes in place (state.panes IS the tab's array).
// specs use the same shapes the UI builds on drop: {type:"globe"} |
// {type:"plot", series:[{partId,topicName,comp?,axis?,hidden?}]} |
// {type:"plot3d", axes:[{partId,topicName}]} — plus optional pane options
// (mode/xy for X-vs-Y, colorBy for value colors, showEvents, floating...).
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

// Poll until an async UI effect lands (raw-topic text, single-message fetch).
// Setups must be fully awaited: the driver captures right after setup() resolves.
async function waitFor(cond, timeoutMs = 20000) {
  const t0 = performance.now();
  while (!cond()) {
    if (performance.now() - t0 > timeoutMs) throw new Error("docshot waitFor timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
}

// Frame the whole globe when a real viewer exists (consistent page-shot backdrop).
function frameGlobeIfPresent() {
  const g = globePane();
  if (g) frameGlobe(g.viewer);
}

// ParaView-style value-coloring config shared by the color shots.
function colorBySpeed() {
  return {
    topic: "vehicle|/status/vehicle/speed", map: "rainbow", interpolation: "rgb",
    autoMode: "clamp", auto: true, log: false, steps: 0, showLegend: true,
  };
}

// One entry per figure in docs/. Times match the figures' captions; change them
// here, not in the driver script. Hyphenated keys are quoted string literals.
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
          { partId: "vehicle", topicName: "/mviz/objects/vehicle/position", comp: "alt" },
          { partId: "vehicle", topicName: "/status/vehicle/speed", axis: "y1" },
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
          { partId: "vehicle", topicName: "/status/vehicle/alt" },
          { partId: "vehicle", topicName: "/status/vehicle/speed" },
          { partId: "vehicle", topicName: "/propulsion/vehicle/thrust" },
        ],
      },
    ]);
    pauseAt(480.2);
    hideToast();
  },

  // Top bar: menus + six-action transport (Start/Prev/Play/Next/End/Loop)
  // with Rate/Mode, paused at T+480.2 s so the play button shows its paused state.
  "transport": async () => {
    baseline();
    pauseAt(480.2);
    hideToast();
  },

  // Workspace: split grid (globe + 3D plot docked) with the 2D plot floating
  // over them — floating a pane re-expands the docked grid.
  "workspace": async () => {
    setPanes([
      { type: "globe" },
      {
        type: "plot",
        series: [
          { partId: "vehicle", topicName: "/mviz/objects/vehicle/position", comp: "alt" },
          { partId: "vehicle", topicName: "/status/vehicle/speed", axis: "y1" },
        ],
      },
      {
        type: "plot3d",
        axes: [
          { partId: "vehicle", topicName: "/status/vehicle/alt" },
          { partId: "vehicle", topicName: "/status/vehicle/speed" },
          { partId: "vehicle", topicName: "/propulsion/vehicle/thrust" },
        ],
      },
    ]);
    const plot = state.panes.find((p) => p.type === "plot");
    if (plot) floatPane(plot);
    pauseAt(480.2);
    frameGlobeIfPresent();
    hideToast();
  },

  // Globe layers: graticule plus one dusk info-layer ellipsoid shell. A single
  // shell avoids z-fighting between coincident whole-ellipsoid overlays; the
  // floating profile and empty HUD are removed so the layer remains visible.
  "globe-layers": async () => {
    setPanes([{ type: "globe", opts: { labels: false, traces: true, points: false, frames: true } }]);
    hideEmptyHud();
    pauseAt(480.2);
    setGraticule(true);
    setInfoLayer("earth|/environment/sun/elevation_deg", true);
    frameGlobeIfPresent();
    hideToast();
  },

  // TF tree overlay: master switch on, then a TF-only scene for this capture —
  // every Cesium entity that is NOT part of the real TF overlay (models,
  // markers, tracks) is hidden, keeping the genuine RGB frame axes, frame
  // labels, and green parent-child links. This is the app's real TF overlay
  // with unrelated scene entities hidden for the capture, not a mock. Paused
  // at T+0, where every absolute topic has an exact first sample and the
  // booster/fairing/satellite links are active. Close local camera + small
  // axis length so the demo's 6–18 m frame offsets and links separate visibly
  // (models are drawn at MODEL_SCALE=100 and would otherwise dominate).
  "globe-tf": async () => {
    setPanes([{ type: "globe" }]);
    hideEmptyHud();
    setShowTF(true);
    pauseAt(0);
    const g = globePane();
    if (g) {
      state.tfAxisLength = 6;
      localStorage.setItem("mviz-tf-axis", "6");
      g.camMode = "free"; // hold the camera still for the capture
      g.viewer.trackedEntity = undefined;
      g.viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      const pos = partPositionAt("vehicle", state.currentT);
      if (pos) g.viewer.camera.lookAt(pos, new Cesium.HeadingPitchRange(0.7, -0.35, 120));
      // Apply the hide AFTER the final seek/camera update so nothing recomputes
      // entity visibility during the render settle (all clocks stay paused).
      for (const en of g.viewer.entities.values) {
        if (!en._isTFTree) en.show = false;
      }
      g.updateTFTree?.();
      // Capture-only label layout: keep every real frame/axis/link, but move
      // frame names apart and show the X/Y/Z text legend on the vehicle only.
      // This avoids illegible stacks for frames whose recorded origins are
      // only a few metres apart; it does not alter positions or graph edges.
      const labelOffsets = {
        vehicle: [0, 24], electronics_bay: [95, 22], booster: [72, 12],
        fairing_a: [72, -18], fairing_b: [-72, -18], satellite: [0, -32],
      };
      for (const frame of g.tfTree?.frames || []) {
        for (const en of frame.entities) {
          if (en.label) en.label.disableDepthTestDistance = Number.POSITIVE_INFINITY;
          if (en._tfRole === "label") {
            const [x, y] = labelOffsets[frame.id] || [0, -20];
            en.label.pixelOffset = new Cesium.Cartesian2(x, y);
          } else if (frame.id !== "vehicle" && en._tfRole === "axis" && en.label) {
            en.show = false;
          }
        }
      }
    }
    pauseClocks();
    hideToast();
  },

  // Value-colored track points: keep the real track polylines and sample points
  // but hide models/markers/other entities, then fit the ascent subset in world
  // space. This makes the ParaView driver colors readable instead of letting
  // the MODEL_SCALE=100 rocket fill the camera or shrinking them to one pixel.
  "globe-color": async () => {
    setPanes([{ type: "globe", colorBy: colorBySpeed() }]);
    hideEmptyHud();
    pauseAt(480.2);
    const g = globePane();
    if (g) {
      for (const en of g.viewer.entities.values) {
        if (!en._isTrack && !en._isTrackPt) en.show = false;
      }
      g.camMode = "free";
      g.viewer.trackedEntity = undefined;
      g.viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      const points = (g._fullTrack?.vehicle || [])
        .filter(([t]) => t <= 520)
        .map(([, position]) => position);
      if (points.length) {
        const sphere = Cesium.BoundingSphere.fromPoints(points);
        g.viewer.camera.flyToBoundingSphere(sphere, {
          duration: 0,
          offset: new Cesium.HeadingPitchRange(0.7, -0.5, 0),
        });
      } else {
        frameGlobe(g.viewer);
      }
    }
    pauseClocks();
    hideToast();
  },

  // Globe pane inspector: the camera panel (mode / follow / look-at / fixed
  // rotations / offset) plus export and color-mapping sections.
  "camera-props": async () => {
    baseline();
    pauseAt(480.2);
    selectOnly("vehicle");
    const g = globePane();
    if (g) {
      state.selPane = g;
      setInspector({ kind: "pane" });
    }
    hideToast();
  },

  // NED widget chooser: a real click inside the globe pane's NED canvas opens
  // the NED/ENU/ECEF context menu. Single globe pane (no floating profile) and
  // whole-globe camera. For this capture only, move the real menu above the
  // widget so all three choices are visible; its items and behavior are unchanged.
  "ned-menu": async () => {
    setPanes([{ type: "globe" }]);
    hideEmptyHud();
    pauseAt(480.2);
    const g = globePane();
    if (g) frameGlobe(g.viewer);
    if (g && g.nedCanvas) {
      const r = g.nedCanvas.getBoundingClientRect();
      g.nedCanvas.dispatchEvent(new MouseEvent("click", {
        bubbles: true,
        clientX: r.left + 12,
        clientY: r.top + 12,
      }));
      await waitFor(() => !!document.getElementById("ctx-menu"));
      const menu = document.getElementById("ctx-menu");
      menu.style.left = `${Math.max(8, r.left)}px`;
      menu.style.top = `${Math.max(8, r.top - menu.offsetHeight - 8)}px`;
    }
    pauseClocks();
    hideToast();
  },

  // X-vs-Y plot: altitude against speed (two selected topics dropped together).
  "plot2d-xy": async () => {
    setPanes([
      { type: "globe" },
      {
        type: "plot",
        mode: "xy",
        series: null,
        xy: {
          x: { partId: "vehicle", topicName: "/status/vehicle/speed" },
          y: { partId: "vehicle", topicName: "/mviz/objects/vehicle/position", comp: "alt" },
        },
      },
    ]);
    pauseAt(480.2);
    hideToast();
  },

  // 2D plot with ParaView value colors: points colored by vehicle speed plus
  // the scalar bar in the reserved right margin.
  "plot2d-color": async () => {
    setPanes([
      { type: "globe" },
      {
        type: "plot",
        series: [{ partId: "vehicle", topicName: "/mviz/objects/vehicle/position", comp: "alt" }],
        colorBy: colorBySpeed(),
      },
    ]);
    pauseAt(480.2);
    hideToast();
  },

  // 2D plot pane inspector: curve rows (color/axis/remove), points toggle,
  // export buttons, selection mode, and axis limits.
  "plot2d-props": async () => {
    setPanes([
      { type: "globe" },
      {
        type: "plot",
        series: [
          { partId: "vehicle", topicName: "/mviz/objects/vehicle/position", comp: "alt" },
          { partId: "vehicle", topicName: "/status/vehicle/speed", axis: "y1" },
        ],
      },
    ]);
    pauseAt(480.2);
    const plot = state.panes.find((p) => p.type === "plot");
    if (plot) {
      state.selPane = plot;
      setInspector({ kind: "pane" });
    }
    hideToast();
  },

  // 3D plot with event markers, value-colored points, and the scalar bar.
  "plot3d-color": async () => {
    setPanes([
      { type: "globe" },
      {
        type: "plot3d",
        axes: [
          { partId: "vehicle", topicName: "/status/vehicle/alt" },
          { partId: "vehicle", topicName: "/status/vehicle/speed" },
          { partId: "vehicle", topicName: "/propulsion/vehicle/thrust" },
        ],
        showEvents: true,
        colorBy: colorBySpeed(),
      },
    ]);
    pauseAt(480.2);
    hideToast();
  },

  // 3D plot pane inspector: axes list, export buttons, color mapping, limits.
  "plot3d-props": async () => {
    setPanes([
      { type: "globe" },
      {
        type: "plot3d",
        axes: [
          { partId: "vehicle", topicName: "/status/vehicle/alt" },
          { partId: "vehicle", topicName: "/status/vehicle/speed" },
          { partId: "vehicle", topicName: "/propulsion/vehicle/thrust" },
        ],
      },
    ]);
    pauseAt(480.2);
    const p3 = state.panes.find((p) => p.type === "plot3d");
    if (p3) {
      state.selPane = p3;
      setInspector({ kind: "pane" });
    }
    hideToast();
  },

  // Topic multi-selection: three adjacent vehicle topics selected Excel-style,
  // their rows highlighted, a selected period lit across segments/events/dots,
  // and the X/Y counter in the bottom status bar. Other parts are contracted so
  // all three selected rows and the counter are visible in the same capture.
  "timeline-selection": async () => {
    baseline();
    pauseAt(480.2);
    state.contracted = new Set(state.rec.parts.filter((p) => p.id !== "vehicle").map((p) => p.id));
    localStorage.setItem("mviz-collapsed", JSON.stringify([...state.contracted]));
    renderTimelineRows();
    for (const key of ["vehicle|/status/vehicle/alt", "vehicle|/status/vehicle/speed", "vehicle|/propulsion/vehicle/thrust"]) toggleTopicCircle(key);
    state.timeSel = { t0: 460, t1: 520, name: "kick stage burn" };
    renderTimeSel();
    const row = document.querySelector('.tl-row.part[data-part="vehicle"]');
    if (row) row.scrollIntoView({ block: "center" });
    hideGlobePointEntities();
    frameGlobeIfPresent();
    hideToast();
  },

  // Single ROS message: one timeline sample dot selected (highlighted) and the
  // Settings panel showing the complete copyable message text. The fetch is
  // awaited so the capture never shows the loading placeholder.
  "timeline-message": async () => {
    baseline();
    const topic = findTopic("vehicle", "/status/vehicle/speed");
    const index = Math.min(30, topic.series.t.length - 1);
    const t = topic.series.t[index]; // exact recorded sample time
    pauseAt(t); // playhead sits ON the chosen sample
    // time window wrapped around the sample so its dot is visible and the
    // highlighted dot, the playhead, and the inspector all agree on t
    setTView(Math.max(0, t - 5), Math.min(state.rec.duration_s, t + 5));
    const m = await import("./messageinspect.js");
    await m.selectMessage("vehicle", "/status/vehicle/speed", t, index);
    await waitFor(() => {
      const el = document.getElementById("message-text");
      return el && el.value && !el.value.startsWith("Loading") && el.value.includes("data:");
    });
    // scroll the real topic row (with its highlighted selected dot) into view,
    // centered in the timeline, so row + dot + inspector are visible together
    const row = document.querySelector('.tl-row.topic[data-topic="vehicle|/status/vehicle/speed"]');
    if (row) row.scrollIntoView({ block: "center" });
    pauseAt(t); // re-assert the paused state at the same t; does not reset scroll
    frameGlobeIfPresent();
    hideToast();
  },

  // Compact periods: two collapsed 40 px spans on the time axis and the
  // left-click menu of a compact marker (Expand period / Remove compact).
  "timeline-compact": async () => {
    baseline();
    const tab = state.tabs[state.activeTab];
    tab.compactPeriods = [
      { id: "doc-staging", name: "staging", t0: 100, t1: 200, width: 40, collapsed: true },
      { id: "doc-kick", name: "kick burn", t0: 460, t1: 520, width: 40, collapsed: true },
    ];
    invalidateTimelineMap();
    setTView(0, 600);
    pauseAt(150); // compact geometry pins the window; the seek cannot recenter it
    const marker = document.querySelector(".compact-period");
    if (marker) {
      // real UI path: left-click the compact marker at its actual center so the
      // menu opens adjacent to the marker (not detached elsewhere on the page)
      const r = marker.getBoundingClientRect();
      marker.dispatchEvent(new MouseEvent("click", {
        bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
      }));
    }
    await waitFor(() => !!document.getElementById("ctx-menu"));
    frameGlobeIfPresent();
    hideToast();
  },

  // Matrix constant: the labeled 3×3 vehicle/aero/Cd Float64MultiArray table in
  // the topic inspector at the current playback time.
  "matrix-table": async () => {
    baseline();
    pauseAt(480.2);
    setInspector({ kind: "topic", partId: "vehicle", topicName: "/aero/vehicle/Cd" });
    hideToast();
  },

  // Raw ROS inspection: the Inspect-topic tab named after the topic, with every
  // undecimated message as plain text plus Refresh / Download .txt actions.
  // Uses the schema-2 vehicle/ephemeris topic so the capture shows real nested
  // EphemerisSample messages (the matrix-table shot covers aero/Cd separately).
  // The asynchronous full-text fetch is awaited before the capture.
  "raw-topic": async () => {
    baseline();
    hideEmptyHud(); // the empty HUD chip would cover the first raw-text lines
    pauseAt(480.2);
    const m = await import("./topicinspect.js");
    m.openTopicInspector("vehicle", "/ephemeris/vehicle");
    await waitFor(() => {
      const p = state.panes.find((x) => x.type === "raw");
      return p && p.rawText && p.rawText.includes("EphemerisSample");
    });
    pauseClocks();
    hideToast();
  },

  // Night theme: the whole console with the effective dark theme applied
  // (globe base/background colors follow the theme too).
  "theme-night": async () => {
    baseline("night");
    pauseAt(480.2);
    frameGlobeIfPresent();
    hideToast();
  },

  // Theme preference: General settings with the System/Light/Dark pills —
  // "System" active (the context's color scheme is light, so the effective
  // theme stays light) — plus the map and TF-tree display controls.
  "theme-preference": async () => {
    baseline();
    applyTheme("system");
    setShowTF(true);
    pauseAt(480.2);
    setInspector({ kind: "general" });
    hideToast();
  },

  // Export + color-mapping props: a 2D plot pane with value coloring selected,
  // so the inspector shows the Export buttons (PNG/JPG/CSV/SVG) and the full
  // ParaView transfer-function editor with its preview and control points.
  "export-props": async () => {
    setPanes([
      { type: "globe" },
      {
        type: "plot",
        series: [{ partId: "vehicle", topicName: "/mviz/objects/vehicle/position", comp: "alt" }],
        colorBy: colorBySpeed(),
      },
    ]);
    pauseAt(480.2);
    const plot = state.panes.find((p) => p.type === "plot");
    if (plot) {
      state.selPane = plot;
      setInspector({ kind: "pane" });
    }
    hideToast();
  },

  // View tabs: three named tabs in the tab bar (the active one highlighted).
  "view-tabs": async () => {
    baseline();
    pauseAt(480.2);
    addTab();
    state.tabs[1].name = "Plots";
    addTab();
    state.tabs[2].name = "3D view";
    switchTab(0);
    pauseClocks();
    hideToast();
  },

  // Bottom status bar: selection counter (left), paused T+/rate/mode readout,
  // density pills, theme toggle, bag-status pill, and reload/auto-refresh.
  "recording-status": async () => {
    baseline();
    pauseAt(480.2);
    hideToast();
  },

  // Pinned live values (side panel) plus the HUD overlay with picked topics,
  // both filled at the paused capture time T+480.2 s.
  "pins-hud": async () => {
    baseline();
    state.pinned = new Set(["vehicle|/status/vehicle/alt", "vehicle|/status/vehicle/speed", "electronics_bay|/electrical/electronics_bay/power_consumption"]);
    localStorage.setItem("mviz-pins", JSON.stringify([...state.pinned]));
    renderPinned();
    state.hudTopics = ["vehicle|/status/vehicle/alt", "vehicle|/status/vehicle/speed"];
    localStorage.setItem("mviz-hud", JSON.stringify(state.hudTopics));
    renderHudTopics();
    pauseAt(480.2);
    const pins = document.getElementById("pinned-list");
    if (pins) pins.scrollIntoView({ block: "center" });
    hideGlobePointEntities();
    frameGlobeIfPresent();
    hideToast();
  },

  // Event style editor: a real right-click on an event sublevel chip opens the
  // shape list + color picker context menu.
  "event-styles": async () => {
    baseline();
    pauseAt(480.2);
    const head = document.querySelector(".ev-subhead[data-kind='imported']");
    if (head) {
      head.scrollIntoView({ block: "nearest", inline: "nearest" });
      const r = head.getBoundingClientRect();
      head.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
      }));
    }
    await waitFor(() => !!document.getElementById("ctx-menu"));
    hideGlobePointEntities();
    frameGlobeIfPresent();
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
