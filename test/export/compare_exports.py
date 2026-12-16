#!/usr/bin/env python3
"""Compares the hello game's screenshots across targets: every folder (a run-export.ts result folder, or its CI artifact) has
the same shot names in shots/, and every shot the first folder's size and no pixel with a channel more than TOLERANCE
away from it.

    python3 test/export/compare_exports.py <folder> <folder>...

The game draws flat 8-bit colours on whole pixels in a fixed 320×180 viewport, so a correct renderer gives the same
pixels; TOLERANCE leaves room for a renderer's rounding and is far below the gap between any two of the game's
colours. The events need no comparison here: each target's run already requires them to equal expected-events.txt.
Prints, per shot and pair, the differing pixel count and the largest difference; exits 1 on any problem. Standard
library only.
"""
from __future__ import annotations

import struct
import sys
import zlib
from dataclasses import dataclass
from pathlib import Path

TOLERANCE = 2
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
COLOUR_TYPE_CHANNELS = {2: 3, 6: 4}  # RGB, RGBA


@dataclass(frozen=True)
class Pixels:
    width: int
    height: int
    rgb: bytes


@dataclass(frozen=True)
class ShotDifference:
    differing: int  # pixels with a channel beyond the tolerance
    largest: int  # the largest channel difference


def paeth(left: int, above: int, upper_left: int) -> int:
    estimate = left + above - upper_left
    to_left, to_above, to_upper_left = abs(estimate - left), abs(estimate - above), abs(estimate - upper_left)
    if to_left <= to_above and to_left <= to_upper_left:
        return left
    return above if to_above <= to_upper_left else upper_left


def unfiltered_rows(data: bytes, width: int, height: int, channels: int) -> list[bytearray]:
    stride = width * channels
    rows: list[bytearray] = []
    previous = bytearray(stride)
    at = 0
    for _ in range(height):
        kind = data[at]
        row = bytearray(data[at + 1:at + 1 + stride])
        at += 1 + stride
        for index in range(stride):
            left = row[index - channels] if index >= channels else 0
            above = previous[index]
            upper_left = previous[index - channels] if index >= channels else 0
            if kind == 1:
                row[index] = (row[index] + left) & 0xFF
            elif kind == 2:
                row[index] = (row[index] + above) & 0xFF
            elif kind == 3:
                row[index] = (row[index] + (left + above) // 2) & 0xFF
            elif kind == 4:
                row[index] = (row[index] + paeth(left, above, upper_left)) & 0xFF
            elif kind != 0:
                raise ValueError(f"a PNG row filter of {kind}")
        rows.append(row)
        previous = row
    return rows


def pixels_from_png(data: bytes) -> Pixels:
    """The RGB pixels of a PNG as Godot's save_png_to_buffer writes it: 8-bit, not interlaced, RGB or RGBA (the alpha
    dropped), any of the five row filters. Anything else raises a ValueError naming what it found."""
    if not data.startswith(PNG_SIGNATURE):
        raise ValueError("not a PNG")
    at = len(PNG_SIGNATURE)
    header = b""
    compressed = bytearray()
    while at < len(data):
        (length,) = struct.unpack(">I", data[at:at + 4])
        kind = data[at + 4:at + 8]
        body = data[at + 8:at + 8 + length]
        at += 12 + length
        if kind == b"IHDR":
            header = body
        elif kind == b"IDAT":
            compressed += body
        elif kind == b"IEND":
            break
    if len(header) != 13:
        raise ValueError("a PNG without its IHDR")
    width, height, depth, colour_type, _, _, interlace = struct.unpack(">IIBBBBB", header)
    if depth != 8:
        raise ValueError(f"a {depth}-bit PNG; only 8-bit is read")
    if colour_type not in COLOUR_TYPE_CHANNELS:
        raise ValueError(f"a PNG of colour type {colour_type}; only RGB (2) and RGBA (6) are read")
    if interlace != 0:
        raise ValueError("an interlaced PNG")
    channels = COLOUR_TYPE_CHANNELS[colour_type]
    rows = unfiltered_rows(zlib.decompress(bytes(compressed)), width, height, channels)
    rgb = bytearray()
    for row in rows:
        if channels == 3:
            rgb += row
        else:
            for index in range(0, len(row), 4):
                rgb += row[index:index + 3]
    return Pixels(width, height, bytes(rgb))


def shot_difference(a: Pixels, b: Pixels, tolerance: int = TOLERANCE) -> ShotDifference:
    """The pixels of two shots of one size whose channels differ by more than `tolerance`, and the largest channel
    difference of all."""
    differing = 0
    largest = 0
    for index in range(0, len(a.rgb), 3):
        difference = max(abs(a.rgb[index + channel] - b.rgb[index + channel]) for channel in range(3))
        largest = max(largest, difference)
        if difference > tolerance:
            differing += 1
    return ShotDifference(differing, largest)


def shot_names(folder: Path) -> list[str]:
    return sorted(path.name for path in (folder / "shots").glob("*.png"))


def comparison_problems(folders: list[Path]) -> list[str]:
    """What differs between the folders' shots, each against the first folder's; prints each pair's difference."""
    problems = []
    first = folders[0]
    names = shot_names(first)
    if not names:
        problems.append(f"{first} has no shots")
    for folder in folders[1:]:
        if shot_names(folder) != names:
            problems.append(f"{folder} has shots {shot_names(folder)}, {first} has {names}")
    for name in names:
        reference = pixels_from_png((first / "shots" / name).read_bytes())
        for folder in folders[1:]:
            path = folder / "shots" / name
            if not path.exists():
                continue
            other = pixels_from_png(path.read_bytes())
            if (other.width, other.height) != (reference.width, reference.height):
                problems.append(f"{name}: {folder} is {other.width}×{other.height}, "
                                f"{first} is {reference.width}×{reference.height}")
                continue
            difference = shot_difference(reference, other)
            print(f"compare_exports: {name}: {first.name} against {folder.name}: {difference.differing} pixels beyond "
                  f"{TOLERANCE}, largest difference {difference.largest}")
            if difference.differing:
                problems.append(f"{name}: {difference.differing} pixels of {folder} differ from {first} by more than "
                                f"{TOLERANCE} (up to {difference.largest})")
    return problems


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("usage: compare_exports.py <folder> <folder>...", file=sys.stderr)
        return 2
    problems = comparison_problems([Path(folder) for folder in argv])
    for problem in problems:
        print(f"compare_exports: {problem}", file=sys.stderr)
    if not problems:
        print(f"compare_exports: every shot equal within {TOLERANCE} across {len(argv)} folders")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
