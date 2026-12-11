import { state, MODEL_SCALE, TERRAIN_URL, partColor, enuAxes, cssVar, findTopic, showHint, globePanes } from './state.js';
import { applyEntityVisibility, setHoverPart, wireHover, selectionPoints, avgOf } from './selection.js';
import { refreshMapPills } from './settings.js';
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

export { frameAllTracks, initGlobeInto, drawNED, addGraticule, setGraticule, applyBaseMapToPane, setBaseMap, setTerrain, LAYER_STYLE, createOverlay, setInfoLayer, updateInfoLayers, applyThemeToViewer };
