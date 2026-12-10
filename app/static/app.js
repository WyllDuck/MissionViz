/* global Cesium, Chart */
// MissionViz flight console.
//
// - Timeline (bottom) owns the parts/topics list: click a part row to select
//   and FOLLOW it (camera locks onto the part via trackedEntity, so rotating
//   orbits the part, not the Earth's center); shift-click = multi-select
//   (follows the average position). Drag a topic row onto a view to plot it;
//   right-click for details + pin. Ctrl+wheel / Ctrl+drag zooms the time
//   window (double-click resets). Topic rows show individual data points.
// - Center: splittable viewports; each pane is a 3D globe (Cesium, with
//   cylinder+cone part models and TF axes) or a plot (Chart.js).
// - Side panel: recording info, pinned topics (live values), and an editable
//   properties panel for the selected part/topic (color, units — persisted).

const PALETTE = ["#ff9500", "#ff3b30", "#af52de", "#5e5ce6", "#32d74b", "#64d2ff"];
const MODEL_SCALE = 100; // exaggeration so part models are visible when following
const TERRAIN_URL =
  "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer";
let paneSeq = 1;
const state = {
  rec: null, epoch: null, parts: {}, partProps: {},
  dragging: false, theme: "light", started: false,
  panes: [], cols: 1, rows: 1,
  master: null, tickHandler: null, currentT: 0,
  selection: new Set(), follow: true,
  tView: { t0: 0, t1: 600 }, timeDrag: null, timeSel: null, selDrag: null,
  mode: localStorage.getItem("mviz-mode") || "loop", rate: 20,
  pinned: new Set(JSON.parse(localStorage.getItem("mviz-pins") || "[]")),
  overrides: JSON.parse(localStorage.getItem("mviz-props") || "{}"),
  contracted: new Set(JSON.parse(localStorage.getItem("mviz-collapsed") || "[]")),
  partVis: {}, showTF: false, showGraticule: true, terrainOn: false,
  selected: null, // { kind: 'part'|'topic', partId, topicName? }
  showSidebar: localStorage.getItem("mviz-sidebar") !== "0",
  showTimeline: true,
  compactTL: localStorage.getItem("mviz-compact") === "1",
  baseMap: localStorage.getItem("mviz-basemap") || "osm", // "osm" | "bare"
  density: parseInt(localStorage.getItem("mviz-density") || "1", 10) || 1, // timeline dot stride
  trace: {}, // partId -> bool (show the part's track on the globe; default true)
  infoLayers: JSON.parse(localStorage.getItem("mviz-layers") || "{}"), // topicKey -> bool
  // events bar: sublevel per event kind, ordered (drag&drop), shape+color per kind
  evOrder: JSON.parse(localStorage.getItem("mviz-evorder") || "[]"), // kind[]
  evStyle: JSON.parse(localStorage.getItem("mviz-evstyle") || "{}"), // kind -> {shape, color}
  evCollapsed: false,
  nedMode: localStorage.getItem("mviz-ned") || "ned", // "ned" | "enu" | "ecef"
  selPane: null, // pane selected for the inspector (plot settings)
};

async function start() {
  const rec = await (await fetch("/api/recording")).json();
  state.rec = rec;
  state.epoch = Cesium.JulianDate.fromIso8601(rec.epoch);
  state.tView = { t0: 0, t1: rec.duration_s };
  assignColors(rec);
  state.panes = [{ id: paneSeq++, type: "globe" }];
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
  document.getElementById("app").classList.toggle("hide-sidebar", !state.showSidebar);
  document.getElementById("app").classList.toggle("compact-tl", state.compactTL);
  state.started = true;
}

// default floating profile plot (bottom-left): altitude of the vehicle (or first
// part with a position topic) — like the elevation profile in the reference UI
function makeProfilePane() {
  const part =
    state.rec.parts.find((p) => p.id === "vehicle" && p.topics.some((t) => t.type === "position_lla")) ||
    state.rec.parts.find((p) => p.topics.some((t) => t.type === "position_lla"));
  if (!part) return null;
  return {
    id: paneSeq++, type: "plot",
    series: [{ partId: part.id, topicName: "position", comp: "alt" }],
    floating: true,
    // bottom-left, above the FIT/FRM/FRZ cluster and the NED widget
    fpos: { left: 12, bottom: 208, width: 360, height: 190 },
  };
}

// ---------------- event shapes ----------------
const SHAPES = ["circle", "square", "triangle", "diamond", "star", "cross", "pentagon", "hexagon"];
function polyPoints(n, c, r, rot = -Math.PI / 2, inner = null) {
  const pts = [];
  const steps = inner != null ? n * 2 : n; // star alternates outer/inner radius
  for (let i = 0; i < steps; i++) {
    const a = rot + (i * 2 * Math.PI) / steps;
    const rr = inner != null && i % 2 ? inner : r;
    pts.push(`${(c + rr * Math.cos(a)).toFixed(1)},${(c + rr * Math.sin(a)).toFixed(1)}`);
  }
  return pts.join(" ");
}
function shapeSVG(shape, color, size) {
  const s = size, c = s / 2, r = c - 1;
  let body;
  if (shape === "square")
    body = `<rect x="1.5" y="1.5" width="${s - 3}" height="${s - 3}" fill="${color}"/>`;
  else if (shape === "cross")
    body = `<path d="M ${c - 1.6},1 h3.2 v ${c - 1.6} h${c - 1.6} v3.2 h-${c - 1.6} v${c - 1.6} h-3.2 v-${c - 1.6} h-${c - 1.6} z" fill="${color}"/>`;
  else if (shape === "circle")
    body = `<circle cx="${c}" cy="${c}" r="${r}" fill="${color}"/>`;
  else if (shape === "star")
    body = `<polygon points="${polyPoints(5, c, r, -Math.PI / 2, r * 0.45)}" fill="${color}"/>`;
  else if (shape === "triangle")
    body = `<polygon points="${polyPoints(3, c, r)}" fill="${color}"/>`;
  else if (shape === "diamond")
    body = `<polygon points="${polyPoints(4, c, r, -Math.PI / 2)}" fill="${color}"/>`;
  else if (shape === "pentagon")
    body = `<polygon points="${polyPoints(5, c, r)}" fill="${color}"/>`;
  else if (shape === "hexagon")
    body = `<polygon points="${polyPoints(6, c, r, 0)}" fill="${color}"/>`;
  else body = `<circle cx="${c}" cy="${c}" r="${r}" fill="${color}"/>`;
  return `<svg width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">${body}</svg>`;
}

// transient hint toast (rejected drops, offline layers, ...)
function showHint(msg) {
  let t = document.getElementById("toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "toast";
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), 2800);
}

// a topic usable as a 3D-plot axis: numeric scalar, not binary/bool-like, not text.
// binary = values only in {0, 1} (e.g. sun/illumination); a step signal like
// thrust (0 / 2.2e6) is numeric and allowed.
function isNumericTopic(topic) {
  if (!topic || topic.type !== "scalar") return false;
  const v = topic.series.v || [];
  if (!v.length || !v.every((x) => typeof x === "number" && Number.isFinite(x))) return false;
  const s = new Set(v);
  const binary = s.size <= 2 && [...s].every((x) => x === 0 || x === 1);
  return !binary;
}
function sampleScalar(topic, t) {
  const arr = topic.series.t;
  let lo = 0, hi = arr.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= t) lo = m; else hi = m;
  }
  const i = Math.abs(arr[lo] - t) <= Math.abs(arr[hi] - t) ? lo : hi;
  return topic.series.v[i];
}

// ---------------- helpers ----------------
function globePanes() {
  return state.panes.filter((p) => p.type === "globe" && p.viewer);
}
function findPart(partId) {
  return state.rec.parts.find((x) => x.id === partId);
}
function findTopic(partId, name) {
  const p = findPart(partId);
  return p && p.topics.find((t) => t.name === name);
}
function assignColors(rec) {
  rec.parts.forEach((part, i) => {
    state.parts[part.id] = { color: PALETTE[i % PALETTE.length] };
    state.partVis[part.id] = true;
  });
}
function cssVar(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}
function brighten(hex, f) {
  const c = Cesium.Color.fromCssColorString(hex);
  return new Cesium.Color(Math.min(1, c.red * f), Math.min(1, c.green * f), Math.min(1, c.blue * f), 1);
}

// ---------------- 3D hover highlight (track / marker / model -> part) ----------------
function setHoverPart(pane, partId) {
  if (pane._hoverPart === partId) return;
  if (pane._hoverPart && pane.byPart[pane._hoverPart]) {
    for (const en of pane.byPart[pane._hoverPart]) {
      if (en._origWidth) en.polyline.width = en._origWidth;
      if (en._origMat && en.polyline) en.polyline.material = en._origMat;
      if (en._origSize && en.point) en.point.pixelSize = en._origSize;
    }
    document.querySelectorAll(`.tl-row.part[data-part="${pane._hoverPart}"]`).forEach((r) => r.classList.remove("hover"));
  }
  pane._hoverPart = partId;
  if (partId && pane.byPart[partId]) {
    const col = partColor(partId);
    for (const en of pane.byPart[partId]) {
      if (en.polyline && !en._isTF) {
        en._origWidth = en.polyline.width;
        en._origMat = en.polyline.material;
        en.polyline.width = 7;
        en.polyline.material = brighten(col, 1.7);
      } else if (en._isMarker && en.point) {
        en._origSize = en.point.pixelSize;
        en.point.pixelSize = 14;
      }
    }
    document.querySelectorAll(`.tl-row.part[data-part="${partId}"]`).forEach((r) => r.classList.add("hover"));
  }
  if (pane.viewer) pane.viewer.canvas.style.cursor = partId ? "pointer" : "";
}

