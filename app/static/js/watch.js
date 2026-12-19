// Bag watch / reload: the server polls the active .bag file and pushes a `bag`
// SSE event (with a diff: which topics and time ranges changed) when it
// changes on disk — e.g. after a Jupyter notebook recomputes the recording.
//   ⟳ button  -> POST /api/reload (force re-read now), then swap the data IN PLACE
//   auto tick -> on a `bag` event, swap the data automatically if the toggle is on
// The UI setup (panes, plots, selections, theme) is kept — only the data changes.
import { state, showHint } from "./state.js";
import { reloadData } from "./reload.js";

function diffSummary(d) {
  if (!d || d.type === "error") return d?.error || "bag reload failed";
  if (!d.changed) return "no changes on disk";
  const parts = [];
  if (d.added_topics?.length) parts.push(`+${d.added_topics.length} topics (${d.added_topics.slice(0, 3).join(", ")}${d.added_topics.length > 3 ? "…" : ""})`);
  if (d.removed_topics?.length) parts.push(`-${d.removed_topics.length} topics`);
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
  chk.checked = state.autoRefresh;
  chk.addEventListener("change", () => {
    state.autoRefresh = chk.checked;
    localStorage.setItem("mviz-autorefresh", chk.checked ? "1" : "0");
  });
  btn.addEventListener("click", async () => {
    btn.classList.add("busy");
    try {
      const r = await fetch("/api/reload", { method: "POST" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const d = await r.json();
      btn.classList.remove("badge");
      await reloadData(); // in-place: keeps panes, plots, selections
      showHint("⟳ " + diffSummary(d));
    } catch (e) {
      showHint("reload failed: " + e.message);
    } finally {
      btn.classList.remove("busy");
    }
  });
  // SSE stream of bag-change events from the server
  const es = new EventSource("/api/watch");
  es.addEventListener("bag", (ev) => {
    let d;
    try { d = JSON.parse(ev.data); } catch { return; }
    btn.classList.remove("badge");
    if (d.type === "error") { showHint(d.error); return; }
    if (state.autoRefresh) {
      reloadData() // in-place data swap, no page reload
        .then(() => showHint("⟳ auto: " + diffSummary(d)))
        .catch((e) => showHint("auto reload failed: " + e.message));
    } else {
      showHint("bag changed on disk: " + diffSummary(d) + " — press ⟳ to reload");
      btn.classList.add("badge");
    }
  });
  es.onerror = () => { /* EventSource retries by itself */ };
}
