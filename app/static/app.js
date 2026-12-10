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
  showSidebar: true, showTimeline: true,
  compactTL: localStorage.getItem("mviz-compact") === "1",
  infoLayers: JSON.parse(localStorage.getItem("mviz-layers") || "{}"), // topicKey -> bool
};

async function start() {
  const rec = await (await fetch("/api/recording")).json();
  state.rec = rec;
  state.epoch = Cesium.JulianDate.fromIso8601(rec.epoch);
  state.tView = { t0: 0, t1: rec.duration_s };
  state.panes = [{ id: paneSeq++, type: "globe" }];
  assignColors(rec);
  buildSidePanel(rec);
  buildMenubar();
  renderViewports();
  setTerrain(true, true); // terrain with depth when online; ellipsoid fallback offline
  buildTimeline(rec);
  renderPinned();
  renderProperties();
  initTheme();
  wireToolbar();
  wireFileInput();
  state.started = true;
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
      } else if (en.point) {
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
  const sel = state.selected;
  if (!sel) {
    el.innerHTML = '<div class="hint">Select a part or topic row in the timeline to view and edit its properties.</div>';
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
      `<div class="prop-row"><span class="k">visible</span><input type="checkbox" id="prop-vis" ${(state.partVis[sel.partId] ?? true) ? "checked" : ""}></div>`;
    el.querySelector("#prop-color").addEventListener("change", (e) => saveOverride(sel.partId, { color: e.target.value }));
    el.querySelector("#prop-vis").addEventListener("change", (e) => setPartVisible(sel.partId, e.target.checked));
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
    if (p.type === "plot" && p.chart && p.bodyEl) {
      p.chart.destroy();
      p.chart = null;
      buildPlotInto(p.bodyEl, p);
    }
    for (const id in p.byPart || {}) {
      const c = Cesium.Color.fromCssColorString(partColor(id));
      for (const en of p.byPart[id]) {
        if (en.cylinder) en.cylinder.material = new Cesium.ColorMaterialProperty(c);
        if (en.cone) en.cone.material = new Cesium.ColorMaterialProperty(c);
        if (en.point) en.point.color = c;
        if (en.polyline && !en._isTF) en.polyline.material = c;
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
  refreshSelectionClasses();
  renderProperties();
  followNow();
}
function selectOnly(partId) {
  state.selection = new Set([partId]);
  state.selected = { kind: "part", partId };
  refreshSelectionClasses();
  renderProperties();
  followNow();
}
function refreshSelectionClasses() {
  document.querySelectorAll(".tl-row.part").forEach((r) => r.classList.toggle("sel", state.selection.has(r.dataset.part)));
}
function setPartVisible(partId, on) {
  state.partVis[partId] = on;
  for (const p of state.panes)
    (p.byPart?.[partId] || []).forEach((en) => (en.show = on && (!en._isTF || state.showTF)));
}
function setShowTF(on) {
  state.showTF = on;
  for (const p of state.panes)
    for (const id in p.byPart || {})
      (p.byPart[id] || []).forEach((en) => {
        if (en._isTF) en.show = on && (state.partVis[id] ?? true);
      });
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
  vp.style.gridTemplateColumns = `repeat(${state.cols}, minmax(0,1fr))`;
  vp.style.gridTemplateRows = `repeat(${state.rows}, minmax(0,1fr))`;
  vp.querySelectorAll(".pane").forEach((el) => el.remove());

  for (const p of state.panes) {
    const el = document.createElement("div");
    el.className = "pane";
    el.innerHTML =
      `<div class="pane-head"><span class="pane-title"></span>` +
      `<span class="pane-actions"><button class="pane-btn revert" title="Show the 3D globe in this pane">3D</button>` +
      `<button class="pane-btn close" title="Close this pane">✕</button></span></div><div class="pane-body"></div>`;
    const title = el.querySelector(".pane-title");
    const body = el.querySelector(".pane-body");
    p.el = el;
    p.bodyEl = body;
    if (p.type === "globe") {
      title.textContent = "3D view";
      el.querySelector(".revert").style.display = "none";
      p.camMode = p.camMode || "follow";
      initGlobeInto(body, p);
      // camera tools: bottom-right of the 3D pane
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
    } else {
      title.textContent = `${p.partId} / ${p.topicName}`;
      buildPlotInto(body, p);
    }
    el.querySelector(".close").style.display = state.panes.length > 1 ? "" : "none";
    el.querySelector(".close").addEventListener("click", () => closePane(p));
    el.querySelector(".revert").addEventListener("click", () => {
      if (p.type !== "globe") {
        p.type = "globe";
        renderViewports();
      }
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
        dropTopicOnPane(p, JSON.parse(e.dataTransfer.getData("application/x-mviz-topic")));
      } catch (_) { /* ignore bad drops */ }
    });
    vp.appendChild(el);
  }
  rewireClock();
  followNow();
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
  state.panes = state.panes.filter((x) => x !== p);
  autoLayout();
  renderViewports();
}
function dropTopicOnPane(p, data) {
  if (p.type === "plot") {
    p.partId = data.part;
    p.topicName = data.topic;
  } else if (state.panes.length < 4) {
    state.panes.push({ id: paneSeq++, type: "plot", partId: data.part, topicName: data.topic });
    autoLayout();
  } else {
    p.type = "plot";
    p.partId = data.part;
    p.topicName = data.topic;
  }
  renderViewports();
}
function plotTopicInNewPane(partId, topicName) {
  if (state.panes.length < 4) {
    state.panes.push({ id: paneSeq++, type: "plot", partId, topicName });
    autoLayout();
    renderViewports();
  } else {
    dropTopicOnPane(state.panes[state.panes.length - 1], { part: partId, topic: topicName });
  }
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
    for (let k = 0; k < s.t.length; k++) {
      const tk = s.t[k];
      if (tk < pos.t_start - 1e-6 || tk > pos.t_end + 1e-6) continue;
      const p = Cesium.Cartesian3.fromDegrees(s.lon[k], s.lat[k], s.alt[k]);
      positions.push(p);
      prop.addSample(Cesium.JulianDate.addSeconds(state.epoch, tk, new Cesium.JulianDate()), p);
    }
    if (!positions.length) continue;
    state.partProps[part.id] = prop;

    const track = viewer.entities.add({ polyline: { positions, width: 3, material: color } });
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

    pane.byPart[part.id] = [track, marker, body, nose, ...tf].filter(Boolean);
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
  const axes = [
    ["N", Cesium.Matrix3.getColumn(F, 1, new Cesium.Cartesian3()), "#ff5252"],
    ["E", Cesium.Matrix3.getColumn(F, 0, new Cesium.Cartesian3()), "#4caf50"],
    ["D", Cesium.Matrix3.multiplyByScalar(Cesium.Matrix3.getColumn(F, 2, new Cesium.Cartesian3()), -1, new Cesium.Cartesian3()), "#448aff"],
  ];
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
    ctx.restore();
  },
};

function buildPlotInto(body, pane) {
  const topic = findTopic(pane.partId, pane.topicName);
  if (!topic) return;
  if (typeof Chart === "undefined") {
    body.textContent = "Chart.js failed to load";
    return;
  }
  const key = topicKey(pane.partId, pane.topicName);
  const s = topic.series;
  const color = topicColor(pane.partId, pane.topicName);
  const canvas = document.createElement("canvas");
  body.appendChild(canvas);
  const mk = (arr, label, hidden) => ({
    label,
    hidden: !!hidden,
    data: s.t.map((tv, i) => ({ x: tv, y: arr[i] })),
    borderColor: color,
    backgroundColor: color,
    borderWidth: 1.5,
    pointRadius: 0,
    tension: 0.1,
  });
  const units = topicUnitsStr(topic, key);
  const datasets =
    topic.type === "position_lla"
      ? [mk(s.alt, "alt (m)"), mk(s.lat, "lat (deg)", true), mk(s.lon, "lon (deg)", true)]
      : [mk(s.v, `${topic.name} (${units})`)];
  const text = cssVar("--text", "#1f2328");
  const dim = cssVar("--dim", "#6b7280");
  const line = cssVar("--line", "#d8dce2");
  pane.chart = new Chart(canvas, {
    type: "line",
    data: { datasets },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { labels: { color: text, boxWidth: 12 } } },
      scales: {
        x: { type: "linear", title: { display: true, text: "t (s)", color: dim }, ticks: { color: dim }, grid: { color: line } },
        y: { ticks: { color: dim }, grid: { color: line } },
      },
      onClick: (evt, _els, chart) => {
        const v = chart.scales.x.getValueForPixel(evt.x);
        if (v != null) seek(v);
      },
    },
    plugins: [cursorPlugin],
  });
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
    p.chart.update("none");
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
  updatePlayhead(t);
  updatePinnedValues(t);
  followTick();
  for (const p of state.panes) {
    if (p.chart && Math.abs(t - (p._lastT ?? -1)) > 0.05) {
      p._lastT = t;
      p.chart.update("none");
    }
  }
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
    if (e.target.closest(".tl-label") || e.target.closest(".event-tick") || e.target.closest(".event-lab") || e.target.closest(".seg")) return;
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

