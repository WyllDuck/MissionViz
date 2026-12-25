"""CI contracts for matrix topics, raw tabs, and single-message inspection."""

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
JS = ROOT / "app" / "static" / "js"


def read(name):
    return (JS / name).read_text()


def test_matrix_frontend_node_suite():
    node = shutil.which("node")
    if not node:
        pytest.skip("node runtime not available")
    proc = subprocess.run(
        [node, str(ROOT / "tests" / "matrix_raw_frontend.test.mjs")],
        capture_output=True, text=True, timeout=120,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr


def test_matrix_inspector_and_plot_rejection():
    timebar = read("timebar.js")
    assert "matrixTableHtml(topic, state.currentT, key)" in timebar
    assert 'id="prop-inspect"' in timebar and "Inspect topic" in timebar
    assert 'import("./topicinspect.js")' in timebar
    panes = read("panes.js")
    assert '"matrix"' in panes and "nonPlottableTopic" in panes
    state = read("state.js")
    assert 'topic.type === "matrix"' in state
    assert "matrixSampleAt" in state and "matrixInline" in state
    assert 'matrix: ["#0891b2", "▦"]' in state


def test_raw_topic_tab_persists_identity_not_text():
    tabs = read("tabs.js")
    assert '"rawTopic"' in tabs
    assert 'f === "rawTopic" ? { partId: p[f].partId, topicName: p[f].topicName }' in tabs
    assert "delete p.rawText" in tabs and "delete p.rawMeta" in tabs
    opener = read("topicinspect.js")
    # schema 3.0: topic.name is the full-path identity, topic.label the display
    # name; the tab title uses the display label via topicLabel().
    assert 'name: topicLabel(topic)' in opener
    assert 'type: "raw"' in opener
    assert "rawTopic: { partId, topicName }" in opener
    tool = read("plotting_tools/rawtopic/rawtopic.js")
    assert "fetchTopicText(topic.path)" in tool
    assert "p.rawText = null" in tool
    assert "class RawTopicTool extends PlottingTool" in tool
    panes = read("panes.js")
    assert "raw: RawTopicTool" in panes and 'p.type === "raw"' in panes


def test_single_message_inspector_and_api_contract():
    state = read("state.js")
    assert "messageSel: null" in state
    settings = read("settings.js")
    assert 'case "message":' in settings and "renderMessageProps(el, t)" in settings
    message = read("messageinspect.js")
    assert "fetchTopicMessage(topic.path, Number(ref.t))" in message
    assert '<textarea id="message-text"' in message
    assert 'wrap="off"' in message and "Copy full message" in message
    assert "state.messageSel = { partId, topicName, t: Number(t), index }" in message
    api = read("api.js")
    assert "export async function fetchTopicText(path)" in api
    assert "export async function fetchTopicMessage(path, t)" in api
    assert 'fetchRawTopic("topic-text", path)' in api
    assert 'fetchRawTopic("topic-message", path' in api
    main = (ROOT / "app" / "main.py").read_text()
    assert '@app.get("/api/topic-text/{path:path}")' in main
    assert '@app.get("/api/topic-message/{path:path}")' in main


def test_reload_and_style_hooks():
    reload = read("reload.js")
    assert "for (const tab of state.tabs)" in reload
    assert "p._rawRequestSeq" in reload and "p.rawText = null" in reload
    assert "tab.panes.splice(0, tab.panes.length, ...kept)" in reload
    css = (ROOT / "app" / "static" / "style.css").read_text()
    for hook in [".message-text", ".raw-topic-text", ".matrix-table", ".topic-dot.message-sel"]:
        assert hook in css
