import { state, globePanes, findTopic, topicKey, topicValueAt, topicValueLines, topicLabel } from './state.js';
import { updateInfoLayers, drawNED, updateLabelOverlay } from './plotting_tools/mapview/view3d.js';
import { updatePinnedValues, toggleSidebar } from './settings.js';
import { followTick, followNow, refreshIdleVisibility } from './selection.js';
import { updatePlayhead, setTView, updateSubscriptionRows, updateIdleRows } from './timebar.js';
import { rebuildPlotData } from './plotting_tools/plot2d/plot2d.js';
import { clampSeekTime, stableCenteredView, centerThrottleDue } from './timeline_map.js';
function applyClockConfig() {
  const dur = state.rec.duration_s;
  const a = state.timeSel ? state.timeSel.t0 : 0;
  const b = state.timeSel ? state.timeSel.t1 : dur;
  const clocks = globePanes().map((p) => p.viewer.clock);
  // With no WebGL viewer there is still a lightweight master clock, so playback
  // and the timeline remain functional.
  if (!clocks.length && (state.master?.clock || state.fallbackClock)) {
    clocks.push(state.master?.clock || state.fallbackClock);
  }
  for (const c of clocks) {
    c.startTime = Cesium.JulianDate.addSeconds(state.epoch, a, new Cesium.JulianDate());
    c.stopTime = Cesium.JulianDate.addSeconds(state.epoch, b, new Cesium.JulianDate());
    c.clockRange = state.mode === "once" ? Cesium.ClockRange.CLAMPED : Cesium.ClockRange.LOOP_STOP;
    c.multiplier = (state.mode === "back" ? -1 : 1) * state.rate;
  }
}

function stopFallbackClock() {
  if (state.fallbackTimer) {
    clearInterval(state.fallbackTimer);
    state.fallbackTimer = null;
  }
}

function startFallbackClock() {
  if (state.fallbackTimer) return;
  state.fallbackTimer = setInterval(() => {
    const c = state.master?.clock;
    if (!c || c !== state.fallbackClock) return;
    c.tick();
  }, 50);
}

function rewireClock() {
  const master = globePanes()[0];
  if (master) {
    stopFallbackClock();
    state.fallbackClock = null;
    state.master = master.viewer;
    window.viewer = state.master;
  } else {
    if (!state.fallbackClock) {
      state.fallbackClock = new Cesium.Clock();
      state.fallbackClock.clockStep = Cesium.ClockStep.SYSTEM_CLOCK;
    }
    // A clock-only master keeps the existing toolbar/HUD code working without
    // requiring a Cesium.Viewer (which needs WebGL).
    state.master = { clock: state.fallbackClock };
    window.viewer = null;
  }
  const c = state.master.clock;
  applyClockConfig();
  c.currentTime = Cesium.JulianDate.addSeconds(state.epoch, state.currentT || 0, new Cesium.JulianDate());
  c.shouldAnimate = state.playing !== false;
  for (const p of globePanes()) if (p.viewer !== state.master) p.viewer.clock.shouldAnimate = false;
  state.tickHandler = (clock) => onTick(clock);
  c.onTick.addEventListener(state.tickHandler);
  if (!master) startFallbackClock();
}

// keep the playhead centered in the time window while playing — clamped at the
// edges, so near T+0 / T+end the playhead travels to the left/right instead
function centerTimeView(allowOutside = false) {
  // Never re-render the timeline mid-gesture: a rubber-band/zoom drag freezes
  // its start geometry, and a recenter rerender would rescale the lane under
  // the cursor. With compact periods the map is piecewise, so the jump would be
  // clearly visible. Centering resumes on the next tick after the gesture ends.
  if (state.timeDrag || state.selDrag) return;
  const periods = state.tabs?.[state.activeTab]?.compactPeriods || [];
  const view = stableCenteredView(
    state.currentT, state.tView.t0, state.tView.t1, state.rec?.duration_s, periods, allowOutside,
  );
  // Compact spans pin the current window. Tick-driven centering also refuses a
  // delayed catch-up jump after leaving that window; explicit seeks may recenter.
  if (view.changed) setTView(view.t0, view.t1);
}

