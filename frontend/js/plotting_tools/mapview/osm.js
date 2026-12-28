// osm.js — pure (no Cesium, no DOM) helpers for the OSM 3D-buildings layer:
// Overpass query building + response parsing + height rules. Unit-tested in CI
// with node (tests/buildings.test.mjs), so it must stay import-free.

export const OVERPASS_URLS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.nchc.org.tw/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.osm.ch/api/interpreter",
];

// Overpass QL: all building ways in the bbox (south,west,north,east), geometry out
export function overpassQuery(bbox) {
  return `[out:json][timeout:25];way["building"](${bbox});out geom 1500;`;
}

// building height in meters from OSM tags: explicit height tag, else
// building:levels * 3 m, else 8 m default
export function buildingHeight(tags) {
  let h = parseFloat(tags.height);
  if (!Number.isFinite(h)) h = (parseFloat(tags["building:levels"]) || 3) * 3.0;
  if (!Number.isFinite(h)) h = 8;
  return h;
}

// Parse an Overpass JSON response into [{ ring: [[lon,lat]...], height }].
// THROWS on XML/HTML error pages (some mirrors return them with HTTP 200),
// on invalid JSON, and on Overpass error remarks — the caller then tries the
// next mirror. An empty result (ocean) returns [] without error.
export function parseOverpassBuildings(text) {
  if (typeof text !== "string") throw new Error("empty response");
  if (text.trimStart().startsWith("<")) throw new Error("Overpass returned an XML/HTML error page");
  const data = JSON.parse(text); // throws on non-JSON
  if (data && !Array.isArray(data.elements) && data.remark)
    throw new Error("Overpass error: " + String(data.remark).slice(0, 140));
  const out = [];
  for (const el of (data && Array.isArray(data.elements) ? data.elements : [])) {
    if (el.type !== "way" || !Array.isArray(el.geometry) || el.geometry.length < 3) continue;
    out.push({ ring: el.geometry.map((g) => [g.lon, g.lat]), height: buildingHeight(el.tags || {}) });
  }
  return out;
}
