// Pure trajectory helpers shared by the API decoder, plots, and map renderers.
// This module deliberately has no Cesium/DOM imports so it can be node-tested.

// Absolute ephemerides are the primary position source in schema 2.0-bag.
// NavSatFix topics remain supported for schema 1.0-bag and compatibility views.
export function isPositionTopic(topic) {
  return !!topic && (topic.type === "ephemeris" || topic.type === "position_lla");
}

export function positionTopic(part) {
  if (!part) return null;
  const ephemeris = part.topics.find((t) => t.type === "ephemeris");
  const legacy = part.topics.find((t) => t.type === "position_lla");
  if (ephemeris?.series?.t?.length) return ephemeris;
  if (legacy?.series?.t?.length) return legacy;
  // Catalog-time choice (before series arrive) still prefers schema 2.0.
  return ephemeris || legacy || null;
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
