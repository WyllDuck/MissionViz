"""Binary wire envelope for topic series (keeps the browser load minimal).

Numeric topics are sent as raw little-endian float64 columns:

    [uint32 LE header_len][JSON header UTF-8][column buffers...]

    header = {"topic", "ros_type", "encoding": "bin", "count",
             "columns": [{"name", "dtype", "offset", "bytes"}, ...],
             "string_columns": {name: [values...]}}  # complex types only

`offset`/`bytes` are relative to the byte right after the header. The client
just wraps each numeric slice in a Float64Array — no JSON.parse of big arrays.
Per-sample strings for EphemerisSample and RelativeState live in
`string_columns`; simple-type headers do not gain that key.

std_msgs/String topics are tiny by nature (const/text): they are sent as plain
JSON (encoding "json") with the classic {"series": {"t": [...], "v": [...]}}.
"""

import json
import math
import struct

import numpy as np

from missionviz_msgs.matrix import MATRIX_ROS_TYPE

DTYPE_NP = {"f8": "<f8", "f4": "<f4", "i4": "<i4", "u1": "|u1"}
DTYPE_SIZE = {"f8": 8, "f4": 4, "i4": 4, "u1": 1}

# Complex trajectory types carry strings in the JSON header rather than in the
# raw numeric payload. Keep this list in ROS1 spelling; normalize /msg/ names
# for callers that use rosbags' internal representation directly.
STRING_COLUMNS = {
    MATRIX_ROS_TYPE: frozenset(("v", "row_labels", "column_labels")),
    "missionviz_msgs/EphemerisSample": frozenset(("frame_id", "center_body", "propagator", "object_id")),
    "missionviz_msgs/RelativeState": frozenset(("frame_id", "reference_id", "target_id")),
}
WIRE_VERSION = 2


def _ros1_type(ros_type: str) -> str:
    return ros_type.replace("/msg/", "/")


def wire_version_for(ros_type: str) -> int:
    """Simple types keep the v1 envelope; types with string columns are v2."""
    return WIRE_VERSION if _ros1_type(ros_type) in STRING_COLUMNS else 1


def _string_list(values, count: int, name: str) -> list[str]:
    """Normalize a per-sample string column, broadcasting scalar metadata."""
    if isinstance(values, np.ndarray) and values.ndim == 0:
        values = values.item()
    if isinstance(values, (str, bytes)) or np.isscalar(values):
        vals = [values] * count
    else:
        vals = list(values)
        if len(vals) == 1 and count > 1:
            vals = vals * count
    if len(vals) != count:
        raise ValueError(f"string column {name!r} has {len(vals)} values, expected {count}")
    return ["" if value is None else str(value) for value in vals]


def _json_number(value):
    """Keep matrix JSON strict: non-finite floats become explicit strings."""
    number = float(value)
    if math.isfinite(number):
        return number
    if math.isnan(number):
        return "nan"
    return "inf" if number > 0 else "-inf"


def encode_window(topic: str, ros_type: str, columns: dict) -> tuple[bytes, str]:
    """Encode one topic window. Returns (body, media_type).

    Numeric columns retain the original raw little-endian f8 representation.
    For the complex trajectory types, string columns are omitted from the raw
    payload and stored as ``string_columns`` in the JSON header.
    """
    if _ros1_type(ros_type) == MATRIX_ROS_TYPE:
        # Matrices are ragged nested values, so they use a small JSON envelope
        # rather than the flat float64 column payload. Decimation has already
        # selected whole samples in BagRecording.read_window().
        header = {
            "topic": topic, "ros_type": ros_type, "encoding": "json",
            "wire_version": WIRE_VERSION,
            "series": {
                "t": [float(x) for x in columns["t"]],
                "v": [[[_json_number(x) for x in row] for row in matrix] for matrix in columns["v"]],
                "row_labels": [[str(x) for x in labels] for labels in columns.get("row_labels", [])],
                "column_labels": [[str(x) for x in labels] for labels in columns.get("column_labels", [])],
            },
        }
        return json.dumps(header).encode(), "application/json"

    if ros_type.endswith("/String"):
        header = {
            "topic": topic, "ros_type": ros_type, "encoding": "json",
            "series": {"t": [float(x) for x in columns["t"]],
                       "v": [str(x) for x in columns["v"]]},
        }
        return json.dumps(header).encode(), "application/json"

    string_names = STRING_COLUMNS.get(_ros1_type(ros_type), frozenset())
    numeric_items = [(name, values) for name, values in columns.items() if name not in string_names]
    string_items = [(name, values) for name, values in columns.items() if name in string_names]
    colspecs = []
    body = bytearray()
    off = 0
    count = 0
    for name, values in numeric_items:
        arr = np.ascontiguousarray(values, dtype="<f8")
        buf = arr.tobytes()
        colspecs.append({"name": name, "dtype": "f8", "offset": off, "bytes": len(buf)})
        body += buf
        off += len(buf)
        count = arr.shape[0]
    if not numeric_items and string_items:
        first_values = string_items[0][1]
        if isinstance(first_values, np.ndarray) and first_values.ndim == 0:
            first_values = first_values.item()
        count = 1 if isinstance(first_values, (str, bytes)) or np.isscalar(first_values) else len(first_values)
    string_columns = {
        name: _string_list(values, int(count), name)
        for name, values in string_items
    }
    header = {"topic": topic, "ros_type": ros_type, "encoding": "bin",
              "count": int(count), "columns": colspecs}
    if string_names:
        header["string_columns"] = string_columns
        header["wire_version"] = WIRE_VERSION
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
    # Older binary envelopes have no string_columns key; an empty dict keeps
    # their decode shape useful without changing their wire representation.
    out["string_columns"] = {
        name: list(values) for name, values in header.get("string_columns", {}).items()
    }
    return out
