// In-place data reload: re-fetch the catalog + all series from the server and
// swap them into the running app WITHOUT location.reload() — pane layout,
// plots, selections, pins, theme, HUD picks, time window all survive.
import { state, assignColors, allTopicKeys, topicKey, findTopic } from "./state.js";
import { fetchCatalog, loadAllSeries } from "./api.js";
import { buildTimeline } from "./timebar.js";
import { buildSidePanel, renderPinned, renderProperties } from "./settings.js";
import { renderViewports } from "./panes.js";
import { setTerrain } from "./plotting_tools/mapview/view3d.js";
import { applyClockConfig, seek, renderHudTopics } from "./clock.js";
import { saveTabs } from "./tabs.js";

// Re-read the recording from the server and swap it in place.
// Returns the new catalog. Throws on HTTP error.
export async function reloadData() {
  const rec = await fetchCatalog();

  await loadAllSeries(rec); // attach fresh series BEFORE swapping state.rec (no half-loaded ticks)

  const dur = rec.duration_s;
  state.rec = rec;
  state.epoch = Cesium.JulianDate.fromIso8601(rec.epoch);
  // clamp time state to the new duration
  state.tView = { t0: Math.min(state.tView.t0, dur), t1: Math.min(state.tView.t1, dur) };
  if (!(state.tView.t1 > state.tView.t0)) state.tView = { t0: 0, t1: dur };
  if (state.timeSel) state.timeSel = { t0: Math.min(state.timeSel.t0, dur), t1: Math.min(state.timeSel.t1, dur) };
  state.currentT = Math.min(state.currentT, dur);
  // Compact periods belong to each view tab; clamp their bounds without
  // discarding id/name/width/collapsed fields on a recording reload.
  for (const tab of state.tabs) {
    tab.compactPeriods = (tab.compactPeriods || [])
      .map((p) => ({ ...p, t0: Math.min(p.t0, dur), t1: Math.min(p.t1, dur) }))
      .filter((p) => p.t1 > p.t0);
  }
  assignColors(rec);

  // drop selections / pins / HUD picks whose topics no longer exist
  const keys = new Set(allTopicKeys());
  state.topicSel = new Set([...state.topicSel].filter((k) => keys.has(k)));
  if (state.selected?.kind === "topic" && !keys.has(topicKey(state.selected.partId, state.selected.topicName)))
    state.selected = null;
  state.pinned = new Set([...state.pinned].filter((k) => keys.has(k)));
  state.hudTopics = state.hudTopics.filter((k) => keys.has(k));

  // re-resolve pane contents against the new catalog; drop vanished topics
  for (const p of state.panes) {
    if (p.series) p.series = p.series.filter((s) => findTopic(s.partId, s.topicName));
    if (p.axes) p.axes = p.axes.filter((a) => findTopic(a.partId, a.topicName));
    if (p.colorBy?.topic) {
      const i = p.colorBy.topic.indexOf("|");
      if (!findTopic(p.colorBy.topic.slice(0, i), p.colorBy.topic.slice(i + 1))) p.colorBy = null;
    }
    if (p.mode === "xy" && p.xy &&
        (!findTopic(p.xy.x.partId, p.xy.x.topicName) || !findTopic(p.xy.y.partId, p.xy.y.topicName))) {
      p.mode = null;
      p.xy = null;
    }
  }

  buildSidePanel(rec);
  buildTimeline(rec);       // rebuilds rows + playhead + selection highlights
  renderPinned();
  renderProperties();
  renderViewports();         // same pane layout, viewers/charts rebuilt with new data
  if (state.terrainOn) setTerrain(true, true);
  renderHudTopics();
  applyClockConfig();
  seek(state.currentT);
  saveTabs(); // pane layout may have changed (vanished topics dropped)
  return rec;
}
