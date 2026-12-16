import os

# don't start the file-watcher thread during tests (tests drive it manually)
os.environ.setdefault("MVIZ_WATCH", "0")
