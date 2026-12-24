"""Unit tests for the pixel-aware documentation-image comparator."""

import importlib.util
from pathlib import Path

import pytest

pytest.importorskip("PIL")
from PIL import Image  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location(
    "compare_doc_images", ROOT / "scripts" / "compare_doc_images.py"
)
compare = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(compare)


def image(path: Path, color=(10, 20, 30), size=(100, 100)) -> Path:
    Image.new("RGB", size, color).save(path)
    return path


def test_identical_and_non_globe_exact(tmp_path):
    original = image(tmp_path / "original.png")
    same = image(tmp_path / "same.png")
    result = compare.compare_pngs(original, same, requires_globe=False)
    assert result["unchanged"] and not result["significant"]

    changed = image(tmp_path / "changed.png")
    with Image.open(changed) as im:
        im.putpixel((0, 0), (11, 20, 30))
        im.save(changed)
    result = compare.compare_pngs(original, changed, requires_globe=False)
    assert result["significant"] and result["max_delta"] == 1


def test_globe_tolerates_only_tiny_sparse_raster_noise(tmp_path):
    original = image(tmp_path / "original.png")
    noise = image(tmp_path / "noise.png")
    with Image.open(noise) as im:
        im.putpixel((0, 0), (11, 20, 30))
        im.save(noise)
    result = compare.compare_pngs(original, noise, requires_globe=True)
    assert not result["significant"]
    assert result["max_delta"] == 1 and result["fraction"] == 0.0001


def test_globe_rejects_large_or_widespread_changes(tmp_path):
    original = image(tmp_path / "original.png")
    large = image(tmp_path / "large.png", color=(13, 20, 30))
    assert compare.compare_pngs(original, large, requires_globe=True)["significant"]

    widespread = image(tmp_path / "widespread.png")
    with Image.open(widespread) as im:
        for x in range(100):  # 1% of pixels, above the 0.5% upper-bound limit
            im.putpixel((x, 0), (11, 20, 30))
        im.save(widespread)
    result = compare.compare_pngs(original, widespread, requires_globe=True)
    assert result["significant"] and result["max_delta"] == 1
    assert result["fraction"] > compare.MAX_GLOBE_CHANGED_FRACTION
