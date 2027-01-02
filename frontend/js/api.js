// api.js — the ONLY module that talks to the backend server. Every other module
// (timebar, plotting tools via PlottingTool, watch/reload, toolbar, menubar)
// imports its data functions from here, so there is a single import path.
//
// Endpoints used:
//   GET  /api/recording                      typed topic catalog (JSON, no series)
//   GET  /api/topics/<path>?t0&t1&max_points windowed series, binary column envelope
//   GET  /api/topic-text/<path>              full undecimated ROS message text
//   GET  /api/topic-message/<path>?t=<s>     one complete ROS message
//   GET  /api/meta                           recording summary
//   GET  /api/recording/bag                  download the current .bag
//   POST /api/recording?filename=x.bag       upload a .bag (raw body)
//   POST /api/reload                         re-read the bag from disk + diff
//   GET  /api/watch                          SSE stream of bag-change events
/* global Cesium */
import { state } from "./state.js";
import { ecefToLla, vectorRows, quaternionRows, metadataArray } from "./trajectory.js";

const DTYPE = { f8: Float64Array, f4: Float32Array, i4: Int32Array, u1: Uint8Array };
let watchSource = null;
let watchPageHideWired = false;

// ---------------- catalog / meta ----------------

// Schema 3.0-bag catalog adapter. The server catalog is object-based: a FLAT
// topic list (free-form paths) plus objects whose "topics" are connected topic
// paths (a path may appear under several objects). The frontend model stays
// part-shaped so the existing timeline/plot/globe machinery keeps working:
//   rec.parts        = catalog objects (object tree via parent)
//   part.topics      = [intrinsic position segment topics..., ...connected topics]
//   topic.name       = FULL PATH (unique identity within the object; keys)
//   topic.label      = display name (rendered in rows/legends/titles)
//   topic.path       = full path (API fetches)
// The intrinsic main-TF topics (module-generated stored topics under
// /mviz/tf/<id>[/n], linked from the object via TFRef records) come FIRST so
// positionTopic() prefers them over any connected ephemeris topic. An object
// whose position kind / reference frame changes mid-recording has one
// intrinsic topic per segment (objects[].tf_segments); single-segment objects
// keep exactly the previous single-topic shape. Sub-TF frames (generated
// topics /mviz/tf/<name> with no object of their own) arrive as ordinary
// connected topics and are listed in part.sub_tfs for globe drawing.
export function adaptCatalog(cat) {
  const byPath = new Map((cat.topics || []).map((t) => [t.path, t]));
  const parts = (cat.objects || []).map((o) => {
    const topics = [];
    const segs = Array.isArray(o.tf_segments) ? o.tf_segments : [];
    if (segs.length) {
      for (const s of segs) {
        topics.push({
          name: s.topic, label: s.label || "main tf", path: s.topic,
          type: s.kind,
          ros_type: s.kind === "ephemeris"
            ? "missionviz_msgs/EphemerisSample" : "missionviz_msgs/RelativeState",
          units: "", frame: "",
          t_start: s.t0, t_end: s.t1,
          const: false, interp: "", max_points: 0, intrinsic: true,
        });
      }
    } else if (o.tf_topic) {
      topics.push({
        name: o.tf_topic, label: "main tf", path: o.tf_topic,
        type: o.tf_type,
        ros_type: o.tf_type === "ephemeris"
          ? "missionviz_msgs/EphemerisSample" : "missionviz_msgs/RelativeState",
        units: "", frame: "",
        t_start: o.tf_t_start ?? o.born,
        t_end: o.tf_t_end ?? o.died ?? cat.duration_s,
        const: false, interp: "", max_points: 0, intrinsic: true,
      });
    }
    for (const path of o.topics || []) {
      const t = byPath.get(path);
      if (!t) continue; // unknown paths are reported in parse_errors server-side
      topics.push({ ...t, name: t.path, label: t.name || t.path });
    }
    return {
      id: o.id, label: o.label, parent: o.parent, born: o.born, died: o.died,
      state: o.state, abstract: !!o.abstract, geometry: o.geometry || null,
      tfTopic: o.tf_topic || null, connections: o.connections || null,
      tf_type: o.tf_type ?? null,
      tf_t_start: o.tf_t_start ?? null,
      tf_t_end: o.tf_t_end ?? null,
      tf_segments: segs,
      sub_tfs: Array.isArray(o.sub_tfs) ? o.sub_tfs : null,
      idle: o.idle || null,   // [[t1, t2], ...] idle periods (alive, not drawn)
      topics,
    };
  });
  return { ...cat, parts };
}

export async function fetchCatalog() {
  const res = await fetch("/api/recording");
  if (!res.ok) throw new Error("catalog: HTTP " + res.status);
  return adaptCatalog(await res.json());
}

export async function fetchMeta() {
  const res = await fetch("/api/meta");
  if (!res.ok) throw new Error("meta: HTTP " + res.status);
  return res.json();
}

