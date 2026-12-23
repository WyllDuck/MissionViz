import { state, globePanes } from './state.js';
import { applyThemeToViewer } from './plotting_tools/mapview/view3d.js';
import { refreshChartTheme } from './plotting_tools/plot2d/plot2d.js';
import { refreshThemePills } from './settings.js';
function initTheme() {
  state.theme = localStorage.getItem("mviz-theme") || "light";
  applyTheme(state.theme);
}
function applyTheme(name) {
  state.theme = name;
  document.documentElement.dataset.theme = name;
  localStorage.setItem("mviz-theme", name);
  document.getElementById("btn-theme").title = name === "night" ? "Switch to day (light)" : "Switch to night (dark)";
  for (const p of globePanes()) applyThemeToViewer(p.viewer);
  refreshChartTheme();
  for (const p of state.panes) if (p.type === "plot3d" && p._draw3d) p._draw3d();
  refreshThemePills();
}

export { initTheme, applyTheme };
