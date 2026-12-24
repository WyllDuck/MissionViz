import { state, nextPaneId, globePanes, findTopic, isNumericTopic, showHint, topicKey, topicUnitsStr, positionTopic, isPositionTopic } from './state.js';
import { fitPane, followNow, selectionPoints, avgOf, frameGlobe, applyEntityVisibility, setShowTF, syncTFControls } from './selection.js';
import { frameIsometric, drawNED } from './plotting_tools/mapview/view3d.js';
import { destroyCanvasGlobe } from './plotting_tools/mapview/canvas_globe.js';
import { destroyLeafletMap } from './plotting_tools/mapview/leaflet_map.js';
import { Plot2DTool } from './plotting_tools/plot2d/plot2d.js';
import { Plot3DTool } from './plotting_tools/plot3d/plot3d.js';
import { MapViewTool } from './plotting_tools/mapview/view3d.js';
import { RawTopicTool } from './plotting_tools/rawtopic/rawtopic.js';
import { setInspector, renderProperties } from './settings.js';

// pane type -> tool class: each tool (in plotting_tools/<type>/) owns its
// rendering AND its settings UI; this module only dispatches
const TOOLS = { plot: Plot2DTool, plot3d: Plot3DTool, globe: MapViewTool, raw: RawTopicTool };
// Every pane ever rendered, including objects replaced in-place and inactive
// tabs. state.panes alone cannot tear those down after it is re-pointed/spliced.
const initializedPanes = new Set();
import { rewireClock } from './clock.js';
import { showCtx } from './ctxmenu.js';
import { saveTabs } from './tabs.js';
function makeProfilePane() {
  const part =
    state.rec.parts.find((p) => p.id === "vehicle" && positionTopic(p)) ||
    state.rec.parts.find((p) => positionTopic(p));
  if (!part) return null;
  const pos = positionTopic(part);
  return {
    id: nextPaneId(), type: "plot",
    series: [{ partId: part.id, topicName: pos.name, comp: "alt" }],
    floating: true,
    // bottom-left, above the FIT/FRM/FRZ cluster and the NED widget
    fpos: { left: 12, bottom: 208, width: 360, height: 190 },
  };
}