async function fetchRawTopic(kind, path, suffix = "") {
  const clean = String(path).replace(/^\/+/, "");
  const res = await fetch(`/api/${kind}/${clean}${suffix}`);
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try { detail = (await res.json()).detail || detail; } catch { /* not JSON */ }
    throw new Error(`${kind} ${clean}: ${detail}`);
  }
  return res.json();
}

// Full topic text is deliberately separate from loadSeries(): it is undecimated
// and includes every nested ROS field, not only the browser's plot columns.
export async function fetchTopicText(path) {
  return fetchRawTopic("topic-text", path);
}

// Exact bag-time lookup for the single message selected by a timeline dot.
export async function fetchTopicMessage(path, t) {
  const value = Number(t);
  if (!Number.isFinite(value)) throw new Error(`topic-message ${path}: invalid time ${t}`);
  return fetchRawTopic("topic-message", path, `?t=${encodeURIComponent(value)}`);
}

// ---------------- topic series (binary envelope -> typed arrays -> series shape) ----------------

let warnedFrameFallback = false;
function deriveEphemerisLla(series, epoch) {
  const epochJd = typeof epoch === "string" ? Cesium.JulianDate.fromIso8601(epoch) : (epoch || state.epoch);
  const n = series.t.length;
  series.lat = new Array(n);
  series.lon = new Array(n);
  series.alt = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = series.position[i];
    const frame = Number(series.frame[i] ?? 1);
    if (frame === 1) {
      const lla = ecefToLla(p[0], p[1], p[2]);
      series.lat[i] = lla.lat; series.lon[i] = lla.lon; series.alt[i] = lla.alt;
      continue;
    }
    // ICRF (0) and TEME (2) need the time-dependent Earth-orientation rotation.
    // Cesium supplies it; never silently treat an inertial vector as ECEF.
    let cartesian = new Cesium.Cartesian3(p[0], p[1], p[2]);
    const jd = Cesium.JulianDate.addSeconds(epochJd, series.t[i], new Cesium.JulianDate());
    const convert = frame === 0
      ? Cesium.Transforms.computeIcrfToFixedMatrix
      : frame === 2 ? Cesium.Transforms.computeTemeToFixedMatrix : null;
    const matrix = convert ? convert.call(Cesium.Transforms, jd) : null;
    if (matrix) {
      cartesian = Cesium.Matrix3.multiplyByVector(matrix, cartesian, new Cesium.Cartesian3());
      const carto = Cesium.Cartographic.fromCartesian(cartesian);
      series.lat[i] = Cesium.Math.toDegrees(carto.latitude);
      series.lon[i] = Cesium.Math.toDegrees(carto.longitude);
      series.alt[i] = carto.height;
    } else {
      // Old Cesium builds without the TEME helper still get a usable compatibility
      // view, but the limitation is explicit rather than a silent precision claim.
      const lla = ecefToLla(p[0], p[1], p[2]);
      series.lat[i] = lla.lat; series.lon[i] = lla.lon; series.alt[i] = lla.alt;
      if (!warnedFrameFallback) {
        warnedFrameFallback = true;
        console.warn("Cesium frame conversion unavailable; inertial ephemeris compatibility LLA is approximate");
      }
    }
  }
}

function normalizeComplexSeries(rosType, cols, epoch) {
  const n = cols.t?.length || 0;
  if (rosType === "missionviz_msgs/EphemerisSample") {
    cols.position = vectorRows(cols.x, cols.y, cols.z);
    cols.velocity = vectorRows(cols.vx, cols.vy, cols.vz);
    cols.acceleration = vectorRows(cols.ax, cols.ay, cols.az);
    cols.orientation = quaternionRows(cols.qw, cols.qx, cols.qy, cols.qz);
    cols.angular_velocity = vectorRows(cols.wx, cols.wy, cols.wz);
    cols.covariance = Array.from({ length: n }, (_, i) =>
      Array.from({ length: 36 }, (_, j) => cols[`cov${j}`]?.[i] ?? 0));
    cols.frame = metadataArray(cols.frame, n, 1);
    cols.time_system = metadataArray(cols.time_system, n, 0);
    for (const key of ["frame_id", "center_body", "propagator", "object_id"])
      cols[key] = metadataArray(cols[key], n, "");
    for (const key of ["x", "y", "z", "vx", "vy", "vz", "ax", "ay", "az",
      "qw", "qx", "qy", "qz", "wx", "wy", "wz",
      ...Array.from({ length: 36 }, (_, j) => `cov${j}`)])
      delete cols[key];
    deriveEphemerisLla(cols, epoch);
  } else if (rosType === "missionviz_msgs/RelativeState") {
    cols.position = vectorRows(cols.px, cols.py, cols.pz);
    cols.velocity = vectorRows(cols.vx, cols.vy, cols.vz);
    cols.orientation = quaternionRows(cols.qw, cols.qx, cols.qy, cols.qz);
    cols.angular_velocity = vectorRows(cols.wx, cols.wy, cols.wz);
    cols.covariance = Array.from({ length: n }, (_, i) =>
      Array.from({ length: 36 }, (_, j) => cols[`cov${j}`]?.[i] ?? 0));
    cols.frame_type = metadataArray(cols.frame_type, n, 0);
    for (const key of ["frame_id", "reference_id", "target_id"])
      cols[key] = metadataArray(cols[key], n, "");
    for (const key of ["px", "py", "pz", "vx", "vy", "vz", "qw", "qx", "qy", "qz", "wx", "wy", "wz", ...Array.from({ length: 36 }, (_, j) => `cov${j}`)])
      delete cols[key];
  }
  return cols;
}

