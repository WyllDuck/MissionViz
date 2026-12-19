// Topic series loading: the server holds the .bag and sends each topic as a
// compact binary envelope (uint32 LE header length, JSON header, then raw
// little-endian f8 column buffers — see app/encode.py). We wrap each column in
// a typed array and reshape it into the same `series` object shape the rest of
// the app already uses ({t, v} | {t, lat, lon, alt} | {t, q: [[w,x,y,z], ...]}).
// String topics arrive as small JSON. All decimation happens server-side.
import { state } from "./state.js";

const DTYPE = { f8: Float64Array, f4: Float32Array, i4: Int32Array, u1: Uint8Array };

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

// Fetch every topic's full series once at startup (server-decimated to each
// topic's max_points), a few in parallel. Recordings are immutable, so the
// HTTP cache (ETag) makes reloads free.
export async function loadAllSeries(rec) {
  const topics = [];
  for (const p of rec.parts) for (const t of p.topics) topics.push(t);
  const CHUNK = 8;
  for (let i = 0; i < topics.length; i += CHUNK) {
    await Promise.all(
      topics.slice(i, i + CHUNK).map((t) => loadSeries(t, rec.duration_s).catch((e) => console.error(e)))
    );
  }
  return topics.filter((t) => !t.series).length; // count of failed topics
}
