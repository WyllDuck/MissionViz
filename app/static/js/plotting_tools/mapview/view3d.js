import { state, MODEL_SCALE, TERRAIN_URL, partColor, enuAxes, cssVar, findTopic, showHint, globePanes, sampleScalar, positionTopic, findPart, sampleIndexAt, partTFQuat, eventKey, visibleEvents, saveLabelOff } from '../../state.js';
import { arrowPath, diamondPoints, arrangeLabels, boxEdgeAnchor, labelBoxPoints, darkenColor, LABEL_SLANT } from '../../labelarrow.js';
import { buildTFTree } from './tf_tree.js';
import { applyEntityVisibility, setHoverPart, wireHover, selectionPoints, avgOf, anchorPos, followNow } from '../../selection.js';
import { refreshMapPills } from '../../settings.js';
import { PlottingTool, colorForPane } from '../plotting_tool.js';
import { OVERPASS_URLS, overpassQuery, parseOverpassBuildings } from './osm.js';
import { renderCanvasGlobe } from './canvas_globe.js';
import { renderLeafletMap, destroyLeafletMap } from './leaflet_map.js';

// Position sampling is shared by tracks, markers, cameras, and the TF graph.
// EphemerisSample stores Cartesian vectors; NavSatFix remains the legacy path.
function positionCartesian(topic, i) {
  const s = topic.series;
  if (topic.type !== "ephemeris")
    return Cesium.Cartesian3.fromDegrees(s.lon[i], s.lat[i], s.alt[i]);
  const p = s.position[i];
  let cartesian = new Cesium.Cartesian3(p[0], p[1], p[2]);
  const frame = Number(s.frame?.[i] ?? 1);
  if (frame !== 1) {
    const jd = Cesium.JulianDate.addSeconds(state.epoch, s.t[i], new Cesium.JulianDate());
    const convert = frame === 0
      ? Cesium.Transforms.computeIcrfToFixedMatrix
      : frame === 2 ? Cesium.Transforms.computeTemeToFixedMatrix : null;
    const matrix = convert ? convert.call(Cesium.Transforms, jd) : null;
    if (matrix) cartesian = Cesium.Matrix3.multiplyByVector(matrix, cartesian, new Cesium.Cartesian3());
    else if (s.lat && s.lon && s.alt)
      cartesian = Cesium.Cartesian3.fromDegrees(s.lon[i], s.lat[i], s.alt[i]);
  }
  return cartesian;
}

function positionIndexAt(topic, t) {
  const arr = topic?.series?.t || [];
  if (!arr.length) return -1;
  const tc = Math.max(topic.t_start ?? arr[0], Math.min(topic.t_end ?? arr[arr.length - 1], t));
  return sampleIndexAt(topic, tc);
}

const SVGNS = "http://www.w3.org/2000/svg";

// Accurate text measurement for the HTML label overlay: the vector box is
// sized with the same font the label div uses, so text never spills out.
let _labelMeasureCtx = null;
function measureLabelText(text, font) {
  if (!_labelMeasureCtx) _labelMeasureCtx = document.createElement("canvas").getContext("2d");
  _labelMeasureCtx.font = font;
  return _labelMeasureCtx.measureText(String(text ?? "")).width;
}

// World position of a located event. The location is carried in the bag as one
// of the two position messages: an EphemerisSample (absolute Cartesian, with
// frame conversion) or a RelativeState (local to a TF reference frame, resolved
// through the pane's TF graph at the event time; "earth" = ECEF origin).
function eventCartesian(pane, ev) {
  const p = ev && ev.position;
  if (!p) return null;
  if (p.type === "ephemeris") {
    let c = new Cesium.Cartesian3(p.position[0], p.position[1], p.position[2]);
    const frame = Number(p.frame ?? 1);
    if (frame !== 1) {
      const jd = Cesium.JulianDate.addSeconds(state.epoch, ev.t, new Cesium.JulianDate());
      const convert = frame === 0
        ? Cesium.Transforms.computeIcrfToFixedMatrix
        : frame === 2 ? Cesium.Transforms.computeTemeToFixedMatrix : null;
      if (convert) c = Cesium.Matrix3.multiplyByVector(convert.call(Cesium.Transforms, jd), c, new Cesium.Cartesian3());
    }
    return c;
  }
  if (p.type === "relative") {
    let base, q;
    if (p.reference_id === "earth") {
      base = Cesium.Cartesian3.ZERO;
      q = new Cesium.Quaternion(1, 0, 0, 0);
    } else {
      const pose = pane.tfModel?.sample(p.reference_id, ev.t);
      if (!pose) return null;
      base = tfCartesian(pose.position);
      q = tfQuaternion(pose.orientation);
    }
    const R = Cesium.Matrix3.fromQuaternion(q, new Cesium.Matrix3());
    const local = new Cesium.Cartesian3(p.position[0], p.position[1], p.position[2]);
    return Cesium.Cartesian3.add(base, Cesium.Matrix3.multiplyByVector(R, local, new Cesium.Cartesian3()), new Cesium.Cartesian3());
  }
  return null;
}

