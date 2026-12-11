import { state, globePanes, findTopic, topicKey, topicValueAt } from './state.js';
import { updateInfoLayers, drawNED } from './view3d.js';
import { updatePinnedValues } from './settings.js';
import { followTick, followNow } from './selection.js';
import { updatePlayhead } from './timebar.js';
import { rebuildPlotData } from './plot2d.js';
function applyClockConfig() {
  const dur = state.rec.duration_s;
  const a = state.timeSel ? state.timeSel.t0 : 0;
  const b = state.timeSel ? state.timeSel.t1 : dur;
  for (const p of globePanes()) {
    const c = p.viewer.clock;
    c.startTime = Cesium.JulianDate.addSeconds(state.epoch, a, new Cesium.JulianDate());
    c.stopTime = Cesium.JulianDate.addSeconds(state.epoch, b, new Cesium.JulianDate());
    c.clockRange = state.mode === "once" ? Cesium.ClockRange.CLAMPED : Cesium.ClockRange.LOOP_STOP;
    c.multiplier = (state.mode === "back" ? -1 : 1) * state.rate;
  }
}

function rewireClock() {
  const master = globePanes()[0];
  if (!master) return;
  state.master = master.viewer;
  window.viewer = state.master;
  const c = state.master.clock;
  applyClockConfig();
  c.currentTime = Cesium.JulianDate.addSeconds(state.epoch, state.currentT || 0, new Cesium.JulianDate());
  c.shouldAnimate = true;
  for (const p of globePanes()) if (p.viewer !== state.master) p.viewer.clock.shouldAnimate = false;
  state.tickHandler = (clock) => onTick(clock);
  c.onTick.addEventListener(state.tickHandler);
}

function onTick(clock) {
  const t = Cesium.JulianDate.secondsDifference(clock.currentTime, state.epoch);
  state.currentT = t;
  for (const p of globePanes()) if (p.viewer !== state.master) p.viewer.clock.currentTime = clock.currentTime;
  for (const p of globePanes()) if (p.nedCanvas) drawNED(p);
  updateInfoLayers();
  updateHud(t);
  updateCockpit(t);
  updatePlayhead(t);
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

// cockpit readout (bottom-right): alt / speed / vertical speed of the followed part
function updateCockpit(t) {
  const el = document.getElementById("cockpit");
  if (!el) return;
  const id = [...state.selection][0] || "vehicle";
  const prop = state.partProps[id];
  if (!prop) {
    el.textContent = "";
    return;
  }
  const jd = (dt) => Cesium.JulianDate.addSeconds(state.epoch, t + dt, new Cesium.JulianDate());
  const p0 = prop.getValue(jd(0));
  if (!p0) {
    el.textContent = "";
    return;
  }
  const p1 = prop.getValue(jd(-1)) || p0;
  const c0 = Cesium.Cartographic.fromCartesian(p0);
  const c1 = Cesium.Cartographic.fromCartesian(p1);
  const speed = Cesium.Cartesian3.distance(p0, p1);
  const vz = c0.height - c1.height; // per 1 s step
  el.textContent = `${id}\nalt ${(c0.height / 1000).toFixed(2)} km · |v| ${speed.toFixed(0)} m/s · vz ${vz >= 0 ? "+" : ""}${vz.toFixed(0)} m/s`;
}

function seek(t) {
  if (state.timeSel) t = Math.max(state.timeSel.t0, Math.min(state.timeSel.t1, t)); // clamp to selection
  state.currentT = t;
  const jd = Cesium.JulianDate.addSeconds(state.epoch, t, new Cesium.JulianDate());
  for (const p of globePanes()) p.viewer.clock.currentTime = jd;
  updateHud(t);
  updatePlayhead(t);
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
  document.getElementById("hud-time").textContent = `T+ ${t.toFixed(1)} s`;
  const vprop = state.partProps["vehicle"];
  const hudV = document.getElementById("hud-vehicle");
  if (vprop) {
    const p = vprop.getValue(Cesium.JulianDate.addSeconds(state.epoch, t, new Cesium.JulianDate()));
    if (p) {
      const c = Cesium.Cartographic.fromCartesian(p);
      hudV.textContent = `vehicle alt ${(c.height / 1000).toFixed(1)} km`;
    }
  }
  const sel = state.selected;
  document.getElementById("hud-sel").textContent = sel
    ? sel.kind === "topic"
      ? `${sel.partId}/${sel.topicName}: ${topicValueAt(findTopic(sel.partId, sel.topicName), t, topicKey(sel.partId, sel.topicName))}`
      : `${sel.partId} selected`
    : "";
  if (state.master) {
    try {
      const clock = state.master.clock;
      const themeLabel = state.theme === "night" ? "Dark" : "Light";
      const zoomed = state.tView.t0 > 0 || state.tView.t1 < state.rec.duration_s;
      const win = zoomed ? ` · win T+${state.tView.t0.toFixed(0)}–${state.tView.t1.toFixed(0)}s` : "";
      const modeLabel = state.mode === "loop" ? "Loop" : state.mode === "once" ? "Once" : "Back";
      const sel = state.timeSel ? ` · sel T+${state.timeSel.t0.toFixed(0)}–${state.timeSel.t1.toFixed(0)}s` : "";
      document.getElementById("status").textContent =
        `${clock.shouldAnimate ? "Playing" : "Paused"} · T+ ${t.toFixed(1)} s · ${themeLabel} · ${Math.abs(clock.multiplier)}× · ${modeLabel}${win}${sel}`;
      document.getElementById("btn-play").textContent = clock.shouldAnimate ? "❚❚ Pause" : "▶ Play";
    } catch (_) { /* master viewer being torn down */ }
  }
  // exact time on top, editable (type to seek); selection bounds editable too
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

// HUD topic rows: name + value (with units) at the selected time, stacked in
// the translucent box at the top-left of the 3D view. Which topics appear is
// chosen in the settings panel (click the HUD box to jump there).
function renderHudTopics() {
  const el = document.getElementById("hud-topics");
  if (!el) return;
  el.innerHTML = "";
  state.hudRows = [];
  for (const key of state.hudTopics) {
    const [partId, name] = key.split("|");
    const topic = findTopic(partId, name);
    if (!topic) continue;
    const row = document.createElement("div");
    row.className = "hud-topic";
    row.innerHTML = `<span class="ht-name" title="${key}">${key}</span><span class="ht-val"></span>`;
    el.appendChild(row);
    state.hudRows.push({ key, partId, topicName: name, valEl: row.querySelector(".ht-val") });
  }
  updateHudTopicValues(state.currentT || 0);
}
function updateHudTopicValues(t) {
  for (const r of state.hudRows || []) {
    const topic = findTopic(r.partId, r.topicName);
    if (topic) r.valEl.textContent = topicValueAt(topic, t, r.key);
  }
}


export { applyClockConfig, rewireClock, onTick, updateCockpit, seek, updateHud, renderHudTopics, updateHudTopicValues };
