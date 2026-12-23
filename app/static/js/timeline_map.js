// Piecewise-linear time ↔ pixel mapping for compact timeline periods, plus the
// pure geometry/playback decision helpers the timeline and clock share.
// Pure ESM: no DOM, Cesium, or other imports (node-tested in CI).
//
// Normal gaps share the lane width left after compact spans. A compact span
// keeps its own fixed pixel width and maps its internal time linearly across
// that width, so seeking/playhead inversion remains meaningful inside it.
//
// The helpers at the bottom keep every geometry/playback decision pure and
// node-testable: cache keying per tab (compactRecordsSignature), seek/click
// targets (clampSeekTime, resolveSeekClick), playhead auto-centering
// (centeredView), and playhead/lifetime pixel geometry (playheadFraction,
// spanToPixels) — all finite, clamped, and ordered across compact boundaries.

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

// ---------------- cache keying ----------------

// Stable signature of the compact records that consume lane width. The timeline
// map cache keys on this IN ADDITION to lane width and the time window, so a map
// built for one view tab can never be reused for another tab's records (same
// width/tView, different compact geometry → stale playhead/lifetime positions).
// Records that produce no geometry (expanded, invalid, empty) are ignored.
export function compactRecordsSignature(periods) {
  if (!Array.isArray(periods)) return "";
  const parts = [];
  for (const p of periods) {
    if (!p || typeof p !== "object" || p.collapsed === false) continue;
    const t0 = finite(p.t0, NaN), t1 = finite(p.t1, NaN);
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || !(t1 > t0)) continue;
    const w = finite(p.width ?? p.widthPx ?? 40, 40);
    parts.push(`${p.id == null ? "" : String(p.id)}:${t0}:${t1}:${w}`);
  }
  return parts.join("|");
}

// ---------------- playback / seek decisions ----------------

// Finite seek target: clamped to [0, dur] when dur is known, then to the
// selection when one exists. NaN/infinite input can never reach the clocks.
export function clampSeekTime(t, timeSel, dur) {
  const end = finite(dur, NaN);
  let value = finite(t, 0);
  if (Number.isFinite(end)) value = Math.max(0, Math.min(end, value));
  if (timeSel && typeof timeSel === "object") {
    const a = finite(timeSel.t0, NaN), b = finite(timeSel.t1, NaN);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      value = Math.max(Math.min(a, b), Math.min(Math.max(a, b), value));
    }
  }
  return value;
}

// Decision for a plain (non-drag) timeline click. Returns:
//   { t, clearSelection, insideSelection }
// - insideSelection: the click landed inside the existing selection; the caller
//   opens the compact-period menu and must NOT seek or clear anything.
// - clearSelection: the click landed OUTSIDE the selection; the caller must
//   clear state.timeSel BEFORE seek() — seek() clamps to the selection, so
//   seeking first would snap the click to the old selection's edge.
// - t === null: the click could not be mapped to a time; do nothing.
export function resolveSeekClick(clickedT, timeSel, dur) {
  const raw = finite(clickedT, NaN);
  if (!Number.isFinite(raw)) return { t: null, clearSelection: false, insideSelection: false };
  const hasSel = !!(timeSel && typeof timeSel === "object" &&
    Number.isFinite(finite(timeSel.t0, NaN)) && Number.isFinite(finite(timeSel.t1, NaN)));
  if (hasSel) {
    const a = finite(timeSel.t0, 0), b = finite(timeSel.t1, 0);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    if (raw >= lo - 1e-6 && raw <= hi + 1e-6) {
      return { t: clampSeekTime(raw, timeSel, dur), clearSelection: false, insideSelection: true };
    }
    return { t: clampSeekTime(raw, null, dur), clearSelection: true, insideSelection: false };
  }
  return { t: clampSeekTime(raw, null, dur), clearSelection: false, insideSelection: false };
}

