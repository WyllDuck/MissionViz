"""Binary wire envelope for topic series (keeps the browser load minimal).

Numeric topics are sent as raw little-endian float64 columns:

    [uint32 LE header_len][JSON header UTF-8][column buffers...]

    header = {"topic", "ros_type", "encoding": "bin", "count",
             "columns": [{"name", "dtype", "offset", "bytes"}, ...]}

`offset`/`bytes` are relative to the byte right after the header. The client
just wraps each slice in a Float64Array — no JSON.parse of big arrays.

std_msgs/String topics are tiny by nature (const/text): they are sent as plain
JSON (encoding "json") with the classic {"series": {"t": [...], "v": [...]}}.
"""

import json
import struct

import numpy as np

DTYPE_NP = {"f8": "<f8", "f4": "<f4", "i4": "<i4", "u1": "|u1"}
DTYPE_SIZE = {"f8": 8, "f4": 4, "i4": 4, "u1": 1}


def encode_window(topic: str, ros_type: str, columns: dict) -> tuple[bytes, str]:
    """Encode one topic window. Returns (body, media_type)."""
    if ros_type.endswith("/String"):
        header = {
            "topic": topic, "ros_type": ros_type, "encoding": "json",
            "series": {"t": [float(x) for x in columns["t"]],
                       "v": [str(x) for x in columns["v"]]},
        }
        return json.dumps(header).encode(), "application/json"

    colspecs = []
    body = bytearray()
    off = 0
    count = 0
    for name, values in columns.items():
        arr = np.ascontiguousarray(values, dtype="<f8")
        buf = arr.tobytes()
        colspecs.append({"name": name, "dtype": "f8", "offset": off, "bytes": len(buf)})
        body += buf
        off += len(buf)
        count = arr.shape[0]
    header = {"topic": topic, "ros_type": ros_type, "encoding": "bin",
              "count": int(count), "columns": colspecs}
    hj = json.dumps(header).encode()
    return struct.pack("<I", len(hj)) + hj + bytes(body), "application/octet-stream"


def decode_window(data: bytes) -> dict:
    """Inverse of encode_window (used by the tests). Returns header + columns."""
    if data[4:9] != b'{"top':  # String topics are sent as plain JSON (no length prefix)
        return json.loads(data.decode())
    hlen = struct.unpack("<I", data[:4])[0]
    header = json.loads(data[4:4 + hlen].decode())
    if header["encoding"] == "json":
        return header
    base = 4 + hlen
    out = dict(header)
    out["columns_data"] = {
        c["name"]: np.frombuffer(data, dtype=DTYPE_NP[c["dtype"]],
                                 count=c["bytes"] // DTYPE_SIZE[c["dtype"]],
                                 offset=base + c["offset"])
        for c in header["columns"]
    }
    return out
