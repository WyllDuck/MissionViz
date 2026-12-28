/* global Cesium */
// shared state + small helpers used by every module
import { isPositionTopic, positionTopic } from "./trajectory.js";
import { eventKey, visibleEvents } from "./labelarrow.js";
let paneSeq = 1;
export function nextPaneId() { return paneSeq++; }
const PALETTE = ["#ff9500", "#ff3b30", "#af52de", "#5e5ce6", "#32d74b", "#64d2ff"];
const MODEL_SCALE = 100; // exaggeration so part models are visible when following
const TERRAIN_URL =
  "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer";
const state = {
  rec: null, epoch: null, parts: {}, partProps: {},
  dragging: false, theme: "light", themePref: "system", started: false,
  panes: [], cols: 1, rows: 1,
  master: null, tickHandler: null, fallbackClock: null, fallbackTimer: null, currentT: 0,
  playing: true, // intended Play/Pause state, preserved across pane rebuilds and bag reloads
  selection: new Set(), follow: true,
  tView: { t0: 0, t1: 600 }, timeDrag: null, timeSel: null, selDrag: null,
  mode: localStorage.getItem("mviz-mode") || "loop", rate: 20,
  pinned: new Set(JSON.parse(localStorage.getItem("mviz-pins") || "[]")),
  overrides: JSON.parse(localStorage.getItem("mviz-props") || "{}"),
  contracted: new Set(JSON.parse(localStorage.getItem("mviz-collapsed") || "[]")),
  partVis: {},
  showGraticule: true, terrainOn: false,
  selected: null, // { kind: 'part'|'topic', partId, topicName? }
  messageSel: null, // exactly one timeline ROS message: {partId, topicName, t, index}
  topicSel: new Set(), // multi-selected topic keys (partId|topicName) — circle indicators in the timebar
  topicSelAnchor: null, // last clicked topic key, anchor for shift-range selection
  showSidebar: localStorage.getItem("mviz-sidebar") !== "0",
  showTimeline: true,
  compactTL: localStorage.getItem("mviz-compact") === "1",
  baseMap: localStorage.getItem("mviz-basemap") || "osm", // "osm" | "sat" | "bare"
  buildingsOn: localStorage.getItem("mviz-buildings") === "1", // 3D buildings from OSM
  density: parseInt(localStorage.getItem("mviz-density") || "1", 10) || 1, // timeline dot stride
  trace: {}, // partId -> bool (show the part's track on the globe; default true)
  infoLayers: JSON.parse(localStorage.getItem("mviz-layers") || "{}"), // topicKey -> bool
  // events bar: sublevel per event kind, ordered (drag&drop), shape+color per kind
  evOrder: JSON.parse(localStorage.getItem("mviz-evorder") || "[]"), // kind[]
  evStyle: JSON.parse(localStorage.getItem("mviz-evstyle") || "{}"), // kind -> {shape, color}
  evCollapsed: false,
  segCollapsed: false,
  // dragged label offsets on the globe overlay: "part:<id>" / "ev:<key>" -> {dx, dy} px
  labelOff: JSON.parse(localStorage.getItem("mviz-labeloff") || "{}"),
  nedMode: localStorage.getItem("mviz-ned") || "ned", // "ned" | "enu" | "ecef"
  selPane: null, // pane selected for the inspector (plot settings)
  hudTopics: JSON.parse(localStorage.getItem("mviz-hud") || "[]"), // topicKeys stacked in the HUD box
  hudExpanded: new Set(), // HUD rows expanded to show every component (multi-line)
  autoRefresh: localStorage.getItem("mviz-autorefresh") === "1", // automatically reload data when the .bag changes on disk
  bagStatus: "current", bagStatusMessage: "Displayed data matches the ROS bag",
  // view tabs: each tab = { name, color, panes: [...] }; state.panes IS the active tab's array
  tabs: [],
  activeTab: 0,
  search: localStorage.getItem("mviz-search") || "", // topic filter in the TIME row's search bar
  // inspector: which settings the right panel shows — { kind: "general"|"tab"|"time"|"part"|"topic"|"message"|"pane", ... }
  // set by selection clicks (Settings menu / tab / TIME row / part / topic / pane header); settings.js only dispatches
  inspector: { kind: "general" },
};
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
  if (!topic || topic.type !== "scalar" || !topic.series) return false;
  const v = topic.series.v || [];
  if (!v.length || !v.every((x) => typeof x === "number" && Number.isFinite(x))) return false;
  const s = new Set(v);
  const binary = s.size <= 2 && [...s].every((x) => x === 0 || x === 1);
  return !binary;
}
// best-effort dtype of a topic: position / quaternion / float / int / bool /
// text / image / sound ... (future topic types pass through)
function topicDtype(topic) {
  if (!topic) return "unknown";
  if (topic.type === "matrix") return "matrix";
  if (isPositionTopic(topic)) return "position";
  if (topic.intrinsic && topic.type === "relative_state") return "position";
  if (topic.type === "quaternion" || topic.type === "relative_state") return "quaternion";
  if (["text", "image", "sound", "video", "blob"].includes(topic.type)) return topic.type;
  const v = (topic.series && topic.series.v) || [];
  if (v.length && v.every((x) => typeof x === "string")) return "text";
  if (v.length && v.every((x) => Number.isInteger(x))) {
    const s = new Set(v);
    return s.size <= 2 && [...s].every((x) => x === 0 || x === 1) ? "bool" : "int";
  }
  return "float";
}
const DTYPE_STYLE = {
  float: ["#5e5ce6", "ƒ"], int: ["#2563eb", "#"], bool: ["#ff9500", "0/1"],
  text: ["#6b7280", "T"], image: ["#af52de", "▣"], sound: ["#32d74b", "♪"],
  video: ["#ff3b30", "▶"], blob: ["#8a919c", "⬢"], position: ["#dc2626", "◎"],
  quaternion: ["#0a84ff", "Q"], matrix: ["#0891b2", "▦"], unknown: ["#8a919c", "?"],
};
// small colored badge with a letter, shown in the timebar's left column
function typeIcon(dtype) {
  const [color, letter] = DTYPE_STYLE[dtype] || DTYPE_STYLE.unknown;
  return `<svg viewBox="0 0 16 16" width="13" height="13"><rect x="0.5" y="0.5" width="15" height="15" rx="3.5" fill="${color}"/><text x="8" y="11.5" text-anchor="middle" font-size="9" font-weight="700" fill="#fff" font-family="sans-serif">${letter}</text></svg>`;
}

