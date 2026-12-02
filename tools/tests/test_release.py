"""tools/release.py: what a release holds, given each job's addon folder, and what it refuses.
Run: python3 -m unittest discover -s tools/tests (part of `make test`)."""
import hashlib
import io
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import release  # noqa: E402

GDEXTENSION = """[configuration]

entry_symbol = "typescript_library_init"

[libraries]

macos.debug = "bin/libtypescript.macos.arm64.dylib"
macos.release = "bin/libtypescript.macos.arm64.dylib"
android.debug.arm64 = "bin/libtypescript.android.arm64.so"
web.nothreads.wasm32 = "bin/libtypescript.web.wasm32.wasm"
"""
COMMON = {"typescript.gdextension": "g", "checks/.gdignore": "e", "types/godot.d.ts": "d"}
MACOS = {**COMMON, "bin/libtypescript.macos.arm64.dylib": "m"}
ANDROID = {**COMMON, "bin/libtypescript.android.arm64.so": "a"}
WEB = {**COMMON, "bin/libtypescript.web.wasm32.wasm": "w", "bin/web/.gdignore": "e"}


class PlanReleaseTest(unittest.TestCase):
    def test_a_file_in_several_folders_with_the_same_bytes_is_one_file(self):
        plan = release.plan_release({"macos": MACOS, "android": ANDROID, "web": WEB}, GDEXTENSION)
        self.assertEqual(plan.problems, [])
        self.assertEqual([file.path for file in plan.files].count("types/godot.d.ts"), 1)
        self.assertEqual(sorted(file.path for file in plan.files), sorted({**MACOS, **ANDROID, **WEB}))

    def test_each_file_comes_from_a_folder_holding_it(self):
        plan = release.plan_release({"macos": MACOS, "android": ANDROID, "web": WEB}, GDEXTENSION)
        folders = {file.path: file.folder for file in plan.files}
        self.assertEqual(folders["bin/libtypescript.android.arm64.so"], "android")
        self.assertEqual(folders["bin/web/.gdignore"], "web")

    def test_differing_bytes_name_the_path_and_both_folders(self):
        plan = release.plan_release({"macos": MACOS, "android": {**ANDROID, "types/godot.d.ts": "other"}, "web": WEB},
                                    GDEXTENSION)
        self.assertEqual(plan.problems, ["types/godot.d.ts: its bytes differ between android, macos, web"])

    def test_a_library_the_gdextension_names_and_no_folder_holds_is_a_problem(self):
        plan = release.plan_release({"macos": MACOS, "web": WEB}, GDEXTENSION)
        self.assertEqual(plan.problems,
                         ["bin/libtypescript.android.arm64.so: typescript.gdextension names it and no folder holds it"])

    def test_the_asset_name_is_the_path_with_slashes_made_dashes(self):
        plan = release.plan_release({"web": WEB, "macos": MACOS, "android": ANDROID}, GDEXTENSION)
        assets = {file.path: file.asset for file in plan.files}
        self.assertEqual(assets["bin/web/.gdignore"], "bin-web-.gdignore")
        self.assertEqual(assets["typescript.gdextension"], "typescript.gdextension")

    def test_two_paths_with_one_asset_name_collide(self):
        plan = release.plan_release({"one": {"a/b": "1", "a-b": "2"}}, "")
        self.assertEqual(plan.problems, ["a/b: its asset name a-b is also a-b's"])

    def test_an_empty_file_is_a_problem(self):
        plan = release.plan_release({"one": {"checks/.gdignore": release.EMPTY_SHA256}}, "")
        self.assertEqual(plan.problems, ["checks/.gdignore: it's empty, and GitHub refuses an empty release asset"])

    def test_an_asset_name_starting_with_a_dot_is_a_problem(self):
        plan = release.plan_release({"one": {".gdignore": "1"}}, "")
        self.assertEqual(plan.problems, [".gdignore: its asset name .gdignore starts with a dot"])

    def test_a_character_outside_the_set_is_a_problem(self):
        plan = release.plan_release({"one": {"bin/a b.so": "1"}}, "")
        self.assertEqual(len(plan.problems), 1)
        self.assertIn("a character outside", plan.problems[0])

    def test_the_releases_own_names_are_problems(self):
        plan = release.plan_release({"one": {"release-files.txt": "1", "SHA256SUMS": "2"}}, "")
        self.assertEqual(plan.problems, ["SHA256SUMS: its asset name SHA256SUMS is the release's own",
                                         "release-files.txt: its asset name release-files.txt is the release's own"])

    def test_the_zips_name_is_the_releases_own(self):
        plan = release.plan_release({"one": {"godot-typescript.zip": "1"}}, "")
        self.assertEqual(plan.problems,
                         ["godot-typescript.zip: its asset name godot-typescript.zip is the release's own"])

    def test_several_problems_come_back_together(self):
        plan = release.plan_release({"macos": {**MACOS, ".hidden": "1"}, "web": {**WEB, "types/godot.d.ts": "2"}},
                                    GDEXTENSION)
        self.assertEqual(len(plan.problems), 3)


class ZipEntriesTest(unittest.TestCase):
    def test_every_planned_file_once_under_addons_typescript_sorted(self):
        plan = release.plan_release({"web": WEB, "macos": MACOS, "android": ANDROID}, GDEXTENSION)
        entries = release.zip_entries(plan)
        self.assertEqual([entry.archive_path for entry in entries],
                         sorted(f"addons/typescript/{path}" for path in {**MACOS, **ANDROID, **WEB}))
        sources = {entry.archive_path: entry.source_file for entry in entries}
        self.assertEqual(sources["addons/typescript/bin/libtypescript.android.arm64.so"],
                         str(Path("android") / "bin/libtypescript.android.arm64.so"))