function renderViewports() {
  const teardownPanes = new Set(initializedPanes);
  for (const p of state.panes) teardownPanes.add(p);
  try {
    if (state.master?.clock) state.playing = state.master.clock.shouldAnimate;
  } catch (_) { /* an already-destroyed master clock must not block teardown */ }
  if (state.master && state.tickHandler) {
    try {
      state.master.clock.onTick.removeEventListener(state.tickHandler);
    } catch (_) { /* master viewer already destroyed */ }
  }
  state.master = null;
  state.tickHandler = null;
  state.partProps = {};
  for (const p of teardownPanes) {
    if (p._ro) p._ro.disconnect();
    if (p._ro3) p._ro3.disconnect();
    if (p._onResize) window.removeEventListener("resize", p._onResize);
    if (p._floatResize) {
      window.removeEventListener("resize", p._floatResize);
      p._floatResize = null;
    }
    destroyLeafletMap(p);
    destroyCanvasGlobe(p);
    if (p._handler) {
      try { p._handler.destroy(); } catch (_) {}
      p._handler = null;
    }
    if (p.viewer) {
      if (p._labelCamHandler) {
        try { p.viewer.camera.changed.removeEventListener(p._labelCamHandler); } catch (_) {}
        p._labelCamHandler = null;
      }
      p.labelOverlay = null;
      try { p.viewer.trackedEntity = undefined; } catch (_) {}
      try { p.viewer.destroy(); } catch (_) {}
      p.viewer = null;
    }
    // Info-layer primitives are owned by the destroyed viewer, not by the pane.
    p.overlayPrimitives = {};
    p.overlayViewer = null;
    if (p.chart) {
      p.chart.destroy();
      p.chart = null;
    }
  }
  initializedPanes.clear();

  const vp = document.getElementById("viewports");
  layoutGrid();
  vp.querySelectorAll(".pane").forEach((el) => el.remove());

  // per-pane option defaults (selection mode, events overlay, axis limits)
  for (const p of state.panes) {
    if (p.selMode === undefined) p.selMode = "filter";   // "filter" = show only the selected period · "highlight" = all data + shaded selection
    if (p.showEvents === undefined) p.showEvents = false;
    if (p.evSel === undefined) p.evSel = null; // per-pane event selection: null = all, else eventKey[]
    if (p.evBars === undefined) p.evBars = false; // 2D plots: horizontal event bars instead of vertical lines
    if (p.limits === undefined) p.limits = null;         // 2D: {x:{auto,min,max}, y:{...}, y1:{...}}
    if (p.limits3 === undefined) p.limits3 = null;       // 3D: [{auto,min,max} x3]
  }

  // empty tab: placeholder that accepts topic drops (creates the first pane)
  vp.querySelectorAll(".vp-empty").forEach((el) => el.remove());
  if (!state.panes.length) {
    const empty = document.createElement("div");
    empty.className = "vp-empty";
    empty.textContent = "empty view tab — drag topics here to open a plot, or use View ▸ Split vertically / horizontally to add a 3D view";
    empty.addEventListener("dragover", (e) => {
      const types = [...e.dataTransfer.types];
      if (types.includes("application/x-mviz-topic") || types.includes("application/x-mviz-topics")) {
        e.preventDefault();
        empty.classList.add("drop-target");
      }
    });
    empty.addEventListener("dragleave", () => empty.classList.remove("drop-target"));
    empty.addEventListener("drop", (e) => {
      e.preventDefault();
      empty.classList.remove("drop-target");
      try {
        const listRaw = e.dataTransfer.getData("application/x-mviz-topics");
        if (listRaw) { dropSelectionOnPane(null, JSON.parse(listRaw)); return; }
        const data = JSON.parse(e.dataTransfer.getData("application/x-mviz-topic"));
        const ser = seriesForTopic(data.part, data.topic);
        if (!ser.length) { showHint(`cannot plot ${data.part}/${data.topic}`); return; }
        state.panes.push({ id: nextPaneId(), type: "plot", series: ser });
        autoLayout();
        renderViewports();
      } catch (_) { /* ignore bad drops */ }
    });
    vp.appendChild(empty);
  }

  for (const p of state.panes) {
    initializedPanes.add(p);
    const el = document.createElement("div");
    el.className = "pane";
    el.innerHTML =
      `<div class="pane-head"><span class="pane-title"></span>` +
      `<span class="pane-actions">` +
      `<button class="pane-btn float" title="Float this view over the globe (press again to dock it back)">⤢</button>` +
      `<button class="pane-btn close" title="Close this pane">✕</button></span></div><div class="pane-body"></div>`;
    const title = el.querySelector(".pane-title");
    const body = el.querySelector(".pane-body");
    p.el = el;
    p.bodyEl = body;
    p.tool = new TOOLS[p.type](p); // the tool instance for this pane
    if (p.type === "globe") {
      title.textContent = "3D view";
      el.querySelector(".float").style.display = "none";
      p.camMode = p.camMode || "follow";
      // Frames is a per-pane secondary filter; the persisted global TF-tree
      // switch is independent, so pane creation order cannot hide the overlay.
      p.opts = p.opts || { labels: true, traces: true, points: true, frames: true };
      p.tool.render(body); // MapViewTool -> initGlobeInto
      if (!p.viewer) title.textContent = p.leafletMap ? "Map (fallback)" : p.canvasGlobe ? "2D globe (fallback)" : "3D view unavailable";
      if (p.viewer) {
      // camera tools: bottom-left of the 3D pane (NED widget sits in the corner)
      const tools = document.createElement("div");
      tools.className = "pane-tools";
      tools.innerHTML =
        `<button data-act="fit" title="Fit the selected part(s) into the window (max zoom)">FIT</button>` +
        `<button data-act="frame" title="Camera fixed to the object's ENU frame (FRM)">FRM</button>` +
        `<button data-act="attach" title="Camera fixed to the object's BODY frame — if the object turns, the camera turns with it (ATC)">ATC</button>` +
        `<button data-act="freeze" title="Freeze the camera at its current pose (FRZ)">FRZ</button>`;
      el.appendChild(tools);
      p.paneTools = tools;
      p.syncCamBtns = () => {
        tools.querySelector('[data-act="frame"]').classList.toggle("active", p.camMode === "frame");
        tools.querySelector('[data-act="attach"]').classList.toggle("active", p.camMode === "attach");
        tools.querySelector('[data-act="freeze"]').classList.toggle("active", p.camMode === "frozen");
      };
      p.syncCamBtns();
      tools.querySelector('[data-act="fit"]').addEventListener("click", () => fitPane(p));
      tools.querySelector('[data-act="frame"]').addEventListener("click", () => {
        p.camMode = p.camMode === "frame" ? "follow" : "frame";
        if (p.camMode === "frame") {
          p.frozenFrame = null;
          if (p.viewer.trackedEntity) p.viewer.trackedEntity = undefined;
        }
        p.syncCamBtns();
        followNow();
      });
      tools.querySelector('[data-act="attach"]').addEventListener("click", () => {
        p.camMode = p.camMode === "attach" ? "follow" : "attach";
        if (p.camMode === "attach") {
          p.frozenFrame = null;
          if (p.viewer.trackedEntity) p.viewer.trackedEntity = undefined;
        }
        p.syncCamBtns();
        followNow();
      });
      tools.querySelector('[data-act="freeze"]').addEventListener("click", () => {
        if (p.frozenFrame) {
          p.frozenFrame = null;
          p.camMode = "follow";
          followNow();
        } else {
          const want = state.selection.size ? selectionPoints(state.currentT) : null;
          const F0 =
            want && !want.earth && want.pts.length
              ? Cesium.Transforms.eastNorthUpToFixedFrame(avgOf(want.pts))
              : p.viewer.camera._transform;
          p.frozenFrame = Cesium.Matrix4.clone(F0);
          p.camMode = "frozen";
          p.viewer.trackedEntity = undefined;
          p.viewer.camera.lookAtTransform(p.frozenFrame); // rotation now pivots around the frozen frame
        }
        p.syncCamBtns();
      });
      // bottom-center view tabs (isometric Home / Top view / Orbit) + option chips
      const vt = document.createElement("div");
      vt.className = "view-tabs";
      vt.innerHTML =
        `<button data-v="home" class="home-view" title="Isometric home view — frame all tracks (45° heading, 35.264° pitch)" aria-label="Isometric home view">` +
        `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M3 11.5 12 4l9 7.5M5.5 10v10h13V10M9 20v-6h6v6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Iso</span></button>` +
        `<button data-v="top" title="Top-down view over the selection (or the globe)">Top view</button>` +
        `<button data-v="orbit" title="Orbit the selected part">Orbit</button>` +
        `<span class="vt-sep"></span>` +
        `<button class="chip" data-c="labels" title="Part labels">Labels</button>` +
        `<button class="chip" data-c="traces" title="Trajectories (traces)">Traces</button>` +
        `<button class="chip" data-c="points" title="Data points along the tracks">Points</button>` +
        `<button class="chip" data-c="frames" title="Part reference frames (TF axes)">Frames</button>`;
      el.appendChild(vt);
      p.viewTabs = vt;
      vt.querySelector('[data-v="home"]').addEventListener("click", () => {
        releaseCamera(p);
        frameIsometric(p.viewer);
        setVTActive(p, "home");
      });
      vt.querySelector('[data-v="top"]').addEventListener("click", () => {
        releaseCamera(p);
        const want = state.selection.size ? selectionPoints(state.currentT) : null;
        if (want && !want.earth && want.pts.length)
          p.viewer.camera.lookAt(avgOf(want.pts), new Cesium.HeadingPitchRange(0, -Math.PI / 2, 3e6));
        else frameGlobe(p.viewer);
        setVTActive(p, "top");
      });
      vt.querySelector('[data-v="orbit"]').addEventListener("click", () => {
        p.camMode = "follow";
        p.frozenFrame = null;
        p.syncCamBtns();
        followNow();
        setVTActive(p, "orbit");
      });
      vt.querySelectorAll(".chip").forEach((chip) => {
        const c = chip.dataset.c;
        chip.classList.toggle("active", c === "frames" ? state.showTF && (p.opts.frames ?? true) : (p.opts[c] ?? true));
        chip.addEventListener("click", () => {
          if (c === "frames" && !state.showTF) {
            p.opts.frames = true;
            setShowTF(true); // also synchronizes General + View + every pane chip
          } else {
            p.opts[c] = !(p.opts[c] ?? true);
            if (c !== "frames") chip.classList.toggle("active", p.opts[c]);
            for (const id in p.byPart || {}) applyEntityVisibility(p, id);
            if (c === "frames") { p.updateTFTree?.(); syncTFControls(); }
          }
          saveTabs();
        });
      });
      // NED orientation widget in the bottom-left corner
      const ned = document.createElement("canvas");
      ned.className = "ned";
      ned.width = 92;
      ned.height = 92;
      ned.title = "NED axes as seen in this view";
      p.nedCanvas = ned;
      el.appendChild(ned);
      p.viewer.camera.percentageChanged = 0.001;
      p.viewer.camera.changed.addEventListener(() => drawNED(p));
      // click the widget to switch the orientation standard (NED / ENU / ECEF)
      ned.addEventListener("click", (e) => {
        e.stopPropagation();
        const labels = { ned: "NED (North-East-Down)", enu: "ENU (East-North-Up)", ecef: "ECEF (world X-Y-Z)" };
        showCtx(e.clientX, e.clientY, [
          [
            { info: true, head: true, label: "Orientation indicator — click to change" },
            ...["ned", "enu", "ecef"].map((m) => ({
              label: labels[m] + (state.nedMode === m ? " ✓" : ""),
              action: () => {
                state.nedMode = m;
                localStorage.setItem("mviz-ned", m);
                globePanes().forEach((g) => g.nedCanvas && drawNED(g));
              },
            })),
          ],
        ]);
      });
      }
    } else if (p.type === "raw") {
      const ref = p.rawTopic || {};
      title.textContent = `${ref.partId || "topic"}/${ref.topicName || "ROS messages"}`;
      p.tool.render(body); // RawTopicTool -> full undecimated ROS message text
    } else if (p.type === "plot3d") {
      title.textContent = `3D plot (${(p.axes || []).length}/3 axes)`;
      p.tool.render(body); // Plot3DTool -> buildPlot3dInto
    } else {
      title.textContent = plotTitle(p);
      p.tool.render(body); // Plot2DTool -> buildPlotInto
    }
    el.querySelector(".close").style.display = state.panes.length > 1 ? "" : "none";
    el.querySelector(".close").addEventListener("click", () => closePane(p));
    el.querySelector(".float").addEventListener("click", () => (p.floating ? dockPane(p) : floatPane(p)));
    // clicking a pane's header selects it -> the inspector shows THIS TOOL's
    // own settings UI (pane.tool.props), dispatched by settings.js
    el.querySelector(".pane-head").addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      state.selPane = p;
      document.querySelectorAll(".pane-head").forEach((h) => h.classList.remove("sel"));
      el.querySelector(".pane-head").classList.add("sel");
      setInspector({ kind: "pane" });
    });
    body.addEventListener("dragover", (e) => {
      const types = [...e.dataTransfer.types];
      if (types.includes("application/x-mviz-topic") || types.includes("application/x-mviz-topics")) {
        e.preventDefault();
        el.classList.add("drop-target");
      }
    });
    body.addEventListener("dragleave", () => el.classList.remove("drop-target"));
    body.addEventListener("drop", (e) => {
      e.preventDefault();
      el.classList.remove("drop-target");
      try {
        const listRaw = e.dataTransfer.getData("application/x-mviz-topics");
        if (listRaw) {
          dropSelectionOnPane(p, JSON.parse(listRaw));
          return;
        }
        dropTopicOnPane(p, JSON.parse(e.dataTransfer.getData("application/x-mviz-topic")), e);
      } catch (_) { /* ignore bad drops */ }
    });
    if (p.floating && p.type !== "globe") floatPane(p);
    else vp.appendChild(el);
  }
  rewireClock();
  followNow();
  saveTabs(); // persist the active tab's pane layout
}

