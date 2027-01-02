import { state, curTab, partColor, topicColor, topicKey, allTopicKeys, splitTopicKey, topicUnitsStr, topicValueAt, findPart, findTopic, topicLabel, SHAPES, shapeSVG, globePanes, hexToRgba, PALETTE, topicDtype, typeIcon, isPositionTopic, subscriptionIndexAt, partIdleAt } from './state.js';
import { onPartClick, selectOnly, zoomToSelection, setPartVisible, setTrace, refreshSelectionClasses, updateGlobeSelection, setHoverPart } from './selection.js';
import { showCtx, topicInfoLines, partInfoLines } from './ctxmenu.js';
import { togglePin, setInspector, saveOverride, propRow, renderPinned } from './settings.js';
import { plotTopicInNewPane } from './panes.js';
import { seek, applyClockConfig } from './clock.js';
import { rebuildPlotData } from './plotting_tools/plot2d/plot2d.js';
import { niceStep, prevMarkerOf, nextMarkerOf } from './timeutil.js';
import { matrixTableHtml } from './matrixview.js';
import { createTimeMap, timeToX, xToTime, normalizeCompactPeriods, compactRecordsSignature, resolveSeekClick, playheadFraction, spanToPixels, clampPlayheadX, messageSelMatches } from './timeline_map.js';

const EV_KIND_MIME = "application/x-mviz-evkind";
let evDragKind = null;
function clearEvDragTargets() {
  document.querySelectorAll(".ev-subhead.drag-over, .ev-sublevel.drag-over").forEach((el) => el.classList.remove("drag-over"));
}
function clearEvDragVisuals() {
  clearEvDragTargets();
  document.querySelectorAll(".ev-subhead.dragging, .ev-drag-handle.dragging").forEach((el) => el.classList.remove("dragging"));
  evDragKind = null;
}

function toggleContract(partId) {
  state.contracted.has(partId) ? state.contracted.delete(partId) : state.contracted.add(partId);
  localStorage.setItem("mviz-collapsed", JSON.stringify([...state.contracted]));
  renderTimelineRows();
}
// All timeline geometry and mouse inversion share this one piecewise map.
// Compact records belong to the active view tab; expanded records remain in
// the configuration but do not consume lane width.
let timelineMap = null;
let timelineMapWidth = 1000;
let timelineMapKey = "";
function compactRecords() {
  return curTab()?.compactPeriods || [];
}
function activeCompactRecords() {
  return compactRecords().filter((p) => p && p.collapsed !== false);
}
function mapForView(view, laneWidth) {
  return createTimeMap(view.t0, view.t1, Math.max(1, Number(laneWidth) || 1), activeCompactRecords());
}
function invalidateTimelineMap() {
  timelineMap = null;
  timelineMapKey = "";
}
function syncTimelineMap(laneWidth = timelineMapWidth) {
  const width = Math.max(1, Number(laneWidth) || timelineMapWidth || 1000);
  // The cache key covers EVERY map input: lane width, visible window, and the
  // ACTIVE TAB's compact records. Keying only by width/tView reused another
  // tab's compact geometry after a tab switch or reload (stale playhead and
  // lifetime-line positions that jumped or disappeared).
  const key = `${width}|${state.tView.t0}|${state.tView.t1}|${compactRecordsSignature(activeCompactRecords())}`;
  if (!timelineMap || timelineMapKey !== key) {
    timelineMap = mapForView(state.tView, width);
    timelineMapWidth = width;
    timelineMapKey = key;
  }
  return timelineMap;
}
function pct(t) {
  const map = syncTimelineMap();
  if (!(map.t1 > map.t0)) return 0;
  return playheadFraction(t, map) * 100;
}
function tAtClientX(clientX, view, laneLeft, laneWidth) {
  const map = mapForView(view, laneWidth);
  const x = Math.max(0, Math.min(map.width, clientX - laneLeft));
  return xToTime(x, map);
}
function tFromEvent(e) {
  const lane = document.querySelector("#timeline .tl-lane");
  if (!lane) return state.tView.t0;
  const rect = lane.getBoundingClientRect();
  return tAtClientX(e.clientX, state.tView, rect.left, rect.width);
}
let compactSeq = 1;
function samePeriod(a, b) {
  return a && b && Math.abs(a.t0 - b.t0) < 1e-6 && Math.abs(a.t1 - b.t1) < 1e-6;
}
function compactRecordFor(period) {
  const records = compactRecords();
  return records.find((p) => samePeriod(p, period)) ||
    records.find((p) => period.t0 >= p.t0 - 1e-6 && period.t1 <= p.t1 + 1e-6) ||
    records.find((p) => period.t0 <= p.t1 + 1e-6 && period.t1 >= p.t0 - 1e-6) || null;
}
function persistCompactRecords() {
  // Lazy import avoids a static tabs ↔ timebar evaluation cycle.
  import("./tabs.js").then((m) => m.saveTabs()).catch((err) => console.warn("Could not persist compact periods", err));
}
function compactPeriodChanged() {
  invalidateTimelineMap();
  renderTimelineRows();
  updatePlayhead(state.currentT || 0);
  persistCompactRecords();
}
function setCompactPeriodCollapsed(period, collapsed) {
  const tab = curTab();
  if (!tab || !period || !(period.t1 > period.t0)) return;
  if (!Array.isArray(tab.compactPeriods)) tab.compactPeriods = [];
  let rec = compactRecordFor(period);
  if (!rec) {
    rec = {
      id: `period-${Date.now().toString(36)}-${compactSeq++}`,
      name: period.name || "",
      t0: period.t0,
      t1: period.t1,
      width: 40,
      collapsed: true,
    };
    tab.compactPeriods.push(rec);
  }
  rec.collapsed = collapsed !== false;
  if (rec.collapsed && !Number.isFinite(Number(rec.width))) rec.width = 40;
  compactPeriodChanged();
}
function toggleCompactPeriod(period) {
  const rec = compactRecordFor(period);
  setCompactPeriodCollapsed(period, rec ? rec.collapsed === false : true);
}
function removeCompactPeriod(period) {
  const tab = curTab();
  const rec = compactRecordFor(period);
  if (!tab || !rec) return;
  tab.compactPeriods = compactRecords().filter((p) => p !== rec);
  compactPeriodChanged();
}
function showCompactPeriodMenu(period, x, y) {
  if (!period) return;
  const rec = compactRecordFor(period);
  const items = [{ info: true, head: true, label: `${period.name || "selected period"} · T+${period.t0.toFixed(1)}–${period.t1.toFixed(1)}s` }];
  if (!rec || rec.collapsed === false) {
    items.push({ label: "Compact to 40 px", action: () => setCompactPeriodCollapsed(period, true) });
  } else {
    items.push({ label: "Expand period (right-click also toggles)", action: () => setCompactPeriodCollapsed(period, false) });
  }
  if (rec) items.push({ label: "Remove compact", action: () => removeCompactPeriod(period) });
  items.push({ info: true, label: "Right-click the period to toggle compact / expanded" });
  showCtx(x, y, [items]);
}

function setTView(t0, t1) {
  invalidateTimelineMap();
  state.tView = { t0, t1 };
  renderTimelineRows();
  renderTimeSel();
  updatePlayhead(state.currentT);
}
function zoomTimeAround(t, f) {
  const dur = state.rec.duration_s;
  const oldWidth = state.tView.t1 - state.tView.t0;
  const newWidth = Math.min(dur, Math.max(1, oldWidth * f));
  // Clamping the width changes the effective scale; use that scale for the
  // anchor too, rather than applying the requested factor a second time.
  const effectiveF = newWidth / oldWidth;
  let t0 = t - (t - state.tView.t0) * effectiveF;
  t0 = Math.max(0, Math.min(dur - newWidth, t0));
  setTView(t0, t0 + newWidth);
}
// time-axis step: pixel-aware version lives in pure module timeutil.js
// (node-tested); re-exported here for the rest of the app


function row(kind) {
  const r = document.createElement("div");
  r.className = "tl-row " + kind;
  r.innerHTML = `<div class="tl-label"></div><div class="tl-lane"></div>`;
  return r;
}

