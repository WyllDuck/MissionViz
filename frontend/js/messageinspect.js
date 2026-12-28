// Single ROS-message selection from a timeline sample dot. The settings panel
// uses a read-only textarea so users can copy either the whole message or any
// selected portion with the browser's native text editing shortcuts.
import { state, findTopic } from "./state.js";
import { fetchTopicMessage } from "./api.js";

let requestSeq = 0;

function sameMessage(a, b) {
  return !!a && !!b && a.partId === b.partId && a.topicName === b.topicName &&
    Math.abs(Number(a.t) - Number(b.t)) <= 1e-6;
}

export function updateMessageSelClasses() {
  document.querySelectorAll(".topic-dot.message-sel").forEach((el) => el.classList.remove("message-sel"));
  const sel = state.messageSel;
  if (!sel) return;
  document.querySelectorAll(".topic-dot[data-message-t]").forEach((el) => {
    const key = el.closest(".tl-row.topic")?.dataset.topic || "";
    const expected = `${sel.partId}|${sel.topicName}`;
    if (key === expected && Math.abs(Number(el.dataset.messageT) - Number(sel.t)) <= 1e-6)
      el.classList.add("message-sel");
  });
}

export function clearMessageSelection() {
  state.messageSel = null;
  updateMessageSelClasses();
}

export async function selectMessage(partId, topicName, t, index = null) {
  const topic = findTopic(partId, topicName);
  if (!topic) return;
  // One global message selection: selecting another sample replaces this object
  // and updateMessageSelClasses removes the previous dot highlight.
  state.messageSel = { partId, topicName, t: Number(t), index };
  state.selected = { kind: "topic", partId, topicName };
  updateMessageSelClasses();
  const { setInspector } = await import("./settings.js");
  setInspector({ kind: "message", partId, topicName, t: Number(t), index });
}

async function copyFullMessage(textarea, button) {
  const text = textarea.value;
  if (!text) return;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else {
      textarea.focus();
      textarea.select();
      if (!document.execCommand("copy")) throw new Error("copy command was rejected");
    }
    button.textContent = "Copied ✓";
  } catch (_) {
    // Native selection remains available even when clipboard permission is denied.
    textarea.focus();
    textarea.select();
    button.textContent = "Selected — press Ctrl/Cmd+C";
  }
  setTimeout(() => { button.textContent = "Copy full message"; }, 1800);
}

export function renderMessageProps(el, ref) {
  const topic = findTopic(ref.partId, ref.topicName);
  el.innerHTML =
    `<div class="prop-head">ROS message</div>` +
    `<div class="prop-row"><span class="k">topic</span><span class="v message-topic-path"></span></div>` +
    `<div class="prop-row"><span class="k">sample</span><span class="v message-sample-meta">Loading…</span></div>` +
    `<textarea id="message-text" class="message-text" readonly wrap="off" spellcheck="false" aria-label="Full ROS message plain text">Loading ROS message…</textarea>` +
    `<div class="prop-row message-actions"><button type="button" class="mini" id="message-copy">Copy full message</button> ` +
    `<button type="button" class="mini" id="message-open-topic">Open full topic</button></div>` +
    `<div class="hint">Only one message is selected at a time. Select any portion of this plain text to copy just that part; click another timeline dot to replace the message.</div>`;
  const textarea = el.querySelector("#message-text");
  const meta = el.querySelector(".message-sample-meta");
  const copy = el.querySelector("#message-copy");
  copy.disabled = true;
  copy.addEventListener("click", () => copyFullMessage(textarea, copy));
  el.querySelector("#message-open-topic").addEventListener("click", async () => {
    const { openTopicInspector } = await import("./topicinspect.js");
    openTopicInspector(ref.partId, ref.topicName);
  });
  if (!topic) {
    el.querySelector(".message-topic-path").textContent = `${ref.partId}/${ref.topicName}`;
    textarea.value = "This topic no longer exists in the active recording.";
    meta.textContent = "missing";
    copy.disabled = true;
    return;
  }
  el.querySelector(".message-topic-path").textContent = topic.path;
  meta.textContent = `T+${Number(ref.t).toFixed(6)} s${ref.index == null ? "" : ` · sample ${ref.index}`}`;
  const seq = ++requestSeq;
  fetchTopicMessage(topic.path, Number(ref.t)).then((data) => {
    if (seq !== requestSeq || !sameMessage(state.messageSel, ref)) return;
    textarea.value = data.text;
    meta.textContent = `T+${Number(data.t).toFixed(6)} s · ${data.ros_type}`;
    copy.disabled = false;
  }).catch((err) => {
    if (seq !== requestSeq || !sameMessage(state.messageSel, ref)) return;
    textarea.value = `Could not read this ROS message.\n${err.message || err}`;
    meta.textContent = "read error";
    copy.disabled = true;
  });
}