// events inside the selected period light up
function highlightEvents() {
  document.querySelectorAll(".event-tick, .event-lab").forEach((el) => el.classList.remove("in-sel"));
  if (!state.timeSel) return;
  document.querySelectorAll(".event-tick, .event-lab").forEach((el) => {
    const t = parseFloat(el.dataset.t);
    if (!isNaN(t) && t >= state.timeSel.t0 && t <= state.timeSel.t1) el.classList.add("in-sel");
  });
}

function renderTimeSel() {
  const tl = document.getElementById("timeline");
  const old = document.getElementById("time-sel");
  if (old) old.remove();
  const span = document.getElementById("sel-time");
  applyClockConfig(); // loop/once bounds follow the selection
  highlightEvents();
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

  // events (fade labels when they overlap; hover restores)
  const evRow = row("events");
  evRow.querySelector(".tl-label").textContent = "events";
  const evLane = evRow.querySelector(".tl-lane");
  const evLabels = [];
  rec.events.forEach((ev, i) => {
    if (ev.t < t0 || ev.t > t1) return;
    const title = `${ev.name} @ T+${ev.t.toFixed(1)}s (${ev.kind})`;
    const tick = document.createElement("div");
    tick.className = "event-tick";
    tick.style.left = pct(ev.t) + "%";
    tick.title = title;
    tick.dataset.t = ev.t;
    tick.addEventListener("click", () => seek(ev.t));
    evLane.appendChild(tick);
    const lab = document.createElement("div");
    lab.className = "event-lab" + (i % 2 ? " alt" : "");
    lab.style.left = pct(ev.t) + "%";
    lab.textContent = ev.name;
    lab.title = title;
    lab.dataset.t = ev.t;
    lab.addEventListener("click", () => seek(ev.t));
    evLane.appendChild(lab);
    evLabels.push(lab);
  });
  // overlap detection (approx label widths in px)
  const laneW = evLane.clientWidth || 800;
  const boxes = evLabels.map((l) => ({ x: (parseFloat(l.style.left) / 100) * laneW, w: l.textContent.length * 6.2 + 6 }));
  let overlap = false;
  for (let i = 0; i < boxes.length && !overlap; i++)
    for (let j = i + 1; j < boxes.length; j++)
      if (boxes[i].x < boxes[j].x + boxes[j].w && boxes[j].x < boxes[i].x + boxes[i].w) {
        overlap = true;
        break;
      }
  if (overlap) evLabels.forEach((l) => l.classList.add("faded"));
  add(evRow);
  highlightEvents();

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
        lane.appendChild(line);
      }
      const s = topic.series;
      const stride = Math.max(1, Math.ceil(s.t.length / 250));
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
        { sep: true },
        ...Object.keys(LAYER_STYLE).map((key) => ({
          label: `Layer: ${key.split("|")[1]}`,
          checked: () => !!state.infoLayers[key],
          action: () => setInfoLayer(key, !state.infoLayers[key]),
        })),
        { sep: true },
        { label: "Side panel", checked: () => state.showSidebar, action: () => { state.showSidebar = !state.showSidebar; document.getElementById("app").classList.toggle("hide-sidebar", !state.showSidebar); } },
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

if (window.Cesium) {
  start();
} else {
  window.addEventListener("cesium-ready", start);
}
