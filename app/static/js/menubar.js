import { state, globePanes, topicRefLabel } from './state.js';
import { splitV, splitH, singleView, new3DPlotPane } from './panes.js';
import { zoomToSelection, followNow, setShowTF, refreshSelectionClasses } from './selection.js';
import { frameAllTracks, setGraticule, setTerrain, setBaseMap, setBuildings, setInfoLayer, LAYER_STYLE } from './plotting_tools/mapview/view3d.js';
import { downloadBag } from './api.js';
import { toggleCompact, setTView, renderTimelineRows } from './timebar.js';
import { saveViewConfig } from './tabs.js';
import { toggleSidebar, renderPinned, renderProperties, setInspector } from './settings.js';
import { applyTheme } from './theme.js';
function buildMenubar() {
  const bar = document.getElementById("menubar");
  const closeMenus = () => {
    document.querySelectorAll(".menu.open").forEach((m) => m.classList.remove("open"));
    document.querySelectorAll(".menu-btn.open").forEach((b) => b.classList.remove("open"));
  };
  const menus = [
    {
      label: "File",
      items: [
        { label: "Open recording…", action: () => document.getElementById("file-input").click() },
        { label: "Open view config…", action: () => document.getElementById("view-config-input").click() },
        { label: "Reload", action: () => location.reload() },
        { sep: true },
        {
          label: "Download recording (.bag)",
          action: () => downloadBag(),
        },
        { sep: true },
        { label: "Save view config — this tab (.yaml)", action: () => saveViewConfig(false) },
        { label: "Save view config — all tabs (.yaml)", action: () => saveViewConfig(true) },
      ],
    },
    {
      label: "Edit",
      items: [
        { label: "Clear selection", action: () => { state.selection.clear(); state.selected = null; refreshSelectionClasses(); renderProperties(); followNow(); } },
        { label: "Select all parts", action: () => { state.selection = new Set(state.rec.parts.map((p) => p.id).filter((id) => id !== "earth")); refreshSelectionClasses(); followNow(); } },
        { sep: true },
        { label: "Unpin all topics", action: () => { state.pinned.clear(); localStorage.setItem("mviz-pins", "[]"); renderPinned(); } },
        { label: "Expand all parts", action: () => { state.contracted.clear(); localStorage.setItem("mviz-collapsed", "[]"); renderTimelineRows(); } },
      ],
    },
    {
      label: "View",
      items: [
        { label: "Split vertically", action: splitV },
        { label: "Split horizontally", action: splitH },
        { label: "Single view", action: singleView },
        { sep: true },
        { label: "Zoom to selection", action: () => zoomToSelection() },
        { label: "Zoom to all", action: () => globePanes().forEach((p) => frameAllTracks(p.viewer)) },
        { sep: true },
        { label: "Follow selection", checked: () => state.follow, action: () => { state.follow = !state.follow; followNow(); } },
        { label: "TF tree (axes + green links)", checked: () => state.showTF, action: () => setShowTF(!state.showTF) },
        { label: "Graticule (lat/lon grid)", checked: () => state.showGraticule, action: () => setGraticule(!state.showGraticule) },
        { label: "Terrain (ArcGIS, needs internet)", checked: () => state.terrainOn, action: () => setTerrain(!state.terrainOn) },
        { label: "Base map: OpenStreetMap", checked: () => state.baseMap === "osm", action: () => setBaseMap("osm") },
        { label: "Base map: satellite imagery (Esri)", checked: () => state.baseMap === "sat", action: () => setBaseMap("sat") },
        { label: "Base map: bare ellipsoid", checked: () => state.baseMap === "bare", action: () => setBaseMap("bare", true) },
        { label: "3D buildings (OpenStreetMap/Overpass)", checked: () => state.buildingsOn, action: () => setBuildings(!state.buildingsOn) },
        { sep: true },
        { label: "New 3D plot pane (drop 3 numeric topics in order)", action: new3DPlotPane },
        { sep: true },
        ...Object.keys(LAYER_STYLE).map((key) => {
          const i = key.indexOf("|");
          const partId = key.slice(0, i), path = key.slice(i + 1);
          return {
            label: `Layer: ${topicRefLabel(partId, path)}`,
            checked: () => !!state.infoLayers[key],
            action: () => setInfoLayer(key, !state.infoLayers[key]),
          };
        }),
        { sep: true },
        { label: "Settings panel (right)", checked: () => state.showSidebar, action: () => toggleSidebar(!state.showSidebar) },
        { label: "Timeline", checked: () => state.showTimeline, action: () => { state.showTimeline = !state.showTimeline; document.getElementById("app").classList.toggle("hide-timeline", !state.showTimeline); } },
        { label: "Compact timeline (only time/segments/events)", checked: () => state.compactTL, action: () => toggleCompact() },
        { label: "Reset time zoom", action: () => setTView(0, state.rec.duration_s) },
        { sep: true },
        { label: "Reset cameras", action: () => globePanes().forEach((p) => { p.viewer.trackedEntity = undefined; frameAllTracks(p.viewer); }) },
      ],
    },
    {
      label: "Settings",
      items: [
        {
          label: "General settings",
          action: () => {
            if (!state.showSidebar) toggleSidebar(true);
            setInspector({ kind: "general" });
          },
        },
        { sep: true },
        // checked state follows the stored PREFERENCE (state.themePref), so
        // exactly one of System/Light/Dark is marked even while System
        // resolves to the opposite effective theme.
        { label: "Theme: System (follow device)", checked: () => state.themePref === "system", action: () => applyTheme("system") },
        { label: "Theme: Light", checked: () => state.themePref === "light", action: () => applyTheme("light") },
        { label: "Theme: Dark", checked: () => state.themePref === "night", action: () => applyTheme("night") },
      ],
    },
    {
      label: "Help",
      items: [
        {
          label: "About MissionViz",
          action: () =>
            alert(
              "MissionViz v1.0 (ROS1 .bag storage)\n\nTimeline rows = parts/topics: click a part to follow it " +
                "(the camera orbits the part; shift-click for multi-select → average). " +
                "Drag a topic onto a view to plot it; right-click for details/pin. " +
                "Ctrl+wheel or Ctrl+drag on the timeline zooms the time window."
            ),
        },
      ],
    },
  ];

  for (const m of menus) {
    const root = document.createElement("div");
    root.className = "menu-root";
    const btn = document.createElement("button");
    btn.className = "menu-btn";
    btn.textContent = m.label;
    const dd = document.createElement("div");
    dd.className = "menu";
    const itemEls = [];
    for (const item of m.items) {
      if (item.sep) {
        const sep = document.createElement("div");
        sep.className = "menu-sep";
        dd.appendChild(sep);
        continue;
      }
      const el = document.createElement("div");
      el.className = "menu-item";
      const check = document.createElement("span");
      check.className = "check";
      const lab = document.createElement("span");
      lab.textContent = item.label;
      el.appendChild(check);
      el.appendChild(lab);
      el.addEventListener("click", () => {
        closeMenus();
        item.action();
      });
      el._item = item;
      itemEls.push(el);
      dd.appendChild(el);
    }
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const wasOpen = dd.classList.contains("open");
      closeMenus();
      if (!wasOpen) {
        for (const el of itemEls) el.querySelector(".check").textContent = el._item.checked && el._item.checked() ? "✓" : "";
        dd.classList.add("open");
        btn.classList.add("open");
      }
    });
    root.appendChild(btn);
    root.appendChild(dd);
    bar.appendChild(root);
  }
  document.addEventListener("click", closeMenus);
}


export { buildMenubar };
