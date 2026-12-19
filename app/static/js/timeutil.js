// timeutil.js — pure time-axis helpers (no DOM, no Cesium): unit-tested in CI
// with node (tests/frontend_units.test.mjs), so this module must stay import-free.

// time-axis step: with pxPerS given (lane pixel width / window seconds), pick the
// smallest step whose labels still fit (~44 px each) so they never overlap;
// without pxPerS fall back to the classic "at most ~12 labels" rule
export function niceStep(w, pxPerS = 0) {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  if (pxPerS > 0) {
    for (const s of steps) if (s * pxPerS >= 44) return s;
    return 3600;
  }
  for (const s of steps) if (w / s <= 12) return s;
  return 3600;
}

// skip markers (event times + segment boundaries): previous / next strictly
// outside t (with a small epsilon so standing ON a marker moves to the next one)
export function prevMarkerOf(markers, t) {
  const m = markers.filter((x) => x < t - 1e-6);
  return m.length ? Math.max(...m) : null;
}
export function nextMarkerOf(markers, t) {
  const m = markers.filter((x) => x > t + 1e-6);
  return m.length ? Math.min(...m) : null;
}