function toggleCompact() {
  state.compactTL = !state.compactTL;
  localStorage.setItem("mviz-compact", state.compactTL ? "1" : "0");
  document.getElementById("timeline").classList.toggle("compact", state.compactTL);
  // compact timebar frees its grid row (auto height = time+segments+events only)
  document.getElementById("app").classList.toggle("compact-tl", state.compactTL);
  renderTimelineRows(); // events sublevels collapse to the top 4 + row height updates
}

// ---------------- topic multi-selection (Excel-like ctrl/shift) ----------------
// plain click on a topic row  -> select ONLY that topic (temporary single selection)
// ctrl/cmd+click               -> toggle that topic in/out of the selection
// shift+click                  -> range from the anchor to the clicked topic
// click on the circle (left)   -> toggle that topic (add/remove), never exclusive
function totalTopicCount() {
  return state.rec.parts.reduce((n, p) => n + p.topics.length, 0);
}
function updateTopicSelClasses() {
  const selKey =
    state.selected?.kind === "topic" ? topicKey(state.selected.partId, state.selected.topicName) : null;
  document.querySelectorAll(".tl-row.topic").forEach((x) => {
    const on = state.topicSel.has(x.dataset.topic);
    x.classList.toggle("sel", on || x.dataset.topic === selKey);
    const c = x.querySelector(".tsel");
    if (c) {
      const { part, topic } = splitTopicKey(x.dataset.topic);
      c.classList.toggle("on", on);
      c.style.background = on ? topicColor(part, topic) : "";
    }
  });
  const sc = document.getElementById("tl-selcount");
  if (sc) sc.textContent = `${state.topicSel.size}/${totalTopicCount()} selected`;
}
function selectTopic(key, e) {
  const keys = allTopicKeys();
  if (e.shiftKey && state.topicSelAnchor && keys.includes(state.topicSelAnchor)) {
    const a = keys.indexOf(state.topicSelAnchor);
    const b = keys.indexOf(key);
    if (b >= 0) {
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      state.topicSel = new Set(keys.slice(lo, hi + 1)); // shift: range, anchor stays
    }
  } else if (e.ctrlKey || e.metaKey) {
    const s = new Set(state.topicSel);
    if (s.has(key)) s.delete(key);
    else s.add(key);
    state.topicSel = s;
    state.topicSelAnchor = key;
  } else {
    state.topicSel = new Set([key]); // plain click: exclusive ("temporary" single selection)
    state.topicSelAnchor = key;
  }
  updateTopicSelClasses();
}
function toggleTopicCircle(key) {
  const s = new Set(state.topicSel);
  if (s.has(key)) s.delete(key);
  else s.add(key);
  state.topicSel = s;
  state.topicSelAnchor = s.has(key) ? key : [...s][0] || null;
  updateTopicSelClasses();
}

// Listeners registered by buildTimeline on #timeline / window. In-place reloads
// call buildTimeline() again on the SAME element, so each build aborts the
// previous generation first — without this every reload stacked duplicate
// handlers (double-speed wheel scrubs, right-click compact toggles that
// cancelled themselves, dblclick focus resetting the zoom to full range).
let timelineAbort = null;
function buildTimeline(rec) {
  const tl = document.getElementById("timeline");
  if (timelineAbort) timelineAbort.abort();
  timelineAbort = new AbortController();
  const signal = timelineAbort.signal;
  state.timeDrag = null;
  state.selDrag = null; // a rebuild cancels any in-progress gesture
  tl.innerHTML = "";
  tl.classList.toggle("compact", state.compactTL);
  const ph = document.createElement("div");
  ph.id = "playhead";
  // time indicator: current time pill riding on top of the playhead
  // (⏮/⏭ skip buttons live in the TOP bar next to the play button)
  ph.innerHTML = `<div id="ph-time"></div>`;
  tl.appendChild(ph);
  // on window/panel resize: re-render the rows (pixel-aware axis labels) and glue
  // the playhead + time label back onto the lane
  let rsT = 0;
  window.addEventListener("resize", () => {
    clearTimeout(rsT);
    rsT = setTimeout(() => {
      renderTimelineRows();
      updatePlayhead(state.currentT || 0);
    }, 120);
  }, { signal });
  tl.addEventListener("scroll", () => updatePlayhead(state.currentT || 0), { signal, passive: true });

  // Wheel over the timeline (trackpad scroll) scrubs time; Ctrl+wheel zooms the
  // time window around the cursor. Ctrl+drag: zoom into dragged region.
  // Plain drag: rubber-band SELECT a period (shown on top, typeable). Click: seek.
  // Double-click on the selection: focus (zoom) into it; elsewhere: reset to full.
  tl.addEventListener(
    "wheel",
    (e) => {
      // over the topic/part name column: let the list scroll, don't scrub time
      if (e.target.closest(".tl-label") && !e.ctrlKey && !e.metaKey) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        // Normalize line/page deltas to pixels, then bound the exponential so
        // a typical delta100 is about 1.10x out / 0.90x in, without jumps.
        const deltaScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (tl.clientHeight || 100) : 1;
        const delta = Math.max(-100, Math.min(100, (Number(e.deltaY) || 0) * deltaScale));
        if (delta) zoomTimeAround(tFromEvent(e), Math.exp(delta * 0.001));
      } else {
        // trackpad scroll over the timebar controls the time being looked at
        e.preventDefault();
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        seek(state.currentT + d * 0.05);
      }
    },
    { passive: false, signal }
  );
  // clicking anywhere on the LEFT side (label strip) of the time/segments/events
  // rows collapses/expands the timebar — no button needed
  tl.addEventListener("click", (e) => {
    const lab = e.target.closest(".tl-label");
    if (!lab) return;
    const r = lab.closest(".tl-row");
    if (!r || !(r.classList.contains("time") || r.classList.contains("segments") || r.classList.contains("events"))) return;
    if (e.target.closest("button") || e.target.closest(".ev-subhead") || e.target.closest("input")) return;
    // the TIME row selects the timebar for the settings panel; the ▾ chip (button)
    // and the segments/events strips still toggle compact mode
    if (r.classList.contains("time")) setInspector({ kind: "time" });
    else toggleCompact();
  }, { signal });
  tl.addEventListener("contextmenu", (e) => {
    const marker = e.target.closest(".compact-period");
    if (marker) {
      e.preventDefault();
      e.stopPropagation();
      const rec = compactRecords().find((p) => String(p.id) === marker.dataset.id);
      if (rec) toggleCompactPeriod(rec);
      return;
    }
    const handle = e.target.closest("#time-sel-handle");
    if (handle && state.timeSel) {
      e.preventDefault();
      e.stopPropagation();
      toggleCompactPeriod(state.timeSel);
      return;
    }
    const seg = e.target.closest(".seg");
    if (seg) {
      e.preventDefault();
      e.stopPropagation();
      const period = { t0: Number(seg.dataset.t0), t1: Number(seg.dataset.t1), name: seg.textContent };
      if (!state.timeSel || !samePeriod(state.timeSel, period)) state.timeSel = period;
      toggleCompactPeriod(period);
    }
  }, { signal });
  tl.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if (e.target.closest(".tl-label") || e.target.closest(".ev-mark") || e.target.closest(".ev-name") || e.target.closest(".ev-subhead") || e.target.closest(".seg") || e.target.closest(".compact-period") || e.target.closest("#time-sel-handle")) return;
    if (e.ctrlKey || e.metaKey) {
      const lane = document.querySelector("#timeline .tl-lane");
      if (!lane) return;
      const rect = lane.getBoundingClientRect();
      const startView = { ...state.tView };
      const laneLeft = rect.left, laneWidth = rect.width;
      const tA = tAtClientX(e.clientX, startView, laneLeft, laneWidth);
      // Freeze both coordinate systems for the whole gesture. In particular,
      // do not render a new tView here: that would rescale the next mousemove.
      state.timeDrag = { startView, startX: e.clientX, laneLeft, laneWidth, tA, tB: tA };
      state.selDrag = null;
      e.preventDefault();
      return;
    }
    state.selDrag = { tA: tFromEvent(e), x0: e.clientX, moved: false };
  }, { signal });
  tl.addEventListener("dblclick", (e) => {
    if (e.ctrlKey || e.metaKey) return;
    const t = tFromEvent(e);
    if (state.timeSel && t >= state.timeSel.t0 && t <= state.timeSel.t1) {
      setTView(state.timeSel.t0, state.timeSel.t1); // focus the selected period
      state.timeSel = null;
      renderTimeSel();
    } else {
      setTView(0, state.rec.duration_s);
    }
  }, { signal });
  window.addEventListener("mousemove", (e) => {
    if (state.timeDrag) {
      const drag = state.timeDrag;
      drag.tB = tAtClientX(e.clientX, drag.startView, drag.laneLeft, drag.laneWidth);
    } else if (state.selDrag) {
      if (Math.abs(e.clientX - state.selDrag.x0) > 4) {
        state.selDrag.moved = true;
        const tB = tFromEvent(e);
        const a = Math.min(state.selDrag.tA, tB);
        const b = Math.max(state.selDrag.tA, tB);
        if (b - a > 0.05) {
          state.timeSel = { t0: a, t1: b };
          renderTimeSel();
        }
      }
    }
  }, { signal });
  window.addEventListener("mouseup", (e) => {
    if (state.timeDrag) {
      const drag = state.timeDrag;
      const tB = tAtClientX(e.clientX, drag.startView, drag.laneLeft, drag.laneWidth);
      const a = Math.min(drag.tA, tB), b = Math.max(drag.tA, tB);
      state.timeDrag = null;
      // Commit exactly once, using only the frozen start view and lane geometry.
      if (b - a > 0.5) setTView(a, b);
    } else if (state.selDrag) {
      if (!state.selDrag.moved) {
        const clicked = state.selDrag.tA;
        const decision = resolveSeekClick(clicked, state.timeSel, state.rec.duration_s);
        if (decision.insideSelection) {
          // A second left-click inside an existing selection opens its compact
          // menu; it must not clear the selection or seek underneath it.
          const period = { ...state.timeSel };
          const x = e.clientX, y = e.clientY;
          // mouseup is followed by click; let that click finish before opening
          // the menu so the document-level closeCtx listener cannot erase it.
          setTimeout(() => showCompactPeriodMenu(period, x, y), 0);
        } else if (decision.t !== null) {
          // Plain click outside a selection = seek. Clear the selection BEFORE
          // seek(): seek() clamps to state.timeSel, so seeking first snapped the
          // click to the old selection's edge instead of the clicked time.
          if (decision.clearSelection) state.timeSel = null;
          seek(decision.t);
          renderTimeSel();
        }
      }
      state.selDrag = null;
    }
  }, { signal });

  renderTimelineRows();
  updatePlayhead(state.currentT || 0);
}

