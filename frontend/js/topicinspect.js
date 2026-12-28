// Open (or reuse) a dedicated view tab containing the raw ROS message inspector
// for one topic. Called lazily from the topic inspector to avoid module cycles.
import { state, nextPaneId, findTopic, topicColor, showHint, topicLabel } from "./state.js";
import { switchTab, insertTab } from "./tabs.js";

export function openTopicInspector(partId, topicName) {
  const topic = findTopic(partId, topicName);
  if (!topic) {
    showHint(`Topic not found: ${partId}/${topicName}`);
    return -1;
  }
  const existing = state.tabs.findIndex((tab) =>
    (tab.panes || []).some((p) => p.type === "raw" &&
      p.rawTopic?.partId === partId && p.rawTopic?.topicName === topicName));
  if (existing >= 0) {
    switchTab(existing);
    return existing;
  }
  const index = insertTab({
    name: topicLabel(topic),
    color: topicColor(partId, topicName),
    compactPeriods: [],
    panes: [{
      id: nextPaneId(),
      type: "raw",
      rawTopic: { partId, topicName },
    }],
  });
  switchTab(index);
  showHint(`Opened full ROS message text for ${topic.path}`);
  return index;
}
