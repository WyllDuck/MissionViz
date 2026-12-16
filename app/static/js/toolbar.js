import { state } from './state.js';
import { applyTheme } from './theme.js';
import { applyClockConfig, seek } from './clock.js';
import { renderTimeSel } from './timebar.js';
function applyMode() {
  const dur = state.rec.duration_s;
  applyClockConfig();
  if (state.mode === "back" && state.currentT < dur * 0.5) seek(state.timeSel ? state.timeSel.t1 : dur);
  else if (state.mode !== "back" && state.currentT >= dur - 1e-6) seek(state.timeSel ? state.timeSel.t0 : 0);
}

function wireToolbar() {
  document.getElementById("btn-theme").addEventListener("click", () => applyTheme(state.theme === "light" ? "night" : "light"));
  document.getElementById("btn-play").addEventListener("click", () => {
    if (state.master) state.master.clock.shouldAnimate = !state.master.clock.shouldAnimate;
  });
  document.getElementById("btn-reset").addEventListener("click", () => seek(0));
  document.getElementById("sel-rate").addEventListener("change", (e) => {
    state.rate = Number(e.target.value) || 20;
    applyMode();
  });
  const modeSel = document.getElementById("sel-mode");
  modeSel.value = state.mode;
  modeSel.addEventListener("change", (e) => {
    state.mode = e.target.value;
    localStorage.setItem("mviz-mode", state.mode);
    applyMode();
  });
  // exact current time, typeable to seek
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
    // recordings are ROS1 .bag files now — upload the raw bytes
    const r = await fetch("/api/recording?filename=" + encodeURIComponent(f.name), {
      method: "POST",
      body: f,
    });
    if (r.ok) location.reload();
    else {
      let detail = r.statusText;
      try { detail = (await r.json()).detail; } catch { /* not JSON */ }
      alert("Could not load recording: " + detail);
    }
    input.value = "";
  });
}


export { applyMode, wireToolbar, wireFileInput };