// Dragging a label updates its persisted pixel offset; the arrow re-anchors.
// Dragging a label updates its persisted pixel offset; the arrow re-anchors.
// `rendered` is the box's current top-left and `tip` the anchor's window
// position, so the drag starts from where the label is actually drawn (auto
// arrangement may have moved it) and tracks the cursor exactly.
function wireLabelDrag(pane, div, key, rendered, tip) {
  div.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX, startY = e.clientY;
    const orig = { dx: rendered.x - tip.x, dy: rendered.y - tip.y };
    const move = (ev2) => {
      state.labelOff[key] = { dx: orig.dx + (ev2.clientX - startX), dy: orig.dy + (ev2.clientY - startY) };
      updateLabelOverlay(pane);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      saveLabelOff();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
  div.addEventListener("dblclick", (e) => {
    e.preventDefault();
    e.stopPropagation();
    delete state.labelOff[key];
    saveLabelOff();
    updateLabelOverlay(pane);
  });
}

// Rebuild the HTML label overlay of one globe pane: crisp vehicle tags and
// located+selected event labels. Object tags are rectangular boxes in the
// part color with bold upright white letters; event labels are parallelograms
// with a darker outline and white italic letters, so the two kinds stay
// visually distinct. Both are 35% transparent and tied to their world anchor
// by an arrow of H/V/45° segments with a diamond at the tip. Labels arrange
// themselves automatically so they never overlap; dragging overrides the spot.
function updateLabelOverlay(pane) {
  const overlay = pane.labelOverlay;
  if (!overlay || !pane.viewer || pane.viewer.isDestroyed()) return;
  const viewer = pane.viewer;
  const W = overlay.clientWidth, H = overlay.clientHeight;
  if (!W || !H) return;
  const svg = overlay.firstChild;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.replaceChildren();
  overlay.querySelectorAll(".globe-label").forEach((n) => n.remove());
  const scene = viewer.scene, cam = viewer.camera;
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, cam.positionWC);
  const now = viewer.clock.currentTime;
  const items = [];
  // vehicle tags (HTML text — the Cesium label texture pixelates when zoomed)
  if (pane.opts?.labels ?? true) {
    for (const part of state.rec.parts) {
      if (part.id === "earth") continue;
      if (!(state.partVis[part.id] ?? true)) continue;
      const prop = state.partProps[part.id];
      const pos = prop && prop.getValue(now);
      if (!pos) continue;
      items.push({
        key: "part:" + part.id, kind: "part", text: part.label || part.id, pos, color: partColor(part.id),
        title: `${part.label || part.id} — drag to move the label, double-click to reset`,
      });
    }
  }
  // located events picked in the event tree (colors = timebar kind colors)
  if (pane.showEvents) {
    for (const ev of visibleEvents(state.rec.events || [], pane.evSel ?? null)) {
      if (!ev.position) continue;
      const pos = eventCartesian(pane, ev);
      if (!pos) continue;
      const st = state.evStyle[ev.kind] || {};
      items.push({
        key: "ev:" + eventKey(ev), kind: "event", text: ev.name, pos, color: st.color || "#888888",
        title: `${ev.name} @ T+${Number(ev.t).toFixed(1)}s (${ev.kind || "event"}) — drag to move the label, double-click to reset`,
      });
    }
  }
  // project the visible anchors and compute each label's desired box
  const size = 12, padX = 6, padY = 3;
  const h = size + padY * 2;
  const boxes = [];
  for (const it of items) {
    // occlusion test takes the point in ellipsoid-scaled space
    const scaled = Cesium.Cartesian3.multiplyComponents(it.pos, Cesium.Ellipsoid.WGS84.oneOverRadii, new Cesium.Cartesian3());
    if (!occluder.isScaledSpacePointVisible(scaled)) continue; // behind the globe
    const win = Cesium.SceneTransforms.worldToWindowCoordinates(scene, it.pos);
    if (!win) continue;
    // skip anchors projecting outside the pane: their boxes would clamp to the
    // edge and pile up there instead of decluttering
    if (win.x < -8 || win.x > W + 8 || win.y < -8 || win.y > H + 8) continue;
    const off = state.labelOff[it.key] || { dx: 16, dy: -16 };
    // event labels are parallelograms: reserve room for the slanted top edge
    const isEv = it.kind === "event";
    const font = isEv ? `italic 600 ${size}px sans-serif` : `700 ${size}px sans-serif`;
    const slant = isEv ? Math.round(h * LABEL_SLANT) : 0;
    const w = Math.ceil(measureLabelText(it.text, font)) + padX * 2 + slant;
    boxes.push({
      ...it, win, w, h, slant,
      tipX: win.x, tipY: win.y,
      fixed: !!state.labelOff[it.key], // user-dragged labels stay put
      x: Math.max(2, Math.min(W - w - 2, win.x + off.dx)),
      y: Math.max(2, Math.min(H - h - 2, win.y + off.dy)),
    });
  }
  // automatic arrangement: resolve overlaps so every label stays readable
  const placed = arrangeLabels(boxes, { width: W, height: H });
  for (const b of boxes) {
    const pos = placed.get(b.key) || { x: b.x, y: b.y };
    const lx = pos.x, ly = pos.y;
    // arrow from the box edge nearest the anchor, H/V + 45°, diamond at the tip
    const [ax, ay] = boxEdgeAnchor(lx, ly, b.w, b.h, b.win.x, b.win.y, b.slant);
    const poly = document.createElementNS(SVGNS, "polyline");
    poly.setAttribute("points", arrowPath(ax, ay, b.win.x, b.win.y).map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" "));
    poly.setAttribute("fill", "none");
    poly.setAttribute("stroke", b.color);
    poly.setAttribute("stroke-width", "1.2");
    poly.setAttribute("stroke-linejoin", "round");
    poly.setAttribute("opacity", "0.9");
    svg.appendChild(poly);
    const dia = document.createElementNS(SVGNS, "polygon");
    dia.setAttribute("points", diamondPoints(b.win.x, b.win.y, 4).map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" "));
    dia.setAttribute("fill", b.color);
    svg.appendChild(dia);
    // the box itself is vector geometry in the overlay SVG: rectangle for
    // objects, outlined parallelogram for events (crisp at any zoom)
    const box = document.createElementNS(SVGNS, "polygon");
    box.setAttribute("points", labelBoxPoints(lx, ly, b.w, b.h, b.slant).map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" "));
    box.setAttribute("fill", b.color);
    box.setAttribute("fill-opacity", "0.65"); // 35% transparent color box
    if (b.kind === "event") {
      box.setAttribute("stroke", darkenColor(b.color, 0.45));
      box.setAttribute("stroke-width", "1.4");
      box.setAttribute("stroke-linejoin", "round");
    }
    svg.appendChild(box);
    // crisp HTML text on top of the vector box (bold upright for objects,
    // italic for events — see .globe-label in style.css)
    const div = document.createElement("div");
    div.className = "globe-label" + (b.kind === "event" ? " is-ev" : "");
    div.textContent = b.text;
    div.title = b.title;
    div.style.left = `${lx}px`;
    div.style.top = `${ly}px`;
    div.style.width = `${b.w}px`;
    div.style.height = `${b.h}px`;
    wireLabelDrag(pane, div, b.key, { x: lx, y: ly }, { x: b.win.x, y: b.win.y });
    overlay.appendChild(div);
  }
}

// Injected into the pure TF graph. Positions are ECEF metres and orientations
// are ECEF [w,x,y,z]. Legacy body-in-ENU quaternions are composed with ENU;
// new root frames without attitude data default honestly to identity in ECEF.
function absolutePoseAt(partId, t) {
  const part = findPart(partId);
  const pos = positionTopic(part);
  if (!pos?.series?.t?.length) return null;
  const i = positionIndexAt(pos, t);
  if (i < 0) return null;
  const cartesian = positionCartesian(pos, i);
  const legacyQ = partTFQuat(partId, t);
  let q;
  if (legacyQ) {
    const enuQ = Cesium.Transforms.headingPitchRollQuaternion(cartesian, new Cesium.HeadingPitchRoll(0, 0, 0));
    q = Cesium.Quaternion.multiply(enuQ, legacyQ, new Cesium.Quaternion());
  } else if (pos.type === "position_lla") {
    q = Cesium.Transforms.headingPitchRollQuaternion(cartesian, new Cesium.HeadingPitchRoll(0, 0, 0));
  } else {
    q = new Cesium.Quaternion(1, 0, 0, 0);
  }
  q = Cesium.Quaternion.normalize(q, new Cesium.Quaternion());
  return { position: [cartesian.x, cartesian.y, cartesian.z], orientation: [q.w, q.x, q.y, q.z] };
}

// ---------------- RViz-style TF tree overlay ----------------
const TF_AXIS_CSS = { X: "#ff3838", Y: "#35f46a", Z: "#4385ff" };
const TF_LINK_CSS = "#00ff66";
// Cesium is constructed lazily: module evaluation may precede the CDN fallback.
function tfAxisColor(name) { return Cesium.Color.fromCssColorString(TF_AXIS_CSS[name]); }
function tfLinkColor(alpha = 1) { return Cesium.Color.fromCssColorString(TF_LINK_CSS).withAlpha(alpha); }

function tfCartesian(v) { return new Cesium.Cartesian3(v[0], v[1], v[2]); }
function tfQuaternion(q) { return new Cesium.Quaternion(q[0], q[1], q[2], q[3]); }

// One graph evaluation per frame per clock time, shared by all axis/link
// callbacks. The single-entry cache cannot grow with playback history.
function tfPoseAt(pane, id, time) {
  const t = Cesium.JulianDate.secondsDifference(time, state.epoch);
  if (!pane._tfPoseCache || pane._tfPoseCache.t !== t)
    pane._tfPoseCache = { t, poses: new Map() };
  const cache = pane._tfPoseCache.poses;
  if (cache.has(id)) return cache.get(id);
  const raw = pane.tfModel.sample(id, t);
  const pose = raw ? { p: tfCartesian(raw.position), q: tfQuaternion(raw.orientation) } : null;
  cache.set(id, pose);
  return pose;
}

