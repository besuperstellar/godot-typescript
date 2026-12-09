"""run_logs.py: a run's result, the hello game's events and screenshots, and an editor process's exit, read from its
lines.
Run: python3 -m unittest discover -s test/export (part of make test)."""
import base64
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import run_logs  # noqa: E402


class RunResultTest(unittest.TestCase):
    def test_a_suite_that_passed(self):
        result = run_logs.run_result_from_lines(["136 passed, 0 failed", "[typescript-test] end passed=136 failed=0"])
        self.assertEqual(result, run_logs.SuiteEnded(136, 0))
        self.assertTrue(run_logs.is_passing(result))

    def test_a_suite_that_failed(self):
        result = run_logs.run_result_from_lines(["FAIL x", "[typescript-test] end passed=135 failed=1"])
        self.assertEqual(result, run_logs.SuiteEnded(135, 1))
        self.assertFalse(run_logs.is_passing(result))

    def test_a_bench_and_a_bunnymark_end_line(self):
        self.assertEqual(run_logs.run_result_from_lines(["  static_call 15.0 ns", "[typescript-test] end bench"]),
                         run_logs.BenchmarkEnded("bench"))
        result = run_logs.run_result_from_lines(["BUNNYMARK language=typescript", "[typescript-test] end bunnymark"])
        self.assertEqual(result, run_logs.BenchmarkEnded("bunnymark"))
        self.assertTrue(run_logs.is_passing(result))

    def test_a_run_with_no_end_line_failed_and_keeps_its_last_lines(self):
        lines = [f"line {number}" for number in range(30)]
        result = run_logs.run_result_from_lines(lines)
        self.assertEqual(result, run_logs.NotEnded(lines[-run_logs.LAST_LINES:]))
        self.assertFalse(run_logs.is_passing(result))


class HelloEventsTest(unittest.TestCase):
    def test_only_the_hello_lines_in_order_never_a_shot(self):
        lines = ["Godot Engine v4.7.2", "[hello] key right", "[hello-shot] start aGk=", "noise",
                 "[hello] moved to 2,4\r"]
        self.assertEqual(run_logs.hello_events(lines), ["[hello] key right", "[hello] moved to 2,4"])


class HelloShotsTest(unittest.TestCase):
    def test_a_shot_line_is_its_bytes_and_the_last_of_one_name_wins(self):
        first, second, other = b"\x89PNG first", b"\x89PNG second", b"\x89PNG other"
        lines = [f"[hello-shot] start {base64.b64encode(first).decode()}",
                 f"[hello-shot] won {base64.b64encode(other).decode()}",
                 f"[hello-shot] start {base64.b64encode(second).decode()}",
                 "[hello] key right"]
        self.assertEqual(run_logs.hello_shots(lines), {"start": second, "won": other})

    def test_a_cut_line_is_left_out(self):
        self.assertEqual(run_logs.hello_shots(["[hello-shot] start aGVsbG8"]), {})


class EventsDifferenceTest(unittest.TestCase):
    def test_equal_logs_have_no_difference(self):
        events = ["[hello] key right", "[hello] moved to 2,4"]
        self.assertEqual(run_logs.events_difference(events, list(events)), [])

    def test_a_difference_names_the_first_differing_line(self):
        difference = run_logs.events_difference(["[hello] key right", "[hello] moved to 3,4"],
                                                ["[hello] key right", "[hello] moved to 2,4"])
        self.assertIn("-[hello] moved to 2,4", difference)
        self.assertIn("+[hello] moved to 3,4", difference)


def png(width: int, height: int, colour_at) -> bytes:
    """An 8-bit RGB PNG, filter 0, whose pixel at (x, y) is colour_at(x, y)."""
    import struct
    import zlib
    rows = b"".join(b"\0" + bytes(c for x in range(width) for c in colour_at(x, y)) for y in range(height))

    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def hello_screen(player: tuple[int, int], goal_colour) -> bytes:
    """The hello game's 320 x 180 screen: the player's body at a cell and the goal at 4,6."""
    def colour_at(x: int, y: int):
        column, row = player
        if column * 20 + 4 <= x < column * 20 + 16 and row * 20 + 4 <= y < row * 20 + 16:
            return run_logs.PLAYER
        if 80 <= x < 100 and 120 <= y < 140:
            return goal_colour
        return run_logs.BACKGROUND
    return png(320, 180, colour_at)


