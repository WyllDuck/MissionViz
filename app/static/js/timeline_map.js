// Piecewise-linear time ↔ pixel mapping for compact timeline periods.
// Pure ESM: no DOM, Cesium, or other imports (node-tested in CI).
//
// Normal gaps share the lane width left after compact spans. A compact span
// keeps its own fixed pixel width and maps its internal time linearly across
// that width, so seeking/playhead inversion remains meaningful inside it.

const EPS = 1e-9;

function finite(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// Clamp, sort, and merge compact records. Overlaps are ambiguous on a single
// axis, so they become one interval and the maximum requested width wins.
export function normalizeCompactPeriods(periods, t0, t1, width) {
  let start = finite(t0, NaN), end = finite(t1, NaN);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return [];
  if (end < start) [start, end] = [end, start];
  const laneWidth = Math.max(1, finite(width, 1));
  if (!(end > start) || !Array.isArray(periods)) return [];

  const clean = [];
  for (const p of periods) {
    if (!p || typeof p !== "object" || p.collapsed === false) continue;
    const a = Math.max(start, Math.min(end, finite(p.t0, NaN)));
    const b = Math.max(start, Math.min(end, finite(p.t1, NaN)));
    if (!Number.isFinite(a) || !Number.isFinite(b) || !(b > a)) continue;
    const requested = finite(p.width ?? p.widthPx ?? 40, 40);
    clean.push({
      id: p.id == null ? "" : String(p.id),
      name: p.name == null ? "" : String(p.name),
      t0: a,
      t1: b,
      width: Math.max(8, Math.min(200, requested)),
      collapsed: true,
    });
  }
  clean.sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1);
  const merged = [];
  for (const p of clean) {
    const prev = merged[merged.length - 1];
    if (prev && p.t0 <= prev.t1 + EPS) {
      prev.t1 = Math.max(prev.t1, p.t1);
      prev.width = Math.max(prev.width, p.width);
      if (!prev.name && p.name) prev.name = p.name;
      if (!prev.id && p.id) prev.id = p.id;
    } else {
      merged.push({ ...p });
    }
  }

  // Keep at least 40% of the lane for ordinary time. Fractional widths are
  // intentional on very narrow lanes or with many compact periods.
  const requestedTotal = merged.reduce((sum, p) => sum + p.width, 0);
  const maxCompact = laneWidth * 0.6;
  const scale = requestedTotal > maxCompact && requestedTotal > 0 ? maxCompact / requestedTotal : 1;
  for (const p of merged) p.width *= scale;
  return merged;
}

export function createTimeMap(t0, t1, width, periods = []) {
  let start = finite(t0, 0), end = finite(t1, start);
  if (end < start) [start, end] = [end, start];
  const laneWidth = Math.max(1, finite(width, 1));
  const compact = normalizeCompactPeriods(periods, start, end, laneWidth);
  const map = {
    t0: start,
    t1: end,
    width: laneWidth,
    segments: [],
    periods: compact,
    compactWidth: 0,
    normalDuration: 0,
  };
  if (!(end > start)) return map;

  // Determine the total ordinary duration before assigning pixel widths.
  let cursor = start;
  for (const p of compact) {
    map.normalDuration += Math.max(0, p.t0 - cursor);
    cursor = Math.max(cursor, p.t1);
  }
  map.normalDuration += Math.max(0, end - cursor);
  map.compactWidth = compact.reduce((sum, p) => sum + p.width, 0);
  if (map.normalDuration <= 0 && map.compactWidth > 0) {
    // There is no ordinary time to preserve. Let full-view compact spans use
    // the whole lane rather than stranding unused pixels after the last one.
    const scale = laneWidth / map.compactWidth;
    for (const p of compact) p.width *= scale;
    map.compactWidth = laneWidth;
  }
  const linearWidth = Math.max(0, laneWidth - map.compactWidth);
  let x = 0;
  cursor = start;

  const addNormal = (a, b) => {
    if (!(b > a)) return;
    const duration = b - a;
    const w = map.normalDuration > 0 ? (duration / map.normalDuration) * linearWidth : 0;
    map.segments.push({ t0: a, t1: b, x0: x, x1: x + w, compact: false, source: null });
    x += w;
  };

  for (const p of compact) {
    addNormal(cursor, p.t0);
    map.segments.push({ t0: p.t0, t1: p.t1, x0: x, x1: x + p.width, compact: true, source: p });
    x += p.width;
    cursor = p.t1;
  }
  addNormal(cursor, end);
  return map;
}

export function timeToX(t, map) {
  if (!map) return 0;
  const value = finite(t, map.t0);
  if (value <= map.t0) return 0;
  if (value >= map.t1) return map.width;
  for (const s of map.segments) {
    if (value + EPS < s.t0 || value - EPS > s.t1 || !(s.t1 > s.t0)) continue;
    const u = Math.max(0, Math.min(1, (value - s.t0) / (s.t1 - s.t0)));
    return s.x0 + u * (s.x1 - s.x0);
  }
  return map.width;
}

export function xToTime(x, map) {
  if (!map) return 0;
  const value = finite(x, 0);
  if (value <= 0) return map.t0;
  if (value >= map.width) return map.t1;
  for (const s of map.segments) {
    if (!(s.x1 > s.x0) || value + EPS < s.x0 || value - EPS > s.x1) continue;
    const u = Math.max(0, Math.min(1, (value - s.x0) / (s.x1 - s.x0)));
    return s.t0 + u * (s.t1 - s.t0);
  }
  // Zero-pixel ordinary gaps are not invertible. Choose the next representable
  // boundary deterministically rather than returning NaN.
  for (const s of map.segments) if (s.x0 >= value) return s.t0;
  return map.t1;
}
