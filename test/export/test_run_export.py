"""run_export.py's planning: the command that runs a scene in a desktop export, what makes an export's runs fail, and
which targets' screenshots are compared.
Run: python3 -m unittest discover -s test/export (part of make test)."""
import contextlib
import io
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import run_export  # noqa: E402
import run_logs  # noqa: E402

EVENTS = ["[hello] key right", "[hello] moved to 2,4", "[hello] end"]


def exported_run(lines: list[str]) -> run_export.ExportedRun:
    return run_export.ExportedRun(lines, run_logs.run_result_from_lines(lines))


def suite(failed: int = 0) -> run_export.ExportedRun:
    return exported_run([f"[typescript-test] end passed=500 failed={failed}"])


def hello(events: list[str] = EVENTS, extra: list[str] | None = None) -> run_export.ExportedRun:
    return exported_run([*events, *(extra or [])])


class DesktopCommandTest(unittest.TestCase):
    def test_a_run_that_does_not_render_is_headless(self):
        command = run_export.desktop_command(Path("/x/typescript-test.x86_64"), "--scene=res://suite.tscn",
                                             renders=False)
        self.assertEqual(command, ["/x/typescript-test.x86_64", "--headless", "--audio-driver", "Dummy", "--",
                                   "--scene=res://suite.tscn"])

    def test_a_run_that_renders_names_the_compatibility_renderer(self):
        command = run_export.desktop_command(Path("/x/hello"), run_export.HELLO_SCRIPTED, renders=True)
        self.assertNotIn("--headless", command)
        self.assertEqual(command, ["/x/hello", "--rendering-method", "gl_compatibility", "--rendering-driver", "opengl3",
                                   "--audio-driver", "Dummy", "--", "--scripted"])

    def test_the_export_file_is_named_for_its_target(self):
        self.assertEqual(run_export.export_file("macos", Path("/out"), "hello"), Path("/out/hello.app"))
        self.assertEqual(run_export.export_file("linux", Path("/out"), "typescript-test"),
                         Path("/out/typescript-test.x86_64"))


class RunProblemsTest(unittest.TestCase):
    def test_a_good_pair_of_runs_has_none(self):
        self.assertEqual(run_export.run_problems({"suite": suite()}, hello(), EVENTS, renders=False), [])

    def test_the_headless_hello_game_needs_no_suite(self):
        self.assertEqual(run_export.run_problems({}, hello(), EVENTS, renders=False), [])

    def test_a_failed_suite(self):
        problems = run_export.run_problems({"suite": suite(failed=2)}, hello(), EVENTS, renders=False)
        self.assertEqual(len(problems), 1)
        self.assertIn("suite.log: the suite ended: 500 passed, 2 failed", problems[0])

    def test_each_browser_s_failed_suite_names_its_log(self):
        suites = {"suite-chromium": suite(), "suite-firefox": suite(failed=1), "suite-webkit": suite(failed=2)}
        problems = run_export.run_problems(suites, hello(), EVENTS, renders=False)
        self.assertEqual(problems, ["suite-firefox.log: the suite ended: 500 passed, 1 failed",
                                    "suite-webkit.log: the suite ended: 500 passed, 2 failed"])

    def test_a_differing_event_log(self):
        problems = run_export.run_problems({"suite": suite()}, hello(events=EVENTS[:1]), EVENTS, renders=False)
        self.assertEqual(len(problems), 1)
        self.assertIn("-[hello] moved to 2,4", problems[0])

    def test_a_run_that_renders_needs_its_screenshots(self):
        problems = run_export.run_problems({"suite": suite()}, hello(), EVENTS, renders=True)
        self.assertEqual(problems, ["the hello game printed no start screenshot",
                                    "the hello game printed no won screenshot"])


class RenderingTargetsTest(unittest.TestCase):
    def test_android_and_headless_never_render(self):
        self.assertEqual(run_export.rendering_targets(["android", "macos", "headless", "web"]), ["macos", "web"])
        self.assertEqual(run_export.rendering_targets(["android", "headless"]), [])

    def test_a_single_rendering_target_compares_nothing(self):
        compared = []
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()), \
                mock.patch.object(run_export, "run_target", return_value=0), \
                mock.patch.object(run_export.compare_exports, "comparison_problems",
                                  side_effect=lambda folders: compared.append(folders) or []):
            self.assertEqual(run_export.main(["--target", "macos", "--target", "android"]), 0)
            self.assertEqual(compared, [])
            self.assertEqual(run_export.main(["--target", "macos", "--target", "web"]), 0)
        self.assertEqual(compared, [[run_export.RESULTS / "macos", run_export.RESULTS / "web"]])


class RunTargetTest(unittest.TestCase):
    def test_passing_logs_with_a_failed_run_sh_fail_the_web_target(self):
        passing_hello = hello(events=run_logs.expected_events())
        for status, exit_code in ((1, 1), (0, 0)):
            with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stdout(io.StringIO()), \
                    contextlib.redirect_stderr(io.StringIO()) as errors, \
                    mock.patch.object(run_export, "run_web", return_value=({"suite-chromium": suite()}, passing_hello, status)), \
                    mock.patch.object(run_logs, "shot_problems", return_value=[]):
                self.assertEqual(run_export.run_target("web", Path(folder)), exit_code)
            self.assertEqual("test/web/run.sh exited 1" in errors.getvalue(), status == 1)


if __name__ == "__main__":
    unittest.main()
