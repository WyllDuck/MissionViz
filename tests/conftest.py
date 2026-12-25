import os
import sys
from pathlib import Path

# don't start the file-watcher thread during tests (tests drive it manually)
os.environ.setdefault("MVIZ_WATCH", "0")

# missionviz_msgs lives in the MissionViz-Generator submodule (generator/);
# make it importable regardless of how pytest was invoked.
_ROOT = Path(__file__).resolve().parent.parent
for _p in (str(_ROOT), str(_ROOT / "generator")):
    if _p not in sys.path:
        sys.path.insert(0, _p)
