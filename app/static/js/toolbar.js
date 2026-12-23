import { state } from './state.js';
import { applyTheme } from './theme.js';
import { applyClockConfig, seek, updateHud } from './clock.js';
import { renderTimeSel, prevMarker, nextMarker } from './timebar.js';
import { uploadBag } from './api.js';

function syncModeControls() {
  const modeSel = document.getElementById("sel-mode");
  const loopButton = document.getElementById("btn-loop");
  if (modeSel) modeSel.value = state.mode;
  if (!loopButton) return;
  const looping = state.mode === "loop";
  const label = looping
    ? "Loop playback — click to play once"
    : state.mode === "once"
      ? "Play once — click to loop"
      : "Backwards playback — click to loop";
  loopButton.setAttribute("aria-pressed", String(looping));
  loopButton.setAttribute("aria-label", label);
  loopButton.title = label;
}

function applyMode() {
  const dur = state.rec.duration_s;
  applyClockConfig();
  if (state.mode === "back" && state.currentT < dur * 0.5) seek(state.timeSel ? state.timeSel.t1 : dur);
  else if (state.mode !== "back" && state.currentT >= dur - 1e-6) seek(state.timeSel ? state.timeSel.t0 : 0);
  syncModeControls();
}

function togglePlayback() {
  if (!state.master?.clock) return;
  state.playing = !state.master.clock.shouldAnimate;
  state.master.clock.shouldAnimate = state.playing;
  updateHud(state.currentT || 0);
}

function wireToolbar() {
  document.getElementById("btn-theme").addEventListener("click", () => applyTheme(state.theme === "light" ? "night" : "light"));
  document.getElementById("btn-play").addEventListener("click", togglePlayback);
  // Space is the playback shortcut everywhere except while editing a control.
  // Focused buttons keep their native Space behavior for keyboard accessibility.
  window.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target?.closest?.("input, textarea, select, button, a, [contenteditable='true']")) return;
    if (!state.master?.clock) return;
    e.preventDefault();
    togglePlayback();
  });
  // ⏮/⏭ with the play button: skip to the previous / next event or segment
  // boundary (enable/disable + tooltips are maintained in timebar updatePlayhead)
  document.getElementById("btn-skip-prev").addEventListener("click", () => {
    const m = prevMarker(state.currentT);
    if (m !== null) seek(m);
  });
  document.getElementById("btn-skip-next").addEventListener("click", () => {
    const m = nextMarker(state.currentT);
    if (m !== null) seek(m);
  });
  // Start/End use the selected period when present; seek() also clamps to it.
  document.getElementById("btn-reset").addEventListener("click", () => seek(state.timeSel ? state.timeSel.t0 : 0));
  document.getElementById("btn-end").addEventListener("click", () => seek(state.timeSel ? state.timeSel.t1 : state.rec.duration_s));
  const rateSel = document.getElementById("sel-rate");
  rateSel.value = String(state.rate);
  rateSel.addEventListener("change", (e) => {
    state.rate = Number(e.target.value) || 20;
    applyMode();
  });
  const modeSel = document.getElementById("sel-mode");
  modeSel.addEventListener("change", (e) => {
    state.mode = e.target.value;
    localStorage.setItem("mviz-mode", state.mode);
    applyMode();
  });
  document.getElementById("btn-loop").addEventListener("click", () => {
    state.mode = state.mode === "loop" ? "once" : "loop";
    localStorage.setItem("mviz-mode", state.mode);
    applyMode();
  });
  syncModeControls();
  // hidden exact-time input remains synchronized for scripted callers
  document.getElementById("inp-time").addEventListener("change", (e) => {
    const v = parseFloat(e.target.value);
    if (!isNaN(v)) seek(Math.min(state.rec.duration_s, Math.max(0, v)));
  });
  // exact selection bounds, typeable
  document.getElementById("inp-t0").addEventListener("change", (e) => {
    if (!state.timeSel) return;
    const v = parseFloat(e.target.value);
    if (!isNaN(v)) {
      state.timeSel.t0 = Math.max(0, Math.min(v, state.timeSel.t1));
      renderTimeSel();
    }
  });
  document.getElementById("inp-t1").addEventListener("change", (e) => {
    if (!state.timeSel) return;
    const v = parseFloat(e.target.value);
    if (!isNaN(v)) {
      state.timeSel.t1 = Math.min(state.rec.duration_s, Math.max(v, state.timeSel.t0));
      renderTimeSel();
    }
  });
}
function wireFileInput() {
  const input = document.getElementById("file-input");
  input.addEventListener("change", async () => {
    const f = input.files[0];
    if (!f) return;
    // recordings are ROS1 .bag files now — upload the raw bytes (via api.js)
    try {
      await uploadBag(f);
      location.reload();
    } catch (e) {
      alert("Could not load recording: " + e.message);
    }
    input.value = "";
  });
}


export { applyMode, togglePlayback, wireToolbar, wireFileInput };
