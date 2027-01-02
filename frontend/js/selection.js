import { state, globePanes, findPart, partColor, brighten, partAbsoluteQuat, positionRange, partIdleAt } from './state.js';
import { frameAllTracks, geometrySize } from './plotting_tools/mapview/view3d.js';
import { renderProperties } from './settings.js';
import { hprToLocal, localToHpr, clampRange } from './cammath.js';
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
      if (en.polyline) {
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
    const track = pane.byPart[id].find((e) => e.polyline);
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
// (labels / traces / points) × current time selection (data points and
// track are restricted to the selected period when one exists).
// part lookup map for idle checks, rebuilt when the recording is swapped
let _idleRec = null, _idleById = null;
function idlePartMap() {
  if (_idleRec !== state.rec) {
    _idleRec = state.rec;
    _idleById = new Map((state.rec?.parts || []).map((pt) => [pt.id, pt]));
  }
  return _idleById;
}

function applyEntityVisibility(p, partId) {
  // idle objects (alive but not drawn at the playhead) hide all their
  // entities — track, marker, model, label — even though the position
  // topic keeps emitting
  const part = idlePartMap().get(partId);
  const idle = part ? partIdleAt(part, state.currentT) : false;
  const vis = (state.partVis[partId] ?? true) && !idle;
  const trace = state.trace[partId] ?? true;
  const opts = p.opts || {};
  const labels = opts.labels ?? true, traces = opts.traces ?? true, points = opts.points ?? true;
  const inSel = (t) => !state.timeSel || (t >= state.timeSel.t0 - 1e-9 && t <= state.timeSel.t1 + 1e-9);
  for (const en of p.byPart[partId] || []) {
    if (en._isTrack || en._isHit) en.show = vis && trace && traces;
    else if (en._isTrackPt) en.show = vis && points && inSel(en._t);
    else if (en._isMarker) {
      en.show = vis;
      if (en.label) en.label.show = vis && labels;
    } else en.show = vis;
  }
}
function refreshPaneVisibility(p) {
  for (const id in p.byPart || {}) applyEntityVisibility(p, id);
}
// per-tick idle transitions: re-apply visibility only when a part's idle
// status changed at the playhead (cheap during playback)
function refreshIdleVisibility(p, t) {
  if (!p.byPart) return;
  if (!p._idleNow) p._idleNow = {};
  const byId = idlePartMap();
  for (const partId in p.byPart) {
    const part = byId.get(partId);
    const idle = part ? partIdleAt(part, t) : false;
    if (p._idleNow[partId] === idle) continue;
    p._idleNow[partId] = idle;
    applyEntityVisibility(p, partId);
  }
}
function setPartVisible(partId, on) {
  state.partVis[partId] = on;
  for (const p of state.panes) if (p.byPart) refreshPaneVisibility(p);
}
function setTrace(partId, on) {
  state.trace[partId] = on;
  for (const p of state.panes) if (p.byPart) refreshPaneVisibility(p);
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

// position of one part at time t, CLAMPED to the position topic's [t_start, t_end]:
// dead parts freeze at their last sample, not-yet-born parts at their first, so
// following survives when playback continues past a part's lifetime (the old bug:
// getValue() outside the sample range returns undefined and follow was dropped)
function partPositionAt(partId, t) {
  const prop = state.partProps[partId];
  if (!prop) return null;
  const part = findPart(partId);
  // Clamp to the overall positioned window (all segments): dead objects
  // freeze at their last sample, not-yet-born at their first.
  const range = positionRange(part);
  const tc = range ? Math.max(range[0], Math.min(range[1], t)) : t;
  return prop.getValue(Cesium.JulianDate.addSeconds(state.epoch, tc, new Cesium.JulianDate())) || null;
}
function selectionPoints(t, ids) {
  const sel = ids || [...state.selection];
  if (sel.includes("earth")) return { earth: true, pts: [] };
  const pts = [];
  for (const id of sel) if (partPositionAt(id, t)) pts.push(partPositionAt(id, t));
  return { earth: false, pts };
}
function avgOf(pts) {
  const sum = pts.reduce((a, b) => Cesium.Cartesian3.add(a, b, new Cesium.Cartesian3()), new Cesium.Cartesian3());
  return Cesium.Cartesian3.divideByScalar(sum, pts.length, new Cesium.Cartesian3());
}
// the object a pane's camera is anchored to: the explicit "attach to" pick if set,
// else the first selected part that has a position
function anchorPartId(pane) {
  if (pane.camAttach && state.partProps[pane.camAttach]) return pane.camAttach;
  return [...state.selection].find((id) => !!state.partProps[id]) || null;
}
function anchorPos(pane, t) {
  const id = anchorPartId(pane);
  if (!id) return null;
  if (pane.camAttach && state.partProps[pane.camAttach]) return partPositionAt(pane.camAttach, t);
  const w = selectionPoints(t);
  return w.pts.length ? avgOf(w.pts) : null;
}

// Camera modes per globe pane:
//   'follow'  — trackedEntity: camera position follows the anchor (selection or
//               the explicit "attach to" object), mouse rotation orbits the point
//   'frame'   — camera rigidly attached to the anchor's ENU frame
//   'attach'  — camera rigidly attached to the anchor's BODY frame (ENU ∘ TF):
//               if the object turns, the camera turns with it
//   'frozen'  — camera pose frozen at its current position/orientation
//   'free'    — independent camera (used by Home/Top); follow never reasserts it
// On top of those, per pane:
//   camLookAt — while fixed to the anchor, point the camera's orientation at a
//               SECOND object (its position stays glued to the anchor)
//   camRot    — { on, h, p, r } degrees: fixed rotations applied relative to the
//               current view direction; works standalone (orbit/free) too
function followNow() {
  for (const p of globePanes()) {
    if (p.camMode === "frozen" || p.camMode === "free") continue;
    applyCamera(p);
    // initial framing when engaging plain orbit-follow
    if (p.camMode === "follow" && !p.camLookAt && !(p.camRot && p.camRot.on)) {
      const want = state.follow && state.selection.size ? selectionPoints(state.currentT) : null;
      if (want && !want.earth && want.pts.length) {
        p.viewer.trackedEntity = p.followEnt;
        if (want.pts.length === 1) {
          p.viewer.camera.lookAt(want.pts[0], new Cesium.HeadingPitchRange(0, -1.0, 4000)); // close enough to see the model
        } else {
          const bs = Cesium.BoundingSphere.fromPoints(want.pts);
          p.viewer.camera.flyToBoundingSphere(bs, new Cesium.HeadingPitchRange(0, -1.3, 0));
        }
      }
    }
  }
}

function followTick() {
  for (const p of globePanes()) {
    if (p.camMode === "frozen" || p.camMode === "free") continue; // camera pose untouched
    applyCamera(p);
  }
}

// capture the camera's current offset from the anchor, expressed in the anchor
// frame F as heading/pitch/range (a VECTOR relative to pos — a point transform
// would accumulate the part's motion into the range). Convention (frame-local,
// x=east, y=north, z=up): lp = (r·cos p·sin h, r·cos p·cos h, r·sin p)
function captureCamOff(pane, F, pos) {
  const cam = pane.viewer.camera;
  const rotInv = Cesium.Matrix3.inverse(Cesium.Matrix4.getRotation(F, new Cesium.Matrix3()), new Cesium.Matrix3());
  const d = Cesium.Cartesian3.subtract(cam.positionWC, pos, new Cesium.Cartesian3());
  const lp = Cesium.Matrix3.multiplyByVector(rotInv, d, new Cesium.Cartesian3());
  // h/p/r from the pure helper; clamp the range so engaging from the far globe
  // view pulls the camera in (500 m … 8 km) instead of locking it far away
  const off = localToHpr(lp.x, lp.y, lp.z);
  pane._camOff = { h: off.h, p: off.p, r: clampRange(off.r) };
}

// camera frame at world position C looking at world position T, with up reference
// upRef — built from explicit basis vectors (Cesium 1.148 has no
// Matrix3.fromColumns): camera looks along its -Z axis
function frameLookingAt(C, T, upRef) {
  const z = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(C, T, new Cesium.Cartesian3()), new Cesium.Cartesian3());
  let x = Cesium.Cartesian3.cross(upRef, z, new Cesium.Cartesian3());
  if (Cesium.Cartesian3.magnitude(x) < 1e-6) x = Cesium.Cartesian3.clone(Cesium.Cartesian3.UNIT_X);
  Cesium.Cartesian3.normalize(x, x);
  const y = Cesium.Cartesian3.cross(z, x, new Cesium.Cartesian3());
  const R = new Cesium.Matrix3(x.x, y.x, z.x, x.y, y.y, z.y, x.z, y.z, z.z); // column-major ctor
  return Cesium.Matrix4.fromRotationTranslation(R, C);
}
// camera frame rigid in anchor frame F at local offset lp, looking at F's origin
function frameInAnchor(F, lp) {
  const C = Cesium.Matrix4.multiplyByPoint(F, lp, new Cesium.Cartesian3());
  return frameLookingAt(C, Cesium.Matrix4.getTranslation(F, new Cesium.Cartesian3()), Cesium.Matrix4.getColumn(F, 2, new Cesium.Cartesian3()));
}

function applyCamera(pane) {
  const v = pane.viewer;
  if (!v) return;
  if (pane.camMode === "free") {
    if (v.trackedEntity) v.trackedEntity = undefined;
    return;
  }
  const t = state.currentT || 0;
  const anchor = anchorPartId(pane);
  const earthSel = [...state.selection].includes("earth") && !(pane.camAttach && state.partProps[pane.camAttach]);
  if (!state.follow || earthSel || !anchor) {
    if (v.trackedEntity) v.trackedEntity = undefined;
    if (earthSel && state.follow) frameGlobe(v); // Earth selected: back to the whole globe
    return;
  }
  // plain orbit-follow uses trackedEntity (mouse can orbit the point); anything
  // with a look-at target or fixed rotations runs in the manual rigid path
  const manual =
    pane.camMode === "frame" || pane.camMode === "attach" ||
    !!pane.camLookAt || !!(pane.camRot && pane.camRot.on);
  if (pane.camMode === "follow" && !manual) {
    if (!v.trackedEntity) v.trackedEntity = pane.followEnt;
    return;
  }
  if (v.trackedEntity) v.trackedEntity = undefined;
  const pos = anchorPos(pane, t);
  if (!pos) return;
  // anchor frame: ENU for 'frame', the body frame for 'attach'
  let F = Cesium.Transforms.eastNorthUpToFixedFrame(pos);
  if (pane.camMode === "attach") {
    // TF poses and intrinsic attitudes are already absolute ECEF
    // orientations; do not compose them with ENU a second time.
    const tfPose = pane.tfModel?.hasRelative ? pane.tfModel.sample(anchor, t) : null;
    if (tfPose?.orientation) {
      const q = tfPose.orientation; // [w,x,y,z] -> Cesium (x,y,z,w)
      const R = Cesium.Matrix3.fromQuaternion(new Cesium.Quaternion(q[1], q[2], q[3], q[0]), new Cesium.Matrix3());
      F = Cesium.Matrix4.fromRotationTranslation(R, pos);
    } else {
      // Intrinsic snapshot attitude (already absolute ECEF).
      const q = partAbsoluteQuat(anchor, t);
      if (q) {
        const R = Cesium.Matrix3.fromQuaternion(q, new Cesium.Matrix3());
        F = Cesium.Matrix4.fromRotationTranslation(R, pos);
      }
    }
  }
  // capture the offset ONCE when the mode engages (or the anchor changes — the
  // props UI nulls _camOff then); afterwards the stored offset is kept across
  // loop wraps / teleports so the camera stays glued to the object
  pane._lastPos = Cesium.Cartesian3.clone(pos);
  if (!pane._camOff) captureCamOff(pane, F, pos);
  const off = pane._camOff;
  const [lx, ly, lz] = hprToLocal(off.h, off.p, off.r);
  const lp = new Cesium.Cartesian3(lx, ly, lz);
  let camF = frameInAnchor(F, lp);
  // option 2: position stays fixed to the anchor, orientation points at camLookAt
  if (pane.camLookAt && state.partProps[pane.camLookAt]) {
    const tgt = partPositionAt(pane.camLookAt, t);
    if (tgt)
      camF = frameLookingAt(
        Cesium.Matrix4.getTranslation(camF, new Cesium.Cartesian3()),
        tgt,
        Cesium.Matrix4.getColumn(F, 2, new Cesium.Cartesian3()) // up from the anchor (body up in attach)
      );
  }
  // option 3: fixed rotations relative to the current view direction (degrees)
  if (pane.camRot && pane.camRot.on) {
    const R = Cesium.Matrix4.getRotation(camF, new Cesium.Matrix3());
    const Rext = Cesium.Matrix3.fromQuaternion(
      Cesium.Quaternion.fromHeadingPitchRoll(
        new Cesium.HeadingPitchRoll(
          Cesium.Math.toRadians(pane.camRot.h || 0),
          Cesium.Math.toRadians(pane.camRot.p || 0),
          Cesium.Math.toRadians(pane.camRot.r || 0)
        )
      ),
      new Cesium.Matrix3()
    );
    camF = Cesium.Matrix4.fromRotationTranslation(
      Cesium.Matrix3.multiply(R, Rext, new Cesium.Matrix3()),
      Cesium.Matrix4.getTranslation(camF, new Cesium.Cartesian3())
    );
  }
  v.camera.lookAtTransform(camF);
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
      const gsize = geometrySize(findPart(partId));
      const r = gsize ? Math.max(gsize.radius, gsize.length / 2) : 250;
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


export { setHoverPart, wireHover, onPartClick, selectOnly, refreshSelectionClasses, applyEntityVisibility, refreshIdleVisibility, setPartVisible, setTrace, updateGlobeSelection, selectionPoints, partPositionAt, anchorPartId, anchorPos, avgOf, followNow, followTick, applyCamera, fitPane, frameGlobe, zoomToSelection };
