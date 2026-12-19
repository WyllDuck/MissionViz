import { state, partColor, topicColor, topicKey, allTopicKeys, splitTopicKey, topicUnitsStr, topicValueAt, findPart, findTopic, SHAPES, shapeSVG, globePanes, hexToRgba, PALETTE, topicDtype, typeIcon } from './state.js';
import { onPartClick, selectOnly, zoomToSelection, setPartVisible, setTrace, refreshSelectionClasses, updateGlobeSelection, setHoverPart } from './selection.js';
import { showCtx, topicInfoLines, partInfoLines } from './ctxmenu.js';
import { togglePin, setInspector, saveOverride, propRow, renderPinned } from './settings.js';
import { plotTopicInNewPane } from './panes.js';
import { seek, applyClockConfig } from './clock.js';
import { rebuildPlotData } from './plotting_tools/plot2d/plot2d.js';
function toggleContract(partId) {
  state.contracted.has(partId) ? state.contracted.delete(partId) : state.contracted.add(partId);
  localStorage.setItem("mviz-collapsed", JSON.stringify([...state.contracted]));
  renderTimelineRows();
}
function pct(t) {
  return ((t - state.tView.t0) / (state.tView.t1 - state.tView.t0)) * 100;
}
function tFromEvent(e) {
  const lane = document.querySelector("#timeline .tl-lane");
  const rect = lane.getBoundingClientRect();
  const f = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  return state.tView.t0 + f * (state.tView.t1 - state.tView.t0);
}
function setTView(t0, t1) {
  state.tView = { t0, t1 };
  renderTimelineRows();
  renderTimeSel();
  updatePlayhead(state.currentT);
}
function zoomTimeAround(t, f) {
  const dur = state.rec.duration_s;
  const w = Math.min(dur, Math.max(1, (state.tView.t1 - state.tView.t0) * f));
  let t0 = t - (t - state.tView.t0) * f;
  t0 = Math.max(0, Math.min(dur - w, t0));
  setTView(t0, t0 + w);
}
// time-axis step: with pxPerS given (lane pixel width / window seconds), pick the
// smallest step whose labels still fit (~44 px each) so the axis never overlaps
function niceStep(w, pxPerS = 0) {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  if (pxPerS > 0) {
    for (const s of steps) if (s * pxPerS >= 44) return s;
    return 3600;
  }
  for (const s of steps) if (w / s <= 12) return s;
  return 3600;
}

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

function buildTimeline(rec) {
  const tl = document.getElementById("timeline");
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
  });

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
        zoomTimeAround(tFromEvent(e), e.deltaY > 0 ? 1.25 : 0.8);
      } else {
        // trackpad scroll over the timebar controls the time being looked at
        e.preventDefault();
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        seek(state.currentT + d * 0.05);
      }
    },
    { passive: false }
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
  });
  tl.addEventListener("mousedown", (e) => {
    if (e.target.closest(".tl-label") || e.target.closest(".ev-mark") || e.target.closest(".ev-name") || e.target.closest(".ev-subhead") || e.target.closest(".seg")) return;
    if (e.ctrlKey || e.metaKey) {
      state.timeDrag = { tA: tFromEvent(e) };
      e.preventDefault();
      return;
    }
    state.selDrag = { tA: tFromEvent(e), x0: e.clientX, moved: false };
  });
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
  });
  window.addEventListener("mousemove", (e) => {
    if (state.timeDrag) {
      const tB = tFromEvent(e);
      const a = Math.min(state.timeDrag.tA, tB);
      const b = Math.max(state.timeDrag.tA, tB);
      if (b - a > 0.5) setTView(a, b);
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
  });
  window.addEventListener("mouseup", () => {
    if (state.selDrag) {
      if (!state.selDrag.moved) {
        seek(state.selDrag.tA); // plain click = seek
        state.timeSel = null;
        renderTimeSel();
      }
      state.selDrag = null;
    }
    state.timeDrag = null;
  });

  renderTimelineRows();
}

