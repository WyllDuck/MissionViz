// theme.js — light/night theming with a "System" preference.
//
// state.themePref = the user's CHOICE: "system" (default — follow the OS
//   prefers-color-scheme), "light", or "night". Persisted in localStorage
//   "mviz-theme". Existing stored light/night values keep winning; a missing
//   or unknown value means "system".
// state.theme     = the EFFECTIVE theme ("light" | "night") that every
//   renderer reads (CSS [data-theme], Cesium globe, Chart.js, 3D plot). Keep
//   this effective — view3d.js/plot2d.js/plot3d.js branch on it directly.
import { state, globePanes } from './state.js';
import { applyThemeToViewer } from './plotting_tools/mapview/view3d.js';
import { refreshChartTheme } from './plotting_tools/plot2d/plot2d.js';

// Defined from module load so menu/pill "checked" handlers never see undefined.
if (!state.themePref) state.themePref = "system";

function systemTheme() {
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "night" : "light";
}

// preference -> effective theme ("system" resolves through the OS setting)
function resolveTheme(pref) {
  return pref === "light" || pref === "night" ? pref : systemTheme();
}

// Apply the EFFECTIVE theme to the document and every renderer. Never
// persists: persistence happens only in applyTheme() on an explicit choice.
function applyEffective(name) {
  const effective = name === "night" ? "night" : "light";
  state.theme = effective;
  document.documentElement.dataset.theme = effective;
  const btn = document.getElementById("btn-theme");
  if (btn) {
    const action = effective === "night" ? "Switch to light theme" : "Switch to dark theme";
    const label = state.themePref === "system" ? `${action} (currently following the system theme)` : action;
    btn.title = label;
    btn.setAttribute("aria-label", label);
  }
  for (const p of globePanes()) applyThemeToViewer(p.viewer);
  refreshChartTheme();
  for (const p of state.panes) if (p.type === "plot3d" && p._draw3d) p._draw3d();
  syncThemePills();
}

// The General settings pills are wired in general.js (click -> applyTheme),
// but their active state must reflect the PREFERENCE (System included), not
// only the effective light/night that general.js's refreshThemePills knows.
function syncThemePills() {
  document.querySelectorAll("#pills-theme button").forEach((b) =>
    b.classList.toggle("active", b.dataset.v === state.themePref));
}

function initTheme() {
  const stored = localStorage.getItem("mviz-theme");
  // Existing stored light/night preferences still win; anything else
  // (missing/unknown, or a stored "system") means "system".
  state.themePref = stored === "light" || stored === "night" || stored === "system" ? stored : "system";
  applyEffective(resolveTheme(state.themePref));
  // Live OS theme changes keep applying until the user explicitly chooses
  // Light/Dark (then themePref != "system" and the listener becomes a no-op).
  const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  if (mq) {
    const onSystemChange = (e) => {
      if (state.themePref === "system") applyEffective(e.matches ? "night" : "light");
    };
    if (mq.addEventListener) mq.addEventListener("change", onSystemChange);
    else if (mq.addListener) mq.addListener(onSystemChange); // older Safari
  }
  // general.js refreshes the pills once during startup from the *effective*
  // theme (wireGeneral runs synchronously after initTheme in main.js); re-assert
  // the preference-based state right after that pass so the System pill (not
  // the effective Light/Dark pill) shows active. Microtasks drain before paint.
  queueMicrotask(syncThemePills);
}

// Explicit user choice: "system" | "light" | "night". Persisted. Choosing
// "system" stops pinning an effective theme and follows the OS again (live).
function applyTheme(pref) {
  state.themePref = pref === "light" || pref === "night" ? pref : "system";
  localStorage.setItem("mviz-theme", state.themePref);
  applyEffective(resolveTheme(state.themePref));
}

// --- export support (used by exportpane.js) -------------------------------
// Pane exports must not consider dark mode: they render with light-theme
// colors (PNG/JPG additionally on white, SVG with a transparent background).
// These switch only the EFFECTIVE theme — the stored preference (System
// included) is never persisted or altered — and restoreUserTheme() re-resolves
// it and redraws every renderer. Exporters copy pixels / build the scene
// SYNCHRONOUSLY and call restore in the same JavaScript turn (try/finally),
// before any async toBlob: no async interval is spent in the wrong theme.

// Returns true when the theme was switched (i.e. a restore is needed).
function forceLightTheme() {
  if (state.theme === "light") return false;
  applyEffective("light");
  return true;
}

function restoreUserTheme() {
  applyEffective(resolveTheme(state.themePref));
}

export { initTheme, applyTheme, forceLightTheme, restoreUserTheme };