function wireHover(pane) {
  const viewer = pane.viewer;
  // tag entities with their part for picking
  for (const id in pane.byPart) for (const en of pane.byPart[id]) en._partId = id;
  // invisible fat polyline per part makes the thin track easy to hover
  for (const id in pane.byPart) {
    const track = pane.byPart[id].find((e) => e.polyline && !e._isTF);
    if (track) {
      const hit = viewer.entities.add({
        polyline: {
          positions: track.polyline.positions,
          width: 14,
          material: Cesium.Color.WHITE.withAlpha(0.001),
        },
      });
      hit._partId = id;
      hit._isHit = true;
      pane.byPart[id].push(hit);
    }
  }
  const handler = new Cesium.ScreenSpaceEventHandler(viewer.canvas);
  pane._handler = handler;
  handler.setInputAction((movement) => {
    const picked = viewer.scene.pick(movement.endPosition);
    const partId = picked && picked.id && picked.id._partId && !picked.id._isHit ? picked.id._partId : picked && picked.id && picked.id._partId;
    setHoverPart(pane, partId || null);
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
}
function topicKey(partId, name) {
  return partId + "|" + name;
}
function hexToRgba(hex, a) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function toggleContract(partId) {
  state.contracted.has(partId) ? state.contracted.delete(partId) : state.contracted.add(partId);
  localStorage.setItem("mviz-collapsed", JSON.stringify([...state.contracted]));
  renderTimelineRows();
}
function partColor(partId) {
  return state.overrides[partId]?.color || state.parts[partId]?.color || "#2563eb";
}
function topicColor(partId, name) {
  return state.overrides[topicKey(partId, name)]?.color || partColor(partId);
}
function topicUnitsStr(topic, key) {
  const u = key && state.overrides[key]?.units;
  if (u) return u;
  return Array.isArray(topic.units) ? topic.units.join(",") : topic.units;
}
function enuAxes(pos) {
  const m = Cesium.Transforms.eastNorthUpToFixedFrame(pos);
  return {
    east: Cesium.Matrix3.getColumn(m, 0, new Cesium.Cartesian3()),
    north: Cesium.Matrix3.getColumn(m, 1, new Cesium.Cartesian3()),
    up: Cesium.Matrix3.getColumn(m, 2, new Cesium.Cartesian3()),
  };
}

// ---------------- side panel ----------------
function buildSidePanel(rec) {
  const nTopics = rec.parts.reduce((a, p) => a + p.topics.length, 0);
  document.getElementById("rec-meta").innerHTML =
    `<div><span class="k">name</span> ${rec.name}</div>` +
    `<div><span class="k">duration</span> T+ ${rec.duration_s} s</div>` +
    `<div><span class="k">parts</span> ${rec.parts.length} · <span class="k">topics</span> ${nTopics} · <span class="k">events</span> ${rec.events.length}</div>`;
}

function togglePin(key) {
  state.pinned.has(key) ? state.pinned.delete(key) : state.pinned.add(key);
  localStorage.setItem("mviz-pins", JSON.stringify([...state.pinned]));
  renderPinned();
}

function renderPinned() {
  const ul = document.getElementById("pinned-list");
  ul.innerHTML = "";
  state.pinRows = [];
  for (const key of state.pinned) {
    const [partId, name] = key.split("|");
    const topic = findTopic(partId, name);
    if (!topic) continue;
    const li = document.createElement("li");
    li.className = "pin-row";
    li.innerHTML =
      `<span class="swatch" style="background:${topicColor(partId, name)}"></span>` +
      `<span class="pin-name">${partId}/${topic.name}</span>` +
      `<span class="pin-val"></span>` +
      `<button class="pin-x" title="Unpin">✕</button>`;
    li.querySelector(".pin-x").addEventListener("click", () => togglePin(key));
    ul.appendChild(li);
    state.pinRows.push({ key, valEl: li.querySelector(".pin-val"), partId, topicName: name });
  }
  updatePinnedValues(state.currentT || 0);
}

function updatePinnedValues(t) {
  for (const r of state.pinRows || []) {
    const topic = findTopic(r.partId, r.topicName);
    if (topic) r.valEl.textContent = topicValueAt(topic, t, r.key);
  }
}

// ---------------- properties panel (editable) ----------------
function propRow(k, v) {
  return `<div class="prop-row"><span class="k">${k}</span><span class="v" title="${v}">${v}</span></div>`;
}

function renderProperties() {
  const el = document.getElementById("props");
  // a selected plot/3D pane shows its own settings in the inspector
  if (state.selPane && (state.selPane.type === "plot" || state.selPane.type === "plot3d")) {
    renderPaneProps(el, state.selPane);
    return;
  }
  const sel = state.selected;
  if (!sel) {
    el.innerHTML = '<div class="hint">Select a part or topic row in the timeline — or click a plot pane\'s header — to view and edit its properties.</div>';
    return;
  }
  if (sel.kind === "part") {
    const part = findPart(sel.partId);
    el.innerHTML =
      `<div class="prop-head">${part.id}</div>` +
      propRow("label", part.label) +
      propRow("parent", part.parent ?? "—") +
      propRow("born / died", `T+${part.born}s / ${part.died == null ? "—" : "T+" + part.died + "s"}`) +
      propRow("topics", part.topics.length) +
      propRow("model", part.model ? `cyl L=${part.model.body_length}m r=${part.model.body_radius}m + cone ${part.model.nose_length}m` : "—") +
      `<div class="prop-row"><span class="k">color</span><input type="color" id="prop-color" value="${partColor(sel.partId)}"></div>` +
      `<div class="prop-row"><span class="k">visible</span><input type="checkbox" id="prop-vis" ${(state.partVis[sel.partId] ?? true) ? "checked" : ""}></div>` +
      `<div class="prop-row"><span class="k">trace</span><input type="checkbox" id="prop-trace" ${(state.trace[sel.partId] ?? true) ? "checked" : ""} title="show this part's trajectory on the globe"></div>`;
    el.querySelector("#prop-color").addEventListener("change", (e) => saveOverride(sel.partId, { color: e.target.value }));
    el.querySelector("#prop-vis").addEventListener("change", (e) => setPartVisible(sel.partId, e.target.checked));
    el.querySelector("#prop-trace").addEventListener("change", (e) => setTrace(sel.partId, e.target.checked));
  } else {
    const key = topicKey(sel.partId, sel.topicName);
    const topic = findTopic(sel.partId, sel.topicName);
    const s = topic.series;
    const vals = s.v || s.alt;
    const dtype =
      topic.type === "position_lla"
        ? "float ×3 (lat,lon,alt)"
        : topic.type === "quaternion"
        ? "float ×4 (w,x,y,z)"
        : vals.every((v) => Number.isInteger(v))
        ? "int"
        : "float";
    el.innerHTML =
      `<div class="prop-head">${key}</div>` +
      propRow("type", topic.type) +
      propRow("dtype", dtype) +
      propRow("points", s.t.length) +
      propRow("first / last", `T+${s.t[0]}s / T+${s.t[s.t.length - 1]}s`) +
      propRow("lifetime", `[T+${topic.t_start}s, T+${topic.t_end}s]`) +
      propRow("value @ cursor", topicValueAt(topic, state.currentT, key)) +
      `<div class="prop-row"><span class="k">color</span><input type="color" id="prop-color" value="${topicColor(sel.partId, sel.topicName)}"></div>` +
      `<div class="prop-row"><span class="k">units</span><input type="text" id="prop-units" class="prop-input" value="${topicUnitsStr(topic, key)}"></div>` +
      `<div class="prop-row"><span class="k">pinned</span><input type="checkbox" id="prop-pin" ${state.pinned.has(key) ? "checked" : ""}></div>`;
    el.querySelector("#prop-color").addEventListener("change", (e) => saveOverride(key, { color: e.target.value }));
    el.querySelector("#prop-units").addEventListener("change", (e) => saveOverride(key, { units: e.target.value }));
    el.querySelector("#prop-pin").addEventListener("change", (e) => {
      e.target.checked ? state.pinned.add(key) : state.pinned.delete(key);
      localStorage.setItem("mviz-pins", JSON.stringify([...state.pinned]));
      renderPinned();
    });
  }
}

// inspector for a selected plot / 3D-plot pane: edit curves, axes, points
function renderPaneProps(el, p) {
  if (p.type === "plot3d") {
    el.innerHTML =
      `<div class="prop-head">3D plot — axes in drop order</div>` +
      (p.axes || [])
        .map(
          (a, i) =>
            `<div class="prop-row"><span class="k" style="color:${AXIS3[i]};width:auto;flex:0 0 auto">axis ${i + 1}</span>` +
            `<span class="v" title="${a.partId}/${a.topicName}">${a.partId}/${a.topicName}</span>` +
            `<button class="mini" data-rm="${i}" title="remove this axis">✕</button></div>`
        )
        .join("") +
      `<div class="hint">Drop numeric topics onto the 3D pane to add axes (max 3, order = green/blue/red). Dropping a 3rd numeric topic on a 2D plot converts it to a 3D plot by default. Drag to rotate, wheel zooms, right-click the view to remove an axis.</div>`;
    el.querySelectorAll("[data-rm]").forEach((b) =>
      b.addEventListener("click", () => {
        p.axes.splice(+b.dataset.rm, 1);
        renderViewports();
      })
    );
    return;
  }
  const rows = (p.series || [])
    .map((s, i) => {
      const key = topicKey(s.partId, s.topicName);
      return (
        `<div class="prop-row"><span class="k">curve ${i + 1}</span>` +
        `<input type="color" data-c="${i}" value="${topicColor(s.partId, s.topicName)}" title="curve color">` +
        `<select data-a="${i}" title="y-axis"><option value="y" ${!s.axis || s.axis === "y" ? "selected" : ""}>left y</option><option value="y1" ${s.axis === "y1" ? "selected" : ""}>right y2</option></select>` +
        `<button class="mini" data-rm="${i}" title="remove this curve">✕</button></div>` +
        `<div class="prop-row"><span class="k"></span><span class="v" title="${key}">${s.partId}/${s.topicName}${s.comp ? ":" + s.comp : ""}</span></div>`
      );
    })
    .join("");
  el.innerHTML =
    `<div class="prop-head">${plotTitle(p) || "plot pane"}</div>` +
    rows +
    `<div class="prop-row"><span class="k">points</span><input type="checkbox" id="pp-points" ${p.showPoints === false ? "" : "checked"} title="show data points on the curves"></div>` +
    `<div class="hint">Right-click a curve in the plot to remove it or move it to the other axis. Click a part/topic row in the timeline to inspect it instead.</div>`;
  el.querySelectorAll('input[type="color"]').forEach((inp) =>
    inp.addEventListener("change", () => {
      const s = p.series[+inp.dataset.c];
      if (s) saveOverride(topicKey(s.partId, s.topicName), { color: inp.target.value });
    })
  );
  el.querySelectorAll("select[data-a]").forEach((sel) =>
    sel.addEventListener("change", () => {
      const s = p.series[+sel.dataset.a];
      if (s) {
        s.axis = sel.value;
        renderViewports();
      }
    })
  );
  el.querySelectorAll("[data-rm]").forEach((b) =>
    b.addEventListener("click", () => {
      p.series.splice(+b.dataset.rm, 1);
      renderViewports();
    })
  );
  const pp = el.querySelector("#pp-points");
  if (pp)
    pp.addEventListener("change", () => {
      p.showPoints = pp.checked;
      renderViewports();
    });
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
      const c = Cesium.Color.fromCssColorString(partColor(id));
      for (const en of p.byPart[id]) {
        if (en.cylinder) en.cylinder.material = new Cesium.ColorMaterialProperty(c);
        if (en.cone) en.cone.material = new Cesium.ColorMaterialProperty(c);
        if (en.point) en.point.color = c;
        if (en.polyline && !en._isTF && !en._isHit) en.polyline.material = c;
      }
    }
  }
}

// ---------------- context menu ----------------
let ctxEl = null;
function closeCtx() {
  if (ctxEl) {
    ctxEl.remove();
    ctxEl = null;
  }
}
function showCtx(x, y, sections) {
  closeCtx();
  ctxEl = document.createElement("div");
  ctxEl.id = "ctx-menu";
  for (const items of sections) {
    for (const it of items) {
      if (it.sep) {
        const s = document.createElement("div");
        s.className = "ctx-sep";
        ctxEl.appendChild(s);
        continue;
      }
      if (it.color !== undefined) {
        // color picker row inside the context menu
        const wrap = document.createElement("div");
        wrap.className = "ctx-item";
        const lab = document.createElement("span");
        lab.textContent = it.label || "color";
        const inp = document.createElement("input");
        inp.type = "color";
        inp.value = it.color;
        inp.className = "ctx-color";
        inp.addEventListener("change", () => {
          closeCtx();
          it.action(inp.value);
        });
        wrap.appendChild(lab);
        wrap.appendChild(inp);
        ctxEl.appendChild(wrap);
        continue;
      }
      const el = document.createElement("div");
      el.className = "ctx-item" + (it.info ? " info" + (it.head ? " head" : "") : "");
      el.textContent = it.label;
      if (!it.info)
        el.addEventListener("click", () => {
          closeCtx();
          it.action();
        });
      ctxEl.appendChild(el);
    }
  }
  document.body.appendChild(ctxEl);
  const r = ctxEl.getBoundingClientRect();
  ctxEl.style.left = Math.min(x, window.innerWidth - r.width - 4) + "px";
  ctxEl.style.top = Math.min(y, window.innerHeight - r.height - 4) + "px";
}
document.addEventListener("click", closeCtx);
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeCtx();
});

function topicInfoLines(part, topic) {
  const key = topicKey(part.id, topic.name);
  const s = topic.series;
  const vals = s.v || s.alt;
  const dtype =
    topic.type === "position_lla"
      ? "float ×3 (lat, lon, alt)"
      : topic.type === "quaternion"
      ? "float ×4 (w,x,y,z)"
      : vals.every((v) => Number.isInteger(v))
      ? "int"
      : "float";
  return [
    { info: true, head: true, label: `${part.id}/${topic.name}` },
    { info: true, label: `type: ${topic.type} · dtype: ${dtype} · units: ${topicUnitsStr(topic, key)}` },
    { info: true, label: `points: ${s.t.length}` },
    { info: true, label: `first emission: T+${s.t[0]} s · last: T+${s.t[s.t.length - 1]} s` },
    { info: true, label: `lifetime: [T+${topic.t_start} s, T+${topic.t_end} s]` },
    { info: true, label: `value @ T+${(state.currentT || 0).toFixed(1)} s: ${topicValueAt(topic, state.currentT || 0, key)}` },
  ];
}
function partInfoLines(part) {
  return [
    { info: true, head: true, label: `${part.id} — ${part.label}` },
    { info: true, label: `born: T+${part.born} s · died: ${part.died == null ? "—" : "T+" + part.died + " s"}` },
    { info: true, label: `topics: ${part.topics.length}` },
  ];
}

// ---------------- selection / follow (trackedEntity: rotation center = part) ----------------
function onPartClick(e, partId) {
  if (e.target.classList.contains("part-vis")) return;
  if (e.shiftKey || e.ctrlKey || e.metaKey) {
    state.selection.has(partId) ? state.selection.delete(partId) : state.selection.add(partId);
  } else {
    state.selection = new Set([partId]);
  }
  state.selected = { kind: "part", partId };
  state.selPane = null;
  document.querySelectorAll(".pane-head").forEach((h) => h.classList.remove("sel"));
  refreshSelectionClasses();
  renderProperties();
  followNow();
}
function selectOnly(partId) {
  state.selection = new Set([partId]);
  state.selected = { kind: "part", partId };
  state.selPane = null;
  refreshSelectionClasses();
  renderProperties();
  followNow();
}
function refreshSelectionClasses() {
  document.querySelectorAll(".tl-row.part").forEach((r) => r.classList.toggle("sel", state.selection.has(r.dataset.part)));
  // the Orbit view tab reflects the follow state
  document.querySelectorAll('.view-tabs [data-v="orbit"]').forEach((b) =>
    b.classList.toggle("active", state.follow && state.selection.size > 0)
  );
}
// central per-part entity visibility: part on/off × trace × pane option chips
// (labels / traces / points / frames) × current time selection (data points and
// track are restricted to the selected period when one exists)
function applyEntityVisibility(p, partId) {
  const vis = state.partVis[partId] ?? true;
  const trace = state.trace[partId] ?? true;
  const opts = p.opts || {};
  const labels = opts.labels ?? true, traces = opts.traces ?? true, points = opts.points ?? true, frames = opts.frames ?? true;
  const inSel = (t) => !state.timeSel || (t >= state.timeSel.t0 - 1e-9 && t <= state.timeSel.t1 + 1e-9);
  for (const en of p.byPart[partId] || []) {
    if (en._isTF) en.show = vis && state.showTF && frames;
    else if (en._isTrack || en._isHit) en.show = vis && trace && traces;
    else if (en._isTrackPt) en.show = vis && points && inSel(en._t);
    else if (en._isMarker) {
      en.show = vis;
      if (en.label) en.label.show = vis && labels;
    } else en.show = vis;
  }
}
function setPartVisible(partId, on) {
  state.partVis[partId] = on;
  for (const p of state.panes) if (p.byPart) applyEntityVisibility(p, partId);
}
function setTrace(partId, on) {
  state.trace[partId] = on;
  for (const p of state.panes) if (p.byPart) applyEntityVisibility(p, partId);
}
function setShowTF(on) {
  state.showTF = on;
  for (const p of state.panes)
    for (const id in p.byPart || {}) applyEntityVisibility(p, id);
}
// when a period is selected, globe tracks show only the data inside it
function updateGlobeSelection() {
  for (const p of globePanes()) {
    for (const partId in p._fullTrack || {}) {
      const track = p.byPart[partId]?.find((e) => e._isTrack);
      if (!track) continue;
      if (state.timeSel) {
        track.polyline.positions = p._fullTrack[partId]
          .filter(([t]) => t >= state.timeSel.t0 - 1e-9 && t <= state.timeSel.t1 + 1e-9)
          .map(([, pos]) => pos);
      } else {
        track.polyline.positions = p._fullTrack[partId].map(([, pos]) => pos);
      }
      applyEntityVisibility(p, partId);
    }
  }
}

function selectionPoints(t, ids) {
  const sel = ids || [...state.selection];
  if (sel.includes("earth")) return { earth: true, pts: [] };
  const pts = [];
  for (const id of sel) {
    const prop = state.partProps[id];
    if (!prop) continue;
    const p = prop.getValue(Cesium.JulianDate.addSeconds(state.epoch, t, new Cesium.JulianDate()));
    if (p) pts.push(p);
  }
  return { earth: false, pts };
}
function avgOf(pts) {
  const sum = pts.reduce((a, b) => Cesium.Cartesian3.add(a, b, new Cesium.Cartesian3()), new Cesium.Cartesian3());
  return Cesium.Cartesian3.divideByScalar(sum, pts.length, new Cesium.Cartesian3());
}