function releaseCamera(p) {
  p.camMode = "free";
  p.frozenFrame = null;
  p.camLookAt = null;
  p._camOff = null;
  if (p.camRot) p.camRot.on = false;
  if (p.viewer?.trackedEntity) p.viewer.trackedEntity = undefined;
  // Follow/attach modes use lookAtTransform; Home/Top must frame in world ECEF,
  // not inside a stale anchor frame left by one of those modes.
  if (p.viewer) p.viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  p.syncCamBtns?.();
}

function setVTActive(p, v) {
  if (!p.viewTabs) return;
  p.viewTabs.querySelectorAll("[data-v]").forEach((b) => b.classList.toggle("active", b.dataset.v === v));
}

// ---------------- floating panes (plots hover over the globe) ----------------
function floatPane(p) {
  p.floating = true;
  const layer = document.getElementById("float-layer");
  if (!layer) return;
  layer.appendChild(p.el);
  p.el.classList.add("floating");
  if (!p.fpos) {
    const i = state.panes.filter((x) => x.floating).length;
    p.fpos = { left: 60 + i * 36, top: 48 + i * 32, width: 430, height: 270 };
  }

  // Keep floating panes inside the available viewport. The default profile
  // uses a bottom offset for large globes, but that offset can be negative on
  // short screens; clamp both axes instead of clipping the pane off-screen.
  const place = () => {
    const f = p.fpos;
    const layerW = layer.clientWidth;
    const layerH = layer.clientHeight;
    if (!layerW || !layerH) return;
    const width = Math.min(f.width || 430, Math.max(0, layerW - 16));
    const height = Math.min(f.height || 270, Math.max(0, layerH - 16));
    let left = f.left != null ? f.left : 60;
    let top = f.top != null ? f.top : f.bottom != null ? layerH - f.bottom - height : 48;
    const maxTop = Math.max(0, layerH - height);
    const minTop = f.top == null && f.bottom != null ? Math.min(64, maxTop) : 0;
    left = Math.max(0, Math.min(left, Math.max(0, layerW - width)));
    top = Math.max(minTop, Math.min(top, maxTop));
    p.el.style.left = left + "px";
    p.el.style.top = top + "px";
    p.el.style.bottom = "auto";
    p.el.style.right = "auto";
    p.el.style.width = width + "px";
    p.el.style.height = height + "px";
  };
  place();
  if (!p._floatResize) {
    p._floatResize = place;
    window.addEventListener("resize", p._floatResize);
  }

  // drag by the header
  const head = p.el.querySelector(".pane-head");
  if (head && !head._dragWired) {
    head._dragWired = true;
    head.addEventListener("mousedown", (e) => {
      if (!p.floating || e.target.closest("button")) return;
      const r = p.el.getBoundingClientRect();
      const ox = e.clientX - r.left, oy = e.clientY - r.top;
      const mv = (ev) => {
        p.fpos.left = ev.clientX - ox;
        p.fpos.top = ev.clientY - oy;
        p.fpos.bottom = null;
        p.el.style.left = p.fpos.left + "px";
        p.el.style.top = p.fpos.top + "px";
        p.el.style.bottom = "auto";
      };
      const up = () => {
        window.removeEventListener("mousemove", mv);
        window.removeEventListener("mouseup", up);
      };
      window.addEventListener("mousemove", mv);
      window.addEventListener("mouseup", up);
      e.preventDefault();
    });
  }
  layoutGrid();
}
function dockPane(p) {
  p.floating = false;
  if (p._floatResize) {
    window.removeEventListener("resize", p._floatResize);
    p._floatResize = null;
  }
  p.el.classList.remove("floating");
  p.el.style.cssText = "";
  const vp = document.getElementById("viewports");
  const gridPanes = state.panes.filter((x) => x !== p && !x.floating && x.el && x.el.parentElement === vp);
  const idx = state.panes.filter((x) => !x.floating).indexOf(p);
  const ref = gridPanes[idx + 1];
  if (ref) vp.insertBefore(p.el, ref.el);
  else vp.appendChild(p.el);
  layoutGrid();
}

