"""addon/checks/godot_export.py (a game's export guard): an export whose editor could not load the TypeScript script
language fails, found by Godot's own line in the export's output, and so does a web export that left the script
language out.
Run: python3 -m unittest discover -s tools/tests (part of `make test`)."""
import contextlib
import io
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "addon" / "checks"))
import godot_export  # noqa: E402

GODOT_LINE = "ERROR: Error loading extension: 'res://addons/typescript/typescript.gdextension'."
WEB_REFUSAL = ("ERROR: typescript web export: the web build of the extension is single-threaded: "
               "turn Thread Support off")
WASM_WARNING = ('WARNING: GDExtension: No "wasm32" library found for GDExtension: res://typescript.gdextension. '
                'Possible feature flags for your platform: web, wasm32, nothreads')
OTHER_LINE = "ERROR: Error loading extension: 'res://addons/other/other.gdextension'."


class GodotExportTest(unittest.TestCase):
    def test_finds_godots_line(self):
        lines = ["Godot Engine v4.7.2.stable.official", "  Can't open dynamic library: libtypescript.linux.x64.so",
                 GODOT_LINE, "savepack: begin"]
        self.assertEqual(godot_export.typescript_load_failure(lines), GODOT_LINE)

    def test_ignores_another_extensions_line(self):
        self.assertIsNone(godot_export.typescript_load_failure([OTHER_LINE]))

    def test_a_clean_log_passes(self):
        self.assertIsNone(godot_export.typescript_load_failure(["Godot Engine v4.7.2.stable.official", "savepack: end"]))

    def test_finds_the_web_refusal_and_the_missing_wasm_library(self):
        self.assertEqual(godot_export.typescript_web_failure(["savepack: begin", WEB_REFUSAL]), WEB_REFUSAL)
        self.assertEqual(godot_export.typescript_web_failure([WASM_WARNING]), WASM_WARNING)
        self.assertIsNone(godot_export.typescript_web_failure(["Godot Engine v4.7.2.stable.official", "savepack: end"]))

    def test_main_fails_an_export_godot_passed(self):
        def run(script: str) -> tuple[int, str]:
            out = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
                code = godot_export.main([sys.executable, "-c", script])
            return code, out.getvalue()

        code, said = run(f"print({GODOT_LINE!r})")
        self.assertEqual(code, 1)
        self.assertIn("addons/typescript/bin", said)
        code, said = run(f"print({WEB_REFUSAL!r})")
        self.assertEqual(code, 1)
        self.assertIn("left the TypeScript script language out", said)
        self.assertEqual(run("raise SystemExit(3)")[0], 3)
        self.assertEqual(run("print('done')"), (0, "done\n"))


if __name__ == "__main__":
    unittest.main()