// the selected period lights up across the whole timeline: event markers, the
// segment that was clicked, and every topic dot / crowd bar / lifetime line overlapping it
function highlightSelection() {
  const sel = state.timeSel;
  const inSel = (t) => sel && t >= sel.t0 - 1e-9 && t <= sel.t1 + 1e-9;
  document.querySelectorAll(".ev-mark, .ev-name, .topic-dot").forEach((el) => {
    const t = parseFloat(el.dataset.t);
    el.classList.toggle("in-sel", !isNaN(t) && inSel(t));
  });
  document.querySelectorAll(".topic-line, .topic-crowd-bar").forEach((el) => {
    const a = parseFloat(el.dataset.t0), b = parseFloat(el.dataset.t1);
    el.classList.toggle("in-sel", sel && a <= sel.t1 + 1e-9 && b >= sel.t0 - 1e-9);
  });
  document.querySelectorAll(".seg").forEach((el) => {
    const a = parseFloat(el.dataset.t0), b = parseFloat(el.dataset.t1);
    el.classList.toggle("sel", sel && Math.abs(a - sel.t0) < 0.01 && Math.abs(b - sel.t1) < 0.01);
  });
}

function renderTimeSel() {
  const tl = document.getElementById("timeline");
  const old = document.getElementById("time-sel");
  if (old) old.remove();
  const oldHandle = document.getElementById("time-sel-handle");
  if (oldHandle) oldHandle.remove();
  const span = document.getElementById("sel-time");
  applyClockConfig(); // loop/once bounds follow the selection
  highlightSelection();
  // views show only the selected period's data
  for (const p of state.panes) {
    if (p.type === "plot" && p.chart) rebuildPlotData(p);
    if (p.type === "plot3d" && p._draw3d) p._draw3d();
  }
  updateGlobeSelection();
  if (!state.timeSel) {
    if (span) span.style.display = "none";
    return;
  }
  const lane = tl.querySelector(".tl-lane");
  const ph = document.getElementById("playhead");
  const d = document.createElement("div");
  d.id = "time-sel";
  const rect = lane.getBoundingClientRect();
  const tlRect = tl.getBoundingClientRect();
  const map = syncTimelineMap(rect.width);
  const x0 = timeToX(state.timeSel.t0, map), x1 = timeToX(state.timeSel.t1, map);
  const l = Math.min(100, Math.max(0, (x0 / map.width) * 100));
  const r = Math.min(100, Math.max(0, (x1 / map.width) * 100));
  d.style.left = rect.left - tlRect.left + (l / 100) * rect.width + "px";
  d.style.width = Math.max(2, ((r - l) / 100) * rect.width) + "px";
  tl.insertBefore(d, ph);
  // A small axis-level hit target makes the selected period directly
  // actionable without turning the full-height translucent overlay into a
  // mouse barrier for timeline scrub/selection gestures.
  const handle = document.createElement("div");
  handle.id = "time-sel-handle";
  handle.dataset.t0 = state.timeSel.t0;
  handle.dataset.t1 = state.timeSel.t1;
  handle.style.left = `${x0}px`;
  handle.style.width = `${Math.max(2, x1 - x0)}px`;
  handle.title = "Selected period — left-click for compact options; right-click to toggle compact / expanded";
  handle.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    showCompactPeriodMenu(state.timeSel, e.clientX, e.clientY);
  });
  lane.appendChild(handle);
  if (span) {
    span.style.display = "";
    const i0 = document.getElementById("inp-t0");
    const i1 = document.getElementById("inp-t1");
    if (i0) i0.value = state.timeSel.t0.toFixed(1);
    if (i1) i1.value = state.timeSel.t1.toFixed(1);
  }
}

// event times + segment boundaries = the skip markers for the top-bar ⏮/⏭ buttons
function timeMarkers() {
  const ms = [];
  for (const ev of state.rec.events) ms.push(ev.t);
  for (const s of state.rec.segments) { ms.push(s.t_start); ms.push(s.t_end); }
  return ms;
}
function prevMarker(t) {
  return prevMarkerOf(timeMarkers(), t);
}
function nextMarker(t) {
  return nextMarkerOf(timeMarkers(), t);
}
// enable/disable + tooltip the top-bar skip buttons (called from updatePlayhead,
// which runs on every clock tick and every seek)
function updateSkipButtons(t) {
  const bp = document.getElementById("btn-skip-prev");
  const bn = document.getElementById("btn-skip-next");
  const prev = prevMarker(t);
  const next = nextMarker(t);
  if (bp) {
    bp.disabled = prev === null;
    bp.title = prev === null ? "no earlier event / segment boundary" : `skip to T+${prev.toFixed(1)}s`;
  }
  if (bn) {
    bn.disabled = next === null;
    bn.title = next === null ? "no later event / segment boundary" : `skip to T+${next.toFixed(1)}s`;
  }
}

