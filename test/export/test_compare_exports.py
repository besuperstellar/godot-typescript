"""compare_exports.py: reading Godot's PNGs, and comparing several targets' screenshots.
Run: python3 -m unittest discover -s test/export (part of make test)."""
import struct
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import compare_exports  # noqa: E402


def chunk(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


def filtered(row: bytes, previous: bytes, kind: int, channels: int) -> bytes:
    out = bytearray()
    for index, value in enumerate(row):
        left = row[index - channels] if index >= channels else 0
        above = previous[index]
        upper_left = previous[index - channels] if index >= channels else 0
        predictor = [0, left, above, (left + above) // 2, compare_exports.paeth(left, above, upper_left)][kind]
        out.append((value - predictor) & 0xFF)
    return bytes([kind]) + bytes(out)


def png(width: int, height: int, rows: list[bytes], channels: int = 3, kind: int = 0, depth: int = 8,
        interlace: int = 0) -> bytes:
    colour_type = {3: 2, 4: 6}[channels]
    data = bytearray()
    previous = bytes(width * channels)
    for row in rows:
        data += filtered(row, previous, kind, channels)
        previous = row
    header = struct.pack(">IIBBBBB", width, height, depth, colour_type, 0, 0, interlace)
    return (compare_exports.PNG_SIGNATURE + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(bytes(data)))
            + chunk(b"IEND", b""))


# 3 × 2 RGB pixels whose neighbours differ, so every filter's predictor matters.
RGB_ROWS = [bytes([10, 20, 30, 200, 100, 50, 255, 0, 128]), bytes([12, 250, 31, 7, 99, 60, 1, 2, 3])]
RGB = b"".join(RGB_ROWS)


def rgba(rows: list[bytes]) -> list[bytes]:
    return [b"".join(row[index:index + 3] + b"\xff" for index in range(0, len(row), 3)) for row in rows]


class PixelsFromPngTest(unittest.TestCase):
    def test_every_row_filter_rgb_and_rgba(self):
        for kind in range(5):
            self.assertEqual(compare_exports.pixels_from_png(png(3, 2, RGB_ROWS, kind=kind)),
                             compare_exports.Pixels(3, 2, RGB), f"filter {kind}, RGB")
            self.assertEqual(compare_exports.pixels_from_png(png(3, 2, rgba(RGB_ROWS), channels=4, kind=kind)),
                             compare_exports.Pixels(3, 2, RGB), f"filter {kind}, RGBA")

    def test_a_16_bit_or_interlaced_png_is_refused(self):
        with self.assertRaisesRegex(ValueError, "16-bit"):
            compare_exports.pixels_from_png(png(3, 2, RGB_ROWS, depth=16))
        with self.assertRaisesRegex(ValueError, "interlaced"):
            compare_exports.pixels_from_png(png(3, 2, RGB_ROWS, interlace=1))


class ShotDifferenceTest(unittest.TestCase):
    def test_the_same_pixels_differ_by_nothing(self):
        pixels = compare_exports.Pixels(3, 2, RGB)
        self.assertEqual(compare_exports.shot_difference(pixels, pixels), compare_exports.ShotDifference(0, 0))

    def test_pixels_beyond_the_tolerance_are_counted_and_those_within_it_are_not(self):
        changed = bytearray(RGB)
        changed[0] += 2  # within
        changed[4] += 3  # beyond
        changed[13] -= 9  # beyond, the largest
        difference = compare_exports.shot_difference(compare_exports.Pixels(3, 2, RGB),
                                                     compare_exports.Pixels(3, 2, bytes(changed)))
        self.assertEqual(difference, compare_exports.ShotDifference(2, 9))


class ComparisonProblemsTest(unittest.TestCase):
    def folder(self, root: Path, name: str, shots: dict[str, bytes]) -> Path:
        folder = root / name
        (folder / "shots").mkdir(parents=True)
        for shot, data in shots.items():
            (folder / "shots" / f"{shot}.png").write_bytes(data)
        return folder

    def test_equal_folders_pass(self):
        with tempfile.TemporaryDirectory() as root:
            shots = {"start": png(3, 2, RGB_ROWS), "won": png(3, 2, RGB_ROWS, kind=4)}
            folders = [self.folder(Path(root), name, shots) for name in ("a", "b")]
            self.assertEqual(compare_exports.comparison_problems(folders), [])

    def test_a_missing_shot_and_a_size_mismatch(self):
        with tempfile.TemporaryDirectory() as root:
            first = self.folder(Path(root), "a", {"start": png(3, 2, RGB_ROWS), "won": png(3, 2, RGB_ROWS)})
            second = self.folder(Path(root), "b", {"start": png(3, 1, RGB_ROWS[:1])})
            problems = compare_exports.comparison_problems([first, second])
            self.assertEqual(len(problems), 2)
            self.assertIn("has shots ['start.png']", problems[0])
            self.assertIn("start.png", problems[1])
            self.assertIn("3×1", problems[1])


if __name__ == "__main__":
    unittest.main()