// Camera modes per globe pane:
//   'follow'  — trackedEntity: camera position follows the selection, and mouse
//               rotation orbits the followed point (not the Earth's center)
//   'frame'   — camera is rigidly attached to the part's ENU reference frame
//   'frozen'  — reference frame frozen at its current position/orientation
function followNow() {
  const want = state.follow && state.selection.size ? selectionPoints(state.currentT) : null;
  for (const p of globePanes()) {
    if (p.camMode === "frozen") continue;
    if (!want || !want.pts.length) {
      if (want && want.earth) {
        p.viewer.trackedEntity = undefined;
        frameGlobe(p.viewer);
      } else if (!want) {
        p.viewer.trackedEntity = undefined;
      }
      continue;
    }
    if (p.camMode === "follow") {
      p.viewer.trackedEntity = p.followEnt; // camera orbits THIS point now
      if (want.pts.length === 1) {
        p.viewer.camera.lookAt(want.pts[0], new Cesium.HeadingPitchRange(0, -1.0, 4000)); // close enough to see the model
      } else {
        const bs = Cesium.BoundingSphere.fromPoints(want.pts);
        p.viewer.camera.flyToBoundingSphere(bs, new Cesium.HeadingPitchRange(0, -1.3, 0));
      }
    } else if (p.camMode === "frame") {
      // apply immediately too, then every tick in followTick: stays engaged
      followFrameTick(p, avgOf(want.pts));
    }
  }
}

function followTick() {
  const want = state.follow && state.selection.size ? selectionPoints(state.currentT) : null;
  for (const p of globePanes()) {
    if (p.camMode === "frozen") continue; // frame frozen: camera pose untouched
    if (!want || want.earth || !want.pts.length) {
      if (p.viewer.trackedEntity) p.viewer.trackedEntity = undefined;
      continue;
    }
    const pos = avgOf(want.pts);
    if (p.camMode === "frame") {
      if (p.viewer.trackedEntity) p.viewer.trackedEntity = undefined;
      followFrameTick(p, pos);
    } else if (!p.viewer.trackedEntity) {
      p.viewer.trackedEntity = p.followEnt;
    }
  }
}

// Keep the camera at its current offset from the part, expressed in the part's
// (moving) ENU frame — the camera rigidly rides the frame for as long as the
// mode is engaged. The offset is derived from the camera pose as a VECTOR
// relative to pos (a point transform would accumulate the part's motion into
// the range). On discontinuities (loop wrap, big teleport) the stored offset is
// kept so the camera stays focused on the part.
function followFrameTick(pane, pos) {
  const cam = pane.viewer.camera;
  const step = pane._lastPos ? Cesium.Cartesian3.distance(pane._lastPos, pos) : 0;
  pane._lastPos = Cesium.Cartesian3.clone(pos);
  if (!pane._frameOff || step < 100000) {
    // continuous motion (or first tick): derive the offset from the camera pose
    const F = Cesium.Transforms.eastNorthUpToFixedFrame(pos);
    const rotInv = Cesium.Matrix3.inverse(Cesium.Matrix4.getRotation(F, new Cesium.Matrix3()), new Cesium.Matrix3());
    const d = Cesium.Cartesian3.subtract(cam.positionWC, pos, new Cesium.Cartesian3());
    const lp = Cesium.Matrix3.multiplyByVector(rotInv, d, new Cesium.Cartesian3());
    const range = Cesium.Cartesian3.magnitude(lp) || 4000;
    pane._frameOff = {
      heading: Math.atan2(lp.x, lp.y),
      pitch: Math.asin(Cesium.Math.clamp(lp.z / range, -1, 1)),
      range,
    };
  }
  cam.lookAt(pos, new Cesium.HeadingPitchRange(pane._frameOff.heading, pane._frameOff.pitch, pane._frameOff.range));
}

// FIT: zoom so the selected part(s) fit the window perfectly
function fitPane(p) {
  const v = p.viewer;
  const want = state.selection.size ? selectionPoints(state.currentT) : null;
  if (want && want.earth) {
    frameGlobe(v);
    return;
  }
  if (want && want.pts.length) {
    if (want.pts.length === 1) {
      const partId = [...state.selection][0];
      const mdl = findPart(partId)?.model;
      const r = mdl ? Math.max(mdl.body_radius, (mdl.body_length + mdl.nose_length) / 2) * MODEL_SCALE : 250;
      v.camera.lookAt(want.pts[0], new Cesium.HeadingPitchRange(0, -1.35, r * 3.2));
    } else {
      const bs = Cesium.BoundingSphere.fromPoints(want.pts);
      v.camera.flyToBoundingSphere(bs, new Cesium.HeadingPitchRange(0, -1.3, 0));
    }
  } else {
    frameAllTracks(v);
  }
}

function frameGlobe(viewer) {
  // destination above the equator (NOT the exact center: Cartesian3.ZERO makes
  // camera.positionCartographic undefined and crashes Cesium's camera-changed)
  viewer.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(0, 0, 2.5e7),
    orientation: new Cesium.HeadingPitchRange(0, -Math.PI / 2, 0),
  });
}

function zoomToSelection(ids) {
  const tgt = selectionPoints(state.currentT, ids);
  for (const p of globePanes()) {
    if (tgt.earth) frameGlobe(p.viewer);
    else if (tgt.pts.length === 1) p.viewer.camera.lookAt(tgt.pts[0], new Cesium.HeadingPitchRange(0, -1.0, 4000));
    else if (tgt.pts.length > 1) {
      const bs = Cesium.BoundingSphere.fromPoints(tgt.pts);
      p.viewer.camera.flyToBoundingSphere(bs, new Cesium.HeadingPitchRange(0, -1.3, 0));
    } else frameAllTracks(p.viewer);
  }
}