function tfAxisGeometry(pane, id, base, time) {
  const pose = tfPoseAt(pane, id, time);
  if (!pose) return null;
  const R = Cesium.Matrix3.fromQuaternion(pose.q, new Cesium.Matrix3());
  const dir = Cesium.Matrix3.multiplyByVector(R, base, new Cesium.Cartesian3());
  Cesium.Cartesian3.normalize(dir, dir);
  const length = Math.max(0.1, state.tfAxisLength || 100);
  const end = Cesium.Cartesian3.add(
    pose.p, Cesium.Cartesian3.multiplyByScalar(dir, length, new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );
  return { pose, dir, end, length };
}

// Cesium cones point along local +Z. Rotate that axis onto the TF direction.
function tfConeOrientation(dir) {
  const z = Cesium.Cartesian3.UNIT_Z;
  const dot = Math.max(-1, Math.min(1, Cesium.Cartesian3.dot(z, dir)));
  if (dot > 0.999999) return new Cesium.Quaternion(1, 0, 0, 0);
  if (dot < -0.999999) return Cesium.Quaternion.fromAxisAngle(Cesium.Cartesian3.UNIT_X, Math.PI);
  const axis = Cesium.Cartesian3.cross(z, dir, new Cesium.Cartesian3());
  Cesium.Cartesian3.normalize(axis, axis);
  return Cesium.Quaternion.fromAxisAngle(axis, Math.acos(dot));
}

function tfTag(entity, role, frameId, edge = null) {
  entity._isTFTree = true;
  entity._isTFAxis = role === "axis";
  entity._isTFLink = role === "link";
  entity._tfRole = role;
  entity._frameId = frameId;
  if (edge) entity._tfEdge = edge;
  return entity;
}

function buildTFTreeOverlay(viewer, pane) {
  pane.tfTree = { frames: [], links: [] };
  pane._tfPoseCache = null;
  pane.updateTFTree = () => updateTFTreeVisibility(pane);
  if (!pane.tfModel.hasRelative) return;

  for (const node of pane.tfModel.nodes.values()) {
    if (node.id === "earth") continue; // environment anchor, not a vehicle TF frame
    const record = { id: node.id, entities: [] };
    const label = tfTag(viewer.entities.add({
      position: new Cesium.CallbackProperty((time) => tfPoseAt(pane, node.id, time)?.p, false),
      label: {
        text: node.id,
        font: "bold 12px sans-serif",
        fillColor: Cesium.Color.WHITE,
        showBackground: true,
        backgroundColor: new Cesium.Color(0, 0, 0, 0.62),
        pixelOffset: new Cesium.Cartesian2(0, -20),
      },
    }), "label", node.id);
    record.entities.push(label);

    for (const [name, base] of [
      ["X", new Cesium.Cartesian3(1, 0, 0)],
      ["Y", new Cesium.Cartesian3(0, 1, 0)],
      ["Z", new Cesium.Cartesian3(0, 0, 1)],
    ]) {
      const color = tfAxisColor(name);
      const geometry = (time) => tfAxisGeometry(pane, node.id, base, time);
      const line = tfTag(viewer.entities.add({
        polyline: {
          positions: new Cesium.CallbackProperty((time) => {
            const g = geometry(time);
            return g ? [g.pose.p, g.end] : [];
          }, false),
          width: 3,
          material: color,
          depthFailMaterial: color.withAlpha(0.25),
          arcType: Cesium.ArcType.NONE,
        },
      }), "axis", node.id);
      const headLength = (time) => Math.max(1.5, (geometry(time)?.length || state.tfAxisLength) * 0.18);
      const cone = tfTag(viewer.entities.add({
        position: new Cesium.CallbackProperty((time) => {
          const g = geometry(time);
          if (!g) return undefined;
          const h = headLength(time);
          return Cesium.Cartesian3.add(
            g.end, Cesium.Cartesian3.multiplyByScalar(g.dir, -h / 2, new Cesium.Cartesian3()),
            new Cesium.Cartesian3()
          );
        }, false),
        orientation: new Cesium.CallbackProperty((time) => {
          const g = geometry(time);
          return g ? tfConeOrientation(g.dir) : undefined;
        }, false),
        cone: {
          length: new Cesium.CallbackProperty((time) => headLength(time), false),
          topRadius: 0,
          bottomRadius: new Cesium.CallbackProperty((time) => headLength(time) * 0.22, false),
          material: color,
        },
      }), "axis", node.id);
      const axisLabel = tfTag(viewer.entities.add({
        position: new Cesium.CallbackProperty((time) => geometry(time)?.end, false),
        label: {
          text: name,
          font: "bold 11px sans-serif",
          fillColor: color,
          showBackground: true,
          backgroundColor: new Cesium.Color(0, 0, 0, 0.45),
          pixelOffset: new Cesium.Cartesian2(9, 0),
        },
      }), "axis", node.id);
      record.entities.push(line, cone, axisLabel);
    }
    pane.tfTree.frames.push(record);
  }

  for (const edge of pane.tfModel.edges) {
    if (!edge.reference_id || !edge.target_id || edge.reference_id === "earth" || edge.target_id === "earth") continue;
    const positions = new Cesium.CallbackProperty((time) => {
      const t = Cesium.JulianDate.secondsDifference(time, state.epoch);
      const points = pane.tfModel.linkPositions(edge, t);
      return points ? points.map(tfCartesian) : [];
    }, false);
    const glow = tfTag(viewer.entities.add({
      polyline: {
        positions,
        width: state.tfLinkWidth * 3 + 4,
        material: tfLinkColor(0.16),
        depthFailMaterial: tfLinkColor(0.05),
        arcType: Cesium.ArcType.NONE,
      },
    }), "link", edge.target_id, edge);
    const core = tfTag(viewer.entities.add({
      polyline: {
        positions,
        width: state.tfLinkWidth,
        material: tfLinkColor(),
        depthFailMaterial: tfLinkColor(0.28),
        arcType: Cesium.ArcType.NONE,
      },
    }), "link", edge.target_id, edge);
    pane.tfTree.links.push({ edge, core, glow, entities: [glow, core] });
  }
  updateTFTreeVisibility(pane);
}

function updateTFTreeVisibility(pane) {
  if (!pane.tfTree) return;
  const master = state.showTF && (pane.opts?.frames ?? true);
  for (const frame of pane.tfTree.frames) {
    const show = master && (state.partVis[frame.id] ?? true);
    for (const entity of frame.entities) entity.show = show;
  }
  for (const link of pane.tfTree.links) {
    const show = master &&
      (state.partVis[link.edge.reference_id] ?? true) &&
      (state.partVis[link.edge.target_id] ?? true);
    for (const entity of link.entities) entity.show = show;
    link.core.polyline.width = state.tfLinkWidth;
    link.glow.polyline.width = state.tfLinkWidth * 3 + 4;
  }
}

function trackCartesians() {
  const all = [];
  for (const part of state.rec.parts) {
    if (part.id === "earth") continue;
    const pos = positionTopic(part);
    if (!pos?.series?.t?.length) continue;
    const s = pos.series;
    for (let k = 0; k < s.t.length; k++) {
      if (s.t[k] < pos.t_start - 1e-6 || s.t[k] > pos.t_end + 1e-6) continue;
      all.push(positionCartesian(pos, k));
    }
  }
  return all;
}

// Place the camera in world ECEF looking at `target` from the unit direction
// `dir` at `range` metres, with a stable north-up orientation. Used when the
// local frame at the target is degenerate (target deep inside the ellipsoid),
// where flyToBoundingSphere/lookAt would pick an arbitrary longitude.
function setViewEcef(viewer, target, dir, range) {
  const position = Cesium.Cartesian3.add(
    target, Cesium.Cartesian3.multiplyByScalar(dir, range, new Cesium.Cartesian3()), new Cesium.Cartesian3());
  const direction = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.subtract(target, position, new Cesium.Cartesian3()), new Cesium.Cartesian3());
  const up = Cesium.Cartesian3.clone(Cesium.Cartesian3.UNIT_Z);
  Cesium.Cartesian3.add(up, Cesium.Cartesian3.multiplyByScalar(direction, -Cesium.Cartesian3.dot(up, direction), new Cesium.Cartesian3()), up);
  if (Cesium.Cartesian3.magnitude(up) < 1e-6) Cesium.Cartesian3.clone(Cesium.Cartesian3.UNIT_X, up);
  Cesium.Cartesian3.normalize(up, up);
  viewer.camera.setView({ destination: position, orientation: { direction, up } });
}

