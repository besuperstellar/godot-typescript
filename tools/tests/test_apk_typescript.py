"""addon/checks/apk_typescript.py (a game's APK check): the project walked as Godot's scan walks it, the preset's
exclude_filter read and matched as Godot matches it, each problem of an APK named once, and the library's alignment.
Run: python3 -m unittest discover -s tools/tests (part of `make test`)."""
import shutil
import struct
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "addon" / "checks"))
import apk_typescript  # noqa: E402

MARKED = '{"format":"godot-typescript-declarations/1","stripped_at_export":true}'
UNMARKED = '{"format":"godot-typescript-declarations/1"}'

PRESETS = '''[preset.0]

name="Web"
exclude_filter="addons/typescript/*"

[preset.0.options]

[preset.1]

name="Android"
; a comment
exclude_filter="addons/gut/*,  tests/* , addons/typescript/bin/*.dylib,"

[preset.1.options]

custom_template/debug=""
'''


class ApkTypeScriptTest(unittest.TestCase):
    def setUp(self):
        self.project = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.project)

    def write(self, path: str) -> None:
        (self.project / path).parent.mkdir(parents=True, exist_ok=True)
        (self.project / path).write_text("")

    def test_project_scripts_walks_as_godot_scans(self):
        for path in ["main.ts", "game/a/b.ts", "game/a/b.gd", ".hidden/c.ts", "native/.gdignore", "native/d.ts",
                     "test/project.godot", "test/e.ts", "project.godot"]:
            self.write(path)
        self.assertEqual(apk_typescript.project_scripts(self.project), ["game/a/b.ts", "main.ts"])

    def test_exported_scripts_matches_as_godot(self):
        scripts = ["addons/typescript/x.ts", "game/Main.TS", "game/keep.ts", "tests/t.ts"]
        self.assertEqual(apk_typescript.exported_scripts(scripts, ["addons/*"]),
                         ["game/Main.TS", "game/keep.ts", "tests/t.ts"], "'*' crosses '/'")
        self.assertEqual(apk_typescript.exported_scripts(scripts, ["GAME/main.ts"]),
                         ["addons/typescript/x.ts", "game/keep.ts", "tests/t.ts"], "case-insensitive")
        self.assertEqual(apk_typescript.exported_scripts(scripts, ["res://tests/?.ts"]),
                         ["addons/typescript/x.ts", "game/Main.TS", "game/keep.ts"], "with res://, '?' one character")
        self.assertEqual(apk_typescript.exported_scripts(scripts, ["game/kee"]), scripts, "the whole path must match")

    def test_exclude_patterns_reads_the_named_preset(self):
        self.assertEqual(apk_typescript.exclude_patterns(PRESETS, "Android"),
                         ["addons/gut/*", "tests/*", "addons/typescript/bin/*.dylib"])
        self.assertEqual(apk_typescript.exclude_patterns(PRESETS, "Web"), ["addons/typescript/*"])
        with self.assertRaises(KeyError):
            apk_typescript.exclude_patterns(PRESETS, "Android Tablet")

    def test_problems_are_each_named_once(self):
        good = {apk_typescript.LIBRARY, "assets/game/a.ts", "assets/game/b.ts", apk_typescript.DECLARATIONS}
        listing = "res://addons/other/other.gdextension\nres://addons/typescript/typescript.gdextension\n"
        expected = apk_typescript.expected_apk_files(["game/a.ts", "game/b.ts"])
        self.assertEqual(apk_typescript.apk_typescript_problems(good, listing, expected, MARKED), [])
        self.assertEqual(apk_typescript.summary(2, []),
                         "TypeScript: library present, extension listed, 2/2 scripts, declarations present")

        problems = apk_typescript.apk_typescript_problems({"assets/game/a.ts"}, "res://addons/not_typescript.gdextension\n",
                                                          expected, "")
        self.assertEqual(len(problems), 4)
        self.assertIn(apk_typescript.LIBRARY, problems[0])
        self.assertIn("names no typescript.gdextension", problems[1])
        self.assertIn("assets/game/b.ts", problems[2])
        self.assertIn("did not load the TypeScript extension", problems[2])
        self.assertEqual(problems[3], f"no declarations file ({apk_typescript.DECLARATIONS})")
        self.assertEqual(apk_typescript.summary(2, problems).count("FAIL:"), 4)

    def test_scripts_without_the_declarations_file_fail_naming_it(self):
        listing = "res://addons/typescript/typescript.gdextension\n"
        expected = apk_typescript.expected_apk_files(["src/player-ship.ts"])
        problems = apk_typescript.apk_typescript_problems({apk_typescript.LIBRARY, *expected}, listing, expected, "")
        self.assertEqual(problems, ["no declarations file (assets/.godot/typescript/declarations.json)"])

    def test_a_declarations_file_without_the_stripped_mark_fails_naming_it(self):
        listing = "res://addons/typescript/typescript.gdextension\n"
        expected = apk_typescript.expected_apk_files(["src/player-ship.ts"])
        names = {apk_typescript.LIBRARY, *expected, apk_typescript.DECLARATIONS}
        for declarations in [UNMARKED, '{"stripped_at_export":"true"}', "not JSON"]:
            problems = apk_typescript.apk_typescript_problems(names, listing, expected, declarations)
            self.assertEqual(len(problems), 1, declarations)
            self.assertIn("is not marked stripped_at_export", problems[0])

    def test_a_project_with_no_script_needs_no_declarations_file(self):
        listing = "res://addons/typescript/typescript.gdextension\n"
        self.assertEqual(apk_typescript.apk_typescript_problems({apk_typescript.LIBRARY}, listing, [], ""), [])
        self.assertEqual(apk_typescript.summary(0, []), "TypeScript: library present, extension listed, 0/0 scripts")

    def test_project_scripts_holds_ts_but_no_d_ts_or_js(self):
        for path in ["src/player-ship.ts", "src/types.d.ts", "src/plain.js", "node_modules/a/index.js"]:
            self.write(path)
        self.assertEqual(apk_typescript.project_scripts(self.project), ["src/player-ship.ts"])

    def test_a_ts_is_expected_under_its_own_path(self):
        listing = "res://addons/typescript/typescript.gdextension\n"
        expected = apk_typescript.expected_apk_files(["src/player-ship.ts", "src/enemy.ts"])
        self.assertEqual(expected, ["assets/src/player-ship.ts", "assets/src/enemy.ts"])
        good = {apk_typescript.LIBRARY, *expected, apk_typescript.DECLARATIONS}
        self.assertEqual(apk_typescript.apk_typescript_problems(good, listing, expected, MARKED), [])

        problems = apk_typescript.apk_typescript_problems({apk_typescript.LIBRARY, "assets/src/enemy.ts", apk_typescript.DECLARATIONS}, listing, expected, MARKED)
        self.assertEqual(len(problems), 1)
        self.assertIn("assets/src/player-ship.ts", problems[0])
        self.assertIn("did not load the TypeScript extension", problems[0])

    def test_a_ts_remap_or_amaro_in_the_apk_fails(self):
        listing = "res://addons/typescript/typescript.gdextension\n"
        expected = apk_typescript.expected_apk_files(["src/player-ship.ts"])
        names = {apk_typescript.LIBRARY, *expected, apk_typescript.DECLARATIONS, "assets/src/player-ship.ts.remap",
                 "assets/main.tscn.remap", "assets/addons/typescript/amaro/amaro.wasm"}
        problems = apk_typescript.apk_typescript_problems(names, listing, expected, MARKED)
        self.assertEqual(len(problems), 2)
        self.assertIn("assets/addons/typescript/amaro/amaro.wasm", problems[0])
        self.assertIn("type stripper", problems[0])
        self.assertIn("assets/src/player-ship.ts.remap:", problems[1])
        self.assertIn("under its own path", problems[1])


