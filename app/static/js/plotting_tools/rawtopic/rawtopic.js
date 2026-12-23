// Raw ROS message inspector: one pane shows every undecimated message on a
// topic as deterministic rostopic-echo-like text. The backend fetch is kept in
// api.js; this tool owns only presentation and refresh/download actions.
import { PlottingTool } from "../plotting_tool.js";
import { fetchTopicText } from "../../api.js";
import { findTopic, topicKey } from "../../state.js";

export class RawTopicTool extends PlottingTool {
  render(body) {
    const p = this.pane;
    // Runtime text is never persisted or reused across a pane/recording rebuild.
    p.rawText = null;
    p.rawMeta = null;
    body.innerHTML =
      `<div class="raw-topic-view">` +
      `<div class="raw-topic-head"><span class="raw-topic-path"></span>` +
      `<span class="raw-topic-actions"><button type="button" class="mini raw-refresh">Refresh</button> ` +
      `<button type="button" class="mini raw-download">Download .txt</button></span></div>` +
      `<div class="raw-topic-meta"></div><pre class="raw-topic-text" tabindex="0">Loading ROS messages…</pre></div>`;
    body.querySelector(".raw-refresh").addEventListener("click", () => this.refresh());
    body.querySelector(".raw-download").addEventListener("click", () => this.download());
    this.refresh();
  }

  update(_t) {}

  topic() {
    const ref = this.pane.rawTopic || {};
    return findTopic(ref.partId, ref.topicName);
  }

  async refresh() {
    const p = this.pane;
    const topic = this.topic();
    const pre = p.bodyEl?.querySelector(".raw-topic-text");
    if (!topic || !pre) {
      if (pre) pre.textContent = "The topic no longer exists in this recording.";
      return;
    }
    const seq = (p._rawRequestSeq || 0) + 1;
    p._rawRequestSeq = seq;
    pre.textContent = "Loading ROS messages…";
    p.bodyEl.querySelector(".raw-topic-path").textContent = topic.path;
    p.bodyEl.querySelector(".raw-topic-meta").textContent = `${topic.ros_type} · loading all samples`;
    p.bodyEl.querySelector(".raw-refresh").disabled = true;
    try {
      const data = await fetchTopicText(topic.path);
      // A pane rebuild or a newer refresh supersedes this request.
      if (p._rawRequestSeq !== seq || !p.bodyEl?.isConnected) return;
      p.rawText = data.text;
      p.rawMeta = data;
      pre.textContent = data.text || "(topic contains no messages)";
      p.bodyEl.querySelector(".raw-topic-meta").textContent =
        `${data.ros_type} · ${data.count} message${data.count === 1 ? "" : "s"} · full, undecimated recording`;
    } catch (err) {
      if (p._rawRequestSeq !== seq || !p.bodyEl?.isConnected) return;
      pre.textContent = `Could not read ${topic.path}\n${err.message || err}`;
      p.bodyEl.querySelector(".raw-topic-meta").textContent = topic.ros_type;
    } finally {
      const button = p.bodyEl?.querySelector(".raw-refresh");
      if (button && p._rawRequestSeq === seq) button.disabled = false;
    }
  }

  async download() {
    const p = this.pane;
    const topic = this.topic();
    if (!topic) return;
    if (p.rawText == null) await this.refresh();
    if (p.rawText == null) return;
    const { downloadFile } = await import("../../tabs.js");
    const safe = topicKey(topic.path.split("/")[2] || "topic", topic.name).replace(/[^\w.-]+/g, "_");
    downloadFile(`${safe}-ros-messages.txt`, new Blob([p.rawText], { type: "text/plain;charset=utf-8" }));
  }

  props(el) {
    const topic = this.topic();
    el.innerHTML = `<div class="prop-head">Raw topic inspector</div>` +
      `<div class="prop-row"><span class="k">topic</span><span class="v"></span></div>` +
      `<div class="prop-row"><span class="k">ROS type</span><span class="v"></span></div>` +
      `<div class="prop-row"><span class="k">content</span><span class="v">every recorded message, without decimation</span></div>` +
      `<div class="prop-row"><span class="k">actions</span><span class="v"><button type="button" class="mini raw-props-refresh">Refresh</button></span></div>` +
      `<div class="hint">This tab is named after the topic. The text is read directly from the ROS bag, so nested fields and matrix layout metadata are included.</div>`;
    const rows = el.querySelectorAll(".prop-row .v");
    rows[0].textContent = topic?.path || "missing topic";
    rows[1].textContent = topic?.ros_type || "—";
    el.querySelector(".raw-props-refresh").addEventListener("click", () => this.refresh());
  }
}