// the selected period lights up across the whole timeline: event markers, the
// segment that was clicked, and every topic data point / lifetime line inside it
function highlightSelection() {
  const sel = state.timeSel;
  const inSel = (t) => sel && t >= sel.t0 - 1e-9 && t <= sel.t1 + 1e-9;
  document.querySelectorAll(".ev-mark, .ev-name, .topic-dot").forEach((el) => {
    const t = parseFloat(el.dataset.t);
    el.classList.toggle("in-sel", !isNaN(t) && inSel(t));
  });
  document.querySelectorAll(".topic-line").forEach((el) => {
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
  const l = Math.min(100, Math.max(0, pct(state.timeSel.t0)));
  const r = Math.min(100, Math.max(0, pct(state.timeSel.t1)));
  d.style.left = rect.left - tlRect.left + (l / 100) * rect.width + "px";
  d.style.width = Math.max(2, ((r - l) / 100) * rect.width) + "px";
  tl.insertBefore(d, ph);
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
  const m = timeMarkers().filter((x) => x < t - 1e-6);
  return m.length ? Math.max(...m) : null;
}
function nextMarker(t) {
  const m = timeMarkers().filter((x) => x > t + 1e-6);
  return m.length ? Math.min(...m) : null;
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

function renderTimelineRows() {
  const tl = document.getElementById("timeline");
  const ph = document.getElementById("playhead");
  // measure the lane BEFORE removing the rows (a detached row has width 0)
  const prevLane = tl.querySelector(".tl-lane");
  const laneW = (prevLane && prevLane.getBoundingClientRect().width) || tl.clientWidth - 280 || 600;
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
  // no "TIME" text anymore: the left column is a topic filter search bar + the
  // selected/total counter
  axisLab.innerHTML = `<button class="tl-toggle" title="collapse / expand the timebar (keeps time, segments, events)">${state.compactTL ? "▸" : "▾"}</button>` +
    `<input id="tl-search" class="tl-search" type="text" placeholder="filter topics…" title="filter the topic rows below (matches part, topic name, topic path)">` +
    `<span id="tl-selcount" class="sel-count" title="selected topics / total topics">0/${totalTopicCount()} selected</span>`;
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
  // pixel-aware step: labels never overlap even on a narrow lane
  const step = niceStep(w, laneW / Math.max(1e-9, w));
  for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
    const lab = document.createElement("div");
    lab.className = "axis-lab";
    lab.style.left = pct(t) + "%";
    lab.textContent = `T+${Math.round(t)}s`;
    axisLane.appendChild(lab);
    const tick = document.createElement("div");
    tick.className = "axis-tick";
    tick.style.left = pct(t) + "%";
    axisLane.appendChild(tick);
  }
  add(axis);

  // segments (clamped to the visible window). Segments may OVERLAP (e.g. the
  // booster return burn runs while stage-2/kick burns continue) — overlapping
  // ones are packed into stacked lanes with a greedy interval assignment.
  const segRow = row("segments");
  segRow.querySelector(".tl-label").textContent = "segments";
  const segLane = segRow.querySelector(".tl-lane");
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
  const segRowH = Math.max(22, 4 + nLanes * 17);
  segRow.style.height = segRowH + "px";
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
    // click = select this segment's period (shown in the top bar, events light up)
    el.addEventListener("click", () => {
      state.timeSel = { t0: s.t_start, t1: s.t_end, name: s.name }; // name shown when plots highlight the selection
      renderTimeSel();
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
  add(segRow);
  // the events row sticks right below the (now variable-height) segments row
  const evStickyTop = 24 + segRowH;

  // events: one sublevel per kind (its own shape + color, user-customizable);
  // sublevels are reordered by dragging their legend chips — when collapsed
  // (or in compact timebar mode) only the top 4 sublevels stay visible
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
  order.forEach((k, i) => {
    if (!state.evStyle[k]) state.evStyle[k] = { shape: SHAPES[i % SHAPES.length], color: PALETTE[i % PALETTE.length] };
  });
  const evCollapsed = state.compactTL || state.evCollapsed;
  const manyLevels = order.length > 4;
  evRow.classList.toggle("collapsed", evCollapsed && manyLevels);
  const visN = evCollapsed && manyLevels ? 4 : order.length;
  evRow.style.height = Math.max(38, 4 + 25 + visN * 25) + "px"; // header row + sublevels (25px each)
  evLabel.classList.add("events-label");
  evLabel.innerHTML = `<span>events</span><button class="ev-toggle" title="collapse / expand event sublevels">${evCollapsed ? "▸" : "▾"}</button><div class="ev-side"></div>`;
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
  // vertically aligned with the row — grip + shape + name, draggable to reorder,
  // right-click to change shape/color; the row line spans the full width so it
  // coincides with the events list
  const EV_HEAD_H = 25; // "EVENTS ▾" header row at the top of the label column
  order.forEach((k, li) => {
    if (evCollapsed && manyLevels && li >= 4) return; // hidden by CSS anyway; skip markers
    const st = state.evStyle[k];
    // left-column head, aligned with the lane sublevel row
    const head = document.createElement("div");
    head.className = "ev-subhead";
    // .ev-side starts at top:25px (below the "EVENTS ▾" header); the lane sublevel
    // sits at 2 + 25 + li*25 absolute — so the head must be at 2 + li*25 inside
    // .ev-side to line up exactly with its event row
    head.style.top = 2 + li * 25 + "px";
    head.draggable = true;
    head.innerHTML = `<span class="grip">⠿</span>${shapeSVG(st.shape, st.color, 12)}<span class="ev-kind">${k}</span>`;
    head.title = "drag to reorder sublevels (top 4 show when collapsed) — right-click to change shape / color";
    head.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("application/x-mviz-evkind", k);
      e.dataTransfer.effectAllowed = "move";
    });
    head.addEventListener("dragover", (e) => e.preventDefault());
    head.addEventListener("drop", (e) => {
      e.preventDefault();
      const dragKind = e.dataTransfer.getData("application/x-mviz-evkind");
      if (!dragKind || dragKind === k) return;
      const arr = [...state.evOrder];
      arr.splice(arr.indexOf(dragKind), 1);
      arr.splice(arr.indexOf(k), 0, dragKind);
      state.evOrder = arr;
      localStorage.setItem("mviz-evorder", JSON.stringify(arr));
      renderTimelineRows();
    });
    head.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      showCtx(e.clientX, e.clientY, [evStyleMenu(k)]);
    });
    evSide.appendChild(head);
    const sub = document.createElement("div");
    sub.className = "ev-sublevel";
    sub.style.top = 2 + EV_HEAD_H + li * 25 + "px";
    sub.dataset.kind = k;
    for (const ev of rec.events) {
      if ((ev.kind || "event") !== k || ev.t < t0 || ev.t > t1) continue;
      const title = `${ev.name} @ T+${ev.t.toFixed(1)}s (${k}) — click to seek, right-click to change shape/color`;
      const mk = document.createElement("div");
      mk.className = "ev-mark";
      mk.style.left = pct(ev.t) + "%";
      mk.innerHTML = shapeSVG(st.shape, st.color, 13);
      mk.title = title;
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
      lab.title = title;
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
        d.style.left = (b / NB) * 100 + "%";
        d.style.width = 100 / NB + "%";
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
      if (topic.const) r.classList.add("const"); // constant variable -> 45° gray zebra
      const lab = r.querySelector(".tl-label");
      const dtype = topicDtype(topic);
      lab.innerHTML = `<span class="tsel" title="click: select / deselect this topic\nrow click: select only this one · ctrl+click: toggle · shift+click: range"></span><span class="ticon" title="type: ${topic.type} · dtype: ${dtype}${topic.const ? " · constant" : ""}${topic.interp === "step" ? " · step (sparse samples)" : ""}">${typeIcon(dtype)}</span><span class="tname">${topic.name}</span><span class="units">${topicUnitsStr(topic, key)}</span>${topic.const ? '<span class="const-tag">const</span>' : ""}`;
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
            { label: "Plot in new pane", action: () => plotTopicInNewPane(part.id, topic.name) },
            { label: "Copy topic path", action: () => navigator.clipboard && navigator.clipboard.writeText(`${part.id}/${topic.name}`) },
          ],
        ]);
      });
      // thin 80%-alpha line across the whole active lifetime (clamped to the
      // visible window), plus a dot at each data point; hover a dot for its value
      const lane = r.querySelector(".tl-lane");
      const pcol = topicColor(part.id, topic.name);
      const la = Math.max(topic.t_start, t0);
      const lb = Math.min(topic.t_end, t1);
      if (lb > la) {
        const line = document.createElement("div");
        line.className = "topic-line";
        line.style.left = Math.max(0, pct(la)) + "%";
        line.style.width = Math.min(100, pct(lb)) - Math.max(0, pct(la)) + "%";
        line.style.background = pcol;
        line.title = `${key} active [T+${topic.t_start}s, T+${topic.t_end}s]`;
        line.dataset.t0 = topic.t_start;
        line.dataset.t1 = topic.t_end;
        lane.appendChild(line);
      }
      const s = topic.series;
      // traffic density setting (sidebar pills) controls how many dots are drawn
      const stride = Math.max(state.density, Math.ceil(s.t.length / 400));
      for (let k = 0; k < s.t.length; k += stride) {
        const tk = s.t[k];
        if (tk < topic.t_start - 1e-6 || tk > topic.t_end + 1e-6) continue;
        if (tk < t0 || tk > t1) continue;
        const valStr =
          topic.type === "position_lla"
            ? `lat ${s.lat[k].toFixed(4)}°, lon ${s.lon[k].toFixed(4)}°, alt ${(s.alt[k] / 1000).toFixed(2)} km`
            : topic.type === "quaternion"
            ? `q=[${s.q[k].map((x) => x.toFixed(2)).join(",")}] (w,x,y,z)`
            : `${s.v[k]} ${topicUnitsStr(topic, key)}`;
        const pt = document.createElement("div");
        pt.className = "topic-dot";
        pt.style.left = pct(tk) + "%";
        pt.style.background = pcol;
        pt.title = `${key}\nT+${tk}s: ${valStr}`;
        pt.dataset.t = tk;
        lane.appendChild(pt);
      }
      add(r);
    }
  }
  refreshSelectionClasses();
  updateTopicSelClasses();
  applyTopicFilter();
  renderTimeSel();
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
    `<div class="prop-row"><span class="k">density</span><select id="tp-density"><option value="1" ${state.density === 1 ? "selected" : ""}>Normal</option><option value="5" ${state.density === 5 ? "selected" : ""}>Busy</option><option value="20" ${state.density === 20 ? "selected" : ""}>Very busy</option></select></div>` +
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
  el.querySelector("#tp-density").addEventListener("change", (e) => {
    state.density = parseInt(e.target.value, 10) || 1;
    localStorage.setItem("mviz-density", String(state.density));
    renderTimelineRows();
  });
}