// ---------------- viewports ----------------
function renderViewports() {
  if (state.master && state.tickHandler) {
    try {
      state.master.clock.onTick.removeEventListener(state.tickHandler);
    } catch (_) { /* master viewer already destroyed */ }
  }
  state.master = null;
  state.tickHandler = null;
  state.partProps = {};
  for (const p of state.panes) {
    if (p._ro) p._ro.disconnect();
    if (p._ro3) p._ro3.disconnect();
    if (p._onResize) window.removeEventListener("resize", p._onResize);
    if (p._handler) p._handler.destroy();
    if (p.viewer) {
      p.viewer.trackedEntity = undefined;
      p.viewer.destroy();
      p.viewer = null;
    }
    if (p.chart) {
      p.chart.destroy();
      p.chart = null;
    }
  }

  const vp = document.getElementById("viewports");
  layoutGrid();
  vp.querySelectorAll(".pane").forEach((el) => el.remove());

  for (const p of state.panes) {
    const el = document.createElement("div");
    el.className = "pane";
    el.innerHTML =
      `<div class="pane-head"><span class="pane-title"></span>` +
      `<span class="pane-actions"><button class="pane-btn revert" title="Show the 3D globe in this pane">3D</button>` +
      `<button class="pane-btn float" title="Float this view over the globe (press again to dock it back)">⤢</button>` +
      `<button class="pane-btn close" title="Close this pane">✕</button></span></div><div class="pane-body"></div>`;
    const title = el.querySelector(".pane-title");
    const body = el.querySelector(".pane-body");
    p.el = el;
    p.bodyEl = body;
    if (p.type === "globe") {
      title.textContent = "3D view";
      el.querySelector(".revert").style.display = "none";
      el.querySelector(".float").style.display = "none";
      p.camMode = p.camMode || "follow";
      p.opts = p.opts || { labels: true, traces: true, points: true, frames: state.showTF };
      initGlobeInto(body, p);
      // camera tools: bottom-left of the 3D pane (NED widget sits in the corner)
      const tools = document.createElement("div");
      tools.className = "pane-tools";
      tools.innerHTML =
        `<button data-act="fit" title="Fit the selected part(s) into the window (max zoom)">FIT</button>` +
        `<button data-act="frame" title="Follow the reference frame of the selected part">FRM</button>` +
        `<button data-act="freeze" title="Freeze the reference frame at its current position">FRZ</button>`;
      el.appendChild(tools);
      tools.querySelector('[data-act="fit"]').addEventListener("click", () => fitPane(p));
      tools.querySelector('[data-act="frame"]').addEventListener("click", (e) => {
        p.camMode = p.camMode === "frame" ? "follow" : "frame";
        e.target.classList.toggle("active", p.camMode === "frame");
        if (p.camMode === "frame") {
          p.frozenFrame = null;
          tools.querySelector('[data-act="freeze"]').classList.remove("active");
          if (p.viewer.trackedEntity) p.viewer.trackedEntity = undefined;
        }
        followNow();
      });
      tools.querySelector('[data-act="freeze"]').addEventListener("click", (e) => {
        if (p.frozenFrame) {
          p.frozenFrame = null;
          p.camMode = "follow";
          e.target.classList.remove("active");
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
          e.target.classList.add("active");
          tools.querySelector('[data-act="frame"]').classList.remove("active");
        }
      });
      // bottom-center view tabs (Home / Top view / Orbit) + KSP-style option chips
      const vt = document.createElement("div");
      vt.className = "view-tabs";
      vt.innerHTML =
        `<button data-v="home" title="Frame all tracks">Home</button>` +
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
        p.viewer.trackedEntity = undefined;
        frameAllTracks(p.viewer);
        setVTActive(p, "home");
      });
      vt.querySelector('[data-v="top"]').addEventListener("click", () => {
        p.viewer.trackedEntity = undefined;
        const want = state.selection.size ? selectionPoints(state.currentT) : null;
        if (want && !want.earth && want.pts.length)
          p.viewer.camera.lookAt(avgOf(want.pts), new Cesium.HeadingPitchRange(0, -Math.PI / 2, 3e6));
        else frameGlobe(p.viewer);
        setVTActive(p, "top");
      });
      vt.querySelector('[data-v="orbit"]').addEventListener("click", () => {
        p.camMode = "follow";
        p.frozenFrame = null;
        tools.querySelector('[data-act="frame"]').classList.remove("active");
        tools.querySelector('[data-act="freeze"]').classList.remove("active");
        followNow();
        setVTActive(p, "orbit");
      });
      vt.querySelectorAll(".chip").forEach((chip) => {
        const c = chip.dataset.c;
        chip.classList.toggle("active", p.opts[c] ?? true);
        chip.addEventListener("click", () => {
          p.opts[c] = !(p.opts[c] ?? true);
          chip.classList.toggle("active", p.opts[c]);
          for (const id in p.byPart || {}) applyEntityVisibility(p, id);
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
    } else if (p.type === "plot3d") {
      title.textContent = `3D plot (${(p.axes || []).length}/3 axes)`;
      el.querySelector(".revert").style.display = "";
      buildPlot3dInto(body, p);
    } else {
      title.textContent = plotTitle(p);
      buildPlotInto(body, p);
    }
    el.querySelector(".close").style.display = state.panes.length > 1 ? "" : "none";
    el.querySelector(".close").addEventListener("click", () => closePane(p));
    el.querySelector(".revert").addEventListener("click", () => {
      if (p.type !== "globe") {
        p.type = "globe";
        p.series = null;
        p.axes = null;
        renderViewports();
      }
    });
    el.querySelector(".float").addEventListener("click", () => (p.floating ? dockPane(p) : floatPane(p)));
    // clicking a plot pane's header selects it -> the inspector shows its settings
    el.querySelector(".pane-head").addEventListener("click", (e) => {
      if (e.target.closest("button") || (p.type !== "plot" && p.type !== "plot3d")) return;
      state.selPane = p;
      document.querySelectorAll(".pane-head").forEach((h) => h.classList.remove("sel"));
      el.querySelector(".pane-head").classList.add("sel");
      renderProperties();
    });
    body.addEventListener("dragover", (e) => {
      if ([...e.dataTransfer.types].includes("application/x-mviz-topic")) {
        e.preventDefault();
        el.classList.add("drop-target");
      }
    });
    body.addEventListener("dragleave", () => el.classList.remove("drop-target"));
    body.addEventListener("drop", (e) => {
      e.preventDefault();
      el.classList.remove("drop-target");
      try {
        dropTopicOnPane(p, JSON.parse(e.dataTransfer.getData("application/x-mviz-topic")), e);
      } catch (_) { /* ignore bad drops */ }
    });
    if (p.floating && p.type !== "globe") floatPane(p);
    else vp.appendChild(el);
  }
  rewireClock();
  followNow();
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
  const f = p.fpos;
  p.el.style.left = f.left != null ? f.left + "px" : "auto";
  p.el.style.top = f.top != null ? f.top + "px" : "auto";
  p.el.style.bottom = f.bottom != null ? f.bottom + "px" : "auto";
  p.el.style.right = "auto";
  p.el.style.width = f.width + "px";
  p.el.style.height = f.height + "px";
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
  const n = state.panes.filter((p) => !p.floating).length;
  const cols = n <= 1 ? 1 : 2;
  const rows = n <= 1 ? 1 : n === 2 ? 1 : 2;
  vp.style.gridTemplateColumns = `repeat(${cols}, minmax(0,1fr))`;
  vp.style.gridTemplateRows = `repeat(${rows}, minmax(0,1fr))`;
}
function splitV() {
  if (state.panes.length < 4) state.panes.push({ id: paneSeq++, type: "globe" });
  if (state.cols < 2) state.cols = 2;
  else if (state.rows < 2) state.rows = 2;
  renderViewports();
}
function splitH() {
  if (state.panes.length < 4) state.panes.push({ id: paneSeq++, type: "globe" });
  if (state.rows < 2) state.rows = 2;
  else if (state.cols < 2) state.cols = 2;
  renderViewports();
}
function singleView() {
  state.panes = [{ id: paneSeq++, type: "globe" }];
  state.cols = 1;
  state.rows = 1;
  renderViewports();
}
function closePane(p) {
  if (state.panes.length <= 1) return;
  if (p.type === "globe" && globePanes().length <= 1) {
    showHint("Keep at least one 3D view open");
    return;
  }
  state.panes = state.panes.filter((x) => x !== p);
  autoLayout();
  renderViewports();
}

// ---------------- plot panes: multi-curve + dual axis + 3D ordered-drop ----------------
function plotTitle(p) {
  return (p.series || []).map((s) => `${s.partId}/${s.topicName}${s.comp ? ":" + s.comp : ""}`).join("  ");
}
// series entries for a freshly dropped topic; quaternion topics can't be plotted
function seriesForTopic(partId, topicName) {
  const topic = findTopic(partId, topicName);
  if (!topic || topic.type === "quaternion") return [];
  if (topic.type === "position_lla")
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
  if (topic.type === "quaternion") {
    showHint(`cannot plot ${data.part}/${data.topic} (quaternion topic)`);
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
  if (topic.type === "position_lla") {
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
        state.panes.push({ id: paneSeq++, type: "plot3d", axes: [{ partId: data.part, topicName: data.topic }] });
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
        showHint(`cannot plot ${data.part}/${data.topic} (quaternion topic)`);
        return;
      }
      state.panes.push({ id: paneSeq++, type: "plot", series: ser0 });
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
    showHint(`cannot plot ${data.part}/${data.topic} (quaternion topic)`);
    return;
  }
  p.type = "plot";
  p.series = ser;
  renderViewports();
}
function plotTopicInNewPane(partId, topicName) {
  const ser = seriesForTopic(partId, topicName);
  if (!ser.length) {
    showHint(`cannot plot ${partId}/${topicName} (quaternion topic)`);
    return;
  }
  if (state.panes.length < 4) {
    state.panes.push({ id: paneSeq++, type: "plot", series: ser });
    autoLayout();
    renderViewports();
  } else {
    dropTopicOnPane(state.panes[state.panes.length - 1], { part: partId, topic: topicName });
  }
}
function new3DPlotPane() {
  if (state.panes.length < 4) {
    state.panes.push({ id: paneSeq++, type: "plot3d", axes: [] });
    autoLayout();
    renderViewports();
  } else showHint("4 panes max — close one first");
}

// ---------------- globe pane: tracks, 3D models, TF axes, layers ----------------
function frameAllTracks(viewer) {
  const all = [];
  for (const part of state.rec.parts) {
    if (part.id === "earth") continue;
    const pos = part.topics.find((tp) => tp.type === "position_lla");
    if (!pos) continue;
    const s = pos.series;
    for (let k = 0; k < s.t.length; k++) {
      if (s.t[k] < pos.t_start - 1e-6 || s.t[k] > pos.t_end + 1e-6) continue;
      all.push(Cesium.Cartesian3.fromDegrees(s.lon[k], s.lat[k], s.alt[k]));
    }
  }
  if (!all.length) return;
  const cartos = all.map((p) => Cesium.Cartographic.fromCartesian(p));
  const west = Math.min(...cartos.map((c) => c.longitude));
  const east = Math.max(...cartos.map((c) => c.longitude));
  const south = Math.min(...cartos.map((c) => c.latitude));
  const north = Math.max(...cartos.map((c) => c.latitude));
  viewer.camera.setView({
    destination: Cesium.Rectangle.fromDegrees(
      Cesium.Math.toDegrees(west) - 5,
      Cesium.Math.toDegrees(south) - 2,
      Cesium.Math.toDegrees(east) + 5,
      Cesium.Math.toDegrees(north) + 2
    ),
  });
}

function initGlobeInto(container, pane) {
  const viewer = new Cesium.Viewer(container, {
    baseLayer: false, // no satellite imagery; terrain/graticule are toggleable layers
    timeline: false,
    baseLayerPicker: false,
    geocoder: false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    animation: false,
    fullscreenButton: false,
    infoBox: false,
    selectionIndicator: false,
  });
  pane.viewer = viewer;
  const globe = viewer.scene.globe;
  globe.enableLighting = false;
  viewer.cesiumWidget.creditContainer.style.display = "none";
  applyThemeToViewer(viewer);

  pane.byPart = {};
  for (const part of state.rec.parts) {
    if (part.id === "earth") continue; // Earth is the globe itself
    const pos = part.topics.find((tp) => tp.type === "position_lla");
    if (!pos) continue;
    const s = pos.series;
    const color = Cesium.Color.fromCssColorString(partColor(part.id));
    const prop = new Cesium.SampledPositionProperty();
    const positions = [];
    const trackData = []; // [t, position] pairs — kept for selection filtering
    for (let k = 0; k < s.t.length; k++) {
      const tk = s.t[k];
      if (tk < pos.t_start - 1e-6 || tk > pos.t_end + 1e-6) continue;
      const p = Cesium.Cartesian3.fromDegrees(s.lon[k], s.lat[k], s.alt[k]);
      positions.push(p);
      trackData.push([tk, p]);
      prop.addSample(Cesium.JulianDate.addSeconds(state.epoch, tk, new Cesium.JulianDate()), p);
    }
    if (!positions.length) continue;
    state.partProps[part.id] = prop;
    pane._fullTrack = pane._fullTrack || {};
    pane._fullTrack[part.id] = trackData;

    const track = viewer.entities.add({ polyline: { positions, width: 3, material: color } });
    track._isTrack = true;
    // individual data points along the track (visible in the 3D view too)
    pane.trackPts = pane.trackPts || {};
    const stride = Math.max(1, Math.ceil(trackData.length / 150));
    const pts = [];
    for (let k = 0; k < trackData.length; k += stride) {
      const pt = viewer.entities.add({
        position: trackData[k][1],
        point: { pixelSize: 4, color, outlineColor: Cesium.Color.WHITE.withAlpha(0.6), outlineWidth: 1 },
      });
      pt._isTrackPt = true;
      pt._t = trackData[k][0];
      pts.push(pt);
    }
    pane.trackPts[part.id] = pts;
    const marker = viewer.entities.add({
      position: prop,
      point: { pixelSize: 9, color, outlineColor: Cesium.Color.WHITE, outlineWidth: 2 },
      label: {
        text: part.id,
        font: "bold 12px sans-serif",
        pixelOffset: new Cesium.Cartesian2(0, -16),
        fillColor: Cesium.Color.WHITE,
        showBackground: true,
        backgroundColor: new Cesium.Color(0, 0, 0, 0.5),
      },
    });

    // 3D model: cylinder body + cone nose, exaggerated. Orientation = ENU frame
    // at the part composed with the part's TF topic quaternion (w,x,y,z).
    const mdl = part.model || { body_length: 10, body_radius: 1.5, nose_length: 0 };
    const S = MODEL_SCALE;
    const tfTopic = part.topics.find((tp) => tp.name === "TF");
    const tfQuatAt = (time) => {
      if (!tfTopic) return null;
      const s = tfTopic.series;
      const tt = Cesium.JulianDate.secondsDifference(time, state.epoch);
      const arr = s.t;
      let lo = 0, hi = arr.length - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (arr[m] <= tt) lo = m; else hi = m;
      }
      const i = Math.abs(arr[lo] - tt) <= Math.abs(arr[hi] - tt) ? lo : hi;
      const q = s.q[i];
      return new Cesium.Quaternion(q[0], q[1], q[2], q[3]);
    };
    const composedQuat = (time) => {
      const p = prop.getValue(time);
      if (!p) return undefined;
      const enuQ = Cesium.Transforms.headingPitchRollQuaternion(p, new Cesium.HeadingPitchRoll(0, 0, 0));
      const q = tfQuatAt(time);
      return q ? Cesium.Quaternion.multiply(enuQ, q, new Cesium.Quaternion()) : enuQ;
    };
    const orient = new Cesium.CallbackProperty((time) => composedQuat(time), false);
    const body = viewer.entities.add({
      position: prop,
      orientation: orient,
      cylinder: {
        length: mdl.body_length * S,
        topRadius: mdl.body_radius * S,
        bottomRadius: mdl.body_radius * S,
        material: new Cesium.ColorMaterialProperty(color),
      },
    });
    let nose = null;
    if (mdl.nose_length > 0) {
      nose = viewer.entities.add({
        position: new Cesium.CallbackProperty((time) => {
          const p = prop.getValue(time);
          if (!p) return undefined;
          const up = enuAxes(p).up;
          return Cesium.Cartesian3.add(
            p,
            Cesium.Cartesian3.multiplyByScalar(up, (mdl.body_length / 2) * S, new Cesium.Cartesian3()),
            new Cesium.Cartesian3()
          );
        }, false),
        orientation: orient,
        cone: {
          length: mdl.nose_length * S,
          bottomRadius: mdl.body_radius * S,
          topRadius: 0.0,
          material: new Cesium.ColorMaterialProperty(color),
        },
      });
    }

    // TF visualization: ROS-style X(red)/Y(green)/Z(blue) arrows of the part's
    // body frame (ENU at the part, rotated by the TF topic quaternion)
    const axisLen = (mdl.body_length + mdl.nose_length) * S * 1.5;
    const tf = [];
    for (const [name, col3, base] of [
      ["X", Cesium.Color.RED, new Cesium.Cartesian3(1, 0, 0)],
      ["Y", Cesium.Color.LIME, new Cesium.Cartesian3(0, 1, 0)],
      ["Z", Cesium.Color.BLUE, new Cesium.Cartesian3(0, 0, 1)],
    ]) {
      const ent = viewer.entities.add({
        polyline: {
          positions: new Cesium.CallbackProperty((time) => {
            const p = prop.getValue(time);
            if (!p) return [];
            const q = composedQuat(time);
            if (!q) return [];
            const R = Cesium.Matrix3.fromQuaternion(q, new Cesium.Matrix3());
            const a = Cesium.Matrix3.multiplyByVector(R, base, new Cesium.Cartesian3());
            return [p, Cesium.Cartesian3.add(p, Cesium.Cartesian3.multiplyByScalar(a, axisLen, new Cesium.Cartesian3()), new Cesium.Cartesian3())];
          }, false),
          width: 3,
          material: col3,
        },
      });
      ent._isTF = true;
      ent.show = state.showTF && (state.partVis[part.id] ?? true);
      tf.push(ent);
    }

    marker._isMarker = true;
    pane.byPart[part.id] = [track, marker, body, nose, ...tf, ...pts].filter(Boolean);
    applyEntityVisibility(pane, part.id);
  }

  // follow target entity: average position of the current selection
  pane.followEnt = viewer.entities.add({
    position: new Cesium.CallbackProperty((time) => {
      if (!state.follow || !state.selection.size) return undefined;
      const t = Cesium.JulianDate.secondsDifference(time, state.epoch);
      const tgt = selectionPoints(t);
      if (tgt.earth || !tgt.pts.length) return undefined;
      return avgOf(tgt.pts);
    }, false),
  });

  if (state.showGraticule) addGraticule(viewer, pane);
  for (const key in state.infoLayers) if (state.infoLayers[key]) createOverlay(pane, key);
  wireHover(pane);
  applyBaseMapToPane(pane, true); // OpenStreetMap base layer when online
  frameAllTracks(viewer);
  const doResize = () => {
    if (viewer.cesiumWidget) viewer.cesiumWidget.resize();
  };
  pane._ro = new ResizeObserver(doResize);
  pane._ro.observe(container);
  pane._onResize = doResize;
  window.addEventListener("resize", doResize);
  doResize();
}

// NED axes widget: project world North/East/Down at the camera into a small
// corner canvas, so you always know which way you are looking
function drawNED(pane) {
  const cv = pane.nedCanvas;
  if (!cv || !pane.viewer) return;
  const ctx = cv.getContext("2d");
  const W = cv.width, H = cv.height, c = W / 2;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = cssVar("--hud-bg", "rgba(255,255,255,.85)");
  ctx.beginPath();
  ctx.arc(c, c, W / 2 - 2, 0, 7);
  ctx.fill();
  ctx.strokeStyle = cssVar("--line", "#d8dce2");
  ctx.lineWidth = 1;
  ctx.stroke();
  const cam = pane.viewer.camera;
  // world -> camera view rotation; camera space looks down -Z, screen y is down
  const R = Cesium.Matrix4.getRotation(cam.viewMatrix, new Cesium.Matrix3());
  const p0 = cam.positionWC;
  const F = Cesium.Transforms.eastNorthUpToFixedFrame(p0);
  const mode = state.nedMode;
  cv.title = `Orientation: ${mode.toUpperCase()} — click to change (NED / ENU / ECEF)`;
  let axes;
  if (mode === "enu") {
    axes = [
      ["E", Cesium.Matrix3.getColumn(F, 0, new Cesium.Cartesian3()), "#4caf50"],
      ["N", Cesium.Matrix3.getColumn(F, 1, new Cesium.Cartesian3()), "#ff5252"],
      ["U", Cesium.Matrix3.getColumn(F, 2, new Cesium.Cartesian3()), "#448aff"],
    ];
  } else if (mode === "ecef") {
    axes = [
      ["X", Cesium.Cartesian3.UNIT_X, "#ff5252"],
      ["Y", Cesium.Cartesian3.UNIT_Y, "#4caf50"],
      ["Z", Cesium.Cartesian3.UNIT_Z, "#448aff"],
    ];
  } else {
    axes = [
      ["N", Cesium.Matrix3.getColumn(F, 1, new Cesium.Cartesian3()), "#ff5252"],
      ["E", Cesium.Matrix3.getColumn(F, 0, new Cesium.Cartesian3()), "#4caf50"],
      ["D", Cesium.Matrix3.multiplyByScalar(Cesium.Matrix3.getColumn(F, 2, new Cesium.Cartesian3()), -1, new Cesium.Cartesian3()), "#448aff"],
    ];
  }
  for (const [label, axis, color] of axes) {
    const dc = Cesium.Matrix3.multiplyByVector(R, axis, new Cesium.Cartesian3());
    let dx = dc.x, dy = -dc.y;
    const len = Math.hypot(dx, dy);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    if (len < 0.08) {
      // axis points at/away from the viewer: draw a dot instead of an arrow
      ctx.beginPath();
      ctx.arc(c, c, 4, 0, 7);
      ctx.fill();
      continue;
    }
    dx /= len;
    dy /= len;
    const L = 26;
    const x1 = c + dx * L, y1 = c + dy * L;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - 5 * (dx - dy * 0.5), y1 - 5 * (dy + dx * 0.5));
    ctx.lineTo(x1 - 5 * (dx + dy * 0.5), y1 - 5 * (dy - dx * 0.5));
    ctx.closePath();
    ctx.fill();
    ctx.font = "bold 10px sans-serif";
    ctx.fillText(label, x1 + 4, y1 + 3);
  }
}