// Playhead auto-centering decision (pure): the window that keeps currentT
// centered, clamped at 0/end, width preserved. changed=false means "keep the
// current window" (full range, already centered, or non-finite input).
export function centeredView(currentT, viewT0, viewT1, dur) {
  const end = finite(dur, NaN);
  const t = finite(currentT, NaN);
  let a = finite(viewT0, NaN), b = finite(viewT1, NaN);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { t0: a, t1: b, changed: false };
  if (b < a) [a, b] = [b, a];
  if (!Number.isFinite(end) || !(end > 0) || !Number.isFinite(t)) return { t0: a, t1: b, changed: false };
  const w = b - a;
  if (!(w > 0) || w >= end - 1e-9) return { t0: a, t1: b, changed: false }; // full range: nothing to center
  const t0 = Math.max(0, Math.min(end - w, t - w / 2));
  if (Math.abs(t0 - a) <= 1e-6) return { t0: a, t1: b, changed: false };
  return { t0, t1: t0 + w, changed: true };
}

// Does an active compact record overlap a visible window with positive duration?
export function compactIntersectsView(periods, viewT0, viewT1) {
  const a = finite(viewT0, NaN), b = finite(viewT1, NaN);
  if (!Array.isArray(periods) || !Number.isFinite(a) || !Number.isFinite(b) || !(b > a)) return false;
  const lo = Math.min(a, b), hi = Math.max(a, b);
  return periods.some((p) => {
    if (!p || typeof p !== "object" || p.collapsed === false) return false;
    const t0 = finite(p.t0, NaN), t1 = finite(p.t1, NaN);
    return Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0 &&
      Math.min(t0, t1) < hi - EPS && Math.max(t0, t1) > lo + EPS;
  });
}

// Auto-centering around compact records is intentionally conservative. Keep
// the current window when it (or the candidate) contains a compact span:
// moving a time midpoint while fixed-pixel spans enter/leave can move the
// playhead backwards. Ordinary regions retain centeredView behavior.
//
// A compact freeze must not turn into a delayed catch-up jump after playback
// leaves the frozen window. During tick-driven centering (allowOutside=false),
// an out-of-window currentT therefore stays put when compact geometry lies
// between it and the window. Manual seeks pass allowOutside=true so Start/End,
// skip buttons, and explicit timeline seeks can still recenter intentionally.
export function stableCenteredView(currentT, viewT0, viewT1, dur, periods, allowOutside = false) {
  const current = { t0: viewT0, t1: viewT1, changed: false };
  if (compactIntersectsView(periods, viewT0, viewT1)) return current;
  const candidate = centeredView(currentT, viewT0, viewT1, dur);
  if (!candidate.changed) return candidate;
  if (compactIntersectsView(periods, candidate.t0, candidate.t1)) return current;
  const t = finite(currentT, NaN);
  const a = finite(viewT0, NaN), b = finite(viewT1, NaN);
  if (!allowOutside && Number.isFinite(t) && Number.isFinite(a) && Number.isFinite(b)) {
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const outside = t < lo - EPS || t > hi + EPS;
    if (outside && compactIntersectsView(periods, Math.min(lo, t), Math.max(hi, t))) return current;
  }
  return candidate;
}

// Wall-clock throttle decision for playhead auto-centering (onTick). A
// recording-time delta is rate-dependent (fires every tick at high rates) and
// never fires for backward playback; a wall-clock interval is direction- and
// rate-independent. lastAtMs <= 0 or non-finite means "never centered yet / reset
// on seek" → due immediately; a backwards wall-clock jump re-syncs.
export function centerThrottleDue(lastAtMs, nowMs, intervalMs = 250) {
  const now = finite(nowMs, NaN);
  if (!Number.isFinite(now)) return false;
  const last = finite(lastAtMs, NaN);
  if (!Number.isFinite(last) || last <= 0) return true;
  if (now < last) return true;
  return now - last >= Math.max(0, finite(intervalMs, 250));
}

// ---------------- pixel geometry ----------------

