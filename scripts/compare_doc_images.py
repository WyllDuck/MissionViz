#!/usr/bin/env python3
"""Compare real doc captures and filter only tiny software-WebGL raster noise.

Non-globe images must match exactly. Globe images are considered equivalent only
when every channel delta is <= 2 and the conservative changed-pixel upper bound
is <= 0.5% of the image. Any larger change is accepted as a real visual update.

Default mode copies significant candidates into docs/images. --check only reports
and exits 1 when an update is needed or a candidate is missing.
"""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MANIFEST = Path(__file__).resolve().parent / "doc_images_manifest.json"
MAX_GLOBE_CHANNEL_DELTA = 2
MAX_GLOBE_CHANGED_FRACTION = 0.005


def compare_pngs(existing: Path, candidate: Path, requires_globe: bool) -> dict:
    with Image.open(existing) as image:
        before = image.convert("RGB")
    with Image.open(candidate) as image:
        after = image.convert("RGB")
    if before.size != after.size:
        return {"significant": True, "reason": f"size {before.size} -> {after.size}"}

    diff = ImageChops.difference(before, after)
    if diff.getbbox() is None:
        return {"significant": False, "unchanged": True, "max_delta": 0, "fraction": 0.0}

    # Histograms avoid a slow Python loop over every pixel. Summing channels is
    # a conservative upper bound on changed pixels (a pixel can occur 3 times).
    histogram = diff.histogram()
    max_delta = 0
    changed_upper = 0
    weighted_delta = 0
    for channel in range(3):
        counts = histogram[channel * 256:(channel + 1) * 256]
        for delta, count in enumerate(counts):
            if not count or delta == 0:
                continue
            max_delta = max(max_delta, delta)
            changed_upper += count
            weighted_delta += delta * count
    pixels = before.width * before.height
    fraction = changed_upper / pixels
    significant = (
        not requires_globe
        or max_delta > MAX_GLOBE_CHANNEL_DELTA
        or fraction > MAX_GLOBE_CHANGED_FRACTION
    )
    return {
        "significant": significant,
        "unchanged": False,
        "max_delta": max_delta,
        "fraction": fraction,
        "mean_delta": weighted_delta / (pixels * 3),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--candidate", type=Path, required=True, help="directory of fresh captures")
    parser.add_argument("--output", type=Path, default=ROOT / "docs/images")
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--check", action="store_true", help="report only; fail if updates are needed")
    args = parser.parse_args()

    shots = json.loads(args.manifest.read_text())["shots"]
    updates: list[str] = []
    unchanged = 0
    tolerated = 0
    missing: list[str] = []
    for shot in shots:
        name = shot["file"]
        candidate = args.candidate / name
        target = args.output / name
        if not candidate.is_file():
            missing.append(name)
            print(f"MISSING {name}: candidate was not regenerated; existing output is kept")
            continue
        if not target.is_file():
            updates.append(name)
            print(f"UPDATE {name}: no existing image")
            continue

        result = compare_pngs(target, candidate, shot["requiresGlobe"])
        if result["significant"]:
            updates.append(name)
            print(f"UPDATE {name}: {result.get('reason', 'meaningful pixel change')} "
                  f"(max={result.get('max_delta', 'n/a')}, fraction={result.get('fraction', 1):.6%})")
        elif result["unchanged"]:
            unchanged += 1
        else:
            tolerated += 1
            print(f"KEEP {name}: renderer-only variation "
                  f"(max={result['max_delta']}, fraction={result['fraction']:.6%}, "
                  f"mean={result['mean_delta']:.6f})")

    if not args.check:
        args.output.mkdir(parents=True, exist_ok=True)
        for name in updates:
            candidate = args.candidate / name
            target = args.output / name
            if candidate.resolve() != target.resolve():
                shutil.copy2(candidate, target)

    print(f"summary: {len(updates)} update(s), {unchanged} identical, "
          f"{tolerated} within WebGL tolerance, {len(missing)} missing")
    if missing:
        return 1
    if args.check and updates:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
