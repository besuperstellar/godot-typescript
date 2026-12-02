"""run_on_android.py's planning: each run's command line and the adb commands that read a run's files (its presets
and result readers are test/export's, tested there).
Run: python3 -m unittest discover -s test/android (part of make test)."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import run_on_android as runner  # noqa: E402


class RunUserArgumentsTest(unittest.TestCase):
    def test_the_suite_runs_the_default_scene_with_no_arguments(self):
        self.assertEqual(runner.run_user_arguments("", "", []), [])

    def test_a_scene_is_a_user_argument_before_the_runs_own(self):
        self.assertEqual(runner.run_user_arguments("res://bunnymark/bunnymark.tscn", "", ["--mode=manager"]),
                         ["--scene=res://bunnymark/bunnymark.tscn", "--mode=manager"])

    def test_the_inspector_asks_for_port_zero(self):
        self.assertEqual(runner.run_user_arguments("res://debugger/target.tscn", "inspect-brk", []),
                         ["--scene=res://debugger/target.tscn", "--inspect-brk=0"])
        self.assertEqual(runner.run_user_arguments("", "inspect", ["--x"]), ["--x", "--inspect=0"])


class UserFileCommandsTest(unittest.TestCase):
    def test_a_user_file_is_tested_then_read_through_run_as_from_the_apps_files_folder(self):
        exists, cat = runner.user_file_commands("bunnymark/typescript-manager.json")
        self.assertEqual(exists, ["shell", "run-as", "com.adaptivelearninglabs.typescript.test", "test", "-f",
                                  "files/bunnymark/typescript-manager.json"])
        self.assertEqual(cat, ["exec-out", "run-as", "com.adaptivelearninglabs.typescript.test", "cat",
                               "files/bunnymark/typescript-manager.json"])


class InputsDigestTest(unittest.TestCase):
    def test_pythons_bytecode_changes_nothing_and_a_project_file_does(self):
        with tempfile.TemporaryDirectory() as folder:
            extension = Path(folder)
            project = extension / "test"
            (project / "export" / "__pycache__").mkdir(parents=True)
            (project / "hello.ts").write_text("a")
            library = extension / "lib.so"
            library.write_text("lib")
            with mock.patch.object(runner, "EXTENSION", extension), mock.patch.object(runner, "PROJECT", project), \
                    mock.patch.object(runner, "ANDROID_LIBRARY", library), \
                    mock.patch.object(runner.export_presets, "host_library", return_value=library):
                before = runner.inputs_digest()
                (project / "export" / "__pycache__" / "run_logs.cpython-313.pyc").write_bytes(b"pyc")
                self.assertEqual(runner.inputs_digest(), before)
                (project / "hello.ts").write_text("b")
                self.assertNotEqual(runner.inputs_digest(), before)


class ExportOnlyTest(unittest.TestCase):
    def test_export_only_refuses_the_options_of_a_run(self):
        with mock.patch("sys.stderr"), self.assertRaises(SystemExit) as refused:
            runner.main(["--export-only", "--scene", "res://suite.tscn"])
        self.assertEqual(refused.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