// layers
function addGraticule(viewer, pane) {
  pane._grat = [];
  const mk = (positions) => {
    const e = viewer.entities.add({ polyline: { positions, width: 1, material: Cesium.Color.WHITE.withAlpha(0.25) } });
    pane._grat.push(e);
    return e;
  };
  for (let lon = -180; lon < 180; lon += 15) {
    const pts = [];
    for (let lat = -90; lat <= 90; lat += 2) pts.push(Cesium.Cartesian3.fromDegrees(lon, lat));
    mk(pts);
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const pts = [];
    for (let lon = -180; lon <= 180; lon += 2) pts.push(Cesium.Cartesian3.fromDegrees(lon, lat));
    mk(pts);
  }
}
function setGraticule(on) {
  state.showGraticule = on;
  for (const p of globePanes()) {
    if (p._grat) {
      p._grat.forEach((e) => p.viewer.entities.remove(e));
      p._grat = null;
    }
    if (on) addGraticule(p.viewer, p);
  }
}
// ---------------- base map: OpenStreetMap (token-free) with bare-ellipsoid fallback ----------------
async function applyBaseMapToPane(p, quiet) {
  const v = p.viewer;
  if (!v) return;
  if (p._osmLayer) {
    try { v.imageryLayers.remove(p._osmLayer, false); } catch (_) {}
    p._osmLayer = null;
  }
  if (state.baseMap !== "osm") return;
  try {
    // Cesium 1.148: constructor-based provider (the fromUrl static was removed)
    const prov = new Cesium.OpenStreetMapImageryProvider({ url: "https://tile.openstreetmap.org/" });
    await prov.readyPromise;
    // pane may have been rebuilt (split/close/drop) while awaiting: only touch the live viewer
    if (p.viewer !== v || state.baseMap !== "osm") return;
    p._osmLayer = v.imageryLayers.addImageryProvider(prov, 0);
  } catch (err) {
    if (p.viewer === v && state.baseMap === "osm" && globePanes()[0] === p) {
      state.baseMap = "bare";
      localStorage.setItem("mviz-basemap", "bare");
      refreshMapPills();
      if (!quiet) showHint("OSM tiles unavailable (offline?) — using the bare ellipsoid");
    }
  }
}
function setBaseMap(mode, quiet) {
  state.baseMap = mode;
  localStorage.setItem("mviz-basemap", mode);
  refreshMapPills();
  for (const p of globePanes()) applyBaseMapToPane(p, quiet);
}

async function setTerrain(on, quiet) {
  state.terrainOn = on;
  for (const p of globePanes()) {
    const g = p.viewer.scene.globe;
    if (on) {
      try {
        g.terrainProvider = await Cesium.ArcGISTiledElevationTerrainProvider.fromUrl(TERRAIN_URL);
      } catch (err) {
        g.terrainProvider = new Cesium.EllipsoidTerrainProvider();
        state.terrainOn = false;
        if (!quiet) alert("Terrain layer unavailable (offline?): " + err.message);
        return;
      }
    } else {
      g.terrainProvider = new Cesium.EllipsoidTerrainProvider();
    }
  }
}

// ---------------- information layers (earth env topics as globe overlays) ----------------
// Each enabled topic gets a translucent ellipsoid shell over the globe whose
// color/alpha is driven by the topic's value at the current time.
const LAYER_STYLE = {
  "earth|sun/illumination": { color: [10, 16, 40], alpha: (v) => 0.55 * (1 - v) }, // night shading
  "earth|sun/elevation_deg": { color: [255, 140, 60], alpha: (v) => 0.35 * Math.max(0, -v) / 30 }, // dusk glow
  "earth|atmosphere/humidity": { color: [40, 120, 255], alpha: (v) => 0.4 * v },
  "earth|wind/speed": { color: [0, 200, 200], alpha: (v) => 0.45 * Math.min(1, v / 15) },
  "earth|atmosphere/pressure": { color: [150, 150, 150], alpha: (v) => 0.25 * Math.min(1, Math.abs(v - 101325) / 500) },
  "earth|atmosphere/temperature": { color: [255, 90, 60], alpha: (v) => 0.35 * Math.max(0, v - 285) / 10 },
};

function createOverlay(p, key) {
  p.overlayEnts = p.overlayEnts || {};
  if (p.overlayEnts[key]) return;
  const r = Cesium.Ellipsoid.WGS84.radii;
  p.overlayEnts[key] = p.viewer.entities.add({
    ellipsoid: {
      radii: new Cesium.Cartesian3(r.x * 1.002, r.y * 1.002, r.z * 1.002),
      material: new Cesium.ColorMaterialProperty(Cesium.Color.BLACK.withAlpha(0)),
      outline: false,
    },
  });
}

function setInfoLayer(key, on) {
  state.infoLayers[key] = on;
  localStorage.setItem("mviz-layers", JSON.stringify(state.infoLayers));
  for (const p of globePanes()) {
    if (on) createOverlay(p, key);
    else if (p.overlayEnts?.[key]) {
      p.viewer.entities.remove(p.overlayEnts[key]);
      delete p.overlayEnts[key];
    }
  }
  updateInfoLayers();
}

function updateInfoLayers() {
  const t = state.currentT || 0;
  for (const p of globePanes()) {
    for (const key in p.overlayEnts || {}) {
      if (!state.infoLayers[key]) continue;
      const [partId, name] = key.split("|");
      const topic = findTopic(partId, name);
      const style = LAYER_STYLE[key];
      if (!topic || !style) continue;
      const s = topic.series;
      const arr = s.t;
      let lo = 0, hi = arr.length - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (arr[m] <= t) lo = m; else hi = m;
      }
      const i = Math.abs(arr[lo] - t) <= Math.abs(arr[hi] - t) ? lo : hi;
      const v = s.v[i];
      const [r, g, b] = style.color;
      p.overlayEnts[key].ellipsoid.material = new Cesium.ColorMaterialProperty(
        new Cesium.Color(r / 255, g / 255, b / 255, Math.max(0, Math.min(0.8, style.alpha(v))))
      );
    }
  }
}

// ---------------- plot pane ----------------
const cursorPlugin = {
  id: "cursor",
  afterDraw(chart) {
    if (state.currentT == null || !chart.scales.x || !chart.chartArea) return;
    const x = chart.scales.x.getPixelForValue(state.currentT);
    if (x == null) return;
    const { ctx, chartArea } = chart;
    ctx.save();
    ctx.strokeStyle = cssVar("--danger", "#dc2626");
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, chartArea.top);
    ctx.lineTo(x, chartArea.bottom);
    ctx.stroke();
    // current-data point on every visible curve at the selected time
    const ring = cssVar("--panel", "#fff");
    for (const ds of chart.data.datasets) {
      if (ds.hidden || !ds.data.length) continue;
      const pts = ds.data;
      let lo = 0, hi = pts.length - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (pts[m].x <= state.currentT) lo = m; else hi = m;
      }
      const i = Math.abs(pts[lo].x - state.currentT) <= Math.abs(pts[hi].x - state.currentT) ? lo : hi;
      const px = chart.scales.x.getPixelForValue(pts[i].x);
      const py = chart.scales[ds.yAxisID || "y"].getPixelForValue(pts[i].y);
      if (px == null || py == null) continue;
      ctx.beginPath();
      ctx.arc(px, py, 4.5, 0, 7);
      ctx.fillStyle = ds.borderColor;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = ring;
      ctx.stroke();
    }
    ctx.restore();
  },
};

// one dataset per pane.series entry; a selected period restricts the data shown
function plotDatasets(pane) {
  const out = [];
  for (const s of pane.series || []) {
    const topic = findTopic(s.partId, s.topicName);
    if (!topic) continue;
    const key = topicKey(s.partId, s.topicName);
    const color = topicColor(s.partId, s.topicName);
    const ser = topic.series;
    let arr, label;
    if (topic.type === "position_lla") {
      arr = s.comp === "lat" ? ser.lat : s.comp === "lon" ? ser.lon : ser.alt;
      label = `${s.partId}/position:${s.comp} (${s.comp === "alt" ? "m" : "deg"})`;
    } else {
      arr = ser.v;
      label = `${s.partId}/${topic.name} (${topicUnitsStr(topic, key)})`;
    }
    let data = ser.t.map((tv, i) => ({ x: tv, y: arr[i] }));
    if (state.timeSel)
      data = data.filter((d) => d.x >= state.timeSel.t0 - 1e-9 && d.x <= state.timeSel.t1 + 1e-9);
    out.push({
      label,
      hidden: !!s.hidden,
      data,
      borderColor: color,
      backgroundColor: color,
      borderWidth: 1.5,
      pointRadius: pane.showPoints === false ? 0 : 2.5, // data points visible in the plot
      pointHoverRadius: 5,
      tension: 0.1,
      yAxisID: s.axis || "y",
    });
  }
  return out;
}

function buildPlotInto(body, pane) {
  if (typeof Chart === "undefined") {
    body.textContent = "Chart.js failed to load";
    return;
  }
  const canvas = document.createElement("canvas");
  body.appendChild(canvas);
  const text = cssVar("--text", "#1f2328");
  const dim = cssVar("--dim", "#6b7280");
  const line = cssVar("--line", "#d8dce2");
  pane._mk = () => plotDatasets(pane);
  pane.chart = new Chart(canvas, {
    type: "line",
    data: { datasets: pane._mk() },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { labels: { color: text, boxWidth: 12 } } },
      scales: {
        x: {
          type: "linear",
          title: { display: true, text: "t (s)", color: dim },
          ticks: { color: dim },
          grid: { color: line },
          min: state.timeSel ? state.timeSel.t0 : undefined,
          max: state.timeSel ? state.timeSel.t1 : undefined,
        },
        y: { ticks: { color: dim }, grid: { color: line } },
        y1: {
          display: pane._mk().some((d) => d.yAxisID === "y1"),
          position: "right",
          grid: { drawOnChartArea: false, color: line },
          ticks: { color: dim },
          title: { display: true, text: "y2", color: dim },
        },
      },
      onClick: (evt, _els, chart) => {
        const v = chart.scales.x.getValueForPixel(evt.x);
        if (v != null) seek(v);
      },
    },
    plugins: [cursorPlugin],
  });
  // right-click a curve → remove it / move it to the other y-axis
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const chart = pane.chart;
    if (!chart || !chart.chartArea || !chart.scales.x) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const tx = chart.scales.x.getValueForPixel(px);
    if (tx == null) return;
    // nearest visible dataset at that x (by vertical pixel distance)
    let best = -1;
    let bestD = 30;
    chart.data.datasets.forEach((ds, i) => {
      if (ds.hidden) return;
      const pts = ds.data;
      if (!pts.length) return;
      let lo = 0, hi = pts.length - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (pts[m].x <= tx) lo = m; else hi = m;
      }
      for (const k of [lo, hi]) {
        if (k < 0 || k >= pts.length) continue;
        const ypix = chart.scales[ds.yAxisID || "y"].getPixelForValue(pts[k].y);
        const d = Math.abs(ypix - py);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    });
    if (best < 0) return;
    const idx = best;
    const ds = chart.data.datasets[idx];
    const s = (pane.series || [])[idx];
    showCtx(e.clientX, e.clientY, [
      [
        { info: true, head: true, label: ds.label },
        { label: "Remove curve", action: () => { pane.series.splice(idx, 1); renderViewports(); } },
        {
          label: ds.yAxisID === "y1" ? "Move to left axis (y)" : "Move to right axis (y2)",
          action: () => { if (s) s.axis = ds.yAxisID === "y1" ? "y" : "y1"; renderViewports(); },
        },
      ],
    ]);
  });
}

// re-filter/re-color plot data without rebuilding the pane (called on selection change)
function rebuildPlotData(p) {
  if (!p.chart || !p._mk) return;
  p.chart.data.datasets = p._mk();
  p.chart.options.scales.y1.display = p.chart.data.datasets.some((d) => d.yAxisID === "y1");
  p.chart.options.scales.x.min = state.timeSel ? state.timeSel.t0 : undefined;
  p.chart.options.scales.x.max = state.timeSel ? state.timeSel.t1 : undefined;
  p.chart.update("none");
}

function refreshChartTheme() {
  const text = cssVar("--text", "#1f2328");
  const dim = cssVar("--dim", "#6b7280");
  const line = cssVar("--line", "#d8dce2");
  for (const p of state.panes) {
    if (!p.chart) continue;
    p.chart.options.plugins.legend.labels.color = text;
    p.chart.options.scales.x.title.color = dim;
    p.chart.options.scales.x.ticks.color = dim;
    p.chart.options.scales.x.grid.color = line;
    p.chart.options.scales.y.ticks.color = dim;
    p.chart.options.scales.y.grid.color = line;
    if (p.chart.options.scales.y1) {
      p.chart.options.scales.y1.ticks.color = dim;
      p.chart.options.scales.y1.title.color = dim;
      p.chart.options.scales.y1.grid.color = line;
    }
    p.chart.update("none");
  }
}

// ---------------- 3D plot pane: 3 numeric topics dropped in order ----------------
// drop order = axis 1, 2, 3, colored green / blue / red like the NED reference triad
const AXIS3 = ["#32d74b", "#448aff", "#ff5252"];

function plot3dPoints(pane) {
  const axes = (pane.axes || []).map((a) => findTopic(a.partId, a.topicName)).filter(Boolean);
  if (axes.length < 3) return null;
  const t0 = axes[0].series.t;
  const pts = [];
  for (let i = 0; i < t0.length; i++) {
    const t = t0[i];
    if (state.timeSel && (t < state.timeSel.t0 - 1e-9 || t > state.timeSel.t1 + 1e-9)) continue;
    const v = axes.map((ax) => sampleScalar(ax, t));
    if (v.some((x) => x == null || !Number.isFinite(x))) continue;
    pts.push({ t, v });
  }
  return pts;
}

function buildPlot3dInto(body, pane) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block";
  body.appendChild(canvas);
  pane._canvas3 = canvas;
  pane._rot = pane._rot || { rx: -0.55, ry: 0.65, s: 1 };
  const draw = () => drawPlot3d(pane);
  pane._draw3d = draw;
  let drag = null;
  canvas.addEventListener("mousedown", (e) => {
    drag = { x: e.clientX, y: e.clientY, rx: pane._rot.rx, ry: pane._rot.ry };
  });
  window.addEventListener("mousemove", (e) => {
    if (!drag || !pane._canvas3) return;
    pane._rot.ry = drag.ry + (e.clientX - drag.x) * 0.01;
    pane._rot.rx = drag.rx + (e.clientY - drag.y) * 0.01;
    draw();
  });
  window.addEventListener("mouseup", () => (drag = null));
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    pane._rot.s *= e.deltaY > 0 ? 0.9 : 1.1;
    draw();
  }, { passive: false });
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const items = [{ info: true, head: true, label: "3D plot — drop order = axis 1 green, 2 blue, 3 red" }];
    (pane.axes || []).forEach((a, i) =>
      items.push({ label: `Remove axis ${i + 1}: ${a.partId}/${a.topicName}`, action: () => { pane.axes.splice(i, 1); renderViewports(); } })
    );
    items.push({ sep: true }, { label: "Clear all axes", action: () => { pane.axes = []; renderViewports(); } });
    showCtx(e.clientX, e.clientY, [items]);
  });
  const ro = new ResizeObserver(() => draw());
  ro.observe(body);
  pane._ro3 = ro;
  draw();
}