// Viewing direction for a track set whose bounding sphere is centred deep
// inside the Earth (global/orbital tracks): the mean of the unit position
// vectors, falling back to the first track point when the tracks wrap the
// whole globe and the mean cancels out.
function trackViewDirection(all) {
  const mean = new Cesium.Cartesian3();
  for (const p of all) Cesium.Cartesian3.add(mean, Cesium.Cartesian3.normalize(p, new Cesium.Cartesian3()), mean);
  if (Cesium.Cartesian3.magnitude(mean) > 1e-3) return Cesium.Cartesian3.normalize(mean, new Cesium.Cartesian3());
  return Cesium.Cartesian3.normalize(all[0], new Cesium.Cartesian3());
}

function frameAllTracks(viewer) {
  const all = trackCartesians();
  if (!all.length) return;
  // Do not fit a lon/lat rectangle here. Recordings may cross the dateline
  // (the demo has orbital tracks), where west > east produces a degenerate
  // rectangle and puts the camera almost on the surface. A world-space
  // bounding sphere is dateline-independent and also accounts for altitude.
  const sphere = Cesium.BoundingSphere.fromPoints(all);
  const offset = new Cesium.HeadingPitchRange(0, -Cesium.Math.PI_OVER_TWO, 0);
  // Fit in world ECEF, not inside a stale tracked/anchor frame.
  viewer.trackedEntity = undefined;
  viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  if (Cesium.Cartesian3.magnitude(sphere.center) < Cesium.Ellipsoid.WGS84.maximumRadius * 0.5) {
    // Global tracks put the sphere centre at the Earth's core, where the local
    // frame flyToBoundingSphere relies on is degenerate: the camera would land
    // at an arbitrary longitude — possibly the antipode of the action, hiding
    // every track and label. Place the camera manually above the tracks.
    const fov = viewer.camera.frustum.fov || (Math.PI / 3);
    const range = (sphere.radius / Math.sin(fov / 2)) * 1.05;
    setViewEcef(viewer, sphere.center, trackViewDirection(all), range);
    return;
  }
  viewer.camera.flyToBoundingSphere(sphere, { duration: 0, offset });
}

// True isometric home view: 45° heading and atan(1/sqrt(2)) pitch. A bounding
// sphere avoids the dateline-spanning rectangle problem of lon/lat bounds.
function frameIsometric(viewer) {
  const orientation = new Cesium.HeadingPitchRange(Math.PI / 4, -Math.atan(1 / Math.sqrt(2)), 0);
  const all = trackCartesians();
  if (!all.length) {
    viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(0, 0, 2.5e7), orientation });
    return;
  }
  const sphere = Cesium.BoundingSphere.fromPoints(all);
  if (Cesium.Cartesian3.magnitude(sphere.center) < Cesium.Ellipsoid.WGS84.maximumRadius * 0.5) {
    // same degenerate-core case as frameAllTracks: manual ECEF placement,
    // tilted towards the viewer for the isometric feel
    const dir = trackViewDirection(all);
    const tilt = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.add(dir, Cesium.Cartesian3.multiplyByScalar(Cesium.Cartesian3.UNIT_Z, 0.55, new Cesium.Cartesian3()), new Cesium.Cartesian3()),
      new Cesium.Cartesian3());
    const fov = viewer.camera.frustum.fov || (Math.PI / 3);
    const range = (sphere.radius / Math.sin(fov / 2)) * 1.05;
    setViewEcef(viewer, sphere.center, tilt, range);
    return;
  }
  viewer.camera.flyToBoundingSphere(sphere, { duration: 0, offset: orientation });
}