def elf_with_load_alignments(*alignments: int) -> bytes:
    """A 64-bit little-endian ELF header and one program header per alignment: PT_LOAD, and a PT_NOTE aligned to 4."""
    headers = [(1, alignment) for alignment in alignments] + [(4, 4)]
    elf = bytearray(64)
    elf[:4] = b"\x7fELF"
    struct.pack_into("<Q", elf, 32, 64)
    struct.pack_into("<HH", elf, 54, 56, len(headers))
    for kind, alignment in headers:
        elf += struct.pack("<IIQQQQQQ", kind, 0, 0, 0, 0, 0, 0, alignment)
    return bytes(elf)


class AlignmentTest(unittest.TestCase):
    def test_load_alignments_reads_only_the_load_segments(self):
        self.assertEqual(apk_typescript.load_alignments(elf_with_load_alignments(16384, 65536)), [16384, 65536])

    def test_a_16_kb_aligned_library_passes(self):
        self.assertEqual(apk_typescript.alignment_problems(elf_with_load_alignments(16384, 16384)), [])

    def test_a_4_kb_aligned_library_fails(self):
        problems = apk_typescript.alignment_problems(elf_with_load_alignments(16384, 4096))
        self.assertEqual(len(problems), 1)
        self.assertIn("aligned to 4096 bytes, not 16 KB", problems[0])


if __name__ == "__main__":
    unittest.main()