function drawPlot3d(pane) {
  const canvas = pane._canvas3;
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !H) return;
  if (canvas.width !== Math.round(W * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = cssVar("--panel", "#fff");
  ctx.fillRect(0, 0, W, H);
  // legend: axis order colors
  ctx.font = "11px sans-serif";
  (pane.axes || []).forEach((a, i) => {
    ctx.fillStyle = AXIS3[i];
    ctx.fillText(`${i + 1}· ${a.partId}/${a.topicName}`, 8, 15 + i * 14);
  });
  if ((pane.axes || []).length < 3) {
    ctx.fillStyle = cssVar("--dim", "#888");
    ctx.fillText(
      `Drop ${3 - (pane.axes || []).length} more numeric topic(s) onto this pane to build the 3D plot`,
      8, H / 2 - 6
    );
    ctx.fillText("order = axis 1 green · 2 blue · 3 red (NED-style); binary/text topics are rejected", 8, H / 2 + 10);
    return;
  }
  const pts = plot3dPoints(pane);
  if (!pts || !pts.length) {
    ctx.fillStyle = cssVar("--dim", "#888");
    ctx.fillText("no data points in the current time selection", 8, H / 2);
    return;
  }
  const mins = [0, 1, 2].map((i) => Math.min(...pts.map((p) => p.v[i])));
  const maxs = [0, 1, 2].map((i) => Math.max(...pts.map((p) => p.v[i])));
  const norm = pts.map((p) => ({
    t: p.t,
    v: p.v.map((x, i) => (maxs[i] - mins[i] < 1e-12 ? 0.5 : (x - mins[i]) / (maxs[i] - mins[i]) - 0.5)),
  }));
  const { rx, ry, s } = pane._rot;
  const cy = Math.cos(ry), sy = Math.sin(ry), cx = Math.cos(rx), sx = Math.sin(rx);
  const f = 3.2;
  const proj = (v) => {
    const x1 = v[0] * cy + v[2] * sy;
    let z = -v[0] * sy + v[2] * cy;
    const y1 = v[1] * cx - z * sx;
    z = v[1] * sx + z * cx;
    const k = (f / (f - z)) * s * Math.min(W, H) * 0.42;
    return [W / 2 + x1 * k, H / 2 - y1 * k, z];
  };
  // unit-cube edges colored by axis direction (x green, y blue, z red)
  const cIdx = (x, y, z) => (x + 0.5) * 4 + (y + 0.5) * 2 + (z + 0.5);
  ctx.lineWidth = 1;
  for (const axis of [0, 1, 2]) {
    ctx.strokeStyle = hexToRgba(AXIS3[axis], 0.35);
    for (const a of [-0.5, 0.5]) for (const b of [-0.5, 0.5]) {
      const p0 = [0, 0, 0];
      p0[(axis + 1) % 3] = a;
      p0[(axis + 2) % 3] = b;
      p0[axis] = -0.5;
      const p1 = p0.slice();
      p1[axis] = 0.5;
      const q0 = proj(p0), q1 = proj(p1);
      ctx.beginPath();
      ctx.moveTo(q0[0], q0[1]);
      ctx.lineTo(q1[0], q1[1]);
      ctx.stroke();
    }
  }
  // axis arrows from the center + labels
  ctx.font = "bold 11px sans-serif";
  for (const [axis, col, lab] of [[0, AXIS3[0], "1"], [1, AXIS3[1], "2"], [2, AXIS3[2], "3"]]) {
    const d = [0, 0, 0];
    d[axis] = 0.62;
    const q0 = proj([0, 0, 0]), q1 = proj(d);
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(q0[0], q0[1]);
    ctx.lineTo(q1[0], q1[1]);
    ctx.stroke();
    ctx.fillText(lab, q1[0] + 3, q1[1] + 3);
  }
  // trajectory line in time order
  ctx.strokeStyle = cssVar("--dim", "#888");
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 1;
  ctx.beginPath();
  norm.forEach((p, i) => {
    const q = proj(p.v);
    if (i === 0) ctx.moveTo(q[0], q[1]);
    else ctx.lineTo(q[0], q[1]);
  });
  ctx.stroke();
  ctx.globalAlpha = 1;
  // data points, far to near; current-time point highlighted
  const accent = cssVar("--accent", "#2563eb");
  let cur = null, curD = Infinity;
  for (const p of norm) {
    const d = Math.abs(p.t - (state.currentT || 0));
    if (d < curD) { curD = d; cur = p; }
  }
  for (const p of [...norm].sort((a, b) => proj(b.v)[2] - proj(a.v)[2])) {
    const q = proj(p.v);
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(q[0], q[1], 2.2, 0, 7);
    ctx.fill();
  }
  if (cur) {
    const q = proj(cur.v);
    ctx.strokeStyle = cssVar("--danger", "#dc2626");
    ctx.fillStyle = cssVar("--danger", "#dc2626");
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(q[0], q[1], 5.5, 0, 7);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(q[0], q[1], 2, 0, 7);
    ctx.fill();
  }
}

// ---------------- clock ----------------
// clock bounds = the selected period if any, else the full recording;
// range/multiplier follow the playback mode. This is what makes looping
// stay INSIDE the selected period instead of running past it.
function applyClockConfig() {
  const dur = state.rec.duration_s;
  const a = state.timeSel ? state.timeSel.t0 : 0;
  const b = state.timeSel ? state.timeSel.t1 : dur;
  for (const p of globePanes()) {
    const c = p.viewer.clock;
    c.startTime = Cesium.JulianDate.addSeconds(state.epoch, a, new Cesium.JulianDate());
    c.stopTime = Cesium.JulianDate.addSeconds(state.epoch, b, new Cesium.JulianDate());
    c.clockRange = state.mode === "once" ? Cesium.ClockRange.CLAMPED : Cesium.ClockRange.LOOP_STOP;
    c.multiplier = (state.mode === "back" ? -1 : 1) * state.rate;
  }
}

function rewireClock() {
  const master = globePanes()[0];
  if (!master) return;
  state.master = master.viewer;
  window.viewer = state.master;
  const c = state.master.clock;
  applyClockConfig();
  c.currentTime = Cesium.JulianDate.addSeconds(state.epoch, state.currentT || 0, new Cesium.JulianDate());
  c.shouldAnimate = true;
  for (const p of globePanes()) if (p.viewer !== state.master) p.viewer.clock.shouldAnimate = false;
  state.tickHandler = (clock) => onTick(clock);
  c.onTick.addEventListener(state.tickHandler);
}

function onTick(clock) {
  const t = Cesium.JulianDate.secondsDifference(clock.currentTime, state.epoch);
  state.currentT = t;
  for (const p of globePanes()) if (p.viewer !== state.master) p.viewer.clock.currentTime = clock.currentTime;
  for (const p of globePanes()) if (p.nedCanvas) drawNED(p);
  updateInfoLayers();
  updateHud(t);
  updateCockpit(t);
  updatePlayhead(t);
  updatePinnedValues(t);
  followTick();
  for (const p of state.panes) {
    if (Math.abs(t - (p._lastT ?? -1)) > 0.05) {
      p._lastT = t;
      if (p.chart) p.chart.update("none");
      if (p.type === "plot3d" && p._draw3d) p._draw3d();
    }
  }
}

// cockpit readout (bottom-right): alt / speed / vertical speed of the followed part
function updateCockpit(t) {
  const el = document.getElementById("cockpit");
  if (!el) return;
  const id = [...state.selection][0] || "vehicle";
  const prop = state.partProps[id];
  if (!prop) {
    el.textContent = "";
    return;
  }
  const jd = (dt) => Cesium.JulianDate.addSeconds(state.epoch, t + dt, new Cesium.JulianDate());
  const p0 = prop.getValue(jd(0));
  if (!p0) {
    el.textContent = "";
    return;
  }
  const p1 = prop.getValue(jd(-1)) || p0;
  const c0 = Cesium.Cartographic.fromCartesian(p0);
  const c1 = Cesium.Cartographic.fromCartesian(p1);
  const speed = Cesium.Cartesian3.distance(p0, p1);
  const vz = c0.height - c1.height; // per 1 s step
  el.textContent = `${id}\nalt ${(c0.height / 1000).toFixed(2)} km · |v| ${speed.toFixed(0)} m/s · vz ${vz >= 0 ? "+" : ""}${vz.toFixed(0)} m/s`;
}

function seek(t) {
  if (state.timeSel) t = Math.max(state.timeSel.t0, Math.min(state.timeSel.t1, t)); // clamp to selection
  state.currentT = t;
  const jd = Cesium.JulianDate.addSeconds(state.epoch, t, new Cesium.JulianDate());
  for (const p of globePanes()) p.viewer.clock.currentTime = jd;
  updateHud(t);
  updatePlayhead(t);
  updatePinnedValues(t);
  followNow();
  for (const p of state.panes) {
    if (p.chart) {
      p._lastT = t;
      p.chart.update("none");
    }
    if (p.type === "plot3d" && p._draw3d) p._draw3d();
  }
}

// ---------------- HUD / status ----------------
function topicValueAt(topic, t, key) {
  const s = topic.series;
  const arr = s.t;
  if (!arr.length) return "—";
  let lo = 0, hi = arr.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= t) lo = m; else hi = m;
  }
  const i = Math.abs(arr[lo] - t) <= Math.abs(arr[hi] - t) ? lo : hi;
  if (topic.type === "position_lla") {
    return `lat ${s.lat[i].toFixed(4)}°, lon ${s.lon[i].toFixed(4)}°, alt ${(s.alt[i] / 1000).toFixed(1)} km`;
  }
  if (topic.type === "quaternion") {
    return `q=[${s.q[i].map((x) => x.toFixed(3)).join(",")}] (w,x,y,z)`;
  }
  return `${s.v[i].toFixed(2)} ${topicUnitsStr(topic, key)}`;
}

function updateHud(t) {
  document.getElementById("hud-time").textContent = `T+ ${t.toFixed(1)} s`;
  const vprop = state.partProps["vehicle"];
  const hudV = document.getElementById("hud-vehicle");
  if (vprop) {
    const p = vprop.getValue(Cesium.JulianDate.addSeconds(state.epoch, t, new Cesium.JulianDate()));
    if (p) {
      const c = Cesium.Cartographic.fromCartesian(p);
      hudV.textContent = `vehicle alt ${(c.height / 1000).toFixed(1)} km`;
    }
  }
  const sel = state.selected;
  document.getElementById("hud-sel").textContent = sel
    ? sel.kind === "topic"
      ? `${sel.partId}/${sel.topicName}: ${topicValueAt(findTopic(sel.partId, sel.topicName), t, topicKey(sel.partId, sel.topicName))}`
      : `${sel.partId} selected`
    : "";
  if (state.master) {
    try {
      const clock = state.master.clock;
      const themeLabel = state.theme === "night" ? "Dark" : "Light";
      const zoomed = state.tView.t0 > 0 || state.tView.t1 < state.rec.duration_s;
      const win = zoomed ? ` · win T+${state.tView.t0.toFixed(0)}–${state.tView.t1.toFixed(0)}s` : "";
      const modeLabel = state.mode === "loop" ? "Loop" : state.mode === "once" ? "Once" : "Back";
      const sel = state.timeSel ? ` · sel T+${state.timeSel.t0.toFixed(0)}–${state.timeSel.t1.toFixed(0)}s` : "";
      document.getElementById("status").textContent =
        `${clock.shouldAnimate ? "Playing" : "Paused"} · T+ ${t.toFixed(1)} s · ${themeLabel} · ${Math.abs(clock.multiplier)}× · ${modeLabel}${win}${sel}`;
      document.getElementById("btn-play").textContent = clock.shouldAnimate ? "❚❚ Pause" : "▶ Play";
    } catch (_) { /* master viewer being torn down */ }
  }
  // exact time on top, editable (type to seek); selection bounds editable too
  const inpT = document.getElementById("inp-time");
  if (inpT && document.activeElement !== inpT) inpT.value = t.toFixed(1);
  const selSpan = document.getElementById("sel-time");
  if (selSpan) {
    if (state.timeSel) {
      selSpan.style.display = "";
      const i0 = document.getElementById("inp-t0");
      const i1 = document.getElementById("inp-t1");
      if (document.activeElement !== i0) i0.value = state.timeSel.t0.toFixed(1);
      if (document.activeElement !== i1) i1.value = state.timeSel.t1.toFixed(1);
    } else selSpan.style.display = "none";
  }
}

// ---------------- timeline: parts/topics, time zoom, data points ----------------
function pct(t) {
  return ((t - state.tView.t0) / (state.tView.t1 - state.tView.t0)) * 100;
}
function tFromEvent(e) {
  const lane = document.querySelector("#timeline .tl-lane");
  const rect = lane.getBoundingClientRect();
  const f = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  return state.tView.t0 + f * (state.tView.t1 - state.tView.t0);
}
function setTView(t0, t1) {
  state.tView = { t0, t1 };
  renderTimelineRows();
  renderTimeSel();
  updatePlayhead(state.currentT);
}
function zoomTimeAround(t, f) {
  const dur = state.rec.duration_s;
  const w = Math.min(dur, Math.max(1, (state.tView.t1 - state.tView.t0) * f));
  let t0 = t - (t - state.tView.t0) * f;
  t0 = Math.max(0, Math.min(dur - w, t0));
  setTView(t0, t0 + w);
}
function niceStep(w) {
  for (const s of [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]) if (w / s <= 12) return s;
  return 3600;
}

function row(kind) {
  const r = document.createElement("div");
  r.className = "tl-row " + kind;
  r.innerHTML = `<div class="tl-label"></div><div class="tl-lane"></div>`;
  return r;
}

function toggleCompact() {
  state.compactTL = !state.compactTL;
  localStorage.setItem("mviz-compact", state.compactTL ? "1" : "0");
  document.getElementById("timeline").classList.toggle("compact", state.compactTL);
  // compact timebar frees its grid row (auto height = time+segments+events only)
  document.getElementById("app").classList.toggle("compact-tl", state.compactTL);
  renderTimelineRows(); // events sublevels collapse to the top 4 + row height updates
  const b = document.querySelector(".tl-min");
  if (b) b.textContent = state.compactTL ? "▸" : "▾";
}