export async function loadSeries(topic, dur, epoch) {
  if (topic.series) return;
  dur = dur ?? state.rec.duration_s;
  const mp = topic.max_points || 2000;
  const res = await fetch(
    `/api/topics/${topic.path.replace(/^\/+/, "")}?t0=0&t1=${dur}&max_points=${mp}`
  );
  if (!res.ok) throw new Error(`topic ${topic.path}: HTTP ${res.status}`);
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const series = (await res.json()).series;
    // Complex types normally use the binary + string_columns envelope. Accept a
    // flat JSON envelope too, but leave an already-nested series untouched.
    topic.series = series && (series.x || series.px)
      ? normalizeComplexSeries(topic.ros_type, series, epoch)
      : series;
    return;
  }
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  const hlen = dv.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hlen)));
  if (Number(header.wire_version || 1) > 2)
    throw new Error(`topic ${topic.path}: unsupported wire version ${header.wire_version}`);
  const base = 4 + hlen;
  const cols = {};
  for (const c of header.columns) {
    const Ctor = DTYPE[c.dtype];
    if (!Ctor) throw new Error(`topic ${topic.path}: unsupported wire dtype ${c.dtype}`);
    cols[c.name] = Array.from(new Ctor(buf.slice(base + c.offset, base + c.offset + c.bytes)));
  }
  for (const [name, values] of Object.entries(header.string_columns || {})) cols[name] = values;
  if (header.ros_type === "geometry_msgs/QuaternionStamped") {
    // wire columns are w,x,y,z — the app expects series.q rows [w,x,y,z]
    cols.q = cols.t.map((_, i) => [cols.w[i], cols.x[i], cols.y[i], cols.z[i]]);
    delete cols.w;
    delete cols.x;
    delete cols.y;
    delete cols.z;
  }
  topic.series = normalizeComplexSeries(header.ros_type, cols, epoch);
}

// Fetch every topic's full series once (server-decimated to each topic's
// max_points), a few in parallel. Recordings are immutable, so the HTTP cache
// (ETag) makes reloads free. Shared topics (one path connected to several
// objects) are fetched ONCE per path and the series is shared by all entries.
// Returns the count of failed topic entries.
export async function loadAllSeries(rec) {
  const byPath = new Map();
  for (const p of rec.parts) for (const t of p.topics) {
    if (!byPath.has(t.path)) byPath.set(t.path, []);
    byPath.get(t.path).push(t);
  }
  const groups = [...byPath.values()];
  const CHUNK = 8;
  for (let i = 0; i < groups.length; i += CHUNK) {
    await Promise.all(
      groups.slice(i, i + CHUNK).map((group) =>
        loadSeries(group[0], rec.duration_s, rec.epoch)
          .then(() => { for (const t of group) t.series = group[0].series; })
          .catch((e) => console.error(e)))
    );
  }
  let failed = 0;
  for (const group of groups) if (!group[0].series) failed += group.length;
  return failed;
}

// ---------------- reload / watch / upload / download ----------------

// POST /api/reload — force re-read of the active .bag from disk; returns the diff
export async function reloadBag() {
  const r = await fetch("/api/reload", { method: "POST" });
  if (!r.ok) throw new Error("reload: HTTP " + r.status);
  return r.json();
}

// GET /api/watch — SSE stream; calls cb(diff) on every `bag` event. Returns the EventSource.
export function watchBag(cb) {
  if (watchSource) watchSource.close();
  const es = new EventSource("/api/watch");
  watchSource = es;
  es.addEventListener("bag", (ev) => {
    try { cb(JSON.parse(ev.data)); } catch { /* ignore malformed events */ }
  });
  es.onerror = () => { /* EventSource retries by itself */ };
  if (!watchPageHideWired) {
    window.addEventListener("pagehide", () => {
      watchSource?.close();
      watchSource = null;
    }, { once: true });
    watchPageHideWired = true;
  }
  return es;
}

// POST /api/recording?filename=x.bag — raw-body .bag upload; returns the new meta
export async function uploadBag(file) {
  const r = await fetch("/api/recording?filename=" + encodeURIComponent(file.name), {
    method: "POST",
    body: file,
  });
  if (!r.ok) {
    let detail = "HTTP " + r.status;
    try { detail = (await r.json()).detail; } catch { /* not JSON */ }
    throw new Error(detail);
  }
  return r.json();
}

// trigger a browser download of the current .bag
export function downloadBag() {
  const a = document.createElement("a");
  a.href = "/api/recording/bag";
  a.download = "recording.bag";
  a.click();
}