// Matrix topics use std_msgs/Float64MultiArray. Each v[i] is a 2-D row-major
// array; optional per-sample labels come from MultiArrayLayout.dim.
function matrixSampleAt(topic, t) {
  const s = topic?.series;
  const i = sampleIndexAt(topic, t);
  if (!s || i < 0) return null;
  const value = Array.isArray(s.v?.[i]) ? s.v[i] : [];
  return {
    index: i,
    value,
    rowLabels: s.row_labels?.[i] || [],
    columnLabels: s.column_labels?.[i] || [],
  };
}
function matrixNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? String(Number(n.toFixed(6))) : String(value ?? "");
}
function matrixInline(value) {
  return `[${(value || []).map((row) => `[${(row || []).map(matrixNumber).join(", ")}]`).join(", ")}]`;
}

// value of a topic at time t as display lines [{name, value, unit}].
// Complex variables (position_lla, quaternion) produce one line per component.
function topicValueLines(topic, t, key) {
  const s = topic && topic.series;
  if (!s || !s.t || !s.t.length) return [{ name: topic ? topic.name : "?", value: "—", unit: "" }];
  const nearest = () => {
    const arr = s.t;
    let lo = 0, hi = arr.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (arr[m] <= t) lo = m; else hi = m;
    }
    return Math.abs(arr[lo] - t) <= Math.abs(arr[hi] - t) ? lo : hi;
  };
  if (topic.type === "matrix") {
    const sample = matrixSampleAt(topic, t);
    if (!sample) return [{ name: topic.name, value: "—", unit: "" }];
    const rows = sample.value.length;
    const cols = rows ? Math.max(...sample.value.map((row) => row?.length || 0)) : 0;
    return [
      { name: "matrix", value: `${rows}×${cols}`, unit: topicUnitsStr(topic, key) || "" },
      ...sample.value.map((row, i) => ({
        name: sample.rowLabels[i] || `row ${i + 1}`,
        value: (row || []).map(matrixNumber).join(", "),
        unit: "",
      })),
    ];
  }
  if (topic.type === "ephemeris") {
    const i = nearest();
    const p = s.position[i], v = s.velocity[i];
    return [
      { name: "position", value: p.map((x) => x.toFixed(3)).join(", "), unit: "m ECEF" },
      { name: "velocity", value: v.map((x) => x.toFixed(3)).join(", "), unit: "m/s" },
      { name: "frame", value: `${s.frame_id[i] || "ecef"} · ${s.object_id[i] || ""}`, unit: "" },
    ];
  }
  if (topic.type === "relative_state") {
    const i = nearest();
    const p = s.position[i], q = s.orientation[i];
    return [
      { name: "TF", value: `${s.reference_id[i]} → ${s.target_id[i]}`, unit: Number(s.frame_type[i]) === 0 ? "RIC" : "BODY" },
      { name: "position", value: p.map((x) => x.toFixed(3)).join(", "), unit: "m local" },
      { name: "orientation", value: q.map((x) => x.toFixed(4)).join(", "), unit: "w,x,y,z" },
    ];
  }
  if (topic.type === "position_lla") {
    const i = nearest();
    return [
      { name: "lat", value: s.lat[i].toFixed(4), unit: "deg" },
      { name: "lon", value: s.lon[i].toFixed(4), unit: "deg" },
      { name: "alt", value: (s.alt[i] / 1000).toFixed(2), unit: "km" },
    ];
  }
  if (topic.type === "quaternion") {
    const i = nearest();
    const names = ["w", "x", "y", "z"];
    return s.q[i].map((x, k) => ({ name: names[k], value: x.toFixed(4), unit: "1" }));
  }
  const i = sampleIndexAt(topic, t);
  if (i < 0) return [{ name: topic.name, value: "—", unit: "" }];
  const v = s.v[i];
  const unit = topicUnitsStr(topic, key) || "";
  if (typeof v === "string") return [{ name: topic.name, value: v, unit }];
  return [{ name: topic.name, value: v.toFixed(2), unit }];
}