// Playhead position as a finite fraction of the lane, clamped to [0, 1].
export function playheadFraction(t, map) {
  if (!map || !(map.width > 0)) return 0;
  const f = timeToX(t, map) / map.width;
  return Number.isFinite(f) ? Math.max(0, Math.min(1, f)) : 0;
}

// Clamp a playhead line's left-edge x so the whole line stays inside the lane
// (equivalently: its center stays inside [laneLeft + lineWidth/2,
// laneLeft + laneWidth - lineWidth/2]). At tView.t1 the raw position put the
// 2px line past lane.right, where the timeline's overflow-x:hidden clipped it
// away entirely. Degenerate lanes (narrower than the line, non-finite geometry)
// fall back to the lane's left edge.
export function clampPlayheadX(x, laneLeft, laneWidth, lineWidth = 2) {
  const left = finite(laneLeft, 0);
  const w = finite(laneWidth, NaN);
  const lw = Math.max(0, finite(lineWidth, 2));
  const value = finite(x, left);
  if (!Number.isFinite(w) || !(w > 0)) return left;
  const maxX = left + Math.max(0, w - lw);
  return Math.max(left, Math.min(maxX, value));
}

// Pixel span of a time interval [a, b] on the map, clamped to the visible
// window. Returns { x0, x1, visible } with 0 <= x0 <= x1 <= map.width whenever
// visible — lifetime/selection/segment geometry can never invert, go non-finite,
// or disappear across compact-period boundaries. visible=false when the span
// does not overlap the visible window with positive duration.
export function spanToPixels(a, b, map) {
  if (!map || !(map.width > 0) || !(map.t1 > map.t0)) return { x0: 0, x1: 0, visible: false };
  let lo = finite(a, NaN), hi = finite(b, NaN);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { x0: 0, x1: 0, visible: false };
  if (hi < lo) [lo, hi] = [hi, lo];
  const v0 = Math.max(lo, map.t0);
  const v1 = Math.min(hi, map.t1);
  if (!(v1 > v0)) return { x0: 0, x1: 0, visible: false };
  let x0 = timeToX(v0, map);
  let x1 = timeToX(v1, map);
  if (!Number.isFinite(x0)) x0 = 0;
  if (!Number.isFinite(x1)) x1 = map.width;
  x0 = Math.max(0, Math.min(map.width, x0));
  x1 = Math.max(0, Math.min(map.width, x1));
  if (x1 < x0) [x0, x1] = [x1, x0];
  return { x0, x1, visible: true };
}

// ---------------- single ROS-message selection ----------------

// Normalized form of state.messageSel ({partId, topicName, t, index}) or null
// when the selection is missing or malformed. Pure: node-tested.
export function messageSelKey(sel) {
  if (!sel || typeof sel !== "object") return null;
  const t = finite(sel.t, NaN);
  if (sel.partId == null || sel.topicName == null || !Number.isFinite(t)) return null;
  return { partId: String(sel.partId), topicName: String(sel.topicName), t };
}

// Does this timeline dot (part / topic / sample time) carry the selected ROS
// message? The epsilon matches messageinspect.js so the single message-sel
// highlight survives float noise and timeline rerenders.
export function messageSelMatches(sel, partId, topicName, t, eps = 1e-6) {
  const key = messageSelKey(sel);
  const dotT = finite(t, NaN);
  if (!key || !Number.isFinite(dotT)) return false;
  return key.partId === String(partId) && key.topicName === String(topicName) &&
    Math.abs(key.t - dotT) <= eps;
}

// Is the selected message's sample still present in a (possibly reloaded)
// series? Used to drop state.messageSel when its topic or sample vanished.
export function messageSelSamplePresent(sel, seriesT, eps = 1e-6) {
  const key = messageSelKey(sel);
  if (!key || !seriesT || typeof seriesT.length !== "number") return false;
  for (let i = 0; i < seriesT.length; i++) {
    const st = finite(seriesT[i], NaN);
    if (Number.isFinite(st) && Math.abs(st - key.t) <= eps) return true;
  }
  return false;
}