function buildTimeline(rec) {
  const tl = document.getElementById("timeline");
  tl.innerHTML = "";
  tl.classList.toggle("compact", state.compactTL);
  const ph = document.createElement("div");
  ph.id = "playhead";
  tl.appendChild(ph);

  // Wheel over the timeline (trackpad scroll) scrubs time; Ctrl+wheel zooms the
  // time window around the cursor. Ctrl+drag: zoom into dragged region.
  // Plain drag: rubber-band SELECT a period (shown on top, typeable). Click: seek.
  // Double-click on the selection: focus (zoom) into it; elsewhere: reset to full.
  tl.addEventListener(
    "wheel",
    (e) => {
      // over the topic/part name column: let the list scroll, don't scrub time
      if (e.target.closest(".tl-label") && !e.ctrlKey && !e.metaKey) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomTimeAround(tFromEvent(e), e.deltaY > 0 ? 1.25 : 0.8);
      } else {
        // trackpad scroll over the timebar controls the time being looked at
        e.preventDefault();
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        seek(state.currentT + d * 0.05);
      }
    },
    { passive: false }
  );
  tl.addEventListener("mousedown", (e) => {
    if (e.target.closest(".tl-label") || e.target.closest(".ev-mark") || e.target.closest(".ev-name") || e.target.closest(".seg")) return;
    if (e.ctrlKey || e.metaKey) {
      state.timeDrag = { tA: tFromEvent(e) };
      e.preventDefault();
      return;
    }
    state.selDrag = { tA: tFromEvent(e), x0: e.clientX, moved: false };
  });
  tl.addEventListener("dblclick", (e) => {
    if (e.ctrlKey || e.metaKey) return;
    const t = tFromEvent(e);
    if (state.timeSel && t >= state.timeSel.t0 && t <= state.timeSel.t1) {
      setTView(state.timeSel.t0, state.timeSel.t1); // focus the selected period
      state.timeSel = null;
      renderTimeSel();
    } else {
      setTView(0, state.rec.duration_s);
    }
  });
  window.addEventListener("mousemove", (e) => {
    if (state.timeDrag) {
      const tB = tFromEvent(e);
      const a = Math.min(state.timeDrag.tA, tB);
      const b = Math.max(state.timeDrag.tA, tB);
      if (b - a > 0.5) setTView(a, b);
    } else if (state.selDrag) {
      if (Math.abs(e.clientX - state.selDrag.x0) > 4) {
        state.selDrag.moved = true;
        const tB = tFromEvent(e);
        const a = Math.min(state.selDrag.tA, tB);
        const b = Math.max(state.selDrag.tA, tB);
        if (b - a > 0.05) {
          state.timeSel = { t0: a, t1: b };
          renderTimeSel();
        }
      }
    }
  });
  window.addEventListener("mouseup", () => {
    if (state.selDrag) {
      if (!state.selDrag.moved) {
        seek(state.selDrag.tA); // plain click = seek
        state.timeSel = null;
        renderTimeSel();
      }
      state.selDrag = null;
    }
    state.timeDrag = null;
  });

  renderTimelineRows();
}

// the selected period lights up across the whole timeline: event markers, the
// segment that was clicked, and every topic data point / lifetime line inside it
function highlightSelection() {
  const sel = state.timeSel;
  const inSel = (t) => sel && t >= sel.t0 - 1e-9 && t <= sel.t1 + 1e-9;
  document.querySelectorAll(".ev-mark, .ev-name, .topic-dot").forEach((el) => {
    const t = parseFloat(el.dataset.t);
    el.classList.toggle("in-sel", !isNaN(t) && inSel(t));
  });
  document.querySelectorAll(".topic-line").forEach((el) => {
    const a = parseFloat(el.dataset.t0), b = parseFloat(el.dataset.t1);
    el.classList.toggle("in-sel", sel && a <= sel.t1 + 1e-9 && b >= sel.t0 - 1e-9);
  });
  document.querySelectorAll(".seg").forEach((el) => {
    const a = parseFloat(el.dataset.t0), b = parseFloat(el.dataset.t1);
    el.classList.toggle("sel", sel && Math.abs(a - sel.t0) < 0.01 && Math.abs(b - sel.t1) < 0.01);
  });
}

function renderTimeSel() {
  const tl = document.getElementById("timeline");
  const old = document.getElementById("time-sel");
  if (old) old.remove();
  const span = document.getElementById("sel-time");
  applyClockConfig(); // loop/once bounds follow the selection
  highlightSelection();
  // views show only the selected period's data
  for (const p of state.panes) {
    if (p.type === "plot" && p.chart) rebuildPlotData(p);
    if (p.type === "plot3d" && p._draw3d) p._draw3d();
  }
  updateGlobeSelection();
  if (!state.timeSel) {
    if (span) span.style.display = "none";
    return;
  }
  const lane = tl.querySelector(".tl-lane");
  const ph = document.getElementById("playhead");
  const d = document.createElement("div");
  d.id = "time-sel";
  const rect = lane.getBoundingClientRect();
  const tlRect = tl.getBoundingClientRect();
  const l = Math.min(100, Math.max(0, pct(state.timeSel.t0)));
  const r = Math.min(100, Math.max(0, pct(state.timeSel.t1)));
  d.style.left = rect.left - tlRect.left + (l / 100) * rect.width + "px";
  d.style.width = Math.max(2, ((r - l) / 100) * rect.width) + "px";
  tl.insertBefore(d, ph);
  if (span) {
    span.style.display = "";
    const i0 = document.getElementById("inp-t0");
    const i1 = document.getElementById("inp-t1");
    if (i0) i0.value = state.timeSel.t0.toFixed(1);
    if (i1) i1.value = state.timeSel.t1.toFixed(1);
  }
}

function renderTimelineRows() {
  const tl = document.getElementById("timeline");
  const ph = document.getElementById("playhead");
  tl.querySelectorAll(".tl-row").forEach((r) => r.remove());
  const rec = state.rec;
  const dur = rec.duration_s;
  const { t0, t1 } = state.tView;
  const w = t1 - t0;
  const add = (r) => tl.insertBefore(r, ph);

  // time axis
  const axis = row("time");
  axis.querySelector(".tl-label").textContent = "time";
  const axisLane = axis.querySelector(".tl-lane");
  // minimize button pinned in the sticky time row → compact mode (time/segments/events stay)
  const minBtn = document.createElement("button");
  minBtn.className = "tl-min";
  minBtn.textContent = state.compactTL ? "▸" : "▾";
  minBtn.title = "Minimize the timebar: keep only time / segments / events";
  minBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleCompact();
  });
  axisLane.appendChild(minBtn);
  const step = niceStep(w);
  for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
    const lab = document.createElement("div");
    lab.className = "axis-lab";
    lab.style.left = pct(t) + "%";
    lab.textContent = `T+${Math.round(t)}s`;
    axisLane.appendChild(lab);
    const tick = document.createElement("div");
    tick.className = "axis-tick";
    tick.style.left = pct(t) + "%";
    axisLane.appendChild(tick);
  }
  add(axis);

  // segments (clamped to the visible window)
  const segRow = row("segments");
  segRow.querySelector(".tl-label").textContent = "segments";
  const segLane = segRow.querySelector(".tl-lane");
  for (const s of rec.segments) {
    const a = Math.max(s.t_start, t0);
    const b = Math.min(s.t_end, t1);
    if (b <= a) continue;
    const el = document.createElement("div");
    el.className = "seg";
    el.style.left = Math.max(0, pct(a)) + "%";
    el.style.width = Math.min(100, pct(b)) - Math.max(0, pct(a)) + "%";
    el.textContent = s.name;
    el.dataset.t0 = s.t_start;
    el.dataset.t1 = s.t_end;
    el.title = `${s.name}: T+${s.t_start}s – T+${s.t_end}s — click to select this period, double-click to focus`;
    // click = select this segment's period (shown in the top bar, events light up)
    el.addEventListener("click", () => {
      state.timeSel = { t0: s.t_start, t1: s.t_end };
      renderTimeSel();
    });
    // double-click = focus (zoom the time window) into the segment
    el.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      setTView(s.t_start, s.t_end);
      state.timeSel = null;
      renderTimeSel();
    });
    segLane.appendChild(el);
  }
  add(segRow);

  // events: one sublevel per kind (its own shape + color, user-customizable);
  // sublevels are reordered by dragging their legend chips — when collapsed
  // (or in compact timebar mode) only the top 4 sublevels stay visible
  const evRow = row("events");
  const evLabel = evRow.querySelector(".tl-label");
  const evLane = evRow.querySelector(".tl-lane");
  const kinds = [...new Set(rec.events.map((e) => e.kind || "event"))];
  const order = [
    ...state.evOrder.filter((k) => kinds.includes(k)),
    ...kinds.filter((k) => !state.evOrder.includes(k)),
  ];
  state.evOrder = order;
  order.forEach((k, i) => {
    if (!state.evStyle[k]) state.evStyle[k] = { shape: SHAPES[i % SHAPES.length], color: PALETTE[i % PALETTE.length] };
  });
  const evCollapsed = state.compactTL || state.evCollapsed;
  const manyLevels = order.length > 4;
  evRow.classList.toggle("collapsed", evCollapsed && manyLevels);
  const visN = evCollapsed && manyLevels ? 4 : order.length;
  evRow.style.height = Math.max(38, 6 + visN * 15) + "px";
  evLabel.classList.add("events-label");
  evLabel.innerHTML =
    `<span>events</span><button class="ev-toggle" title="collapse / expand event sublevels">${evCollapsed ? "▸" : "▾"}</button>` +
    `<div class="ev-legend">` +
    order
      .map(
        (k) =>
          `<div class="ev-leg-item" draggable="true" data-kind="${k}" title="drag to reorder (top 4 show when collapsed) — right-click to change shape / color">${shapeSVG(state.evStyle[k].shape, state.evStyle[k].color, 10)}<span>${k}</span></div>`
      )
      .join("") +
    `</div>`;
  evLabel.querySelector(".ev-toggle").addEventListener("click", (e) => {
    e.stopPropagation();
    state.evCollapsed = !state.evCollapsed;
    renderTimelineRows();
  });
  const evStyleMenu = (k) => [
    { info: true, head: true, label: `event sublevel: ${k}` },
    ...SHAPES.map((sh) => ({
      label: `${sh}${state.evStyle[k].shape === sh ? " ✓" : ""}`,
      action: () => {
        state.evStyle[k].shape = sh;
        localStorage.setItem("mviz-evstyle", JSON.stringify(state.evStyle));
        renderTimelineRows();
      },
    })),
    {
      sep: true,
    },
    {
      label: "color",
      color: state.evStyle[k].color,
      action: (v) => {
        state.evStyle[k].color = v;
        localStorage.setItem("mviz-evstyle", JSON.stringify(state.evStyle));
        renderTimelineRows();
      },
    },
  ];
  evLabel.querySelectorAll(".ev-leg-item").forEach((item) => {
    const k = item.dataset.kind;
    item.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("application/x-mviz-evkind", k);
      e.dataTransfer.effectAllowed = "move";
    });
    item.addEventListener("dragover", (e) => e.preventDefault());
    item.addEventListener("drop", (e) => {
      e.preventDefault();
      const dragKind = e.dataTransfer.getData("application/x-mviz-evkind");
      if (!dragKind || dragKind === k) return;
      const arr = [...state.evOrder];
      arr.splice(arr.indexOf(dragKind), 1);
      arr.splice(arr.indexOf(k), 0, dragKind);
      state.evOrder = arr;
      localStorage.setItem("mviz-evorder", JSON.stringify(arr));
      renderTimelineRows();
    });
    item.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      showCtx(e.clientX, e.clientY, [evStyleMenu(k)]);
    });
  });
  order.forEach((k, li) => {
    if (evCollapsed && manyLevels && li >= 4) return; // hidden by CSS anyway; skip markers
    const st = state.evStyle[k];
    const sub = document.createElement("div");
    sub.className = "ev-sublevel";
    sub.style.top = 3 + li * 15 + "px";
    sub.dataset.kind = k;
    for (const ev of rec.events) {
      if ((ev.kind || "event") !== k || ev.t < t0 || ev.t > t1) continue;
      const title = `${ev.name} @ T+${ev.t.toFixed(1)}s (${k}) — click to seek, right-click to change shape/color`;
      const mk = document.createElement("div");
      mk.className = "ev-mark";
      mk.style.left = pct(ev.t) + "%";
      mk.innerHTML = shapeSVG(st.shape, st.color, 11);
      mk.title = title;
      mk.dataset.t = ev.t;
      mk.addEventListener("click", () => seek(ev.t));
      mk.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        showCtx(e.clientX, e.clientY, [evStyleMenu(k)]);
      });
      sub.appendChild(mk);
      const lab = document.createElement("div");
      lab.className = "ev-name";
      lab.style.left = pct(ev.t) + "%";
      lab.style.color = st.color;
      lab.textContent = ev.name;
      lab.title = title;
      lab.dataset.t = ev.t;
      lab.addEventListener("click", () => seek(ev.t));
      sub.appendChild(lab);
      sub._names = sub._names || [];
      sub._names.push(lab);
    }
    // fade overlapping event names within this sublevel (full opacity on hover)
    const laneW = evLane.clientWidth || 800;
    const boxes = (sub._names || []).map((l) => ({ el: l, x: (parseFloat(l.style.left) / 100) * laneW, w: l.textContent.length * 5.6 + 8 }));
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++)
        if (boxes[i].x < boxes[j].x + boxes[j].w && boxes[j].x < boxes[i].x + boxes[i].w) {
          boxes[i].el.classList.add("faded");
          boxes[j].el.classList.add("faded");
        }
    evLane.appendChild(sub);
  });
  add(evRow);

  // parts + topics
  for (const part of rec.parts) {
    const color = partColor(part.id);
    const contracted = state.contracted.has(part.id);
    const head = row("part");
    head.dataset.part = part.id;
    if (part.parent) head.dataset.hasparent = "1";
    const headLab = head.querySelector(".tl-label");
    headLab.innerHTML =
      `<span class="part-toggle" title="contract / expand">${contracted ? "▸" : "▾"}</span>` +
      `<input type="checkbox" class="part-vis" ${(state.partVis[part.id] ?? true) ? "checked" : ""} data-part="${part.id}" title="show on globe">` +
      `<span class="swatch" style="background:${color}"></span>` +
      `<span class="part-name" title="click to select / follow (shift-click multi)">${part.label}</span>`;
    headLab.querySelector(".part-toggle").addEventListener("click", (e) => {
      e.stopPropagation();
      toggleContract(part.id);
    });
    headLab.querySelector(".part-vis").addEventListener("change", (e) => setPartVisible(part.id, e.target.checked));
    headLab.querySelector(".part-name").addEventListener("click", (e) => onPartClick(e, part.id));
    // hovering a part row in the timeline highlights its 3D track
    head.addEventListener("mouseenter", () => globePanes().forEach((p) => setHoverPart(p, part.id)));
    head.addEventListener("mouseleave", () => globePanes().forEach((p) => setHoverPart(p, null)));
    head.addEventListener("contextmenu", (e) => {
      if (e.target.classList.contains("part-vis")) return;
      e.preventDefault();
      showCtx(e.clientX, e.clientY, [
        partInfoLines(part),
        [
          { sep: true },
          { label: "Select part", action: () => selectOnly(part.id) },
          { label: "Zoom to part", action: () => zoomToSelection([part.id]) },
          { label: (state.partVis[part.id] ?? true) ? "Hide on globe" : "Show on globe", action: () => setPartVisible(part.id, !(state.partVis[part.id] ?? true)) },
          { label: (state.trace[part.id] ?? true) ? "Hide trace on globe" : "Show trace on globe", action: () => setTrace(part.id, !(state.trace[part.id] ?? true)) },
        ],
      ]);
    });
    // contracted part: density gradient of active topics per time zone
    if (contracted) {
      const lane = head.querySelector(".tl-lane");
      const NB = 120;
      const counts = new Array(NB).fill(0);
      for (const topic of part.topics) {
        for (let b = 0; b < NB; b++) {
          const tb = t0 + ((b + 0.5) / NB) * w;
          if (tb >= topic.t_start && tb <= topic.t_end) counts[b]++;
        }
      }
      const max = Math.max(1, ...counts);
      const col = partColor(part.id);
      for (let b = 0; b < NB; b++) {
        if (!counts[b]) continue;
        const d = document.createElement("div");
        d.className = "density";
        d.style.left = (b / NB) * 100 + "%";
        d.style.width = 100 / NB + "%";
        d.style.background = hexToRgba(col, 0.15 + 0.75 * (counts[b] / max));
        d.title = `${part.id}: ${counts[b]}/${part.topics.length} active topics @ T+${Math.round(t0 + ((b + 0.5) / NB) * w)}s`;
        lane.appendChild(d);
      }
    }
    add(head);

    if (contracted) continue; // hide this part's topic rows

    for (const topic of part.topics) {
      const key = topicKey(part.id, topic.name);
      const r = row("topic");
      r.dataset.topic = key;
      const lab = r.querySelector(".tl-label");
      lab.innerHTML = `<span class="tname">${topic.name}</span><span class="units">${topicUnitsStr(topic, key)}</span>`;
      lab.draggable = true;
      lab.title = `${topic.type} [T+${topic.t_start}s, T+${topic.t_end}s] — drag onto a view to plot, right-click for details`;
      lab.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("application/x-mviz-topic", JSON.stringify({ part: part.id, topic: topic.name }));
        e.dataTransfer.effectAllowed = "copy";
      });
      lab.addEventListener("click", () => {
        state.selected = { kind: "topic", partId: part.id, topicName: topic.name };
        state.selPane = null;
        document.querySelectorAll(".pane-head").forEach((h) => h.classList.remove("sel"));
        document.querySelectorAll(".tl-row.topic").forEach((x) => x.classList.toggle("sel", x.dataset.topic === key));
        renderProperties();
      });
      r.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        showCtx(e.clientX, e.clientY, [
          topicInfoLines(part, topic),
          [
            { sep: true },
            { label: state.pinned.has(key) ? "Unpin topic" : "Pin topic", action: () => togglePin(key) },
            { label: "Plot in new pane", action: () => plotTopicInNewPane(part.id, topic.name) },
            { label: "Copy topic path", action: () => navigator.clipboard && navigator.clipboard.writeText(`${part.id}/${topic.name}`) },
          ],
        ]);
      });
      // thin 80%-alpha line across the whole active lifetime (clamped to the
      // visible window), plus a dot at each data point; hover a dot for its value
      const lane = r.querySelector(".tl-lane");
      const pcol = topicColor(part.id, topic.name);
      const la = Math.max(topic.t_start, t0);
      const lb = Math.min(topic.t_end, t1);
      if (lb > la) {
        const line = document.createElement("div");
        line.className = "topic-line";
        line.style.left = Math.max(0, pct(la)) + "%";
        line.style.width = Math.min(100, pct(lb)) - Math.max(0, pct(la)) + "%";
        line.style.background = pcol;
        line.title = `${key} active [T+${topic.t_start}s, T+${topic.t_end}s]`;
        line.dataset.t0 = topic.t_start;
        line.dataset.t1 = topic.t_end;
        lane.appendChild(line);
      }
      const s = topic.series;
      // traffic density setting (sidebar pills) controls how many dots are drawn
      const stride = Math.max(state.density, Math.ceil(s.t.length / 400));
      for (let k = 0; k < s.t.length; k += stride) {
        const tk = s.t[k];
        if (tk < topic.t_start - 1e-6 || tk > topic.t_end + 1e-6) continue;
        if (tk < t0 || tk > t1) continue;
        const valStr =
          topic.type === "position_lla"
            ? `lat ${s.lat[k].toFixed(4)}°, lon ${s.lon[k].toFixed(4)}°, alt ${(s.alt[k] / 1000).toFixed(2)} km`
            : topic.type === "quaternion"
            ? `q=[${s.q[k].map((x) => x.toFixed(2)).join(",")}] (w,x,y,z)`
            : `${s.v[k]} ${topicUnitsStr(topic, key)}`;
        const pt = document.createElement("div");
        pt.className = "topic-dot";
        pt.style.left = pct(tk) + "%";
        pt.style.background = pcol;
        pt.title = `${key}\nT+${tk}s: ${valStr}`;
        pt.dataset.t = tk;
        lane.appendChild(pt);
      }
      add(r);
    }
  }
  refreshSelectionClasses();
  document.querySelectorAll(".tl-row.topic").forEach((x) => {
    if (state.selected?.kind === "topic" && x.dataset.topic === topicKey(state.selected.partId, state.selected.topicName))
      x.classList.add("sel");
  });
  renderTimeSel();
}

