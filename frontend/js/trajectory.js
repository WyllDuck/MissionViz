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
// (objects[].position_segments); each segment has its own generated topic.

export function positionSegments(part) {
  if (!part) return [];
  if (Array.isArray(part.position_segments) && part.position_segments.length) {
    return part.position_segments;
  }
  // Catalogs without the segment list: the single-value fields describe the
  // (only) segment.
  const topic = part.position_topic || part.positionTopic || null;
  return topic
    ? [{ t0: part.position_t_start ?? part.born ?? 0,
         t1: part.position_t_end ?? part.died ?? Infinity,
         kind: part.position_type, topic, label: "position" }]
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
