import { state, topicKey, topicUnitsStr, topicValueAt, isPositionTopic, topicLabel } from './state.js';
let ctxEl = null;
function closeCtx() {
  if (ctxEl) {
    ctxEl.remove();
    ctxEl = null;
  }
}
function showCtx(x, y, sections) {
  closeCtx();
  ctxEl = document.createElement("div");
  ctxEl.id = "ctx-menu";
  for (const items of sections) {
    for (const it of items) {
      if (it.sep) {
        const s = document.createElement("div");
        s.className = "ctx-sep";
        ctxEl.appendChild(s);
        continue;
      }
      if (it.color !== undefined) {
        // color picker row inside the context menu
        const wrap = document.createElement("div");
        wrap.className = "ctx-item";
        const lab = document.createElement("span");
        lab.textContent = it.label || "color";
        const inp = document.createElement("input");
        inp.type = "color";
        inp.value = it.color;
        inp.className = "ctx-color";
        inp.addEventListener("change", () => {
          closeCtx();
          it.action(inp.value);
        });
        wrap.appendChild(lab);
        wrap.appendChild(inp);
        ctxEl.appendChild(wrap);
        continue;
      }
      const el = document.createElement("div");
      el.className = "ctx-item" + (it.info ? " info" + (it.head ? " head" : "") : "");
      el.textContent = it.label;
      if (!it.info)
        el.addEventListener("click", () => {
          closeCtx();
          it.action();
        });
      ctxEl.appendChild(el);
    }
  }
  document.body.appendChild(ctxEl);
  const r = ctxEl.getBoundingClientRect();
  ctxEl.style.left = Math.min(x, window.innerWidth - r.width - 4) + "px";
  ctxEl.style.top = Math.min(y, window.innerHeight - r.height - 4) + "px";
}
document.addEventListener("click", closeCtx);
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeCtx();
});
function topicInfoLines(part, topic) {
  const key = topicKey(part.id, topic.name);
  const s = topic.series;
  const vals = s.v || s.alt || s.position?.[0] || [];
  const dtype =
    topic.type === "ephemeris"
      ? "float ×3 ECEF + float ×3 velocity"
      : topic.type === "relative_state"
      ? "float ×3 local + float ×4 (w,x,y,z)"
      : isPositionTopic(topic)
      ? "float ×3 (lat, lon, alt)"
      : topic.type === "quaternion"
      ? "float ×4 (w,x,y,z)"
      : vals.every((v) => Number.isInteger(v))
      ? "int"
      : "float";
  return [
    { info: true, head: true, label: `${part.id} · ${topicLabel(topic)}` },
    { info: true, label: `type: ${topic.type} · dtype: ${dtype} · units: ${topicUnitsStr(topic, key)}` },
    { info: true, label: `points: ${s.t.length}` },
    { info: true, label: `first emission: T+${s.t[0]} s · last: T+${s.t[s.t.length - 1]} s` },
    { info: true, label: `lifetime: [T+${topic.t_start} s, T+${topic.t_end} s]` },
    { info: true, label: `value @ T+${(state.currentT || 0).toFixed(1)} s: ${topicValueAt(topic, state.currentT || 0, key)}` },
  ];
}
function partInfoLines(part) {
  return [
    { info: true, head: true, label: `${part.id} — ${part.label}` },
    { info: true, label: `born: T+${part.born} s · died: ${part.died == null ? "—" : "T+" + part.died + " s"}` },
    { info: true, label: `topics: ${part.topics.length}` },
  ];
}


export { closeCtx, showCtx, topicInfoLines, partInfoLines };