// axis-angle quaternion helper (w,x,y,z)
function qa(axis, ang) {
  const n = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const h = ang / 2;
  const s = Math.sin(h);
  return new Cesium.Quaternion(Math.cos(h), (axis[0] / n) * s, (axis[1] / n) * s, (axis[2] / n) * s);
}
// Build the 3D model of a part by kind. All sub-entities are placed in the part's
// body frame (via the composed ENU∘TF quaternion), so they follow the real attitude.
function buildPartModel(viewer, part, prop, orient, composedQuat, color, mdl, kind, S) {
  const Q_FLIP_X = qa([1, 0, 0], Math.PI); // apex/axis pointing down (lazy: Cesium may load after this module)
  const ents = [];
  const mat = new Cesium.ColorMaterialProperty(color);
  const dark = new Cesium.ColorMaterialProperty(Cesium.Color.fromCssColorString("#4b5563"));
  const localPos = (local) =>
    new Cesium.CallbackProperty((time) => {
      const p = prop.getValue(time);
      if (!p) return undefined;
      const q = composedQuat(time);
      const R = q ? Cesium.Matrix3.fromQuaternion(q, new Cesium.Matrix3()) : Cesium.Matrix3.IDENTITY;
      return Cesium.Cartesian3.add(p, Cesium.Matrix3.multiplyByVector(R, local, new Cesium.Cartesian3()), new Cesium.Cartesian3());
    }, false);
  const Z = (v) => new Cesium.Cartesian3(0, 0, v);

  if (kind === "rocket" || kind === "fairing") {
    const L = mdl.body_length * S;
    const r = mdl.body_radius * S;
    // body
    ents.push(viewer.entities.add({ position: prop, orientation: orient, cylinder: { length: L, topRadius: r, bottomRadius: r, material: mat } }));
    // nose cone (rockets)
    if (kind === "rocket" && mdl.nose_length > 0) {
      ents.push(viewer.entities.add({
        position: localPos(Z(L / 2)),
        orientation: orient,
        cone: { length: mdl.nose_length * S, bottomRadius: r, topRadius: 0, material: mat },
      }));
    }
    if (kind === "rocket") {
      // engine nozzles with TVC gimbal (tilt while the engine is thrusting)
      const n = mdl.engines || 1;
      const thrustTopic = part.topics.find((tp) => /thrust/.test(tp.name));
      const nozzleLen = r * 1.1;
      for (let e = 0; e < n; e++) {
        const ang = (e / Math.max(n, 1)) * Math.PI * 2;
        const rr = n > 1 ? r * 0.55 : 0;
        const off = new Cesium.Cartesian3(Math.cos(ang) * rr, Math.sin(ang) * rr, -L / 2 - nozzleLen / 2);
        const nozzleOrient = new Cesium.CallbackProperty((time) => {
          const q = composedQuat(time);
          if (!q) return undefined;
          let lq = Q_FLIP_X;
          if (thrustTopic) {
            const tt = Cesium.JulianDate.secondsDifference(time, state.epoch);
            if ((sampleScalar(thrustTopic, tt) || 0) > 0) {
              // TVC: small gimbal oscillation while thrusting
              const gx = 0.07 * Math.sin(2 * Math.PI * 2.7 * tt);
              const gy = 0.07 * Math.cos(2 * Math.PI * 3.1 * tt);
              lq = Cesium.Quaternion.multiply(lq, qa([1, 0, 0], gx), new Cesium.Quaternion());
              lq = Cesium.Quaternion.multiply(lq, qa([0, 1, 0], gy), new Cesium.Quaternion());
            }
          }
          return Cesium.Quaternion.multiply(q, lq, new Cesium.Quaternion());
        }, false);
        ents.push(viewer.entities.add({
          position: localPos(off),
          orientation: nozzleOrient,
          cone: { length: nozzleLen, bottomRadius: r * 0.32, topRadius: r * 0.12, material: dark },
        }));
      }
      // grid fins on the booster
      if (mdl.fins) {
        const finH = L * 0.18;
        for (let f = 0; f < 4; f++) {
          const a = Math.PI / 4 + (f * Math.PI) / 2;
          const off = new Cesium.Cartesian3(Math.cos(a) * r * 0.95, Math.sin(a) * r * 0.95, -L / 2 + finH / 2);
          ents.push(viewer.entities.add({
            position: localPos(off),
            orientation: orient,
            box: { dimensions: new Cesium.Cartesian3(0.08 * S, r * 0.9, finH), material: dark },
          }));
        }
      }
      // landing legs: deploy when descending low (the return phase)
      if (mdl.legs) {
        const legLen = r * 3;
        for (let f = 0; f < 4; f++) {
          const a = Math.PI / 4 + (f * Math.PI) / 2;
          const off = new Cesium.Cartesian3(Math.cos(a) * r * 1.3, Math.sin(a) * r * 1.3, -L / 2);
          const radial = [Math.cos(a), Math.sin(a), 0];
          const legOrient = new Cesium.CallbackProperty((time) => {
            const q = composedQuat(time);
            if (!q) return undefined;
            const tilt = qa(radial, 0.6); // ~34 deg outward
            return Cesium.Quaternion.multiply(q, Cesium.Quaternion.multiply(Q_FLIP_X, tilt, new Cesium.Quaternion()), new Cesium.Quaternion());
          }, false);
          const leg = viewer.entities.add({
            position: localPos(off),
            orientation: legOrient,
            cylinder: { length: legLen, topRadius: 0.07 * S, bottomRadius: 0.07 * S, material: dark },
          });
          leg.show = new Cesium.CallbackProperty((time) => {
            const p0 = prop.getValue(time);
            const p1 = prop.getValue(Cesium.JulianDate.addSeconds(time, -1, new Cesium.JulianDate()));
            if (!p0 || !p1) return false;
            const h0 = Cesium.Cartographic.fromCartesian(p0).height;
            const h1 = Cesium.Cartographic.fromCartesian(p1).height;
            return h0 < 8000 && h0 - h1 < 0; // low and descending
          }, false);
          ents.push(leg);
        }
      }
    }
  } else if (kind === "satellite") {
    const b = mdl.body_radius * S;
    const L = mdl.body_length * S;
    const span = (mdl.panel_span || 6) * S;
    ents.push(viewer.entities.add({ position: prop, orientation: orient, box: { dimensions: new Cesium.Cartesian3(2 * b, 2 * b, L), material: mat } }));
    const panelMat = new Cesium.ColorMaterialProperty(Cesium.Color.fromCssColorString("#1d4ed8"));
    for (const side of [-1, 1]) {
      ents.push(viewer.entities.add({
        position: localPos(new Cesium.Cartesian3(side * (b + span / 2), 0, 0)),
        orientation: orient,
        box: { dimensions: new Cesium.Cartesian3(span, 0.12 * S, L * 0.9), material: panelMat },
      }));
    }
  } else if (kind === "boat") {
    const L = mdl.body_length;
    const W = mdl.body_radius * 2;
    const H = mdl.deck_height || 6;
    ents.push(viewer.entities.add({ position: localPos(Z(H / 2)), orientation: orient, box: { dimensions: new Cesium.Cartesian3(L, W, H), material: mat } }));
    ents.push(viewer.entities.add({ position: localPos(new Cesium.Cartesian3(-L * 0.2, 0, H + (H * 0.6) / 2)), orientation: orient, box: { dimensions: new Cesium.Cartesian3(L * 0.35, W * 0.6, H * 0.6), material: dark } }));
    ents.push(viewer.entities.add({ position: localPos(new Cesium.Cartesian3(L * 0.3, 0, H + 8)), orientation: orient, cylinder: { length: 16, topRadius: 0.4, bottomRadius: 0.4, material: dark } }));
  } else if (kind === "building") {
    const w = mdl.width || 30;
    const dp = mdl.depth || 20;
    const h = mdl.height || 20;
    ents.push(viewer.entities.add({ position: localPos(Z(h / 2)), orientation: orient, box: { dimensions: new Cesium.Cartesian3(w, dp, h), material: mat } }));
    if (mdl.antenna)
      ents.push(viewer.entities.add({ position: localPos(Z(h + mdl.antenna / 2)), orientation: orient, cylinder: { length: mdl.antenna, topRadius: 0.5, bottomRadius: 0.5, material: dark } }));
  }
  return ents;
}

function webglAvailable() {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch (_) {
    return false;
  }
}

function initGlobeInto(container, pane) {
  try {
    return initGlobeView(container, pane);
  } catch (err) {
    // A missing/broken WebGL context must not prevent the rest of MissionViz
    // from initializing. Prefer a real tiled map; retain the canvas globe and
    // a simple message only if those backups also cannot be created.
    try { pane._ro?.disconnect(); } catch (_) {}
    pane._ro = null;
    if (pane._onResize) window.removeEventListener("resize", pane._onResize);
    pane._onResize = null;
    try { pane._handler?.destroy(); } catch (_) {}
    pane._handler = null;
    if (pane.viewer) {
      try { pane.viewer.destroy(); } catch (_) {}
    }
    pane.viewer = null;
    pane.webglError = err;
    container.replaceChildren();
    let backupRendered = false;
    try {
      renderLeafletMap(container, pane);
      backupRendered = true;
    } catch (mapErr) {
      destroyLeafletMap(pane);
      console.warn("Leaflet map fallback failed:", mapErr);
    }
    if (!backupRendered) {
      try {
        renderCanvasGlobe(container, pane);
        backupRendered = true;
      } catch (canvasErr) {
        console.warn("Canvas globe fallback failed:", canvasErr);
      }
    }
    if (!backupRendered) {
      const fallback = document.createElement("div");
      fallback.className = "globe-fallback";
      fallback.setAttribute("role", "status");
      const title = document.createElement("strong");
      title.textContent = "3D view unavailable";
      const message = document.createElement("p");
      message.textContent =
        "The 3D renderer could not start (WebGL may be unavailable). Timeline, plots, and settings are still available.";
      fallback.append(title, message);
      container.appendChild(fallback);
    }
    if (!pane._webglWarned) {
      console.warn("Cesium globe initialization failed:", err);
      pane._webglWarned = true;
    }
    return null;
  }
}

