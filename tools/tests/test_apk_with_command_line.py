"""tools/apk_with_command_line.py: the APK's command line, as _cl_ bytes and as arguments.
Run: python3 -m unittest discover -s tools/tests (part of `make test`)."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import apk_with_command_line as apk  # noqa: E402


class CommandLineTest(unittest.TestCase):
    def test_the_command_line_round_trips(self):
        for arguments in ([], ["--xr-mode", "off", "--remote-debug", "tcp://127.0.0.1:6007"], ["--title=Ünïcödé ☃"],
                          ["res://suite.tscn", "--", "--inspect=0", "--mode=all"]):
            with self.subTest(arguments=arguments):
                self.assertEqual(apk.command_line_from_cl(apk.cl_from_command_line(arguments)), arguments)

    def test_an_empty_command_line_is_a_zero_count(self):
        self.assertEqual(apk.cl_from_command_line([]), b"\0\0\0\0")

    def test_engine_arguments_are_added_once_before_the_user_arguments(self):
        remote_debug = ["--remote-debug", "tcp://127.0.0.1:6007"]
        once = apk.command_line_with(["--xr-mode", "off", "--", "--mode=all"], remote_debug)
        self.assertEqual(once, ["--xr-mode", "off", *remote_debug, "--", "--mode=all"])
        self.assertEqual(apk.command_line_with(once, remote_debug), once)

    def test_replacing_the_user_arguments_keeps_the_engine_arguments(self):
        self.assertEqual(apk.command_line_with(["--xr-mode", "off", "--", "--old"], ["res://bench/bench.tscn"],
                                               ["--inspect=0"]),
                         ["--xr-mode", "off", "res://bench/bench.tscn", "--", "--inspect=0"])

    def test_no_user_arguments_leaves_no_separator(self):
        self.assertEqual(apk.command_line_with(["--xr-mode", "off", "--", "--old"], [], []), ["--xr-mode", "off"])


if __name__ == "__main__":
    unittest.main()