class HelloProblemsTest(unittest.TestCase):
    def test_the_expected_events_pass(self):
        lines = ["Godot Engine v4.7.2", *run_logs.expected_events()]
        self.assertEqual(run_logs.hello_problems(lines, run_logs.expected_events()), [])

    def test_a_missing_end_line_fails_as_a_difference(self):
        problems = run_logs.hello_problems(run_logs.expected_events()[:-1], run_logs.expected_events())
        self.assertEqual(len(problems), 1)
        self.assertIn(f"-{run_logs.HELLO_END}", problems[0])

    def test_an_error_line_fails(self):
        lines = [*run_logs.expected_events(), "ERROR: something broke", "   at: somewhere"]
        problems = run_logs.hello_problems(lines, run_logs.expected_events())
        self.assertEqual(len(problems), 1)
        self.assertIn("ERROR: something broke", problems[0])

    def test_a_module_evaluated_on_demand_fails(self):
        warning = "WARNING: TypeScript: res://game/grid.ts was evaluated when Godot first needed it"
        problems = run_logs.hello_problems([*run_logs.expected_events(), warning], run_logs.expected_events())
        self.assertEqual(len(problems), 1)
        self.assertIn("evaluated on demand", problems[0])


class ShotProblemsTest(unittest.TestCase):
    def test_the_scripted_plays_screens_pass(self):
        shots = {"start": hello_screen((1, 4), run_logs.GOAL), "won": hello_screen((4, 6), run_logs.GOAL_REACHED)}
        self.assertEqual(run_logs.shot_problems(shots), [])

    def test_a_missing_shot_fails(self):
        self.assertEqual(run_logs.shot_problems({"start": hello_screen((1, 4), run_logs.GOAL)}),
                         ["the hello game printed no won screenshot"])

    def test_a_pixel_beyond_the_tolerance_fails_naming_its_sample(self):
        shots = {"start": hello_screen((1, 4), run_logs.GOAL), "won": hello_screen((4, 6), run_logs.GOAL)}
        problems = run_logs.shot_problems(shots)
        self.assertEqual(len(problems), 1)
        self.assertIn("at 81,121 (the goal's corner)", problems[0])

    def test_an_unreadable_shot_fails(self):
        problems = run_logs.shot_problems({"start": b"not a png", "won": hello_screen((4, 6), run_logs.GOAL_REACHED)})
        self.assertEqual(problems, ["the start screenshot can't be read: not a PNG"])

class EditorExitProblemsTest(unittest.TestCase):
    def test_a_clean_exit_passes(self):
        self.assertEqual(run_logs.editor_exit_problems(["Godot Engine v4.7.2", "[ts-plugin] late construct ok"]), [])

    def test_the_editor_settings_error_fails_quoting_it(self):
        error = 'ERROR: EditorSettings not instantiated yet when getting setting "export/android/shutdown_adb_on_exit".'
        problems = run_logs.editor_exit_problems(["Godot Engine v4.7.2", error, "   at: _EDITOR_GET"])
        self.assertEqual(len(problems), 1)
        self.assertIn(error, problems[0])


class TsPluginProblemsTest(unittest.TestCase):
    def lines(self) -> list[str]:
        return [f"{start} and more\r" for start in run_logs.TS_PLUGIN_LINES.values()]

    def test_every_line_once_passes(self):
        self.assertEqual(run_logs.ts_plugin_problems(self.lines()), [])

    def test_a_line_more_than_once_passes(self):
        self.assertEqual(run_logs.ts_plugin_problems(self.lines() + self.lines()[1:2] * 3), [])

    def test_a_missing_line_fails_naming_what_it_shows(self):
        lines = [line for line in self.lines() if "late construct" not in line]
        self.assertEqual(run_logs.ts_plugin_problems(lines),
                         ["the TypeScript plugin's log lacks the tool script's late construction: no line starting "
                          "'[ts-plugin] late construct ok'"])

    def test_a_failed_late_use_fails(self):
        lines = [line.replace("late use ok in _exit_tree", "late use failed in _exit_tree") for line in self.lines()]
        problems = run_logs.ts_plugin_problems(lines)
        self.assertEqual(len(problems), 1)
        self.assertIn("late use in _exit_tree", problems[0])


if __name__ == "__main__":
    unittest.main()
