import { state, globePanes } from './state.js';
import { applyThemeToViewer } from './view3d.js';
import { refreshChartTheme } from './plot2d.js';
import { refreshThemePills } from './settings.js';
function initTheme() {
  state.theme = localStorage.getItem("mviz-theme") || "light";
  applyTheme(state.theme);
}
function applyTheme(name) {
  state.theme = name;
  document.documentElement.dataset.theme = name;
  localStorage.setItem("mviz-theme", name);
  document.getElementById("btn-theme").textContent = "Theme: " + (name === "night" ? "Dark" : "Light");
  for (const p of globePanes()) applyThemeToViewer(p.viewer);
  refreshChartTheme();
  refreshThemePills();
}

export { initTheme, applyTheme };
