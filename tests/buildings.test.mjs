// Unit tests for the pure OSM-buildings helpers (Overpass query/parse) — run in
// CI with node (js-syntax job).   node tests/buildings.test.mjs
import { OVERPASS_URLS, overpassQuery, buildingHeight, parseOverpassBuildings } from "../app/static/js/plotting_tools/mapview/osm.js";

let failures = 0;
function ok(cond, label) {
  if (cond) console.log(`ok ${label}`);
  else { console.error(`FAIL ${label}`); failures++; }
}
function throws(fn, label) {
  try { fn(); } catch (_) { console.log(`ok ${label}`); return; }
  console.error(`FAIL ${label} (did not throw)`); failures++;
}

// --- query ---
const q = overpassQuery("-0.1,-52.9,0.1,-52.7");
ok(q.includes('[out:json]'), "query asks for JSON");
ok(q.includes('way["building"]'), "query selects building ways");
ok(q.includes("(-0.1,-52.9,0.1,-52.7)"), "query carries the bbox south,west,north,east");
ok(/out geom \d+/.test(q), "query caps geometry output");

// --- mirrors ---
ok(OVERPASS_URLS.length >= 4, "at least 4 Overpass mirrors for failover");
ok(OVERPASS_URLS.every((u) => u.startsWith("https://") && u.includes("interpreter")), "all mirrors are https interpreter endpoints");

// --- height rules ---
ok(buildingHeight({ height: "42.5" }) === 42.5, "explicit height tag wins");
ok(buildingHeight({ "building:levels": "5" }) === 15, "levels*3 fallback");
ok(buildingHeight({}) === 9, "default 3 levels = 9 m");
ok(buildingHeight({ height: "abc", "building:levels": "x" }) === 9, "garbage tags fall back to default");

// --- parsing ---
const sample = JSON.stringify({
  version: 0.6,
  elements: [
    { type: "node", id: 1, lat: 1, lon: 2 },
    {
      type: "way", id: 10, tags: { building: "yes", height: "30" },
      geometry: [{ lat: 1, lon: 2 }, { lat: 1.001, lon: 2 }, { lat: 1.001, lon: 2.001 }],
    },
    {
      type: "way", id: 11, tags: { building: "apartments", "building:levels": "4" },
      geometry: [{ lat: 2, lon: 3 }, { lat: 2.001, lon: 3 }, { lat: 2.001, lon: 3.001 }, { lat: 2, lon: 3.001 }],
    },
    { type: "way", id: 12, tags: { building: "yes" }, geometry: [{ lat: 0, lon: 0 }, { lat: 1, lon: 1 }] }, // <3 pts: skipped
  ],
});
const parsed = parseOverpassBuildings(sample);
ok(parsed.length === 2, "only ways with >=3 geometry points are kept");
ok(parsed[0].height === 30 && parsed[1].height === 12, "heights parsed per way");
ok(parsed[0].ring.length === 3 && parsed[0].ring[0][0] === 2, "ring carries [lon,lat] pairs");

ok(parseOverpassBuildings(JSON.stringify({ elements: [] })).length === 0, "empty result (ocean) is OK, not an error");
throws(() => parseOverpassBuildings('<?xml version="1.0"?><error>busy</error>'), "XML error page with HTTP 200 throws");
throws(() => parseOverpassBuildings("<html>502 Bad Gateway</html>"), "HTML error page throws");
throws(() => parseOverpassBuildings("not json at all"), "invalid JSON throws");
throws(() => parseOverpassBuildings(JSON.stringify({ remark: "rate limit exceeded" })), "Overpass error remark throws");
throws(() => parseOverpassBuildings(""), "empty body throws");

if (failures) {
  console.error(`${failures} buildings test(s) failed`);
  process.exit(1);
}
console.log("all buildings tests passed");
