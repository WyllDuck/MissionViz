// api.js — the ONLY module that talks to the backend server. Every other module
// (timebar, plotting tools via PlottingTool, watch/reload, toolbar, menubar)
// imports its data functions from here, so there is a single import path.
//
// Endpoints used:
//   GET  /api/recording                      typed topic catalog (JSON, no series)
//   GET  /api/topics/<path>?t0&t1&max_points windowed series, binary column envelope
//   GET  /api/meta                           recording summary
//   GET  /api/recording/bag                  download the current .bag
//   POST /api/recording?filename=x.bag       upload a .bag (raw body)
//   POST /api/reload                         re-read the bag from disk + diff
//   GET  /api/watch                          SSE stream of bag-change events
import { state } from "./state.js";

const DTYPE = { f8: Float64Array, f4: Float32Array, i4: Int32Array, u1: Uint8Array };
let watchSource = null;
let watchPageHideWired = false;

// ---------------- catalog / meta ----------------

export async function fetchCatalog() {
  const res = await fetch("/api/recording");
  if (!res.ok) throw new Error("catalog: HTTP " + res.status);
  return res.json();
}

export async function fetchMeta() {
  const res = await fetch("/api/meta");
  if (!res.ok) throw new Error("meta: HTTP " + res.status);
  return res.json();
}

// ---------------- topic series (binary envelope -> typed arrays -> series shape) ----------------

export async function loadSeries(topic, dur) {
  if (topic.series) return;
  dur = dur ?? state.rec.duration_s;
  const mp = topic.max_points || 2000;
  const res = await fetch(
    `/api/topics/${topic.path.replace(/^\/+/, "")}?t0=0&t1=${dur}&max_points=${mp}`
  );
  if (!res.ok) throw new Error(`topic ${topic.path}: HTTP ${res.status}`);
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    topic.series = (await res.json()).series;
    return;
  }
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  const hlen = dv.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hlen)));
  const base = 4 + hlen;
  const cols = {};
  for (const c of header.columns) {
    const Ctor = DTYPE[c.dtype] || Float64Array;
    cols[c.name] = Array.from(new Ctor(buf.slice(base + c.offset, base + c.offset + c.bytes)));
  }
  if (header.ros_type === "geometry_msgs/QuaternionStamped") {
    // wire columns are w,x,y,z — the app expects series.q rows [w,x,y,z]
    cols.q = cols.t.map((_, i) => [cols.w[i], cols.x[i], cols.y[i], cols.z[i]]);
    delete cols.w;
    delete cols.x;
    delete cols.y;
    delete cols.z;
  }
  topic.series = cols;
}

// Fetch every topic's full series once (server-decimated to each topic's
// max_points), a few in parallel. Recordings are immutable, so the HTTP cache
// (ETag) makes reloads free. Returns the count of failed topics.
export async function loadAllSeries(rec) {
  const topics = [];
  for (const p of rec.parts) for (const t of p.topics) topics.push(t);
  const CHUNK = 8;
  for (let i = 0; i < topics.length; i += CHUNK) {
    await Promise.all(
      topics.slice(i, i + CHUNK).map((t) => loadSeries(t, rec.duration_s).catch((e) => console.error(e)))
    );
  }
  return topics.filter((t) => !t.series).length;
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
