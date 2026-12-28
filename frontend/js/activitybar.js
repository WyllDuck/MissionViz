import { state } from "./state.js";

const DEFAULT_MESSAGES = {
  current: "Displayed data matches the ROS bag",
  stale: "The ROS bag changed — reload to update the displayed data",
  error: "The displayed data could not be verified against the ROS bag",
  checking: "Reloading data from the ROS bag…",
};

const STATUS_LABELS = {
  current: "Bag current",
  stale: "Bag changed",
  error: "Bag error",
  checking: "Reloading",
};

// The bottom bar keeps a compact label and bright status color; the full
// freshness explanation remains available in the tooltip/accessibility text.
export function setBagStatus(status, message = "") {
  state.bagStatus = status;
  state.bagStatusMessage = message || DEFAULT_MESSAGES[status] || DEFAULT_MESSAGES.error;
  const el = document.getElementById("bag-status");
  if (!el) return;
  el.dataset.status = status;
  el.title = state.bagStatusMessage;
  el.setAttribute("aria-label", state.bagStatusMessage);
  const label = el.querySelector(".status-label");
  if (label) label.textContent = STATUS_LABELS[status] || STATUS_LABELS.error;
}
