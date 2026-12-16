"""Regenerate the demo recording bag: data/recordings/invented-ascent-multipart.bag

Thin wrapper around missionviz_msgs.examples.write_demo_bag. Restart the server
afterwards (the bag is opened once at startup; POST /api/recording swaps it
in-memory only).
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from missionviz_msgs.examples.write_demo_bag import main

if __name__ == "__main__":
    main()
