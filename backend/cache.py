"""Tiny LRU cache (OrderedDict-based) for parsed topic windows."""

from collections import OrderedDict


class LRU:
    def __init__(self, capacity: int = 64):
        self.capacity = capacity
        self.d: OrderedDict = OrderedDict()

    def get(self, key):
        if key not in self.d:
            return None
        self.d.move_to_end(key)
        return self.d[key]

    def put(self, key, value) -> None:
        self.d[key] = value
        self.d.move_to_end(key)
        while len(self.d) > self.capacity:
            self.d.popitem(last=False)

    def clear(self) -> None:
        self.d.clear()