function onTick(clock) {
  const t = Cesium.JulianDate.secondsDifference(clock.currentTime, state.epoch);
  if (!Number.isFinite(t)) return; // a broken clock must never poison timeline geometry
  state.currentT = t;
  const nowMs = performance.now();
  if (clock.shouldAnimate && centerThrottleDue(state._lastCenterAt, nowMs, 250)) {
    state._lastCenterAt = nowMs;
    // Wall-clock throttle: identical in forward/backward mode and at every
    // playback rate; recording-time deltas either stall or rerender every tick.
    centerTimeView();
  }
  for (const p of globePanes()) if (p.viewer !== state.master) p.viewer.clock.currentTime = clock.currentTime;
  for (const p of globePanes()) {
    if (p.nedCanvas) drawNED(p);
    updateLabelOverlay(p); // keep the HTML vehicle/event labels glued to their anchors
  }
  updateInfoLayers();
  updateHud(t);

  updatePlayhead(t);
  updateSubscriptionRows(t); // dim topic rows outside the active subscription list
  updateIdleRows(t);         // dim object rows while idle (alive, not drawn)
  for (const p of globePanes()) refreshIdleVisibility(p, t); // hide idle objects' entities
  updatePinnedValues(t);
  followTick();
  for (const p of state.panes) {
    if (Math.abs(t - (p._lastT ?? -1)) > 0.05) {
      p._lastT = t;
      if (p.chart) p.chart.update("none");
      if (p.type === "plot3d" && p._draw3d) p._draw3d();
    }
  }
}


function seek(t) {
  // Finite, selection-clamped seek target (pure helper, node-tested): NaN or
  // out-of-range input can never reach the clocks or the playhead geometry.
  t = clampSeekTime(t, state.timeSel, state.rec?.duration_s);
  state.currentT = t;
  state._lastCenterAt = 0; // a seek re-syncs centering in either direction
  centerTimeView(true); // explicit seeks may recenter from outside the old window
  const jd = Cesium.JulianDate.addSeconds(state.epoch, t, new Cesium.JulianDate());
  const liveGlobes = globePanes();
  for (const p of liveGlobes) p.viewer.clock.currentTime = jd;
  if (!liveGlobes.length && state.master?.clock) state.master.clock.currentTime = jd;
  updateHud(t);
  updatePlayhead(t);
  updateSubscriptionRows(t);
  updatePinnedValues(t);
  followNow();
  for (const p of state.panes) {
    if (p.chart) {
      p._lastT = t;
      p.chart.update("none");
    }
    if (p.type === "plot3d" && p._draw3d) p._draw3d();
  }
}

function updateHud(t) {
  // the HUD overlay shows ONLY the user-picked topics (table below the head);
  // T+ time / playback rate live in the bottom status bar, not here anymore
  if (state.master) {
    try {
      const clock = state.master.clock;
      const zoomed = state.tView.t0 > 0 || state.tView.t1 < state.rec.duration_s;
      const win = zoomed ? ` · win T+${state.tView.t0.toFixed(0)}–${state.tView.t1.toFixed(0)}s` : "";
      const modeLabel = state.mode === "loop" ? "Loop" : state.mode === "once" ? "Once" : "Back";
      const sel = state.timeSel ? ` · sel T+${state.timeSel.t0.toFixed(0)}–${state.timeSel.t1.toFixed(0)}s` : "";
      document.getElementById("status").textContent =
        `${clock.shouldAnimate ? "Playing" : "Paused"} · T+ ${t.toFixed(1)} s · ${Math.abs(clock.multiplier)}× · ${modeLabel}${win}${sel}`;
      const playButton = document.getElementById("btn-play");
      playButton.dataset.playing = String(clock.shouldAnimate);
      playButton.title = clock.shouldAnimate ? "Pause (Space)" : "Play (Space)";
      playButton.setAttribute("aria-label", clock.shouldAnimate ? "Pause (Space)" : "Play (Space)");
    } catch (_) { /* master viewer being torn down */ }
  }
  // Keep the hidden exact-time input and editable selection bounds synchronized.
  const inpT = document.getElementById("inp-time");
  if (inpT && document.activeElement !== inpT) inpT.value = t.toFixed(1);
  const selSpan = document.getElementById("sel-time");
  if (selSpan) {
    if (state.timeSel) {
      selSpan.style.display = "";
      const i0 = document.getElementById("inp-t0");
      const i1 = document.getElementById("inp-t1");
      if (document.activeElement !== i0) i0.value = state.timeSel.t0.toFixed(1);
      if (document.activeElement !== i1) i1.value = state.timeSel.t1.toFixed(1);
    } else selSpan.style.display = "none";
  }
  updateHudTopicValues(t);
}

