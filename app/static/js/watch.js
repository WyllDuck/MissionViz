// Bag watch / reload: the server polls the active .bag file and pushes a `bag`
// SSE event (with a diff: which topics and time ranges changed) when it
// changes on disk — e.g. after a Jupyter notebook recomputes the recording.
//   ⟳ button  -> POST /api/reload (force re-read now), then reload the page
//   auto tick -> on a `bag` event, reload the page automatically
// The diff summary survives the reload via sessionStorage and is shown as a toast.
import { state, showHint } from "./state.js";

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
      sessionStorage.setItem("mviz-reload-toast", "⟳ " + diffSummary(d));
      location.reload();
    } catch (e) {
      btn.classList.remove("busy");
      showHint("reload failed: " + e.message);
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
      sessionStorage.setItem("mviz-reload-toast", "⟳ auto: " + diffSummary(d));
      location.reload();
    } else {
      showHint("bag changed on disk: " + diffSummary(d) + " — press ⟳ to reload");
      btn.classList.add("badge");
    }
  });
  es.onerror = () => { /* EventSource retries by itself */ };
}

// shown once after a reload that was triggered by a bag change
export function showReloadToast() {
  const t = sessionStorage.getItem("mviz-reload-toast");
  if (t) {
    sessionStorage.removeItem("mviz-reload-toast");
    setTimeout(() => showHint(t), 600);
  }
}