function initGlobeView(container, pane) {
  if (!webglAvailable()) {
    const err = new Error("WebGL is not available in this browser");
    err.name = "WebGLUnavailableError";
    throw err;
  }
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
    preserveDrawingBuffer: true, // needed for PNG/JPG export of the 3D view
  });
  pane.viewer = viewer;
  pane.webglError = null;
  pane.tfTree = null;
  pane.updateTFTree = null;
  pane._tfPoseCache = null;
  const globe = viewer.scene.globe;
  globe.enableLighting = false;
  viewer.cesiumWidget.creditContainer.style.display = "none";
  applyThemeToViewer(viewer);

  pane.byPart = {};
  // Built before entities so model orientation and the optional TF overlay use
  // exactly the same graph; absolutePoseAt reads series directly, not pane order.
  pane.tfModel = buildTFTree(state.rec, absolutePoseAt);
  const hasRelativeTF = pane.tfModel.hasRelative;
  for (const part of state.rec.parts) {
    if (part.id === "earth") continue; // Earth is the globe itself
    const pos = positionTopic(part);
    if (!pos?.series?.t?.length) continue;
    const s = pos.series;
    const color = Cesium.Color.fromCssColorString(partColor(part.id));
    const prop = new Cesium.SampledPositionProperty();
    const positions = [];
    const trackData = []; // [t, position] pairs — kept for selection filtering
    for (let k = 0; k < s.t.length; k++) {
      const tk = s.t[k];
      if (tk < pos.t_start - 1e-6 || tk > pos.t_end + 1e-6) continue;
      const p = positionCartesian(pos, k);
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
    // No Cesium label here: it renders through a canvas texture atlas and
    // pixelates when zoomed. The crisp HTML overlay (updateLabelOverlay)
    // draws the vehicle tag instead.
    const marker = viewer.entities.add({
      position: prop,
      point: { pixelSize: 9, color, outlineColor: Cesium.Color.WHITE, outlineWidth: 2 },
    });

    // ---- 3D model, by kind (rocket / fairing / satellite / boat / building) ----
    // Position = the part's position topic (LLA -> ECEF, i.e. relative to Earth).
    // Orientation = ENU frame at the part composed with the TF quaternion topic,
    // so the model really pitches/turns with the TF data.
    const mdl = part.model || { kind: "rocket", body_length: 10, body_radius: 1.5, nose_length: 0 };
    const kind = mdl.kind || "rocket";
    const S = kind === "boat" || kind === "building" ? 1 : MODEL_SCALE; // ground/sea vehicles at real size
    const tfTopic = part.topics.find((tp) => tp.name === "TF" && tp.type === "quaternion");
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
      const tt = Cesium.JulianDate.secondsDifference(time, state.epoch);
      const tfPose = pane.tfModel?.hasRelative ? pane.tfModel.sample(part.id, tt) : null;
      if (tfPose?.orientation) {
        const q = tfPose.orientation;
        return new Cesium.Quaternion(q[0], q[1], q[2], q[3]);
      }
      const enuQ = Cesium.Transforms.headingPitchRollQuaternion(p, new Cesium.HeadingPitchRoll(0, 0, 0));
      const q = tfQuatAt(time);
      return q ? Cesium.Quaternion.multiply(enuQ, q, new Cesium.Quaternion()) : enuQ;
    };
    const orient = new Cesium.CallbackProperty((time) => composedQuat(time), false);
    const modelEnts = buildPartModel(viewer, part, prop, orient, composedQuat, color, mdl, kind, S);

    // TF visualization: ROS-style X(red)/Y(green)/Z(blue) arrows of the part's
    // body frame (ENU at the part, rotated by the TF topic quaternion)
    const axisLen = (mdl.body_length + mdl.nose_length) * S * 1.5;
    const tf = [];
    // Schema-2 relative TF trees replace these legacy per-part axes; old bags
    // keep the original ENU∘QuaternionStamped visualization.
    if (!hasRelativeTF) for (const [name, col3, base] of [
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
    pane.byPart[part.id] = [track, marker, ...modelEnts, ...tf, ...pts].filter(Boolean);
    applyEntityVisibility(pane, part.id);
  }

  buildTFTreeOverlay(viewer, pane);

  // follow target entity: the anchor object — the explicit "attach to" pick if
  // set, else the average position of the current selection
  pane.followEnt = viewer.entities.add({
    position: new Cesium.CallbackProperty((time) => {
      if (!state.follow) return undefined;
      const t = Cesium.JulianDate.secondsDifference(time, state.epoch);
      const p = anchorPos(pane, t);
      return p || undefined;
    }, false),
  });

  if (state.showGraticule) addGraticule(viewer, pane);
  for (const key in state.infoLayers) if (state.infoLayers[key]) createOverlay(pane, key);
  wireHover(pane);
  applyBaseMapToPane(pane, true); // base map (OSM / satellite) when online
  if (state.buildingsOn) setBuildings(true); // re-attach to the new pane
  frameAllTracks(viewer);
  // HTML label overlay: crisp vehicle tags + located event labels, draggable,
  // each tied to its anchor by a H/V/45° arrow with a diamond at the tip.
  const labelOverlay = document.createElement("div");
  labelOverlay.className = "globe-labels";
  const labelSvg = document.createElementNS(SVGNS, "svg");
  labelSvg.setAttribute("class", "globe-label-arrows");
  labelOverlay.appendChild(labelSvg);
  container.appendChild(labelOverlay);
  pane.labelOverlay = labelOverlay;
  pane._labelCamHandler = () => updateLabelOverlay(pane);
  viewer.camera.changed.addEventListener(pane._labelCamHandler);
  viewer.camera.percentageChanged = 0.01; // fire on small camera moves too
  updateLabelOverlay(pane);
  const doResize = () => {
    if (viewer.cesiumWidget) viewer.cesiumWidget.resize();
    updateLabelOverlay(pane);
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
const GRATICULE_ALTITUDE_M = 100; // small synchronous offset that prevents surface z-fighting
function addGraticule(viewer, pane) {
  pane._grat = [];
  const mk = (positions) => {
    const e = viewer.entities.add({ polyline: { positions, width: 1, material: Cesium.Color.WHITE.withAlpha(0.25) } });
    pane._grat.push(e);
    return e;
  };
  for (let lon = -180; lon < 180; lon += 15) {
    const pts = [];
    for (let lat = -90; lat <= 90; lat += 2) pts.push(Cesium.Cartesian3.fromDegrees(lon, lat, GRATICULE_ALTITUDE_M));
    mk(pts);
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const pts = [];
    for (let lon = -180; lon <= 180; lon += 2) pts.push(Cesium.Cartesian3.fromDegrees(lon, lat, GRATICULE_ALTITUDE_M));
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
// ------------- base map: OpenStreetMap / Esri satellite (token-free), bare-ellipsoid fallback -------------
// modes: "osm" (OpenStreetMap vector-ish tiles), "sat" (Esri World Imagery), "bare"
const BASE_MAPS = {
  osm: () => new Cesium.OpenStreetMapImageryProvider({ url: "https://tile.openstreetmap.org/" }),
  // Esri World Imagery via tile URL template (ArcGISMapServerImageryProvider was
  // removed in Cesium 1.148; UrlTemplateImageryProvider works token-free)
  sat: () =>
    new Cesium.UrlTemplateImageryProvider({
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      maximumLevel: 19,
    }),
};
async function applyBaseMapToPane(p, quiet) {
  const v = p.viewer;
  if (!v) return;
  if (p._baseLayer) {
    try { v.imageryLayers.remove(p._baseLayer, false); } catch (_) {}
    p._baseLayer = null;
  }
  const mk = BASE_MAPS[state.baseMap];
  if (!mk) return;
  try {
    // Cesium 1.148: constructor-based providers (the fromUrl static was removed)
    const prov = mk();
    await prov.readyPromise;
    // pane may have been rebuilt (split/close/drop) while awaiting: only touch the live viewer
    if (p.viewer !== v || BASE_MAPS[state.baseMap] !== mk) return;
    p._baseLayer = v.imageryLayers.addImageryProvider(prov, 0);
  } catch (err) {
    if (p.viewer === v && state.baseMap !== "bare" && globePanes()[0] === p) {
      state.baseMap = "bare";
      localStorage.setItem("mviz-basemap", "bare");
      refreshMapPills();
      if (!quiet) showHint(`${state.baseMap === "bare" ? "" : ""}Map tiles unavailable (offline?) — using the bare ellipsoid`);
    }
  }
}
function setBaseMap(mode, quiet) {
  state.baseMap = mode;
  localStorage.setItem("mviz-basemap", mode);
  refreshMapPills();
  for (const p of globePanes()) applyBaseMapToPane(p, quiet);
}

// ------------- 3D buildings from OpenStreetMap (Overpass API + Cesium extrusion) -------------
// NOTE: Cesium's official CesiumOSMBuildings tileset requires a Cesium ion token,
// which we don't use. Token-free route: query OSM building ways in the current view
// rectangle via Overpass (query/parse logic lives in osm.js — pure, node-tested in
// CI) and extrude them with their `height` tag (fallback building:levels*3 / 8 m).
function buildingColor(h) {
  return Cesium.Color.fromHsl(0.58, 0.28, Math.min(0.78, 0.42 + h / 350));
}
async function loadBuildings(pane) {
  const v = pane.viewer;
  if (!v) return;
  if (pane._bld) {
    pane._bld.forEach((e) => v.entities.remove(e));
    pane._bld = null;
  }
  // query a bbox around the camera's ground point, clamped to a max span
  // (computeViewRectangle can be huge when looking at the horizon).
  // NOTE: compute the world position synchronously (transform ∘ position) —
  // positionWC is only refreshed during render and can be stale/undefined
  // right after viewer creation or setView (this crashed startup loads)
  const cam = v.camera;
  const camPos = cam._transform
    ? Cesium.Matrix4.multiplyByPoint(cam._transform, cam.position, new Cesium.Cartesian3())
    : cam.position;
  if (!camPos) return;
  const camCarto = Cesium.Cartographic.fromCartesian(camPos);
  if (!camCarto) return;
  const clat = Cesium.Math.toDegrees(camCarto.latitude);
  const clon = Cesium.Math.toDegrees(camCarto.longitude);
  let halfLat = 0.02;
  let halfLon = 0.02;
  try {
    const rect = v.camera.computeViewRectangle(v.scene.globe.ellipsoid);
    halfLat = Math.min(Cesium.Math.toDegrees(rect.height) / 2, 0.1);
    halfLon = Math.min(Cesium.Math.toDegrees(rect.width) / 2, 0.1);
  } catch (_) {}
  const bbox = `${clat - halfLat},${clon - halfLon},${clat + halfLat},${clon + halfLon}`;
  const query = overpassQuery(bbox);
  // don't hammer Overpass (or spam hints) while it's down: 30 s failure cooldown
  if (pane._bldFailAt && performance.now() - pane._bldFailAt < 30000) return;
  let items = null;
  let lastErr = null;
  for (const url of OVERPASS_URLS) {
    for (let attempt = 0; attempt < 2 && !items; attempt++) {
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: "data=" + encodeURIComponent(query),
        });
        if (r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504)
          throw new Error("Overpass busy (HTTP " + r.status + ")");
        if (!r.ok) throw new Error("HTTP " + r.status);
        // throws on XML/HTML error pages (some mirrors return those with HTTP 200)
        // and on Overpass error remarks — then we try the next attempt/mirror
        items = parseOverpassBuildings(await r.text());
        break;
      } catch (e) {
        lastErr = e;
        await new Promise((res) => setTimeout(res, 800)); // small backoff before retry/next mirror
      }
    }
    if (items) break;
  }
  try {
    if (!items) throw lastErr || new Error("no Overpass response");
    // the pane may have been rebuilt (split/close/drop) while awaiting: only
    // touch the live viewer (a destroyed viewer's .entities throws)
    if (pane.viewer !== v) return;
    const ents = [];
    for (const b of items) {
      const pos = b.ring.map(([lon, lat]) => Cesium.Cartesian3.fromDegrees(lon, lat, 0));
      ents.push(
        v.entities.add({
          polygon: {
            hierarchy: pos,
            extrusionHeight: b.height,
            material: buildingColor(b.height),
            outline: false,
          },
        })
      );
      if (ents.length >= 3000) break;
    }
    pane._bld = ents;
    pane._bldAt = [clat, clon]; // cache the bbox only on SUCCESS (failed areas can be retried)
  } catch (e) {
    pane._bldFailAt = performance.now();
    if (pane.viewer === v && globePanes()[0] === pane) showHint("OSM 3D buildings unavailable (offline?): " + e.message);
  }
}
function setBuildings(on) {
  state.buildingsOn = on;
  localStorage.setItem("mviz-buildings", on ? "1" : "0");
  for (const p of globePanes()) {
    if (on) {
      if (!p._bldHandler && p.viewer) {
        p._bldHandler = () => {
          clearTimeout(p._bldTimer);
          p._bldTimer = setTimeout(() => {
            // skip reloads for tiny camera moves (bbox cache would be identical)
            const c = Cesium.Cartographic.fromCartesian(p.viewer.camera.positionWC);
            const la = Cesium.Math.toDegrees(c.latitude);
            const lo = Cesium.Math.toDegrees(c.longitude);
            if (p._bldAt && Math.abs(la - p._bldAt[0]) < 0.004 && Math.abs(lo - p._bldAt[1]) < 0.004) return;
            if (state.buildingsOn && p.viewer) loadBuildings(p);
          }, 1200);
        };
        p.viewer.camera.changed.addEventListener(p._bldHandler);
      }
      loadBuildings(p);
    } else {
      if (p._bldHandler && p.viewer) p.viewer.camera.changed.removeEventListener(p._bldHandler);
      p._bldHandler = null;
      clearTimeout(p._bldTimer);
      if (p._bld && p.viewer) {
        p._bld.forEach((e) => p.viewer.entities.remove(e));
        p._bld = null;
      }
    }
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

// Primitive collections belong to one viewer. Pane objects survive viewport
// rebuilds, so never reuse a primitive map across different viewer instances.
function paneOverlays(p) {
  if (p.overlayViewer !== p.viewer) {
    p.overlayViewer = p.viewer;
    p.overlayPrimitives = {};
  }
  return p.overlayPrimitives;
}

function createOverlay(p, key) {
  if (!p.viewer || p.viewer.isDestroyed()) return;
  const overlays = paneOverlays(p);
  const existing = overlays[key];
  if (existing && !existing.isDestroyed()) return;
  const r = Cesium.Ellipsoid.WGS84.radii;
  // Entity ellipsoids at Earth center do not render reliably because their
  // local frame is undefined. EllipsoidPrimitive takes an explicit center and
  // model transform, so the whole-Earth shell renders at Cartesian3.ZERO.
  const material = Cesium.Material.fromType("Color", {
    color: Cesium.Color.BLACK.withAlpha(0),
  });
  overlays[key] = p.viewer.scene.primitives.add(new Cesium.EllipsoidPrimitive({
    center: Cesium.Cartesian3.ZERO,
    radii: new Cesium.Cartesian3(r.x * 1.002, r.y * 1.002, r.z * 1.002),
    material,
  }));
}

function setInfoLayer(key, on) {
  state.infoLayers[key] = on;
  localStorage.setItem("mviz-layers", JSON.stringify(state.infoLayers));
  for (const p of globePanes()) {
    const overlays = paneOverlays(p);
    if (on) createOverlay(p, key);
    else if (overlays[key]) {
      if (!p.viewer.isDestroyed() && !overlays[key].isDestroyed()) {
        p.viewer.scene.primitives.remove(overlays[key]);
      }
      delete overlays[key];
    }
  }
  updateInfoLayers();
}

function updateInfoLayers() {
  const t = state.currentT || 0;
  for (const p of globePanes()) {
    const overlays = paneOverlays(p);
    for (const key in overlays) {
      const primitive = overlays[key];
      if (p.viewer.isDestroyed() || primitive.isDestroyed() || !state.infoLayers[key]) continue;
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
      primitive.material.uniforms.color = new Cesium.Color(
        r / 255, g / 255, b / 255, Math.max(0, Math.min(0.8, style.alpha(v)))
      );
    }
  }
}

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

// ---------------- MapViewTool: the globe/earth view's tool class ----------------
// Owns its rendering AND its settings UI (props) — settings.js only dispatches.

// recolor the track sample points by the pane's colorBy driver (value at each point's time)
function applyTrackColorBy(pane) {
  if (!pane.colorBy) return;
  for (const partId in pane.trackPts || {}) {
    const base = Cesium.Color.fromCssColorString(partColor(partId));
    for (const pt of pane.trackPts[partId]) {
      const c = colorForPane(pane, pt._t);
      pt.point.color = c ? Cesium.Color.fromCssColorString(c) : base;
    }
  }
}

// camera settings UI for the globe pane (rendered into #props by the dispatcher):
// follow a SPECIFIC object, optionally rigid in its body frame (turns with it),
// optionally pointing at a second object, plus standalone fixed rotations
function cameraHtml(p) {
  const parts = state.rec.parts.filter((x) => x.id !== "earth" && positionTopic(x));
  const mode = p.camMode || "follow";
  const rot = p.camRot || { on: false, h: 0, p: 0, r: 0 };
  const opts = (cur, emptyLabel) =>
    `<option value="" ${!cur ? "selected" : ""}>${emptyLabel}</option>` +
    parts.map((x) => `<option value="${x.id}" ${cur === x.id ? "selected" : ""}>${x.id}</option>`).join("");
  return (
    `<div class="prop-head">Camera</div>` +
    `<div class="prop-row"><span class="k">mode</span><select id="cam-mode" title="free = independent camera · orbit = follow the anchor · frame = fixed to ENU · attach = fixed to the body frame · frozen = keep the current pose">` +
    `<option value="free" ${mode === "free" ? "selected" : ""}>free camera</option>` +
    `<option value="follow" ${mode === "follow" ? "selected" : ""}>orbit (follow)</option>` +
    `<option value="frame" ${mode === "frame" ? "selected" : ""}>fixed — ENU frame</option>` +
    `<option value="attach" ${mode === "attach" ? "selected" : ""}>fixed — body frame (turns with it)</option>` +
    `<option value="frozen" ${mode === "frozen" ? "selected" : ""}>frozen</option></select></div>` +
    `<div class="prop-row"><span class="k">follow</span><select id="cam-attach" title="the object this camera follows — defaults to the current selection">${opts(p.camAttach || "", "— selection —")}</select></div>` +
    `<div class="prop-row"><span class="k">look at</span><select id="cam-lookat" title="while fixed to the follow object, point the camera at this second object">${opts(p.camLookAt || "", "— none —")}</select></div>` +
    `<div class="prop-row"><span class="k">fixed rot.</span><label class="chk"><input type="checkbox" id="cam-rot-on" ${rot.on ? "checked" : ""} title="apply fixed rotations relative to the current view direction (works without follow/look-at too)"> on</label>` +
    `h <input type="number" step="any" class="prop-input lim" id="cam-rot-h" value="${rot.h || 0}" title="heading offset (deg)">` +
    `p <input type="number" step="any" class="prop-input lim" id="cam-rot-p" value="${rot.p || 0}" title="pitch offset (deg)">` +
    `r <input type="number" step="any" class="prop-input lim" id="cam-rot-r" value="${rot.r || 0}" title="roll offset (deg)"></div>` +
    `<div class="prop-row"><span class="k">offset</span><span class="v" title="camera distance from the anchor, captured from the current camera pose when the mode engages">${p._camOff ? `${(p._camOff.r / 1000).toFixed(1)} km` : "—"}</span></div>` +
    `<div class="hint">Attach/body camera keeps its offset from the object while playing (even past the object's last sample). "look at" re-aims the orientation at the second object. "fixed rot." adds fixed heading/pitch/roll relative to the view direction and can be used on its own.</div>`
  );
}
function wireCamera(el, p) {
  const sync = () => {
    p.syncCamBtns && p.syncCamBtns(); // keep the FIT/FRM/ATC/FRZ buttons in sync
    import('../../tabs.js').then((m) => m.saveTabs()); // persist cam* in the tab config
  };
  el.querySelector("#cam-mode").addEventListener("change", (e) => {
    p.camMode = e.target.value;
    if (p.camMode !== "frozen") p.frozenFrame = null;
    else {
      const F0 = p.viewer.camera._transform || Cesium.Transforms.eastNorthUpToFixedFrame(p.viewer.camera.positionWC);
      p.frozenFrame = Cesium.Matrix4.clone(F0);
      p.viewer.trackedEntity = undefined;
      p.viewer.camera.lookAtTransform(p.frozenFrame);
    }
    if (p.camMode === "free") p.viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    if (p.viewer.trackedEntity && p.camMode !== "follow") p.viewer.trackedEntity = undefined;
    sync();
    followNow();
  });
  el.querySelector("#cam-attach").addEventListener("change", (e) => {
    p.camAttach = e.target.value || null;
    p._camOff = null; // re-capture the offset around the new anchor
    sync();
    followNow();
  });
  el.querySelector("#cam-lookat").addEventListener("change", (e) => {
    p.camLookAt = e.target.value || null;
    sync();
    followNow();
  });
  const rotOn = el.querySelector("#cam-rot-on");
  const applyRot = () => {
    p.camRot = {
      on: rotOn.checked,
      h: parseFloat(el.querySelector("#cam-rot-h").value) || 0,
      p: parseFloat(el.querySelector("#cam-rot-p").value) || 0,
      r: parseFloat(el.querySelector("#cam-rot-r").value) || 0,
    };
    sync();
    followNow();
  };
  rotOn.addEventListener("change", applyRot);
  el.querySelectorAll("#cam-rot-h,#cam-rot-p,#cam-rot-r").forEach((x) => x.addEventListener("change", applyRot));
}

export class MapViewTool extends PlottingTool {
  render(body) {
    initGlobeInto(body, this.pane);
    if (this.pane.viewer) applyTrackColorBy(this.pane);
  }
  props(el) {
    const p = this.pane;
    if (!p.viewer) {
      el.innerHTML = p.leafletMap
        ? `<div class="prop-head">Map (fallback)</div><div class="hint">WebGL is unavailable, so MissionViz is using a tiled OpenStreetMap view with recorded tracks. Pan and zoom directly on the map.</div>`
        : p.canvasGlobe
          ? `<div class="prop-head">2D globe (fallback)</div><div class="hint">WebGL is unavailable, so MissionViz is using the interactive canvas globe. Drag to rotate, use the wheel to zoom, and double-click to reset. You can still use the timeline and settings.</div>`
          : `<div class="prop-head">3D view</div><div class="hint">The 3D renderer is unavailable. You can still use the timeline and settings, or drag a topic here to create a plot.</div>`;
      return;
    }
    // the globe's own settings: camera modes + export image + camera reset
    // (base map / terrain / buildings live in the general settings)
    el.innerHTML =
      `<div class="prop-head">3D view</div>` +
      cameraHtml(p) +
      new PlottingTool(p).viewOptionsHtml(p) +
      new PlottingTool(p).eventTreeHtml(p) +
      `<div class="prop-row"><span class="k">camera</span><button class="mini" id="mv-reset-cam" title="reset all cameras">Reset cameras</button></div>`;
    wireCamera(el, p);
    new PlottingTool(p).wireViewOptions(el, p);
    new PlottingTool(p).wireEventTree(el, p);
    el.querySelector("#mv-reset-cam").addEventListener("click", () => {
      globePanes().forEach((g) => {
        g.viewer.trackedEntity = undefined;
        g.camMode = "follow";
        g.camLookAt = null;
        if (g.camRot) g.camRot.on = false;
        g.syncCamBtns && g.syncCamBtns();
        frameAllTracks(g.viewer);
      });
    });
  }
}

export { frameAllTracks, frameIsometric, initGlobeInto, drawNED, addGraticule, setGraticule, applyBaseMapToPane, setBaseMap, setTerrain, loadBuildings, setBuildings, LAYER_STYLE, createOverlay, setInfoLayer, updateInfoLayers, applyThemeToViewer, updateLabelOverlay, eventCartesian };
