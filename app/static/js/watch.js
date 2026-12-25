// Bag watch / reload: the server polls the active .bag file and pushes a `bag`
// SSE event (with a diff: which topics and time ranges changed) when it
// changes on disk — e.g. after a Jupyter notebook recomputes the recording.
//   ⟳ button  -> POST /api/reload (force re-read now), then swap the data IN PLACE
//   auto tick -> on a `bag` event, swap the data automatically if the toggle is on
// The UI setup (panes, plots, selections, theme) is kept — only the data changes.
import { state, showHint } from "./state.js";
import { setBagStatus } from "./activitybar.js";
import { reloadData } from "./reload.js";
import { reloadBag, watchBag } from "./api.js";
import { consoleLog } from "./console.js";

function diffSummary(d) {
  if (!d || d.type === "error") return d?.error || "bag reload failed";
  if (!d.changed) return "no changes on disk";
  const parts = [];
  if (d.added_topics?.length) parts.push(`+${d.added_topics.length} topics (${d.added_topics.slice(0, 3).join(", ")}${d.added_topics.length > 3 ? "…" : ""})`);
  if (d.removed_topics?.length) parts.push(`-${d.removed_topics.length} topics`);
  if (d.added_objects?.length) parts.push(`+${d.added_objects.length} objects (${d.added_objects.slice(0, 3).join(", ")}${d.added_objects.length > 3 ? "…" : ""})`);
  if (d.removed_objects?.length) parts.push(`-${d.removed_objects.length} objects`);
  if (d.n_errors && d.n_errors[0] !== d.n_errors[1]) parts.push(`parse errors ${d.n_errors[0]}→${d.n_errors[1]} (Console tab)`);
  if (d.changed_topics?.length) {
    const c = d.changed_topics[0];
    parts.push(`${d.changed_topics.length} topics changed (e.g. ${c.topic} T+${c.t0[0]}–${c.t1[0]} → T+${c.t0[1]}–${c.t1[1]}, ${c.count[0]}→${c.count[1]} msgs)`);
  }
  if (d.duration_s && d.duration_s[0] !== d.duration_s[1]) parts.push(`duration ${d.duration_s[0]}→${d.duration_s[1]} s`);
  return parts.join(" · ") || "bag updated";
}

export function wireWatch() {
  const btn = document.getElementById("btn-refresh");
  const chk = document.getElementById("chk-autorefresh");
  const statusButton = document.getElementById("bag-status");
  chk.checked = state.autoRefresh;
  setBagStatus("current");
  chk.addEventListener("change", () => {
    state.autoRefresh = chk.checked;
    localStorage.setItem("mviz-autorefresh", chk.checked ? "1" : "0");
    if (state.autoRefresh && state.bagStatus === "stale") btn.click();
  });
  btn.addEventListener("click", async () => {
    if (btn.classList.contains("busy")) return;
    btn.classList.add("busy");
    btn.setAttribute("aria-busy", "true");
    setBagStatus("checking");
    try {
      const d = await reloadBag();
      btn.classList.remove("badge");
      await reloadData(); // in-place: keeps panes, plots, selections
      setBagStatus("current");
      showHint("⟳ " + diffSummary(d));
      consoleLog("ok", "⟳ Reload — " + diffSummary(d));
    } catch (e) {
      setBagStatus("error", "Reload failed: " + e.message);
      showHint("reload failed: " + e.message);
      consoleLog("error", "Reload failed: " + e.message);
    } finally {
      btn.classList.remove("busy");
      btn.setAttribute("aria-busy", "false");
    }
  });
  statusButton?.addEventListener("click", () => {
    if (state.bagStatus === "current") showHint(state.bagStatusMessage);
    else if (state.bagStatus !== "checking") btn.click();
  });
  // SSE stream of bag-change events from the server (via api.js)
  watchBag((d) => {
    btn.classList.remove("badge");
    if (d.type === "error") {
      setBagStatus("error", d.error);
      showHint(d.error);
      consoleLog("error", "Bag watch: " + d.error);
      return;
    }
    if (d && !d.changed) {
      setBagStatus("current");
      return;
    }
    if (state.autoRefresh) {
      setBagStatus("checking");
      reloadData() // in-place data swap, no page reload
        .then(() => {
          setBagStatus("current");
          showHint("⟳ auto: " + diffSummary(d));
          consoleLog("ok", "⟳ Auto reload (bag changed on disk) — " + diffSummary(d));
        })
        .catch((e) => {
          setBagStatus("error", "Auto reload failed: " + e.message);
          showHint("auto reload failed: " + e.message);
          consoleLog("error", "Auto reload failed: " + e.message);
        });
    } else {
      setBagStatus("stale");
      showHint("bag changed on disk: " + diffSummary(d) + " — press ⟳ to reload");
      consoleLog("warn", "Bag changed on disk — " + diffSummary(d) + " — press ⟳ to reload");
      btn.classList.add("badge");
    }
  });
}