function seekFromEvent(e) {
  seek(tFromEvent(e));
}

function updatePlayhead(t) {
  const tl = document.getElementById("timeline");
  const lane = tl.querySelector(".tl-lane");
  const ph = document.getElementById("playhead");
  if (!lane || !ph) return;
  const rect = lane.getBoundingClientRect();
  const tlRect = tl.getBoundingClientRect();
  const pc = Math.min(100, Math.max(0, pct(t)));
  ph.style.left = rect.left - tlRect.left + (pc / 100) * rect.width + "px";
}

// ---------------- menubar ----------------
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
        { label: "Reload", action: () => location.reload() },
        { sep: true },
        {
          label: "Download recording (JSON)",
          action: () => {
            const a = document.createElement("a");
            a.href = "/api/recording";
            a.download = "recording.json";
            a.click();
          },
        },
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
        { label: "Part frames (TF)", checked: () => state.showTF, action: () => setShowTF(!state.showTF) },
        { label: "Graticule (lat/lon grid)", checked: () => state.showGraticule, action: () => setGraticule(!state.showGraticule) },
        { label: "Terrain (ArcGIS, needs internet)", checked: () => state.terrainOn, action: () => setTerrain(!state.terrainOn) },
        { label: "Base map: OpenStreetMap", checked: () => state.baseMap === "osm", action: () => setBaseMap("osm") },
        { label: "Base map: bare ellipsoid", checked: () => state.baseMap === "bare", action: () => setBaseMap("bare", true) },
        { sep: true },
        { label: "New 3D plot pane (drop 3 numeric topics in order)", action: new3DPlotPane },
        { sep: true },
        ...Object.keys(LAYER_STYLE).map((key) => ({
          label: `Layer: ${key.split("|")[1]}`,
          checked: () => !!state.infoLayers[key],
          action: () => setInfoLayer(key, !state.infoLayers[key]),
        })),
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
        { label: "Theme: Light", checked: () => state.theme === "light", action: () => applyTheme("light") },
        { label: "Theme: Dark", checked: () => state.theme === "night", action: () => applyTheme("night") },
      ],
    },
    {
      label: "Help",
      items: [
        {
          label: "About MissionViz",
          action: () =>
            alert(
              "MissionViz MVP v0.4\n\nTimeline rows = parts/topics: click a part to follow it " +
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

// ---------------- theme / toolbar / file ----------------
function applyThemeToViewer(v) {
  if (!v) return;
  if (state.theme === "night") {
    v.scene.globe.baseColor = new Cesium.Color(0.22, 0.27, 0.34, 1.0);
    v.scene.backgroundColor = new Cesium.Color(0.11, 0.12, 0.14, 1.0);
  } else {
    v.scene.globe.baseColor = new Cesium.Color(0.84, 0.88, 0.93, 1.0);
    v.scene.backgroundColor = new Cesium.Color(0.95, 0.96, 0.98, 1.0);
  }
}
function initTheme() {
  state.theme = localStorage.getItem("mviz-theme") || "light";
  applyTheme(state.theme);
}
function applyTheme(name) {
  state.theme = name;
  document.documentElement.dataset.theme = name;
  localStorage.setItem("mviz-theme", name);
  document.getElementById("btn-theme").textContent = "Theme: " + (name === "night" ? "Dark" : "Light");
  for (const p of globePanes()) applyThemeToViewer(p.viewer);
  refreshChartTheme();
  refreshThemePills();
}
function applyMode() {
  const dur = state.rec.duration_s;
  applyClockConfig();
  if (state.mode === "back" && state.currentT < dur * 0.5) seek(state.timeSel ? state.timeSel.t1 : dur);
  else if (state.mode !== "back" && state.currentT >= dur - 1e-6) seek(state.timeSel ? state.timeSel.t0 : 0);
}

function wireToolbar() {
  document.getElementById("btn-theme").addEventListener("click", () => applyTheme(state.theme === "light" ? "night" : "light"));
  document.getElementById("btn-play").addEventListener("click", () => {
    if (state.master) state.master.clock.shouldAnimate = !state.master.clock.shouldAnimate;
  });
  document.getElementById("btn-reset").addEventListener("click", () => seek(0));
  document.getElementById("sel-rate").addEventListener("change", (e) => {
    state.rate = Number(e.target.value) || 20;
    applyMode();
  });
  const modeSel = document.getElementById("sel-mode");
  modeSel.value = state.mode;
  modeSel.addEventListener("change", (e) => {
    state.mode = e.target.value;
    localStorage.setItem("mviz-mode", state.mode);
    applyMode();
  });
  // exact current time, typeable to seek
  document.getElementById("inp-time").addEventListener("change", (e) => {
    const v = parseFloat(e.target.value);
    if (!isNaN(v)) seek(Math.min(state.rec.duration_s, Math.max(0, v)));
  });
  // exact selection bounds, typeable
  document.getElementById("inp-t0").addEventListener("change", (e) => {
    if (!state.timeSel) return;
    const v = parseFloat(e.target.value);
    if (!isNaN(v)) {
      state.timeSel.t0 = Math.max(0, Math.min(v, state.timeSel.t1));
      renderTimeSel();
    }
  });
  document.getElementById("inp-t1").addEventListener("change", (e) => {
    if (!state.timeSel) return;
    const v = parseFloat(e.target.value);
    if (!isNaN(v)) {
      state.timeSel.t1 = Math.min(state.rec.duration_s, Math.max(v, state.timeSel.t0));
      renderTimeSel();
    }
  });
}
function wireFileInput() {
  const input = document.getElementById("file-input");
  input.addEventListener("change", async () => {
    const f = input.files[0];
    if (!f) return;
    const text = await f.text();
    const r = await fetch("/api/recording", { method: "POST", headers: { "Content-Type": "application/json" }, body: text });
    if (r.ok) location.reload();
    else alert("Could not load recording: " + (await r.json()).detail);
    input.value = "";
  });
}

// ---------------- right settings panel: pills, checkboxes, minimize ----------------
function refreshThemePills() {
  document.querySelectorAll("#pills-theme button").forEach((b) => b.classList.toggle("active", b.dataset.v === state.theme));
}
function refreshMapPills() {
  document.querySelectorAll("#pills-map button").forEach((b) => b.classList.toggle("active", b.dataset.v === state.baseMap));
}
function refreshDensityPills() {
  document.querySelectorAll("#pills-density button").forEach((b) => b.classList.toggle("active", +b.dataset.v === state.density));
}
function toggleSidebar(on) {
  state.showSidebar = on;
  localStorage.setItem("mviz-sidebar", on ? "1" : "0");
  document.getElementById("app").classList.toggle("hide-sidebar", !on);
}
function wireSidebar() {
  // keep the panel from auto-scrolling when a control inside gets focus
  document.getElementById("sidebar").addEventListener("mousedown", (e) => {
    if (e.target.closest("button, select, input")) e.preventDefault();
  });
  document.querySelectorAll("#pills-theme button").forEach((b) =>
    b.addEventListener("click", () => applyTheme(b.dataset.v))
  );
  document.querySelectorAll("#pills-map button").forEach((b) =>
    b.addEventListener("click", () => setBaseMap(b.dataset.v))
  );
  document.querySelectorAll("#pills-density button").forEach((b) =>
    b.addEventListener("click", () => {
      state.density = parseInt(b.dataset.v, 10) || 1;
      localStorage.setItem("mviz-density", String(state.density));
      refreshDensityPills();
      renderTimelineRows();
    })
  );
  const chkT = document.getElementById("chk-terrain");
  if (chkT) {
    chkT.checked = state.terrainOn;
    chkT.addEventListener("change", () => setTerrain(chkT.checked));
  }
  const chkG = document.getElementById("chk-grat");
  if (chkG) {
    chkG.checked = state.showGraticule;
    chkG.addEventListener("change", () => setGraticule(chkG.checked));
  }
  document.getElementById("btn-reset-cam").addEventListener("click", () =>
    globePanes().forEach((p) => {
      p.viewer.trackedEntity = undefined;
      frameAllTracks(p.viewer);
    })
  );
  document.getElementById("btn-side-min").addEventListener("click", () => toggleSidebar(false));
  document.getElementById("btn-side-open").addEventListener("click", () => toggleSidebar(true));
  refreshThemePills();
  refreshMapPills();
  refreshDensityPills();
}

if (window.Cesium) {
  start();
} else {
  window.addEventListener("cesium-ready", start);
}
