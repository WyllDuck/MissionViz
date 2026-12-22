import { state } from "./state.js";

const DEFAULT_MESSAGES = {
  current: "Displayed data matches the ROS bag",
  stale: "The ROS bag changed — reload to update the displayed data",
  error: "The displayed data could not be verified against the ROS bag",
  checking: "Reloading data from the ROS bag…",
};

// The bottom bar is intentionally minimal: color is visible, while the full
// freshness explanation is available in the tooltip/accessibility text.
export function setBagStatus(status, message = "") {
  state.bagStatus = status;
  state.bagStatusMessage = message || DEFAULT_MESSAGES[status] || DEFAULT_MESSAGES.error;
  const el = document.getElementById("bag-status");
  if (!el) return;
  el.dataset.status = status;
  el.title = state.bagStatusMessage;
  el.setAttribute("aria-label", state.bagStatusMessage);
}
