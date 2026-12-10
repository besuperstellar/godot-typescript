"""Tests addon/checks/apk_typescript.py, a game's APK check: reading the modules an APK should hold from its fingerprint
files, each problem with an APK and with its library, and the command line's exit codes.
Run: python3 -m unittest discover -s tools/tests (part of `make test`)."""
import contextlib
import io
import struct
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "addon" / "checks"))
import apk_typescript  # noqa: E402

MARKED = '{"format":"godot-typescript-declarations/1","stripped_at_export":true}'
UNMARKED = '{"format":"godot-typescript-declarations/1"}'
LISTING = "res://addons/other/other.gdextension\nres://addons/typescript/typescript.gdextension\n"
ROOT = apk_typescript.APK_ROOT
DECLARATIONS = ROOT + apk_typescript.DECLARATIONS


def shipped(*modules: str) -> set[str]:
    """Returns the APK file names of each module and its fingerprint file."""
    return {name for module in modules
            for name in (ROOT + module, ROOT + apk_typescript.FINGERPRINTS + module)}


class ModuleProblemsTest(unittest.TestCase):
    def test_a_matching_apk_passes(self):
        names = {apk_typescript.LIBRARY, apk_typescript.EXTENSION_LIST, DECLARATIONS,
                 *shipped("src/player-ship.ts", "src/enemy.ts")}
        self.assertEqual(apk_typescript.fingerprinted_modules(names, ROOT), ["src/enemy.ts", "src/player-ship.ts"])
        self.assertEqual(apk_typescript.module_problems(names, MARKED, ROOT), [])
        self.assertEqual(apk_typescript.summary(2, []),
                         "TypeScript: library present, extension listed, 2/2 modules, declarations present")

    def test_a_pack_has_its_files_at_its_root(self):
        names = {apk_typescript.DECLARATIONS, "src/enemy.ts", apk_typescript.FINGERPRINTS + "src/enemy.ts"}
        self.assertEqual(apk_typescript.fingerprinted_modules(names, ""), ["src/enemy.ts"])
        self.assertEqual(apk_typescript.module_problems(names, MARKED, ""), [])

    def test_a_fingerprinted_module_missing_fails_naming_it(self):
        names = {DECLARATIONS, *shipped("src/enemy.ts", "src/player-ship.ts")} - {ROOT + "src/player-ship.ts"}
        problems = apk_typescript.module_problems(names, MARKED, ROOT)
        self.assertEqual(problems, ["no assets/src/player-ship.ts: the export fingerprinted it, but doesn't hold it"])

    def test_a_ts_with_no_fingerprint_file_fails_naming_it(self):
        names = {DECLARATIONS, *shipped("src/enemy.ts"), ROOT + "src/excluded/node-only.test.ts",
                 ROOT + "src/types.d.ts"}
        problems = apk_typescript.module_problems(names, MARKED, ROOT)
        self.assertEqual(len(problems), 2, problems)
        self.assertIn("assets/src/excluded/node-only.test.ts has no fingerprint file "
                      "(assets/.godot/typescript/fingerprints/src/excluded/node-only.test.ts)", problems[0])
        self.assertIn("assets/src/types.d.ts has no fingerprint file", problems[1])
        self.assertIn("TypeScript it didn't ship as a module", problems[1])

    def test_no_declarations_file_fails_naming_the_extension(self):
        names = {apk_typescript.LIBRARY, apk_typescript.EXTENSION_LIST}
        library = elf_with_load_alignments(16384)
        self.assertEqual(apk_typescript.library_problems(names, LISTING, library), [])
        problems = apk_typescript.module_problems(names, "", ROOT)
        self.assertEqual(problems, ["no declarations file (assets/.godot/typescript/declarations.json): the exporting "
                                    "editor did not load the TypeScript extension, so it left every module out"])
        self.assertEqual(apk_typescript.summary(0, problems).count("FAIL:"), 1)

    def test_only_a_missing_declarations_file_names_the_extension(self):
        names = {DECLARATIONS, *shipped("src/enemy.ts"), ROOT + "src/stray.ts"} - {ROOT + "src/enemy.ts"}
        problems = apk_typescript.module_problems(names, UNMARKED, ROOT)
        self.assertEqual(len(problems), 3, problems)
        self.assertFalse([problem for problem in problems if "did not load" in problem], problems)

    def test_a_declarations_file_without_the_stripped_mark_fails_naming_it(self):
        names = {DECLARATIONS, *shipped("src/player-ship.ts")}
        for declarations in [UNMARKED, '{"stripped_at_export":"true"}', "not JSON"]:
            problems = apk_typescript.module_problems(names, declarations, ROOT)
            self.assertEqual(len(problems), 1, declarations)
            self.assertIn("is not marked stripped_at_export", problems[0])

    def test_a_ts_remap_or_amaro_in_the_apk_fails(self):
        names = {DECLARATIONS, *shipped("src/player-ship.ts"), "assets/src/player-ship.ts.remap",
                 "assets/main.tscn.remap", "assets/addons/typescript/amaro/amaro.wasm"}
        problems = apk_typescript.module_problems(names, MARKED, ROOT)
        self.assertEqual(len(problems), 2)
        self.assertIn("assets/addons/typescript/amaro/amaro.wasm", problems[0])
        self.assertIn("type stripper", problems[0])
        self.assertIn("assets/src/player-ship.ts.remap:", problems[1])
        self.assertIn("under its own path", problems[1])


