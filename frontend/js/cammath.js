// cammath.js — pure camera-offset math (no DOM, no Cesium): unit-tested in CI
// with node (tests/frontend_units.test.mjs), so this module must stay import-free.
//
// Convention (frame-local, x=east, y=north, z=up), matching selection.js:
//   local offset lp = (r·cos p·sin h,  r·cos p·cos h,  r·sin p)
//   h = heading around +up from +north, p = pitch (elevation), r = range

export function hprToLocal(h, p, r) {
  const cp = Math.cos(p);
  return [r * cp * Math.sin(h), r * cp * Math.cos(h), r * Math.sin(p)];
}

export function localToHpr(x, y, z) {
  const r = Math.hypot(x, y, z);
  return {
    h: Math.atan2(x, y),
    p: r > 0 ? Math.asin(Math.max(-1, Math.min(1, z / r))) : 0,
    r,
  };
}

// clamp a camera range so engaging from the far globe view pulls the camera in
export function clampRange(r, lo = 500, hi = 8000) {
  return Math.max(lo, Math.min(hi, r || 4000));
}
