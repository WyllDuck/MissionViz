import { state } from './state.js';
import { applyTheme } from './theme.js';
import { applyClockConfig, seek, updateHud } from './clock.js';
import { renderTimeSel, prevMarker, nextMarker } from './timebar.js';
import { uploadBag } from './api.js';
import { consoleLog } from './console.js';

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

function activePlaybackBounds() {
  return {
    a: state.timeSel ? state.timeSel.t0 : 0,
    b: state.timeSel ? state.timeSel.t1 : state.rec.duration_s,
  };
}

// Normalize only actual endpoints. In particular, changing rate or looping must
// never jump an interior time merely because a compact period is displayed.
function normalizePlaybackEndpoint() {
  const { a, b } = activePlaybackBounds();
  const t = Number(state.currentT);
  if (!Number.isFinite(t)) { seek(a); return; }
  if (state.mode === "back") {
    if (t <= a + 1e-6 || t > b + 1e-6) seek(b);
  } else if (t < a - 1e-6 || t >= b - 1e-6) {
    seek(a);
  }
}

function applyMode() {
  applyClockConfig();
  normalizePlaybackEndpoint();
  syncModeControls();
  updateHud(state.currentT || 0);
}

function togglePlayback() {
  if (!state.master?.clock) return;
  const start = !state.master.clock.shouldAnimate;
  if (start) normalizePlaybackEndpoint();
  state.playing = start;
  state.master.clock.shouldAnimate = state.playing;
  updateHud(state.currentT || 0);
}

function wireToolbar() {
  // Bottom theme toggle: flips the EFFECTIVE theme (state.theme) and pins it as
  // an explicit choice. From "System" this lands on the opposite of what the OS
  // currently shows — matching the sun/moon icon — and the System pill/menu item
  // returns to following the OS.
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
    // Rate is not a transport seek: preserve an interior time exactly,
    // including while the playhead is inside a compacted period.
    applyClockConfig();
    updateHud(state.currentT || 0);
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
      // logged BEFORE the reload: the log persists in sessionStorage, so the
      // entry is still in the Console tab after the page comes back up
      consoleLog("ok", `Uploaded "${f.name}" (${(f.size / 1048576).toFixed(1)} MB) — reloading the app…`);
      location.reload();
    } catch (e) {
      consoleLog("error", `Upload of "${f.name}" failed: ${e.message}`);
      alert("Could not load recording: " + e.message);
    }
    input.value = "";
  });
}


export { applyMode, togglePlayback, wireToolbar, wireFileInput };