class WriteZipTest(unittest.TestCase):
    def test_each_entry_is_a_mode_644_file_from_1980_with_no_folder_entries(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "bin").mkdir()
            (root / "bin" / "lib.so").write_bytes(b"library")
            (root / "a.txt").write_bytes(b"a")
            zip_path = root / "out.zip"
            entries = [release.ZipEntry("addons/typescript/a.txt", str(root / "a.txt")),
                       release.ZipEntry("addons/typescript/bin/lib.so", str(root / "bin" / "lib.so"))]
            release.write_zip(zip_path, entries)
            with zipfile.ZipFile(zip_path) as archive:
                infos = archive.infolist()
                self.assertEqual([info.filename for info in infos],
                                 ["addons/typescript/a.txt", "addons/typescript/bin/lib.so"])
                for info in infos:
                    self.assertEqual(info.date_time, (1980, 1, 1, 0, 0, 0))
                    self.assertEqual(info.external_attr, 0o100644 << 16)
                    self.assertEqual(info.compress_type, zipfile.ZIP_DEFLATED)
                    self.assertFalse(info.is_dir())
                self.assertEqual(archive.read("addons/typescript/bin/lib.so"), b"library")


class ReleaseTest(unittest.TestCase):
    def write(self, folder: Path, files: dict[str, str]) -> None:
        for path, text in files.items():
            (folder / path).parent.mkdir(parents=True, exist_ok=True)
            (folder / path).write_text(text)

    def test_writes_each_file_once_with_release_files_and_sums(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write(root / "macos", {"typescript.gdextension": GDEXTENSION, "types/godot.d.ts": "d",
                                        "bin/libtypescript.macos.arm64.dylib": "m"})
            self.write(root / "android", {"typescript.gdextension": GDEXTENSION, "types/godot.d.ts": "d",
                                          "bin/libtypescript.android.arm64.so": "a"})
            self.write(root / "web", {"bin/libtypescript.web.wasm32.wasm": "w"})
            with redirect_stdout(io.StringIO()) as out:
                self.assertEqual(release.main([str(root / "dist"), str(root / "macos"), str(root / "android"),
                                               str(root / "web")]), 0)
            dist = root / "dist"
            self.assertEqual(sorted(path.name for path in dist.iterdir()), sorted(out.getvalue().split()))
            lines = [line.split() for line in (dist / "release-files.txt").read_text().splitlines()]
            self.assertEqual(sorted(path for path, _ in lines),
                             ["bin/libtypescript.android.arm64.so", "bin/libtypescript.macos.arm64.dylib",
                              "bin/libtypescript.web.wasm32.wasm", "types/godot.d.ts", "typescript.gdextension"])
            self.assertEqual((dist / "bin-libtypescript.web.wasm32.wasm").read_text(), "w")
            self.assertIn("release-files.txt", (dist / "SHA256SUMS").read_text())

    def write_three_folders(self, root: Path) -> list[str]:
        self.write(root / "macos", {"typescript.gdextension": GDEXTENSION, "types/godot.d.ts": "d",
                                    "bin/libtypescript.macos.arm64.dylib": "m"})
        self.write(root / "android", {"typescript.gdextension": GDEXTENSION, "types/godot.d.ts": "d",
                                      "bin/libtypescript.android.arm64.so": "a"})
        self.write(root / "web", {"bin/libtypescript.web.wasm32.wasm": "w", "bin/web/.gdignore": "skipped\n"})
        return [str(root / "macos"), str(root / "android"), str(root / "web")]

    def test_the_zip_is_the_same_bytes_when_written_twice(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folders = self.write_three_folders(root)
            with redirect_stdout(io.StringIO()):
                release.main([str(root / "one"), *folders])
                release.main([str(root / "two"), *folders])
            self.assertEqual((root / "one" / "godot-typescript.zip").read_bytes(),
                             (root / "two" / "godot-typescript.zip").read_bytes())

    def test_each_zip_entry_has_its_assets_hash_in_sha256sums_and_nothing_else_is_in_the_zip(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folders = self.write_three_folders(root)
            with redirect_stdout(io.StringIO()):
                release.main([str(root / "dist"), *folders])
            dist = root / "dist"
            sums = {name: digest for digest, name in
                    (line.split() for line in (dist / "SHA256SUMS").read_text().splitlines())}
            assets = dict(line.split() for line in (dist / "release-files.txt").read_text().splitlines())
            self.assertEqual(sums["godot-typescript.zip"],
                             hashlib.sha256((dist / "godot-typescript.zip").read_bytes()).hexdigest())
            with zipfile.ZipFile(dist / "godot-typescript.zip") as archive:
                self.assertEqual(sorted(archive.namelist()), sorted(f"addons/typescript/{path}" for path in assets))
                for path, asset in assets.items():
                    self.assertEqual(hashlib.sha256(archive.read(f"addons/typescript/{path}")).hexdigest(),
                                     sums[asset])

    def test_a_problem_writes_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write(root / "macos", {"typescript.gdextension": GDEXTENSION,
                                        "bin/libtypescript.macos.arm64.dylib": "m"})
            with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as raised:
                release.main([str(root / "dist"), str(root / "macos")])
            self.assertIn("bin/libtypescript.android.arm64.so", str(raised.exception))
            self.assertFalse((root / "dist").exists())


if __name__ == "__main__":
    unittest.main()