// HUD overlay: a dark translucent table (name | value | unit) at the top-left of
// the 3D view. Draggable anywhere, fully minimizable to a pill, click a row to
// expand complex variables into multiple lines; click the frame to pick topics.
function renderHudTopics() {
  const tbl = document.getElementById("hud-table");
  if (!tbl) return;
  tbl.innerHTML = "";
  state.hudRows = [];
  for (const key of state.hudTopics) {
    const sep = key.indexOf("|");
    const partId = key.slice(0, sep), name = key.slice(sep + 1);
    const topic = findTopic(partId, name);
    if (!topic) continue;
    const tb = document.createElement("tbody");
    tb.className = "hud-topic";
    tb.dataset.key = key;
    tb.title = "click to expand all components";
    tb.addEventListener("click", (e) => {
      e.stopPropagation();
      if (state.hudExpanded.has(key)) state.hudExpanded.delete(key);
      else state.hudExpanded.add(key);
      renderHudTopics();
    });
    tbl.appendChild(tb);
    state.hudRows.push({ key, partId, topicName: name, tbody: tb });
  }
  updateHudTopicValues(state.currentT || 0);
}
function updateHudTopicValues(t) {
  for (const r of state.hudRows || []) {
    const topic = findTopic(r.partId, r.topicName);
    if (!topic) continue;
    const lines = topicValueLines(topic, t, r.key);
    const expanded = state.hudExpanded.has(r.key);
    const rows = expanded ? lines : [lines[0] || { name: r.key, value: "—", unit: "" }];
    r.tbody.innerHTML = rows
      .map(
        (ln, i) =>
          `<tr><td class="ht-name" title="${r.key}">${i === 0 ? topicLabel(topic) : ln.name}</td><td class="ht-val">${ln.value}</td><td class="ht-unit">${ln.unit}</td></tr>`
      )
      .join("");
  }
}

function minimizeHud(on) {
  localStorage.setItem("mviz-hudmin", on ? "1" : "0");
  document.getElementById("hud").style.display = on ? "none" : "";
  document.getElementById("hud-pill").style.display = on ? "flex" : "none";
}

function wireHud() {
  const hud = document.getElementById("hud");
  // restore position + minimized state
  try {
    const p = JSON.parse(localStorage.getItem("mviz-hudpos") || "null");
    if (p) {
      hud.style.left = p.left + "px";
      hud.style.top = p.top + "px";
    }
  } catch (_) {}
  if (localStorage.getItem("mviz-hudmin") === "1") minimizeHud(true);
  // drag anywhere on the HUD; a plain click (no drag) opens the settings picker
  let drag = null;
  hud.addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) return;
    const r = hud.getBoundingClientRect();
    drag = { ox: e.clientX - r.left, oy: e.clientY - r.top, sx: e.clientX, sy: e.clientY, moved: false };
    e.preventDefault();
  });
  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 4) drag.moved = true;
    if (drag.moved) {
      hud.style.left = e.clientX - drag.ox + "px";
      hud.style.top = e.clientY - drag.oy + "px";
    }
  });
  window.addEventListener("mouseup", (e) => {
    if (!drag) return;
    if (drag.moved) {
      const r = hud.getBoundingClientRect();
      const vp = document.getElementById("viewports").getBoundingClientRect();
      localStorage.setItem("mviz-hudpos", JSON.stringify({ left: Math.round(r.left - vp.left), top: Math.round(r.top - vp.top) }));
    } else if (!e.target.closest("button") && !e.target.closest(".hud-topic")) {
      if (!state.showSidebar) toggleSidebar(true);
      const sec = document.getElementById("sec-hud");
      if (sec) {
        sec.scrollIntoView({ behavior: "smooth", block: "center" });
        sec.classList.add("flash");
        setTimeout(() => sec.classList.remove("flash"), 1300);
      }
    }
    drag = null;
  });
  document.getElementById("hud-min").addEventListener("click", () => minimizeHud(true));
  document.getElementById("hud-pill").addEventListener("click", () => minimizeHud(false));
}

export { applyClockConfig, rewireClock, onTick, seek, centerTimeView, updateHud, renderHudTopics, updateHudTopicValues, wireHud };