class LibraryProblemsTest(unittest.TestCase):
    def test_a_listed_aligned_library_passes(self):
        names = {apk_typescript.LIBRARY, apk_typescript.EXTENSION_LIST}
        self.assertEqual(apk_typescript.library_problems(names, LISTING, elf_with_load_alignments(16384)), [])

    def test_no_library_fails_naming_it(self):
        problems = apk_typescript.library_problems({apk_typescript.EXTENSION_LIST}, LISTING, b"")
        self.assertEqual(len(problems), 1)
        self.assertIn(f"no {apk_typescript.LIBRARY}", problems[0])

    def test_a_misaligned_library_fails(self):
        problems = apk_typescript.library_problems({apk_typescript.LIBRARY}, LISTING,
                                                   elf_with_load_alignments(16384, 4096))
        self.assertEqual(len(problems), 1)
        self.assertIn("aligned to 4096 bytes, not 16 KB", problems[0])

    def test_the_extension_unlisted_fails(self):
        problems = apk_typescript.library_problems({apk_typescript.LIBRARY}, "res://addons/not_typescript.gdextension\n",
                                                   elf_with_load_alignments(16384))
        self.assertEqual(len(problems), 1)
        self.assertIn("names no typescript.gdextension", problems[0])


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


class MainTest(unittest.TestCase):
    def run_main(self, *argv: str) -> tuple[int, str]:
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            try:
                status = apk_typescript.main(list(argv))
            except SystemExit as stopped:
                status = stopped.code
        return status, output.getvalue()

    def test_an_apk_is_its_only_input(self):
        with tempfile.TemporaryDirectory() as folder:
            apk = Path(folder) / "game.apk"
            with zipfile.ZipFile(apk, "w") as archive:
                archive.writestr(apk_typescript.LIBRARY, elf_with_load_alignments(16384))
                archive.writestr(apk_typescript.EXTENSION_LIST, LISTING)
                archive.writestr(DECLARATIONS, MARKED)
                for name in shipped("src/enemy.ts"):
                    archive.writestr(name, "")
            self.assertEqual(self.run_main(str(apk)), (0, "TypeScript: library present, extension listed, "
                                                          "1/1 modules, declarations present\n"))
            self.assertEqual(self.run_main(str(apk), "--preset", "Android")[0], 2)
            self.assertEqual(self.run_main(str(Path(folder) / "missing.apk"))[0], 2)
            (Path(folder) / "not.apk").write_text("not a zip")
            self.assertEqual(self.run_main(str(Path(folder) / "not.apk"))[0], 2)


if __name__ == "__main__":
    unittest.main()
