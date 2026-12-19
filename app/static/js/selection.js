import { state, globePanes, findPart, partColor, brighten, MODEL_SCALE } from './state.js';
import { frameAllTracks } from './plotting_tools/mapview/view3d.js';
import { renderProperties } from './settings.js';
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
      const r = mdl ? Math.max(mdl.body_radius || 1, ((mdl.body_length || 10) + (mdl.nose_length || 0)) / 2) * MODEL_SCALE : 250;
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


export { setHoverPart, wireHover, onPartClick, selectOnly, refreshSelectionClasses, applyEntityVisibility, setPartVisible, setTrace, setShowTF, updateGlobeSelection, selectionPoints, avgOf, followNow, followTick, followFrameTick, fitPane, frameGlobe, zoomToSelection };
