#!/usr/bin/env python3
"""What a run printed, wherever it ran (the editor, an export, a device's log, a browser's console): the test project's
result from its `[typescript-test] end` line, the hello game's (examples/hello) events and screenshots, and how an
editor process exited.

    python3 test/export/run_logs.py check-hello <log>
    python3 test/export/run_logs.py check-editor-exit <log>
    python3 test/export/run_logs.py check-ts-plugin <log>

check-hello exits 1, printing why, when the log's events differ from examples/hello/expected-events.txt (the diff,
which also shows a missing `[hello] end` line), or the log holds an error line or a module evaluated on demand.
check-editor-exit exits 1 when an editor process destroyed an object after its EditorSettings (editor_exit_problems).
check-ts-plugin, for the editor check's log (test/run.sh), also exits 1 when a line of the test project's TypeScript
plugin (test/addons/ts_plugin/) is missing (ts_plugin_problems). Standard library only.
"""
from __future__ import annotations

import base64
import binascii
import difflib
import re
import sys
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

sys.path.insert(0, str(Path(__file__).resolve().parent))
import compare_exports  # noqa: E402

EXPECTED_EVENTS = Path(__file__).resolve().parents[2] / "examples" / "hello" / "expected-events.txt"
EVENT_PREFIX = "[hello] "
SHOT_PREFIX = "[hello-shot] "
HELLO_END = "[hello] end"
LAST_LINES = 20
# How Godot (and run_browser.mjs, for an uncaught exception) begins an error line.
ERROR_PREFIXES = ("ERROR:", "USER ERROR:", "SCRIPT ERROR:", "Uncaught:")
# The extension's warning for a module evaluate_at_start missed, which Godot then evaluated when a script needed it.
ON_DEMAND_WARNING = "was evaluated when Godot first needed it"
# Godot's error when an object outlives the editor's EditorSettings: the Android export platform's destructor reads an
# editor setting.
EDITOR_SETTINGS_GONE = "EditorSettings not instantiated"
# What test/addons/ts_plugin/ prints in the editor check's run, by what each line shows. Godot asks every export plugin
# about every preset, so a line may come more than once.
TS_PLUGIN_LINES: dict[str, str] = {
    "the plugin entering the tree": "[ts-plugin] the plugin entered the tree",
    "_supports_platform seeing instanceof EditorExportPlatformAndroid true":
        "[ts-plugin] _supports_platform Android: instanceof EditorExportPlatformAndroid true",
    "the tool script's editor_interface being the EditorInterface singleton":
        "[ts-plugin] editor_interface is the EditorInterface singleton: true",
    "the tool script's late use in _exit_tree": "[ts-plugin] late use ok in _exit_tree",
    "the tool script's late use in NOTIFICATION_PREDELETE": "[ts-plugin] late use ok in NOTIFICATION_PREDELETE",
    "the tool script's late construction": "[ts-plugin] late construct ok",
}
# The game's colours (examples/hello/game/grid.ts).
BACKGROUND = (24, 28, 48)
PLAYER = (255, 214, 0)
GOAL = (40, 120, 255)
GOAL_REACHED = (40, 200, 80)


@dataclass(frozen=True)
class Sample:
    what: str
    x: int
    y: int
    rgb: tuple[int, int, int]


# Where each screenshot of the scripted play shows what (cells of 20 pixels in the 320 × 180 viewport; the player's
# body is the 12 × 12 square 4 pixels inside its cell): the player at 1,4 and then 4,6, the goal's corner at 4,6, which
# the player never covers, and the background.
SHOT_SAMPLES: dict[str, list[Sample]] = {
    "start": [Sample("the player's centre", 30, 90, PLAYER), Sample("the goal's corner", 81, 121, GOAL),
              Sample("the background", 300, 10, BACKGROUND)],
    "won": [Sample("the player's centre", 90, 130, PLAYER), Sample("the goal's corner", 81, 121, GOAL_REACHED),
            Sample("the background", 300, 10, BACKGROUND)],
}


@dataclass(frozen=True)
class SuiteEnded:
    passed: int
    failed: int


@dataclass(frozen=True)
class BenchmarkEnded:
    kind: Literal["bench", "bunnymark"]


@dataclass(frozen=True)
class NotEnded:
    last_lines: list[str]


RunResult = SuiteEnded | BenchmarkEnded | NotEnded


def run_result_from_lines(lines: list[str]) -> RunResult:
    for line in lines:
        suite = re.fullmatch(r"\[typescript-test\] end passed=(\d+) failed=(\d+)", line.strip())
        if suite:
            return SuiteEnded(int(suite.group(1)), int(suite.group(2)))
        benchmark = re.fullmatch(r"\[typescript-test\] end (bench|bunnymark)", line.strip())
        if benchmark:
            return BenchmarkEnded("bench" if benchmark.group(1) == "bench" else "bunnymark")
    return NotEnded(lines[-LAST_LINES:])


def is_passing(result: RunResult) -> bool:
    match result:
        case SuiteEnded(failed=failed):
            return failed == 0
        case BenchmarkEnded():
            return True
        case NotEnded():
            return False


def description_of_result(result: RunResult) -> str:
    match result:
        case SuiteEnded(passed=passed, failed=failed):
            return f"the suite ended: {passed} passed, {failed} failed"
        case BenchmarkEnded(kind=kind):
            return f"{kind} ended"
        case NotEnded(last_lines=last_lines):
            return "the run stopped before its end line; its last lines:\n  " + "\n  ".join(last_lines)