function autoLayout() {
  const n = state.panes.length;
  if (n <= 1) {
    state.cols = 1;
    state.rows = 1;
  } else if (n === 2) {
    state.cols = 2;
    state.rows = 1;
  } else {
    state.cols = 2;
    state.rows = 2;
  }
}

// grid layout is derived from the DOCKED panes only: when a pane floats over
// the globe, the remaining panes re-expand to use the freed space
function layoutGrid() {
  const vp = document.getElementById("viewports");
  vp.classList.toggle("has-floating", state.panes.some((p) => p.floating));
  const n = state.panes.filter((p) => !p.floating).length;
  const cols = n <= 1 ? 1 : 2;
  const rows = n <= 1 ? 1 : n === 2 ? 1 : 2;
  vp.style.gridTemplateColumns = `repeat(${cols}, minmax(0,1fr))`;
  vp.style.gridTemplateRows = `repeat(${rows}, minmax(0,1fr))`;
}
function splitV() {
  if (state.panes.length < 4) state.panes.push({ id: nextPaneId(), type: "globe" });
  if (state.cols < 2) state.cols = 2;
  else if (state.rows < 2) state.rows = 2;
  renderViewports();
}
function splitH() {
  if (state.panes.length < 4) state.panes.push({ id: nextPaneId(), type: "globe" });
  if (state.rows < 2) state.rows = 2;
  else if (state.cols < 2) state.cols = 2;
  renderViewports();
}
function singleView() {
  state.panes.splice(0, state.panes.length, { id: nextPaneId(), type: "globe" }); // in-place (tab-safe)
  state.cols = 1;
  state.rows = 1;
  renderViewports();
}
function closePane(p) {
  if (state.panes.length <= 1) return;
  if (p.type === "globe" && p.viewer && globePanes().length <= 1) {
    showHint("Keep at least one 3D view open");
    return;
  }
  const i = state.panes.indexOf(p);
  if (i >= 0) state.panes.splice(i, 1); // in-place: state.panes is the active tab's array
  autoLayout();
  renderViewports();
}

