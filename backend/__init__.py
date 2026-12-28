"""MissionViz backend package (the FastAPI server).

Import bootstrap: the ``missionviz_msgs`` package (message definitions) and
the ``missionviz`` module (generation + the reader.py system, incl. the
BagReader serving instance) live in the MissionViz-Generator repository,
mounted as the ``generator/`` submodule at the repo root.  Add both to
``sys.path`` so they import for the server, the tests, and the tools —
both from a source checkout and inside the Docker image (WORKDIR /app).
"""

import sys
from pathlib import Path

_ROOT = Path(__file__).resolve().parent.parent        # repo root (image: /app)
_GENERATOR = _ROOT / "generator"                      # MissionViz-Generator submodule
for _p in (str(_ROOT), str(_GENERATOR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)