// sample a scalar topic at time t. Sparse/step topics ("interp": "step" or
// "const": true) hold their last value (a sample is emitted only when the
// value changes); others use the nearest sample.
function sampleIndexAt(topic, t) {
  const arr = (topic && topic.series && topic.series.t) || [];
  if (!arr.length) return -1;
  if (topic.interp === "step" || topic.const) {
    if (arr[arr.length - 1] <= t) return arr.length - 1;
    let lo = 0, hi = arr.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (arr[m] <= t) lo = m; else hi = m;
    }
    return lo;
  }
  let lo = 0, hi = arr.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= t) lo = m; else hi = m;
  }
  return Math.abs(arr[lo] - t) <= Math.abs(arr[hi] - t) ? lo : hi;
}
function sampleScalar(topic, t) {
  const i = sampleIndexAt(topic, t);
  return i < 0 || !topic.series ? undefined : topic.series.v[i];
}

function globePanes() {
  return state.panes.filter((p) => p.type === "globe" && p.viewer);
}
function curTab() {
  return state.tabs[state.activeTab];
}
function findPart(partId) {
  return state.rec.parts.find((x) => x.id === partId);
}
function findTopic(partId, name) {
  const p = findPart(partId);
  return p && p.topics.find((t) => t.name === name);
}
// Time-varying subscriptions (/mviz/objects/<id>/topics): the catalog carries
// one FULL topic-path list per recorded change (part.connections = {t, topics}).
// Returns the index of the active record at time t (-1 = before the first
// record, i.e. no subscriptions), or -2 when the part has no subscription
// history at all (everything always active — older/hand-written catalogs).
function subscriptionIndexAt(part, t) {
  const conn = part.connections;
  if (!conn || !conn.t || !conn.t.length) return -2;
  // Latest record at or before t (records are normally time-ordered; scan
  // fully so a hand-written unsorted history still resolves deterministically:
  // largest record time wins, later index breaks ties).
  let idx = -1;
  for (let i = 0; i < conn.t.length; i++) {
    if (conn.t[i] <= t && (idx === -1 || conn.t[i] >= conn.t[idx])) idx = i;
  }
  return idx;
}
// The active subscription path set at time t; null when there is no history.
function activeTopicPaths(part, t) {
  const idx = subscriptionIndexAt(part, t);
  if (idx === -2) return null;
  return new Set(idx >= 0 ? part.connections.topics[idx] : []);
}
// Display name of a topic entry: the short label when the adapter provided one
// (topic.name is the full path identity in schema 3.0), else the name itself.
function topicLabel(t) {
  return (t && (t.label || t.name)) || "?";
}
// Display label for a stored (partId, topicName) reference (pane series, pins,
// HUD, exports): resolves to the topic's label, falls back to the raw ref.
function topicRefLabel(partId, name) {
  const t = findTopic(partId, name);
  return t ? topicLabel(t) : `${partId}/${name}`;
}
// Display label for a stored pane-series/axis ref {partId, topicName, comp?}.
function refLabel(ref) {
  if (!ref) return "?";
  return topicRefLabel(ref.partId, ref.topicName) + (ref.comp ? ":" + ref.comp : "");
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

function topicKey(partId, name) {
  return partId + "|" + name;
}
// all topic keys in timeline order (parts in recording order, topics in part order)
function allTopicKeys() {
  const out = [];
  for (const p of state.rec.parts) for (const t of p.topics) out.push(topicKey(p.id, t.name));
  return out;
}
function splitTopicKey(key) {
  const i = key.indexOf("|");
  return { part: key.slice(0, i), topic: key.slice(i + 1) };
}
function hexToRgba(hex, a) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function partColor(partId) {
  return state.overrides[partId]?.color || state.parts[partId]?.color || "#2563eb";
}
// Display color of an object's 3D geometry (CSS string): an explicit user
// color override wins, then the geometry marker's own color, then the palette.
// Tracks/markers keep the palette color (partColor); only model materials use
// this. Lazy Cesium-free string so it is safe at module top level.
function partDisplayColor(part) {
  if (!part) return "#2563eb";
  const hex = state.overrides[part.id]?.color;
  if (hex) return hex;
  const c = part.geometry?.color;
  if (c && c.length >= 3) {
    const a = c.length > 3 ? c[3] : 1;
    return `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;
  }
  return partColor(part.id);
}
function topicColor(partId, name) {
  return state.overrides[topicKey(partId, name)]?.color || partColor(partId);
}
function topicUnitsStr(topic, key) {
  const u = key && state.overrides[key]?.units;
  if (u) return u;
  return Array.isArray(topic.units) ? topic.units.join(",") : topic.units;
}
function topicValueAt(topic, t, key) {
  const s = topic && topic.series;
  if (!s || !s.t || !s.t.length) return "—";
  const arr = s.t;
  const i = (topic.type === "scalar" || topic.type === "matrix" || topic.const) ? sampleIndexAt(topic, t) : (() => {
    let lo = 0, hi = arr.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (arr[m] <= t) lo = m; else hi = m;
    }
    return Math.abs(arr[lo] - t) <= Math.abs(arr[hi] - t) ? lo : hi;
  })();
  if (i < 0) return "—";
  if (topic.type === "matrix") {
    const sample = matrixSampleAt(topic, t);
    const rows = sample?.value.length || 0;
    const cols = rows ? Math.max(...sample.value.map((row) => row?.length || 0)) : 0;
    return `${rows}×${cols} ${matrixInline(sample?.value)} ${topicUnitsStr(topic, key) || ""}`.trim();
  }
  if (topic.type === "ephemeris") {
    const p = s.position[i], v = s.velocity[i];
    const speed = Math.hypot(v[0], v[1], v[2]);
    return `ECEF [${p.map((x) => x.toFixed(2)).join(", ")}] m · |v| ${speed.toFixed(2)} m/s`;
  }
  if (topic.type === "relative_state") {
    const p = s.position[i];
    return `${s.reference_id[i]} → ${s.target_id[i]} · [${p.map((x) => x.toFixed(3)).join(", ")}] m local`;
  }
  if (topic.type === "position_lla") {
    return `lat ${s.lat[i].toFixed(4)}°, lon ${s.lon[i].toFixed(4)}°, alt ${(s.alt[i] / 1000).toFixed(1)} km`;
  }
  if (topic.type === "quaternion") {
    return `q=[${s.q[i].map((x) => x.toFixed(3)).join(",")}] (w,x,y,z)`;
  }
  const v = s.v[i];
  if (typeof v === "string") return v; // text topics
  return `${v.toFixed(2)} ${topicUnitsStr(topic, key)}`;
}

function enuAxes(pos) {
  const m = Cesium.Transforms.eastNorthUpToFixedFrame(pos);
  return {
    east: Cesium.Matrix3.getColumn(m, 0, new Cesium.Cartesian3()),
    north: Cesium.Matrix3.getColumn(m, 1, new Cesium.Cartesian3()),
    up: Cesium.Matrix3.getColumn(m, 2, new Cesium.Cartesian3()),
  };
}

// a part's body-frame quaternion at time t, clamped to the topic's
// [t_start, t_end] so dead/not-yet-born parts freeze at the nearest
// sample instead of returning nothing. null when the part has no attitude
// (quaternion) topic. Schema 3.0: attitude topics are connected topics of
// type "quaternion" (e.g. /attitude/<id>), found by type — not by name.
function partTFQuat(partId, t) {
  const part = findPart(partId);
  const tf = part && part.topics.find((x) => x.type === "quaternion" && x.series && x.series.q && x.series.t && x.series.t.length);
  if (!tf) return null;
  const arr = tf.series.t;
  const tc = Math.max(tf.t_start ?? arr[0], Math.min(tf.t_end ?? arr[arr.length - 1], t));
  let lo = 0, hi = arr.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= tc) lo = m; else hi = m;
  }
  const i = Math.abs(arr[lo] - tc) <= Math.abs(arr[hi] - tc) ? lo : hi;
  const q = tf.series.q[i]; // series rows are [w,x,y,z]; Cesium.Quaternion is (x,y,z,w)
  return new Cesium.Quaternion(q[1], q[2], q[3], q[0]);
}

// Absolute body attitude (ECEF quaternion) at time t from the object's
// INTRINSIC ephemeris attitude — EphemerisSample.orientation carried by the
// snapshots (virtual /mviz/objects/<id>/position series): body frame relative
// to the ephemeris `frame`, converted to ECEF for ICRF/TEME with the same
// time-dependent Earth-orientation matrices used for positions. Sampled with
// the same clamp-to-lifetime + nearest-sample convention as partTFQuat.
// null when the object has no intrinsic attitude — callers then fall back to
// their legacy ENU∘attitude-topic path. Relative-position objects are
// excluded: their RelativeState orientation lives in the parent frame, and
// the TF graph supplies their absolute attitude.
function partAbsoluteQuat(partId, t) {
  const part = findPart(partId);
  const pos = part && positionTopic(part);
  if (!pos || pos.type !== "ephemeris" || !pos.series ||
      !pos.series.orientation || !pos.series.orientation.length) return null;
  const s = pos.series;
  const arr = s.t;
  const tc = Math.max(pos.t_start ?? arr[0], Math.min(pos.t_end ?? arr[arr.length - 1], t));
  let lo = 0, hi = arr.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= tc) lo = m; else hi = m;
  }
  const i = Math.abs(arr[lo] - tc) <= Math.abs(arr[hi] - tc) ? lo : hi;
  const row = s.orientation[i]; // [w,x,y,z] -> Cesium (x,y,z,w)
  let q = new Cesium.Quaternion(row[1], row[2], row[3], row[0]);
  const frame = Number(s.frame ? s.frame[i] : 1);
  if (frame === 0 || frame === 2) {
    const jd = Cesium.JulianDate.addSeconds(state.epoch, arr[i], new Cesium.JulianDate());
    const conv = frame === 0 ? Cesium.Transforms.computeIcrfToFixedMatrix
      : Cesium.Transforms.computeTemeToFixedMatrix;
    const m = conv ? conv.call(Cesium.Transforms, jd) : null;
    if (m) {
      const qm = Cesium.Quaternion.fromRotationMatrix(m, new Cesium.Quaternion());
      q = Cesium.Quaternion.multiply(qm, q, new Cesium.Quaternion());
    }
  }
  return Cesium.Quaternion.normalize(q, new Cesium.Quaternion());
}


export function saveLabelOff() {
  localStorage.setItem("mviz-labeloff", JSON.stringify(state.labelOff));
}

export { PALETTE, MODEL_SCALE, TERRAIN_URL, state, SHAPES, polyPoints, shapeSVG, showHint, isNumericTopic, sampleScalar, sampleIndexAt, topicDtype, typeIcon, topicValueLines, matrixSampleAt, matrixInline, globePanes, curTab, findPart, findTopic, topicLabel, topicRefLabel, refLabel, assignColors, cssVar, brighten, topicKey, allTopicKeys, splitTopicKey, hexToRgba, partColor, partDisplayColor, topicColor, topicUnitsStr, enuAxes, topicValueAt, partTFQuat, partAbsoluteQuat, isPositionTopic, positionTopic, eventKey, visibleEvents, subscriptionIndexAt, activeTopicPaths };