// ---------------- plot panes: multi-curve + dual axis + 3D ordered-drop ----------------
function plotTitle(p) {
  if (p.mode === "xy" && p.xy)
    return `${p.xy.y.partId}/${p.xy.y.topicName}${p.xy.y.comp ? ":" + p.xy.y.comp : ""}  vs  ${p.xy.x.partId}/${p.xy.x.topicName}${p.xy.x.comp ? ":" + p.xy.x.comp : ""}`;
  return (p.series || []).map((s) => `${s.partId}/${s.topicName}${s.comp ? ":" + s.comp : ""}`).join("  ");
}

// dropping a multi-SELECTION of topics onto a pane auto-activates the plot:
//   1 topic  -> 2D plot against time
//   2 topics -> 2D plot of one against the other (X vs Y)
//   3 topics -> 3D plot (drop/selection order = axes)
function nonPlottableTopic(topic) {
  return !topic || ["quaternion", "relative_state", "text", "matrix"].includes(topic.type);
}
function plottableSpec(d) {
  const t = findTopic(d.part, d.topic);
  if (nonPlottableTopic(t)) return null;
  if (isPositionTopic(t)) return { partId: d.part, topicName: d.topic, comp: "alt" };
  return { partId: d.part, topicName: d.topic };
}
function convertPaneTo(p, spec) {
  p.type = spec.type;
  p.series = spec.type === "plot" ? spec.series ?? null : null;
  p.axes = spec.axes || null;
  p.mode = spec.mode || null;
  p.xy = spec.xy || null;
  renderViewports();
}
function dropSelectionOnPane(p, list) {
  if (p?.type === "raw") {
    showHint("raw topic tabs are read-only — open a plot tab to drop topics");
    return;
  }
  const specs = list.map(plottableSpec);
  const usable = specs.filter(Boolean);
  const skipped = list.length - usable.length;
  if (!usable.length) {
    showHint("no plottable topics in the selection (text/quaternion/relative-state/matrix topics can't be plotted)");
    return;
  }
  if (skipped) showHint(`${skipped} selected topic(s) not plottable — skipped`);
  const openPane = (spec) => {
    if (state.panes.length < 4) {
      state.panes.push({ id: nextPaneId(), ...spec });
      autoLayout();
      renderViewports();
    } else {
      convertPaneTo(p, spec); // 4 panes already: convert the drop target
    }
  };
  if (usable.length === 1) {
    dropTopicOnPane(p, { part: usable[0].partId, topic: usable[0].topicName });
    return;
  }
  if (usable.length === 2) {
    openPane({ type: "plot", mode: "xy", xy: { x: usable[0], y: usable[1] }, series: null });
    return;
  }
  if (usable.length === 3) {
    const axes = [];
    for (const s of usable) {
      const t = findTopic(s.partId, s.topicName);
      if (!isNumericTopic(t)) {
        showHint(`3D plot needs 3 numeric scalar topics — rejected: ${s.partId}/${s.topicName}`);
        return;
      }
      axes.push({ partId: s.partId, topicName: s.topicName });
    }
    openPane({ type: "plot3d", axes });
    return;
  }
  showHint(`auto-plot supports 1–3 selected topics (got ${usable.length}): vs time / X-vs-Y / 3D`);
}
// series entries for a freshly dropped topic; non-scalar/text/matrix topics can't be plotted
function seriesForTopic(partId, topicName) {
  const topic = findTopic(partId, topicName);
  if (nonPlottableTopic(topic)) return [];
  if (isPositionTopic(topic))
    return [
      { partId, topicName, comp: "alt" },
      { partId, topicName, comp: "lat", hidden: true },
      { partId, topicName, comp: "lon", hidden: true },
    ];
  return [{ partId, topicName }];
}
function addSeriesToPlot(p, data) {
  const topic = findTopic(data.part, data.topic);
  if (!topic) return;
  if (nonPlottableTopic(topic)) {
    showHint(`cannot plot ${data.part}/${data.topic} (${topic.type} topic)`);
    return;
  }
  p.series = p.series || [];
  // dual y-axis: a curve with different units than the first goes to the right axis
  const base = p.series[0];
  const baseTopic = base && findTopic(base.partId, base.topicName);
  const sameUnits =
    baseTopic &&
    baseTopic.type === topic.type &&
    topicUnitsStr(baseTopic, topicKey(base.partId, base.topicName)) === topicUnitsStr(topic, topicKey(data.part, data.topic));
  const axis = sameUnits ? "y" : "y1";
  if (isPositionTopic(topic)) {
    p.series.push(
      { partId: data.part, topicName: data.topic, comp: "alt", axis },
      { partId: data.part, topicName: data.topic, comp: "lat", hidden: true, axis },
      { partId: data.part, topicName: data.topic, comp: "lon", hidden: true, axis }
    );
  } else {
    p.series.push({ partId: data.part, topicName: data.topic, axis });
  }
}
function addAxisTo3D(p, data) {
  const topic = findTopic(data.part, data.topic);
  if (!isNumericTopic(topic)) {
    showHint(`3D axis rejected — needs a numeric, non-binary scalar topic: ${data.part}/${data.topic}`);
    return;
  }
  p.axes = p.axes || [];
  if (p.axes.length >= 3) {
    showHint("3D plot already has 3 axes — right-click the 3D view to remove one");
    return;
  }
  if (p.axes.some((a) => a.partId === data.part && a.topicName === data.topic)) return;
  p.axes.push({ partId: data.part, topicName: data.topic });
}
function dropTopicOnPane(p, data, ev) {
  if (p?.type === "raw") {
    showHint("raw topic tabs are read-only — open a plot tab to drop topics");
    return;
  }
  const shift = !!(ev && ev.shiftKey);
  if (p.type === "plot3d") {
    addAxisTo3D(p, data);
    renderViewports();
    return;
  }
  if (shift) {
    // shift-drop a numeric topic = start/extend a 3D plot (drop order = axis 1,2,3)
    const t0 = findTopic(data.part, data.topic);
    if (!t0) {
      showHint(`unknown topic: ${data.part}/${data.topic}`);
      return;
    }
    if (!isNumericTopic(t0)) {
      showHint(`3D plot axes need numeric scalar topics (binary/text rejected): ${data.part}/${data.topic}`);
      return;
    }
    if (p.type === "globe") {
      // if a 3D plot pane already exists, extend it instead of opening another one
      const p3 = state.panes.find((x) => x.type === "plot3d");
      if (p3) {
        addAxisTo3D(p3, data);
        renderViewports();
        return;
      }
      if (state.panes.length < 4) {
        state.panes.push({ id: nextPaneId(), type: "plot3d", axes: [{ partId: data.part, topicName: data.topic }] });
        autoLayout();
      } else {
        p.type = "plot3d";
        p.axes = [{ partId: data.part, topicName: data.topic }];
        p.series = null;
      }
    } else {
      p.type = "plot3d";
      p.axes = [{ partId: data.part, topicName: data.topic }];
      p.series = null;
    }
    renderViewports();
    return;
  }
  // plain drop, by default:
  //   1 topic  -> new 2D plot pane
  //   2 topics -> same 2D plot, 2 curves (dual y-axis if units differ)
  //   3 numeric topics -> converted to a 3D plot (drop order = axes, green/blue/red)
  let target = p;
  if (p.type === "globe") {
    const existing = [...state.panes].reverse().find(
      (x) => x.type === "plot" && (x.series || []).length > 0 && (x.series || []).every((s) => isNumericTopic(findTopic(s.partId, s.topicName)))
    );
    if (existing && existing.series.length < 3) target = existing;
    else if (state.panes.length < 4) {
      const ser0 = seriesForTopic(data.part, data.topic);
      if (!ser0.length) {
        showHint(`cannot plot ${data.part}/${data.topic} (text/quaternion/relative-state/matrix topic)`);
        return;
      }
      state.panes.push({ id: nextPaneId(), type: "plot", series: ser0 });
      autoLayout();
      renderViewports();
      return;
    }
  }
  if (target.type === "plot3d") {
    addAxisTo3D(target, data);
    renderViewports();
    return;
  }
  if (target.type === "plot") {
    const topic = findTopic(data.part, data.topic);
    const ser = target.series || [];
    const allNumeric = ser.length > 0 && ser.every((s) => isNumericTopic(findTopic(s.partId, s.topicName)));
    if (topic && isNumericTopic(topic) && allNumeric && ser.length === 2) {
      // 3rd numeric topic dropped by default -> 3D plot, drop order = axis 1,2,3
      target.type = "plot3d";
      target.axes = [...ser.map((s) => ({ partId: s.partId, topicName: s.topicName })), { partId: data.part, topicName: data.topic }];
      target.series = null;
      renderViewports();
      return;
    }
    addSeriesToPlot(target, data);
    renderViewports();
    return;
  }
  // globe pane with 4 panes already: convert it into a plot pane
  const ser = seriesForTopic(data.part, data.topic);
  if (!ser.length) {
    showHint(`cannot plot ${data.part}/${data.topic} (text/quaternion/relative-state/matrix topic)`);
    return;
  }
  p.type = "plot";
  p.series = ser;
  renderViewports();
}
function plotTopicInNewPane(partId, topicName) {
  const ser = seriesForTopic(partId, topicName);
  if (!ser.length) {
    showHint(`cannot plot ${partId}/${topicName} (text/quaternion/relative-state/matrix topic)`);
    return;
  }
  if (state.panes.length < 4) {
    state.panes.push({ id: nextPaneId(), type: "plot", series: ser });
    autoLayout();
    renderViewports();
  } else {
    dropTopicOnPane(state.panes[state.panes.length - 1], { part: partId, topic: topicName });
  }
}
function new3DPlotPane() {
  if (state.panes.length < 4) {
    state.panes.push({ id: nextPaneId(), type: "plot3d", axes: [] });
    autoLayout();
    renderViewports();
  } else showHint("4 panes max — close one first");
}


export { renderViewports, setVTActive, floatPane, dockPane, autoLayout, layoutGrid, splitV, splitH, singleView, closePane, plotTitle, seriesForTopic, addSeriesToPlot, addAxisTo3D, dropTopicOnPane, dropSelectionOnPane, plotTopicInNewPane, new3DPlotPane, makeProfilePane };