// PART target: part-specific settings (timeline owns part rows)
function renderPartProps(el, partId) {
  const part = findPart(partId);
  if (!part) {
    el.innerHTML = '<div class="hint">part not found</div>';
    return;
  }
  el.innerHTML =
    `<div class="prop-head">${part.id}</div>` +
    propRow("label", part.label) +
    propRow("parent", part.parent ?? "—") +
    propRow("born / died", `T+${part.born}s / ${part.died == null ? "—" : "T+" + part.died + "s"}`) +
    propRow("topics", part.topics.length) +
    propRow("model", part.model ? `cyl L=${part.model.body_length}m r=${part.model.body_radius}m + cone ${part.model.nose_length}m` : "—") +
    `<div class="prop-row"><span class="k">color</span><input type="color" id="prop-color" value="${partColor(partId)}"></div>` +
    `<div class="prop-row"><span class="k">visible</span><input type="checkbox" id="prop-vis" ${(state.partVis[partId] ?? true) ? "checked" : ""}></div>` +
    `<div class="prop-row"><span class="k">trace</span><input type="checkbox" id="prop-trace" ${(state.trace[partId] ?? true) ? "checked" : ""} title="show this part's trajectory on the globe"></div>`;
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
  const s = topic.series;
  const vals = s ? s.v || s.alt : null;
  const dtype =
    topic.type === "position_lla"
      ? "float ×3 (lat,lon,alt)"
      : topic.type === "quaternion"
      ? "float ×4 (w,x,y,z)"
      : vals && vals.every((v) => Number.isInteger(v))
      ? "int"
      : "float";
  el.innerHTML =
    `<div class="prop-head">${key}</div>` +
    propRow("path", topic.path || "") +
    propRow("ros type", topic.ros_type || "") +
    propRow("type", topic.type) +
    propRow("dtype", dtype) +
    propRow("points", s ? s.t.length : 0) +
    propRow("first / last", s && s.t.length ? `T+${s.t[0]}s / T+${s.t[s.t.length - 1]}s` : "—") +
    propRow("lifetime", `[T+${topic.t_start}s, T+${topic.t_end}s]`) +
    propRow("value @ cursor", s ? topicValueAt(topic, state.currentT, key) : "—") +
    `<div class="prop-row"><span class="k">color</span><input type="color" id="prop-color" value="${topicColor(partId, topicName)}"></div>` +
    `<div class="prop-row"><span class="k">units</span><input type="text" id="prop-units" class="prop-input" value="${topicUnitsStr(topic, key)}"></div>` +
    `<div class="prop-row"><span class="k">pinned</span><input type="checkbox" id="prop-pin" ${state.pinned.has(key) ? "checked" : ""}></div>`;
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
  const pc = Math.min(100, Math.max(0, pct(t)));
  const x = rect.left - tlRect.left + (pc / 100) * rect.width;
  ph.style.left = x + "px";
  // time indicator pill on the playhead (clamped into the lane so it never hides
  // behind the left label strip or off the right edge)
  const lab = ph.querySelector("#ph-time");
  if (lab) {
    lab.textContent = `T+${t.toFixed(1)}s`;
    const half = Math.min(30, lab.offsetWidth / 2 || 30);
    const minX = rect.left - tlRect.left + half + 2;
    const maxX = rect.left - tlRect.left + rect.width - half - 2;
    lab.style.transform = `translateX(${Math.max(minX, Math.min(maxX, x)) - x}px) translateX(-50%)`;
  }
  updateSkipButtons(t);
}


export { pct, tFromEvent, setTView, zoomTimeAround, niceStep, row, toggleCompact, buildTimeline, highlightSelection, renderTimeSel, renderTimelineRows, seekFromEvent, updatePlayhead, updateSkipButtons, toggleContract, selectTopic, toggleTopicCircle, updateTopicSelClasses, applyTopicFilter, prevMarker, nextMarker, renderTimeProps, renderPartProps, renderTopicProps };
