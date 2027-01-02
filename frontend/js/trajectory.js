// Pure trajectory helpers shared by the API decoder, plots, and map renderers.
// This module deliberately has no Cesium/DOM imports so it can be node-tested.

// Position topics are absolute ephemerides (EphemerisSample series).
export function isPositionTopic(topic) {
  return !!topic && topic.type === "ephemeris";
}

export function positionTopic(part) {
  if (!part) return null;
  const eph = part.topics.filter((t) => t.type === "ephemeris");
  // Prefer a loaded series (the intrinsic generated topic comes first); fall
  // back to the catalog entry before series arrive.
  return eph.find((t) => t.series?.t?.length) || eph[0] || null;
}

// ---- position segments: the position kind / reference frame may change ----
// mid-recording (ephemeris cruise -> relative approach -> ephemeris departure,
// possibly several times). The catalog carries one segment per contiguous run
// (objects[].tf_segments); each segment has its own generated main-TF topic.

export function positionSegments(part) {
  if (!part) return [];
  if (Array.isArray(part.tf_segments) && part.tf_segments.length) {
    return part.tf_segments;
  }
  // Catalogs without the segment list: the single-value fields describe the
  // (only) segment.
  const topic = part.tf_topic || part.tfTopic || null;
  return topic
    ? [{ t0: part.tf_t_start ?? part.born ?? 0,
         t1: part.tf_t_end ?? part.died ?? Infinity,
         kind: part.tf_type, topic, label: "main tf" }]
    : [];
}

export function hasPosition(part) {
  return positionSegments(part).length > 0;
}

// Segment active at time t, with freeze semantics: before the first segment
// the first one applies, after the last one the last one, inside a gap the
// previous one (same clamping convention as position sampling).
export function positionSegmentAt(part, t) {
  const segs = positionSegments(part);
  if (!segs.length) return null;
  if (!Number.isFinite(t)) return segs[0];
  if (t <= segs[0].t0) return segs[0];
  const last = segs[segs.length - 1];
  if (t >= last.t1) return last;
  let best = segs[0];
  for (const s of segs) {
    if (t >= s.t0 && t <= s.t1) return s;
    if (s.t0 <= t) best = s;
  }
  return best;
}

// Overall positioned window [first t0, last t1] — the clamp range for
// follow/attach cameras (dead objects freeze at their last sample).
export function positionRange(part) {
  const segs = positionSegments(part);
  if (!segs.length) return null;
  return [segs[0].t0, segs[segs.length - 1].t1];
}

// The intrinsic topic object carrying a segment's series (matched by path).
export function segmentTopic(part, seg) {
  if (!part || !seg) return null;
  return (part.topics || []).find((tp) => tp.intrinsic && tp.path === seg.topic) || null;
}

// ---- sub-TF frames: generated /mviz/tf/<name> topics with NO object of ----
// their own, connected to a part through its topics list. The catalog lists
// them on the object entry (objects[].sub_tfs = [{path, name}]); a frame whose
// position description changes mid-recording has one entry per segment path,
// all sharing the same name. The segment topics themselves are ordinary
// connected topics in part.topics (fetched like any other series).

// The sub-TF frames of one part, grouped by frame name:
// [{ name, ownerId, segments: [{ topic, t0, t1, kind }] }] (segments sorted
// by t0). Pure data helper — no Cesium/DOM.
export function subTfFrames(part) {
  if (!part || !Array.isArray(part.sub_tfs) || !part.sub_tfs.length) return [];
  const topics = Array.isArray(part.topics) ? part.topics : [];
  const byName = new Map();
  for (const st of part.sub_tfs) {
    if (!st || typeof st.name !== "string" || !st.name) continue;
    const topic = topics.find((t) => t && t.path === st.path);
    if (!topic) continue;
    const st0 = topic.series?.t?.length ? topic.series.t : null;
    const t0 = Number.isFinite(topic.t_start) ? topic.t_start : (st0 ? st0[0] : 0);
    const t1 = Number.isFinite(topic.t_end) ? topic.t_end
      : (st0 ? st0[st0.length - 1] : Infinity);
    if (!byName.has(st.name)) {
      byName.set(st.name, { name: st.name, ownerId: part.id, segments: [] });
    }
    byName.get(st.name).segments.push({ topic, t0, t1, kind: topic.type });
  }
  const out = [...byName.values()];
  for (const f of out) f.segments.sort((a, b) => a.t0 - b.t0);
  return out;
}

// Find a sub-TF frame by name across the whole recording (the /mviz/tf/
// namespace is global — names are unique recording-wide).
export function findSubTfFrame(rec, name) {
  for (const part of rec?.parts || []) {
    const f = subTfFrames(part).find((x) => x.name === name);
    if (f) return f;
  }
  return null;
}

// Segment active at time t, with the same freeze semantics as
// positionSegmentAt (before the first segment the first applies, after the
// last the last, inside a gap the previous one).
export function subTfSegmentAt(frame, t) {
  const segs = frame?.segments || [];
  if (!segs.length) return null;
  if (!Number.isFinite(t)) return segs[0];
  if (t <= segs[0].t0) return segs[0];
  const last = segs[segs.length - 1];
  if (t >= last.t1) return last;
  let best = segs[0];
  for (const s of segs) {
    if (t >= s.t0 && t <= s.t1) return s;
    if (s.t0 <= t) best = s;
  }
  return best;
}

// WGS84 ECEF (m) -> geodetic latitude/longitude (deg) / ellipsoid height (m).
// Iteration is the same fixed-point formulation used by the demo generator.
export function ecefToLla(x, y, z) {
  const a = 6378137.0;
  const e2 = 6.69437999014e-3;
  const lon = Math.atan2(y, x);
  const pxy = Math.hypot(x, y);
  if (pxy < 1e-12 && Math.abs(z) < 1e-12) return { lat: 0, lon: 0, alt: -a };
  let lat = Math.atan2(z, pxy * (1 - e2));
  let n = a;
  for (let i = 0; i < 8; i++) {
    const sinLat = Math.sin(lat);
    n = a / Math.sqrt(1 - e2 * sinLat * sinLat);
    lat = Math.atan2(z + e2 * n * sinLat, pxy);
  }
  const sinLat = Math.sin(lat);
  n = a / Math.sqrt(1 - e2 * sinLat * sinLat);
  const alt = pxy < 1e-9 ? Math.abs(z) - n * (1 - e2) : pxy / Math.cos(lat) - n;
  return { lat: lat * 180 / Math.PI, lon: lon * 180 / Math.PI, alt };
}

export function vectorRows(xs, ys, zs) {
  const n = xs?.length || 0;
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = [xs[i], ys[i], zs[i]];
  return out;
}

export function quaternionRows(ws, xs, ys, zs) {
  const n = ws?.length || 0;
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = [ws[i], xs[i], ys[i], zs[i]];
  return out;
}

export function matrixRows(values, n, rowLength) {
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const row = new Array(rowLength);
    for (let j = 0; j < rowLength; j++) row[j] = values[i * rowLength + j];
    out[i] = row;
  }
  return out;
}

export function metadataArray(value, n, fallback = "") {
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    return Array.from({ length: n }, (_, i) => value[i] ?? fallback);
  }
  return new Array(n).fill(value ?? fallback);
}