def hello_events(lines: list[str]) -> list[str]:
    """The hello game's event log: its "[hello] " lines, in order (a screenshot's line has its own prefix)."""
    return [line.strip() for line in lines if line.strip().startswith(EVENT_PREFIX)]


def hello_shots(lines: list[str]) -> dict[str, bytes]:
    """The hello game's screenshots, "[hello-shot] <name> <base64 PNG>", by name; a later shot of a name replaces an
    earlier one. A line whose base64 doesn't decode (a log that cut it) is left out."""
    shots: dict[str, bytes] = {}
    for line in lines:
        text = line.strip()
        if not text.startswith(SHOT_PREFIX):
            continue
        parts = text[len(SHOT_PREFIX):].split(" ")
        if len(parts) != 2:
            continue
        try:
            shots[parts[0]] = base64.b64decode(parts[1], validate=True)
        except binascii.Error:
            continue
    return shots


def events_difference(actual: list[str], expected: list[str]) -> list[str]:
    """A unified diff from the expected events to the actual ones; empty when they are equal."""
    return list(difflib.unified_diff(expected, actual, "expected-events.txt", "this run", lineterm=""))


def expected_events() -> list[str]:
    return [line for line in EXPECTED_EVENTS.read_text().splitlines() if line]


def hello_problems(lines: list[str], expected: list[str]) -> list[str]:
    """Why a run of the hello game failed: its events differing from `expected`, expected-events.txt's (the diff), an
    error line, or a module evaluated on demand anywhere in its log. Empty when it passed."""
    problems = []
    difference = events_difference(hello_events(lines), expected)
    if difference:
        problems.append("the hello game's events differ from examples/hello/expected-events.txt:\n" + "\n".join(difference))
    errors = [line.strip() for line in lines if line.strip().startswith(ERROR_PREFIXES)]
    if errors:
        problems.append("the hello game's log has errors:\n  " + "\n  ".join(errors[:LAST_LINES]))
    on_demand = [line.strip() for line in lines if ON_DEMAND_WARNING in line]
    if on_demand:
        problems.append("a module was evaluated on demand:\n  " + "\n  ".join(on_demand))
    return problems


def shot_problems(shots: dict[str, bytes]) -> list[str]:
    """Why the hello game's screenshots fail: one missing, unreadable, not 320 × 180, or a sample pixel off its colour
    by more than compare_exports.TOLERANCE in a channel. Empty when they pass."""
    problems = []
    for name, samples in SHOT_SAMPLES.items():
        if name not in shots:
            problems.append(f"the hello game printed no {name} screenshot")
            continue
        try:
            pixels = compare_exports.pixels_from_png(shots[name])
        except (ValueError, zlib.error) as error:
            problems.append(f"the {name} screenshot can't be read: {error}")
            continue
        if (pixels.width, pixels.height) != (320, 180):
            problems.append(f"the {name} screenshot is {pixels.width}×{pixels.height}, not 320×180")
            continue
        for sample in samples:
            at = (sample.y * pixels.width + sample.x) * 3
            got = tuple(pixels.rgb[at:at + 3])
            if any(abs(a - b) > compare_exports.TOLERANCE for a, b in zip(got, sample.rgb)):
                problems.append(f"the {name} screenshot shows {got} at {sample.x},{sample.y} ({sample.what}), "
                                f"not {sample.rgb}")
    return problems


def editor_exit_problems(lines: list[str]) -> list[str]:
    """Why an editor process's exit failed: an object destroyed after its EditorSettings, which a reference JavaScript
    held kept alive. Empty when it exited cleanly."""
    gone = [line.strip() for line in lines if EDITOR_SETTINGS_GONE in line]
    if not gone:
        return []
    return ["the editor destroyed an object after its EditorSettings as it quit:\n  " + "\n  ".join(gone[:LAST_LINES])]


def ts_plugin_problems(lines: list[str]) -> list[str]:
    """Each TS_PLUGIN_LINES line no line of the log starts with, by what it shows. Empty when all are there."""
    stripped = [line.strip() for line in lines]
    return [f"the TypeScript plugin's log lacks {what}: no line starting {start!r}"
            for what, start in TS_PLUGIN_LINES.items() if not any(line.startswith(start) for line in stripped)]


USAGE = "usage: run_logs.py check-hello|check-editor-exit|check-ts-plugin <log>"


def main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[0] not in ("check-hello", "check-editor-exit", "check-ts-plugin"):
        print(USAGE, file=sys.stderr)
        return 2
    lines = Path(argv[1]).read_text(errors="replace").splitlines()
    match argv[0]:
        case "check-hello":
            problems = hello_problems(lines, expected_events())
            passed = "run_logs: the hello game passed, its events as expected"
        case "check-editor-exit":
            problems = editor_exit_problems(lines)
            passed = "run_logs: the editor exited cleanly"
        case _:
            problems = editor_exit_problems(lines) + ts_plugin_problems(lines)
            passed = "run_logs: the TypeScript plugin's lines are all there, and the editor exited cleanly"
    for problem in problems:
        print(f"run_logs: {problem}", file=sys.stderr)
    if not problems:
        print(passed)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