// topic filter (search bar in the TIME row's left column): matches part id/label,
// topic name and full topic path; all whitespace-separated words must match
function topicMatches(part, topic, q) {
  if (!q) return true;
  const hay = `${part.id} ${part.label || ""} ${topic.name} ${topic.path || ""}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}
function applyTopicFilter() {
  const q = state.search.trim();
  document.querySelectorAll(".tl-row.part").forEach((rowEl) => {
    const part = state.rec.parts.find((p) => p.id === rowEl.dataset.part);
    if (!part) return;
    const partHit = !q || `${part.id} ${part.label || ""}`.toLowerCase().includes(q.toLowerCase());
    rowEl.style.display = partHit || part.topics.some((t) => topicMatches(part, t, q)) ? "" : "none";
  });
  document.querySelectorAll(".tl-row.topic").forEach((rowEl) => {
    const { part, topic: name } = splitTopicKey(rowEl.dataset.topic);
    const p = state.rec.parts.find((x) => x.id === part);
    const t = p && p.topics.find((x) => x.name === name);
    rowEl.style.display = t && topicMatches(p, t, q) ? "" : "none";
  });
}

function renderCompactMarkers(lane, laneW) {
  const map = syncTimelineMap(laneW);
  const normalized = normalizeCompactPeriods(activeCompactRecords(), state.tView.t0, state.tView.t1, laneW);
  for (const rec of normalized) {
    const x0 = timeToX(rec.t0, map), x1 = timeToX(rec.t1, map);
    if (!(x1 > x0)) continue;
    const el = document.createElement("div");
    el.className = "compact-period";
    el.dataset.id = rec.id;
    el.dataset.t0 = rec.t0;
    el.dataset.t1 = rec.t1;
    el.style.left = `${x0}px`;
    el.style.width = `${Math.max(2, x1 - x0)}px`;
    el.textContent = rec.name || "compact";
    el.title = `${rec.name || "compact period"}: T+${rec.t0.toFixed(1)}–${rec.t1.toFixed(1)}s · ${Math.round(x1 - x0)}px\nLeft-click for options; right-click to expand / recompress`;
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const period = { t0: rec.t0, t1: rec.t1, name: rec.name };
      // Compact markers are display geometry, not a playback selection. Merely
      // opening their menu must not arm timeSel clock bounds or clamp seeking.
      showCompactPeriodMenu(period, e.clientX, e.clientY);
    });
    lane.appendChild(el);
  }
}

// Time-varying subscriptions: topic rows whose path is NOT in the object's
// active list at the playhead are dimmed (sub-off). The active list is the
// latest full-list record at or before t on /mviz/objects/<id>/topics; before
// the first record the object has no subscriptions. DOM work only happens
// when a part's active record index changes (playback crosses a change time).
const subIdx = new Map(); // partId -> last applied record index
function updateSubscriptionRows(t) {
  const rec = state.rec;
  if (!rec) return;
  const tl = document.getElementById("timeline");
  if (!tl) return;
  for (const part of rec.parts) {
    const idx = subscriptionIndexAt(part, t);
    if (idx === -2 || subIdx.get(part.id) === idx) continue; // no history / unchanged
    subIdx.set(part.id, idx);
    const active = new Set(idx >= 0 ? part.connections.topics[idx] : []);
    for (const r of tl.querySelectorAll(`.tl-row.topic[data-part="${CSS.escape(part.id)}"]`)) {
      if (r.dataset.intrinsic === "1") continue; // intrinsic position row stays
      const off = !active.has(r.dataset.path);
      r.classList.toggle("sub-off", off);
      const lab = r.querySelector(".tl-label");
      if (lab) {
        const base = lab.dataset.baseTitle || lab.title;
        lab.dataset.baseTitle = base;
        lab.title = off ? `${base} — not subscribed at the playhead time` : base;
      }
    }
  }
}

// idle objects (alive but not drawn at the playhead): dim the object row —
// same pattern as updateSubscriptionRows, toggled only on transitions
const idleRowState = new Map();
function updateIdleRows(t) {
  const rec = state.rec;
  if (!rec) return;
  const tl = document.getElementById("timeline");
  if (!tl) return;
  for (const part of rec.parts) {
    const idle = partIdleAt(part, t);
    if (idleRowState.get(part.id) === idle) continue;
    idleRowState.set(part.id, idle);
    for (const r of tl.querySelectorAll(`.tl-row.part[data-part="${CSS.escape(part.id)}"]`)) {
      r.classList.toggle("idle", idle);
      const lab = r.querySelector(".tl-label");
      if (lab) {
        const base = lab.dataset.baseTitle || lab.title;
        lab.dataset.baseTitle = base;
        lab.title = idle ? `${base} — idle at the playhead time (alive, not drawn)` : base;
      }
    }
  }
}

function renderTimelineRows() {
  clearEvDragVisuals(); // a rebuild also cancels any in-progress kind drag visuals
  subIdx.clear(); // rows are rebuilt: re-apply subscription dimming from scratch
  const tl = document.getElementById("timeline");
  const ph = document.getElementById("playhead");
  // measure the lane BEFORE removing the rows (a detached row has width 0)
  const prevLane = tl.querySelector(".tl-lane");
  const measuredLaneW = (prevLane && prevLane.getBoundingClientRect().width) || tl.clientWidth - 280 || 600;
  const laneW = Math.max(1, measuredLaneW);
  syncTimelineMap(laneW);
  tl.querySelectorAll(".tl-row").forEach((r) => r.remove());
  const rec = state.rec;
  const dur = rec.duration_s;
  const { t0, t1 } = state.tView;
  const w = t1 - t0;
  const add = (r) => tl.insertBefore(r, ph);

  // time axis — no button: clicking the LEFT side of the time/segments/events
  // rows (their label strip) collapses/expands the timebar (see buildTimeline)
  const axis = row("time");
  const axisLab = axis.querySelector(".tl-label");
  // no "TIME" text anymore: the left column is a topic filter search bar;
  // the selected/total counter lives in the static bottom bar
  axisLab.innerHTML = `<button class="tl-toggle" title="collapse / expand the timebar (keeps time, segments, events)">${state.compactTL ? "▸" : "▾"}</button>` +
    `<input id="tl-search" class="tl-search" type="text" placeholder="filter topics…" title="filter the topic rows below (matches part, topic name, topic path)">`;
  axisLab.querySelector(".tl-toggle").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleCompact();
  });
  axisLab.title = "Click the left side of the timebar (outside the search box) to collapse / expand it (keeps time, segments, events)";
  const searchEl = axisLab.querySelector("#tl-search");
  searchEl.value = state.search;
  searchEl.addEventListener("input", () => {
    state.search = searchEl.value;
    localStorage.setItem("mviz-search", state.search);
    applyTopicFilter(); // live filter without rebuilding the rows (keeps focus)
  });
  const axisLane = axis.querySelector(".tl-lane");
  // Pixel-aware step plus map-aware label placement. Compact spans are only
  // ~40 px wide, so their internal tick labels would otherwise pile up on top
  // of the marker; the marker tooltip retains the exact bounds instead.
  const step = niceStep(w, laneW / Math.max(1e-9, w));
  const map = syncTimelineMap(laneW);
  const compactZones = map.segments.filter((s) => s.compact).map((s) => ({ x0: s.x0 - 32, x1: s.x1 + 32 }));
  let lastLabelX = -Infinity;
  for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
    const xPct = pct(t);
    const xPx = (xPct / 100) * laneW;
    const tick = document.createElement("div");
    tick.className = "axis-tick";
    tick.style.left = xPct + "%";
    axisLane.appendChild(tick);
    const inCompactZone = compactZones.some((z) => xPx >= z.x0 && xPx <= z.x1);
    if (inCompactZone || xPx - lastLabelX < 68) continue;
    const lab = document.createElement("div");
    lab.className = "axis-lab";
    lab.style.left = xPct + "%";
    lab.textContent = `T+${Math.round(t)}s`;
    axisLane.appendChild(lab);
    lastLabelX = xPx;
  }
  renderCompactMarkers(axisLane, laneW);
  add(axis);

  // segments (clamped to the visible window). Segments may OVERLAP (e.g. the
  // booster return burn runs while stage-2/kick burns continue) — overlapping
  // ones are packed into stacked lanes with a greedy interval assignment.
  // The row fully minimizes to its header via the ▸/▾ toggle (state.segCollapsed).
  const segRow = row("segments");
  const segLabel = segRow.querySelector(".tl-label");
  const segLane = segRow.querySelector(".tl-lane");
  const segCollapsed = !!state.segCollapsed;
  let segRowH = 24; // minimized: header row only
  if (!segCollapsed) {
    const visSegs = rec.segments
      .map((s) => ({ ...s, a: Math.max(s.t_start, t0), b: Math.min(s.t_end, t1) }))
      .filter((s) => s.b > s.a)
      .sort((x, y) => x.t_start - y.t_start || x.t_end - y.t_end);
    const laneEnds = [];
    for (const s of visSegs) {
      let lane = laneEnds.findIndex((end) => end <= s.t_start + 1e-9);
      if (lane < 0) {
        laneEnds.push(s.t_end);
        lane = laneEnds.length - 1;
      } else laneEnds[lane] = s.t_end;
      s.lane = lane;
    }
    const nLanes = Math.max(1, laneEnds.length);
    segRowH = Math.max(22, 4 + nLanes * 17);
    for (const s of visSegs) {
      const el = document.createElement("div");
      el.className = "seg";
      el.style.left = Math.max(0, pct(s.a)) + "%";
      el.style.width = Math.min(100, pct(s.b)) - Math.max(0, pct(s.a)) + "%";
      el.style.top = 2 + s.lane * 17 + "px";
      el.textContent = s.name;
      el.dataset.t0 = s.t_start;
      el.dataset.t1 = s.t_end;
      el.title = `${s.name}: T+${s.t_start}s – T+${s.t_end}s — click to select this period, double-click to focus`;
      // click = select this segment's period (shown in the bottom status bar, events light up)
      el.addEventListener("click", (e) => {
        const period = { t0: s.t_start, t1: s.t_end, name: s.name }; // name shown when plots highlight the selection
        const alreadySelected = samePeriod(state.timeSel, period);
        state.timeSel = period;
        renderTimeSel();
        if (alreadySelected && e.detail !== 2) {
          e.stopPropagation();
          showCompactPeriodMenu(period, e.clientX, e.clientY);
        }
      });
      // double-click = focus (zoom the time window) into the segment
      el.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        setTView(s.t_start, s.t_end);
        state.timeSel = null;
        renderTimeSel();
      });
      segLane.appendChild(el);
    }
  }
  segRow.style.height = segRowH + "px";
  segRow.classList.toggle("minimized", segCollapsed);
  segLabel.innerHTML = `<span>segments</span><button class="ev-toggle" title="collapse / expand the segments lane (fully minimizes)">${segCollapsed ? "▸" : "▾"}</button>`;
  segLabel.querySelector(".ev-toggle").addEventListener("click", (e) => {
    e.stopPropagation();
    state.segCollapsed = !state.segCollapsed;
    renderTimelineRows();
  });
  add(segRow);
  // the events row sticks right below the (now variable-height) segments row
  const evStickyTop = 24 + segRowH;

  // events: one sublevel per kind (its own shape + color, user-customizable);
  // sublevels are reordered by dragging their legend chips. The ▸/▾ toggle
  // FULLY minimizes the row to its header (state.evCollapsed); compact timebar
  // mode alone still keeps the top 4 sublevels visible.
  const evRow = row("events");
  evRow.style.top = evStickyTop + "px"; // sticky offset below the variable-height segments row
  const evLabel = evRow.querySelector(".tl-label");
  const evLane = evRow.querySelector(".tl-lane");
  const kinds = [...new Set(rec.events.map((e) => e.kind || "event"))];
  const order = [
    ...state.evOrder.filter((k) => kinds.includes(k)),
    ...kinds.filter((k) => !state.evOrder.includes(k)),
  ];
  state.evOrder = order;
  // Bag-defined event styling: shape/color ride in the Event messages and
  // are group-consistent per kind (EventStyleRule). They seed evStyle when
  // the user has no saved override for that kind (localStorage wins);
  // otherwise the app default assignment applies.
  const bagStyle = {};
  for (const e of rec.events) {
    const k = e.kind || "event";
    if (!bagStyle[k] && (e.shape || e.color)) {
      bagStyle[k] = { shape: e.shape || null, color: e.color || null };
    }
  }
  order.forEach((k, i) => {
    if (!state.evStyle[k]) {
      const b = bagStyle[k] || {};
      state.evStyle[k] = {
        shape: b.shape || SHAPES[i % SHAPES.length],
        color: b.color || PALETTE[i % PALETTE.length],
      };
    }
  });
  const manyLevels = order.length > 4;
  const top4 = state.compactTL && !state.evCollapsed && manyLevels; // compact mode keeps the top 4
  const evHidden = !!state.evCollapsed;                             // manual toggle: fully minimized
  const visN = evHidden ? 0 : top4 ? 4 : order.length;
  evRow.classList.toggle("collapsed", visN < order.length);
  evRow.classList.toggle("minimized", evHidden);
  evRow.style.height = (evHidden ? 26 : Math.max(38, 4 + 25 + visN * 25)) + "px"; // header + sublevels (25px each)
  evLabel.classList.add("events-label");
  evLabel.innerHTML = `<span>events</span><button class="ev-toggle" title="collapse / expand event sublevels (fully minimizes)">${evHidden ? "▸" : "▾"}</button><div class="ev-side"></div>`;
  evLabel.title = "Click the left side of the timebar to collapse / expand it";
  const evSide = evLabel.querySelector(".ev-side");
  evLabel.querySelector(".ev-toggle").addEventListener("click", (e) => {
    e.stopPropagation();
    state.evCollapsed = !state.evCollapsed;
    renderTimelineRows();
  });
  const evStyleMenu = (k) => [
    { info: true, head: true, label: `event sublevel: ${k}` },
    ...SHAPES.map((sh) => ({
      label: `${sh}${state.evStyle[k].shape === sh ? " ✓" : ""}`,
      action: () => {
        state.evStyle[k].shape = sh;
        localStorage.setItem("mviz-evstyle", JSON.stringify(state.evStyle));
        renderTimelineRows();
      },
    })),
    {
      sep: true,
    },
    {
      label: "color",
      color: state.evStyle[k].color,
      action: (v) => {
        state.evStyle[k].color = v;
        localStorage.setItem("mviz-evstyle", JSON.stringify(state.evStyle));
        renderTimelineRows();
      },
    },
  ];
  // each event row (sublevel) has its type name on the LEFT side (label column),
  // vertically aligned with the row — a dedicated grip reorders it, while the
  // chip body/markers keep right-click shape/color; row lines span the full width
  const EV_HEAD_H = 25; // "EVENTS ▾" header row at the top of the label column
  order.forEach((k, li) => {
    if (evHidden || (top4 && li >= 4)) return; // hidden by CSS anyway; skip heads + markers
    const st = state.evStyle[k];
    // left-column head, aligned with the lane sublevel row
    const head = document.createElement("div");
    head.className = "ev-subhead";
    // .ev-side starts at top:25px (below the "EVENTS ▾" header); the lane sublevel
    // sits at 2 + 25 + li*25 absolute — so the head must be at 2 + li*25 inside
    // .ev-side to line up exactly with its event row
    head.style.top = 2 + li * 25 + "px";
    head.draggable = false; // only the dedicated handle below starts a drag
    head.dataset.kind = k;
    head.innerHTML = `<span class="ev-drag-handle" draggable="true" role="button" aria-label="Reorder event kind ${k}" title="Drag to reorder sublevels">⠿</span>${shapeSVG(st.shape, st.color, 12)}<span class="ev-kind">${k}</span>`;
    const handle = head.querySelector(".ev-drag-handle");
    handle.draggable = true;
    head.title = "use the grip to reorder — right-click the chip or a marker to change shape / color";
    handle.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      evDragKind = k;
      e.dataTransfer.setData(EV_KIND_MIME, k);
      e.dataTransfer.effectAllowed = "move";
      head.classList.add("dragging");
      handle.classList.add("dragging");
    });
    handle.addEventListener("dragend", () => clearEvDragVisuals());
    // Do not open the shape/color menu from the reorder handle.
    handle.addEventListener("contextmenu", (e) => e.stopPropagation());
    const wireDropTarget = (target) => {
      target.addEventListener("dragover", (e) => {
        const types = Array.from(e.dataTransfer?.types || []);
        if (types.length && !types.includes(EV_KIND_MIME)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        clearEvDragTargets();
        head.classList.add("drag-over");
        target.classList.add("drag-over");
      });
      target.addEventListener("drop", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const dragKind = e.dataTransfer?.getData(EV_KIND_MIME) || evDragKind;
        clearEvDragVisuals();
        if (!dragKind || dragKind === k) return;
        const arr = [...state.evOrder];
        arr.splice(arr.indexOf(dragKind), 1);
        arr.splice(arr.indexOf(k), 0, dragKind);
        state.evOrder = arr;
        localStorage.setItem("mviz-evorder", JSON.stringify(arr));
        renderTimelineRows();
      });
    };
    // Both the left-chip row and its aligned lane row accept the drop; neither
    // is draggable itself.
    wireDropTarget(head);
    head.addEventListener("contextmenu", (e) => {
      if (e.target.closest(".ev-drag-handle")) return;
      e.preventDefault();
      showCtx(e.clientX, e.clientY, [evStyleMenu(k)]);
    });
    evSide.appendChild(head);
    const sub = document.createElement("div");
    sub.className = "ev-sublevel";
    sub.style.top = 2 + EV_HEAD_H + li * 25 + "px";
    sub.dataset.kind = k;
    wireDropTarget(sub);
    for (const ev of rec.events) {
      if ((ev.kind || "event") !== k || ev.t < t0 || ev.t > t1) continue;
      const mk = document.createElement("div");
      mk.className = "ev-mark";
      mk.style.left = pct(ev.t) + "%";
      mk.innerHTML = shapeSVG(st.shape, st.color, 13);
      mk.dataset.t = ev.t;
      mk.addEventListener("click", () => seek(ev.t));
      mk.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        showCtx(e.clientX, e.clientY, [evStyleMenu(k)]);
      });
      sub.appendChild(mk);
      const lab = document.createElement("div");
      lab.className = "ev-name";
      lab.style.left = pct(ev.t) + "%";
      lab.style.color = st.color;
      lab.textContent = ev.name;
      lab.dataset.t = ev.t;
      lab.addEventListener("click", () => seek(ev.t));
      sub.appendChild(lab);
      sub._names = sub._names || [];
      sub._names.push(lab);
    }
    // fade overlapping event names within this sublevel (full opacity on hover)
    const laneW = evLane.clientWidth || 800;
    const boxes = (sub._names || []).map((l) => ({ el: l, x: (parseFloat(l.style.left) / 100) * laneW, w: l.textContent.length * 5.6 + 8 }));
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++)
        if (boxes[i].x < boxes[j].x + boxes[j].w && boxes[j].x < boxes[i].x + boxes[i].w) {
          boxes[i].el.classList.add("faded");
          boxes[j].el.classList.add("faded");
        }
    evLane.appendChild(sub);
  });
  add(evRow);

  // parts + topics
  for (const part of rec.parts) {
    const color = partColor(part.id);
    const contracted = state.contracted.has(part.id);
    const head = row("part");
    head.dataset.part = part.id;
    if (part.parent) head.dataset.hasparent = "1";
    // object-tree depth indentation (parents may nest deeper than one level)
    let depth = 0;
    const seen = new Set([part.id]);
    for (let pp = part.parent; pp && !seen.has(pp); ) {
      depth++; seen.add(pp);
      const parent = rec.parts.find((x) => x.id === pp);
      pp = parent && parent.parent;
    }
    if (depth > 1) head.querySelector(".tl-label").style.paddingLeft = `${28 + (depth - 1) * 18}px`;
    const headLab = head.querySelector(".tl-label");
    headLab.innerHTML =
      `<span class="part-toggle" title="contract / expand">${contracted ? "▸" : "▾"}</span>` +
      `<input type="checkbox" class="part-vis" ${(state.partVis[part.id] ?? true) ? "checked" : ""} data-part="${part.id}" title="show on globe">` +
      `<span class="swatch" style="background:${color}"></span>` +
      `<span class="part-name" title="click to select / follow (shift-click multi)">${part.label}</span>`;
    headLab.querySelector(".part-toggle").addEventListener("click", (e) => {
      e.stopPropagation();
      toggleContract(part.id);
    });
    headLab.querySelector(".part-vis").addEventListener("change", (e) => setPartVisible(part.id, e.target.checked));
    headLab.querySelector(".part-name").addEventListener("click", (e) => {
      onPartClick(e, part.id);
      setInspector({ kind: "part", partId: part.id }); // part settings in the panel
    });
    // hovering a part row in the timeline highlights its 3D track
    head.addEventListener("mouseenter", () => globePanes().forEach((p) => setHoverPart(p, part.id)));
    head.addEventListener("mouseleave", () => globePanes().forEach((p) => setHoverPart(p, null)));
    head.addEventListener("contextmenu", (e) => {
      if (e.target.classList.contains("part-vis")) return;
      e.preventDefault();
      showCtx(e.clientX, e.clientY, [
        partInfoLines(part),
        [
          { sep: true },
          { label: "Select part", action: () => selectOnly(part.id) },
          { label: "Zoom to part", action: () => zoomToSelection([part.id]) },
          { label: (state.partVis[part.id] ?? true) ? "Hide on globe" : "Show on globe", action: () => setPartVisible(part.id, !(state.partVis[part.id] ?? true)) },
          { label: (state.trace[part.id] ?? true) ? "Hide trace on globe" : "Show trace on globe", action: () => setTrace(part.id, !(state.trace[part.id] ?? true)) },
        ],
      ]);
    });
    // contracted part: density gradient of active topics per time zone
    if (contracted) {
      const lane = head.querySelector(".tl-lane");
      const NB = 120;
      const counts = new Array(NB).fill(0);
      for (const topic of part.topics) {
        for (let b = 0; b < NB; b++) {
          const tb = t0 + ((b + 0.5) / NB) * w;
          if (tb >= topic.t_start && tb <= topic.t_end) counts[b]++;
        }
      }
      const max = Math.max(1, ...counts);
      const col = partColor(part.id);
      for (let b = 0; b < NB; b++) {
        if (!counts[b]) continue;
        const d = document.createElement("div");
        d.className = "density";
        const ba = t0 + (b / NB) * w, bb = t0 + ((b + 1) / NB) * w;
        const left = Math.max(0, Math.min(100, pct(ba)));
        const right = Math.max(0, Math.min(100, pct(bb)));
        d.style.left = left + "%";
        d.style.width = Math.max(0, right - left) + "%";
        d.style.background = hexToRgba(col, 0.15 + 0.75 * (counts[b] / max));
        d.title = `${part.id}: ${counts[b]}/${part.topics.length} active topics @ T+${Math.round(t0 + ((b + 0.5) / NB) * w)}s`;
        lane.appendChild(d);
      }
    }
    add(head);

    if (contracted) continue; // hide this part's topic rows

    for (const topic of part.topics) {
      const key = topicKey(part.id, topic.name);
      const r = row("topic");
      r.dataset.topic = key;
      r.dataset.part = part.id;
      r.dataset.path = topic.name;
      if (topic.intrinsic) r.dataset.intrinsic = "1"; // position row: always active
      if (topic.const) r.classList.add("const"); // constant variable -> 45° gray zebra
      const lab = r.querySelector(".tl-label");
      const dtype = topicDtype(topic);
      lab.innerHTML = `<span class="tsel" title="click: select / deselect this topic\nrow click: select only this one · ctrl+click: toggle · shift+click: range"></span><span class="ticon" title="type: ${topic.type} · dtype: ${dtype}${topic.const ? " · constant" : ""}${topic.interp === "step" ? " · step (sparse samples)" : ""}${topic.intrinsic ? " · object position (from /mviz/objects snapshots)" : ""}">${typeIcon(dtype)}</span><span class="tname" title="${topic.path || topic.name}">${topicLabel(topic)}</span><span class="units">${topicUnitsStr(topic, key)}</span>${topic.const ? '<span class="const-tag">const</span>' : ""}${topic.intrinsic ? '<span class="const-tag intr-tag" title="intrinsic object position stream">obj</span>' : ""}`;
      lab.draggable = true;
      lab.title = `${topic.type} · ${dtype} · [T+${topic.t_start}s, T+${topic.t_end}s] — drag onto a view to plot (a multi-selection plots 2 topics X-vs-Y / 3 topics as 3D), right-click for details`;
      lab.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("application/x-mviz-topic", JSON.stringify({ part: part.id, topic: topic.name }));
        e.dataTransfer.effectAllowed = "copy";
        // dragging one of several selected topics carries the WHOLE selection
        if (state.topicSel.size > 1 && state.topicSel.has(key)) {
          const topics = allTopicKeys()
            .filter((k) => state.topicSel.has(k))
            .map((k) => splitTopicKey(k));
          e.dataTransfer.setData("application/x-mviz-topics", JSON.stringify(topics));
        }
      });
      lab.querySelector(".tsel").addEventListener("click", (e) => {
        e.stopPropagation();
        toggleTopicCircle(key);
      });
      lab.addEventListener("click", (e) => {
        if (e.target.closest(".tsel")) return; // the circle toggles, the row selects
        selectTopic(key, e);
        setInspector({ kind: "topic", partId: part.id, topicName: topic.name }); // topic settings in the panel
      });
      r.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        showCtx(e.clientX, e.clientY, [
          topicInfoLines(part, topic),
          [
            { sep: true },
            { label: state.pinned.has(key) ? "Unpin topic" : "Pin topic", action: () => togglePin(key) },
            { label: "Inspect topic (full ROS text)", action: async () => {
              const { openTopicInspector } = await import("./topicinspect.js");
              openTopicInspector(part.id, topic.name);
            } },
            { label: "Plot in new pane", action: () => plotTopicInNewPane(part.id, topic.name) },
            { label: "Copy topic path", action: () => navigator.clipboard && navigator.clipboard.writeText(topic.path || topic.name) },
          ],
        ]);
      });
      // thin 80%-alpha line across the whole active lifetime (clamped to the
      // visible window), plus isolated value dots and automatic crowd bars
      const lane = r.querySelector(".tl-lane");
      const pcol = topicColor(part.id, topic.name);
      // Lifetime-line geometry from the shared pure helper: clamped to the
      // visible window, finite and ordered (x1 >= x0) across compact-period
      // boundaries, so the line cannot disappear or invert on rerenders.
      const life = spanToPixels(topic.t_start, topic.t_end, map);
      if (life.visible) {
        const line = document.createElement("div");
        line.className = "topic-line";
        line.style.left = (life.x0 / map.width) * 100 + "%";
        line.style.width = ((life.x1 - life.x0) / map.width) * 100 + "%";
        line.style.background = pcol;
        line.title = `${key} active [T+${topic.t_start}s, T+${topic.t_end}s]`;
        line.dataset.t0 = topic.t_start;
        line.dataset.t1 = topic.t_end;
        lane.appendChild(line);
      }
      const s = topic.series || { t: [] };
      // The shared bottom-bar density pills control how many dots are drawn.
      // Compute the stride from VISIBLE samples, not the whole recording: when
      // the user zooms in, previously crowded samples must become individual
      // hoverable dots again. Cap only the DOM count to roughly one per 6 px.
      const visible = [];
      for (let k = 0; k < s.t.length; k++) {
        const tk = s.t[k];
        if (tk < topic.t_start - 1e-6 || tk > topic.t_end + 1e-6) continue;
        if (tk < t0 || tk > t1) continue;
        visible.push(k);
      }
      const maxDots = Math.max(20, Math.floor(laneW / 6));
      const stride = Math.max(1, Number(state.density) || 1, Math.ceil(visible.length / maxDots));
      const retained = [];
      for (let i = 0; i < visible.length; i += stride) {
        const k = visible[i], tk = s.t[k];
        retained.push({ k, t: tk, x: (pct(tk) / 100) * laneW });
      }
      // Always retain the final visible sample so a zoomed window does not lose
      // its right endpoint merely because the stride did not land on it.
      const lastVisible = visible[visible.length - 1];
      if (lastVisible !== undefined && retained[retained.length - 1]?.k !== lastVisible) {
        const tk = s.t[lastVisible];
        retained.push({ k: lastVisible, t: tk, x: (pct(tk) / 100) * laneW });
      }
      const dotRadius = 2.5;
      // Five-pixel dots need a little more than their diameter before they
      // are legible as separate hover targets. Below this gap, use one bar.
      const crowdGap = 8;
      const addDot = (sample) => {
        const { k, t: tk } = sample;
        const pt = document.createElement("div");
        pt.className = "topic-dot";
        pt.style.left = sample.x + "px";
        pt.style.background = pcol;
        // One dot = one ROS message: a click inspects exactly this sample (the
        // old value-bearing tooltip is gone; the inspector shows the full text).
        pt.setAttribute("data-message-t", tk);
        pt.setAttribute("data-message-index", k);
        pt.title = "Click to inspect this ROS message";
        pt.setAttribute("aria-label", "Click to inspect this ROS message");
        pt.dataset.t = tk;
        // Keep the single selected message highlighted across rerenders (the
        // rows are rebuilt on every renderTimelineRows).
        pt.classList.toggle("message-sel", messageSelMatches(state.messageSel, part.id, topic.name, tk));
        // A dot click must not also start the timeline's rubber-band/seek gesture
        // (that could move the playhead or open the compact-period menu
        // underneath the message inspector) or reset the zoom on double-click.
        pt.addEventListener("mousedown", (e) => e.stopPropagation());
        pt.addEventListener("dblclick", (e) => e.stopPropagation());
        pt.addEventListener("click", (e) => {
          e.stopPropagation();
          // Lazy import: messageinspect.js owns the single-message inspector; a
          // static import would create an evaluation cycle with the timeline.
          import("./messageinspect.js")
            .then((m) => m.selectMessage(part.id, topic.name, tk, k))
            .catch((err) => console.warn("Could not open the ROS message inspector", err));
        });
        lane.appendChild(pt);
      };
      const addCrowdBar = (run) => {
        const first = run[0], last = run[run.length - 1];
        const bar = document.createElement("div");
        bar.className = "topic-crowd-bar";
        bar.style.left = `${first.x - dotRadius}px`;
        bar.style.width = `${Math.max(6, last.x - first.x + 2 * dotRadius)}px`;
        bar.style.background = pcol;
        bar.dataset.t0 = first.t;
        bar.dataset.t1 = last.t;
        // Deliberately no per-sample value title: crowd bars are not hover targets.
        lane.appendChild(bar);
      };
      let run = [];
      const flushRun = () => {
        if (run.length === 1) addDot(run[0]);
        else if (run.length > 1) addCrowdBar(run);
        run = [];
      };
      for (const sample of retained) {
        if (run.length && Math.abs(sample.x - run[run.length - 1].x) >= crowdGap) flushRun();
        run.push(sample);
      }
      flushRun();
      add(r);
    }
  }
  refreshSelectionClasses();
  updateTopicSelClasses();
  applyTopicFilter();
  renderTimeSel();
  updatePlayhead(state.currentT || 0);
  updateSubscriptionRows(state.currentT || 0);
}

function seekFromEvent(e) {
  seek(tFromEvent(e));
}

// ---------------- settings UI owned by the timebar (rendered into #props) ----------------

// TIME target: timebar-specific settings
function renderTimeProps(el) {
  const dur = state.rec.duration_s;
  el.innerHTML =
    `<div class="prop-head">Time bar</div>` +
    `<div class="prop-row"><span class="k">compact</span><input type="checkbox" id="tp-compact" ${state.compactTL ? "checked" : ""} title="collapse the timebar to time/segments/events only"></div>` +
    `<div class="prop-row"><span class="k">window</span>T+ <input type="number" step="any" id="tp-t0" class="prop-input" style="width:64px" value="${state.tView.t0.toFixed(1)}"> – <input type="number" step="any" id="tp-t1" class="prop-input" style="width:64px" value="${state.tView.t1.toFixed(1)}"> s / T+${dur}s</div>` +
    `<div class="hint">The playhead carries the current time (T+…s) and auto-centers the time window (clamped at T+0 / T+end). ⏮/⏭ skip buttons are in the top bar next to Play. Click the ▾ chip in the TIME row to toggle compact mode.</div>`;
  el.querySelector("#tp-compact").addEventListener("change", (e) => toggleCompact());
  el.querySelector("#tp-t0").addEventListener("change", (e) => {
    const v = parseFloat(e.target.value);
    if (!isNaN(v)) setTView(Math.max(0, Math.min(v, state.tView.t1)), state.tView.t1);
  });
  el.querySelector("#tp-t1").addEventListener("change", (e) => {
    const v = parseFloat(e.target.value);
    if (!isNaN(v)) setTView(state.tView.t0, Math.min(state.rec.duration_s, Math.max(v, state.tView.t0)));
  });
}

// PART target: object-specific settings (timeline owns object rows)
function renderPartProps(el, partId) {
  const part = findPart(partId);
  if (!part) {
    el.innerHTML = '<div class="hint">object not found</div>';
    return;
  }
  const geom = part.geometry;
  const geomText = geom
    ? `${geom.type_name} scale=[${geom.scale.map((v) => +v.toFixed(2)).join(", ")}] m` +
      (geom.mesh_resource ? ` · ${geom.mesh_resource}` : "")
    : "—";
  el.innerHTML =
    `<div class="prop-head">${part.id}</div>` +
    propRow("label", part.label) +
    propRow("parent (object tree)", part.parent ?? "—") +
    propRow("state", part.state || (part.died == null ? "active" : "deactivated")) +
    propRow("abstract", part.abstract ? "yes (no position, not drawn on the map)" : "no") +
    propRow("born / died", `T+${part.born}s / ${part.died == null ? "—" : "T+" + part.died + "s"}`) +
    propRow("position", part.positionTopic ? `${part.positionTopic} (${part.topics[0]?.type || ""})` : "—") +
    propRow("geometry", geomText) +
    propRow("connected topics", part.topics.filter((t) => !t.intrinsic).length) +
    `<div class="prop-row"><span class="k">color</span><input type="color" id="prop-color" value="${partColor(partId)}"></div>` +
    `<div class="prop-row"><span class="k">visible</span><input type="checkbox" id="prop-vis" ${(state.partVis[partId] ?? true) ? "checked" : ""}></div>` +
    `<div class="prop-row"><span class="k">trace</span><input type="checkbox" id="prop-trace" ${(state.trace[partId] ?? true) ? "checked" : ""} title="show this object's trajectory on the globe"></div>`;
  el.querySelector("#prop-color").addEventListener("change", (e) => saveOverride(partId, { color: e.target.value }));
  el.querySelector("#prop-vis").addEventListener("change", (e) => setPartVisible(partId, e.target.checked));
  el.querySelector("#prop-trace").addEventListener("change", (e) => setTrace(partId, e.target.checked));
}

// TOPIC target: topic-specific information (timeline owns topic rows)
function renderTopicProps(el, partId, topicName) {
  const key = topicKey(partId, topicName);
  const topic = findTopic(partId, topicName);
  if (!topic) {
    el.innerHTML = '<div class="hint">topic not found</div>';
    return;
  }
  const s = topic.series || { t: [], v: [] };
  const vals = s.v || s.alt || s.position?.[0] || null;
  const firstMatrix = topic.type === "matrix" ? s.v?.[0] : null;
  const matrixDtype = firstMatrix?.length
    ? `float ×${firstMatrix.length}×${Math.max(...firstMatrix.map((row) => row?.length || 0))}`
    : "matrix";
  const dtype =
    topic.type === "matrix"
      ? matrixDtype
      : topic.type === "ephemeris"
      ? "float ×3 ECEF + float ×3 velocity"
      : topic.type === "relative_state"
      ? "float ×3 local + float ×4 (w,x,y,z)"
      : isPositionTopic(topic)
      ? "float ×3 (lat,lon,alt)"
      : topic.type === "quaternion"
      ? "float ×4 (w,x,y,z)"
      : vals?.length && vals.every((v) => Number.isInteger(v))
      ? "int"
      : "float";
  const valueHtml = topic.type === "matrix"
    ? matrixTableHtml(topic, state.currentT, key)
    : propRow("value @ cursor", s.t.length ? topicValueAt(topic, state.currentT, key) : "—");
  el.innerHTML =
    `<div class="prop-head">${topicLabel(topic)}</div>` +
    propRow("object", partId) +
    propRow("path", topic.path || "") +
    propRow("ros type", topic.ros_type || "") +
    propRow("type", topic.type) +
    propRow("dtype", dtype) +
    propRow("points", s.t.length) +
    propRow("first / last", s.t.length ? `T+${s.t[0]}s / T+${s.t[s.t.length - 1]}s` : "—") +
    propRow("lifetime", `[T+${topic.t_start}s, T+${topic.t_end}s]`) +
    valueHtml +
    `<div class="prop-row"><span class="k">ROS messages</span><span class="v"><button type="button" class="mini" id="prop-inspect" title="open a tab with every undecimated ROS message as plain text">Inspect topic</button></span></div>` +
    `<div class="prop-row"><span class="k">color</span><input type="color" id="prop-color" value="${topicColor(partId, topicName)}"></div>` +
    `<div class="prop-row"><span class="k">units</span><input type="text" id="prop-units" class="prop-input" value="${topicUnitsStr(topic, key)}"></div>` +
    `<div class="prop-row"><span class="k">pinned</span><input type="checkbox" id="prop-pin" ${state.pinned.has(key) ? "checked" : ""}></div>`;
  el.querySelector("#prop-inspect").addEventListener("click", async () => {
    const { openTopicInspector } = await import("./topicinspect.js");
    openTopicInspector(partId, topicName);
  });
  el.querySelector("#prop-color").addEventListener("change", (e) => saveOverride(key, { color: e.target.value }));
  el.querySelector("#prop-units").addEventListener("change", (e) => saveOverride(key, { units: e.target.value }));
  el.querySelector("#prop-pin").addEventListener("change", (e) => {
    e.target.checked ? state.pinned.add(key) : state.pinned.delete(key);
    localStorage.setItem("mviz-pins", JSON.stringify([...state.pinned]));
    renderPinned();
  });
}

function updatePlayhead(t) {
  const tl = document.getElementById("timeline");
  const lane = tl.querySelector(".tl-lane");
  const ph = document.getElementById("playhead");
  if (!lane || !ph) return;
  const rect = lane.getBoundingClientRect();
  const tlRect = tl.getBoundingClientRect();
  const map = syncTimelineMap(rect.width);
  const fraction = playheadFraction(t, map);
  const laneLeft = rect.left - tlRect.left + tl.scrollLeft;
  const lineWidth = ph.offsetWidth || 2;
  const x = clampPlayheadX(laneLeft + fraction * rect.width, laneLeft, rect.width, lineWidth);
  ph.style.left = x + "px";
  // The timeline is the scrolling element. Keep the absolute indicator glued
  // to its VISIBLE viewport instead of letting it scroll away with the rows.
  ph.style.top = `${tl.scrollTop}px`;
  ph.style.bottom = "auto";
  ph.style.height = `${tl.clientHeight}px`;
  // Time pill: clamp its center into the same lane, including at T+0 / T+end.
  const lab = ph.querySelector("#ph-time");
  if (lab) {
    lab.textContent = `T+${t.toFixed(1)}s`;
    const half = Math.max(0, Math.min(30, lab.offsetWidth / 2 || 30, Math.max(0, rect.width / 2 - 2)));
    const minX = laneLeft + half + 2;
    const maxX = laneLeft + rect.width - half - 2;
    const pillX = Math.max(minX, Math.min(maxX, x));
    lab.style.transform = `translateX(${pillX - x}px) translateX(-50%)`;
  }
  updateSkipButtons(t);
}


export { pct, tFromEvent, setTView, zoomTimeAround, niceStep, row, toggleCompact, buildTimeline, highlightSelection, renderTimeSel, renderTimelineRows, seekFromEvent, updatePlayhead, updateSkipButtons, toggleContract, selectTopic, toggleTopicCircle, updateTopicSelClasses, applyTopicFilter, prevMarker, nextMarker, renderTimeProps, renderPartProps, renderTopicProps, invalidateTimelineMap, updateSubscriptionRows, updateIdleRows };
