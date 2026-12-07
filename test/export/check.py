"""The export of the test project's scripts: a pack-only Android export (no SDK, no template) holds each .ts under its
own path, and no .ts.remap, .js, .d.ts, tsconfig.json, amaro or .ts typescript/modules/exclude leaves out; its
declarations file is marked stripped_at_export and lists no excluded .ts, and each .ts in it equals the pinned amaro package's own strip-only output of the source, run by Node
(compare-with-node.mjs). The pack then runs the threads probe's exported case on this computer with this Godot and
the built addon, whose type stripper is present: the mark keeps it from stripping the scripts again, and the shipped
declarations file answers a background load and lists the modules evaluate_at_start evaluates, with the project's .ts
prelude. An export with a .ts that cannot be stripped exits non-zero, names the file, and leaves nothing at its path.
A pack of one scene (export_presets.SCENE_PACKS) holds its script and every module the script imports, also when
Godot's cached dependencies are empty, but no module the preset's exclude filter names, and no .ts that doesn't exist.
A cache with every .ts's dependencies emptied and no dependency-scan.json is filled again by the next two editor
starts. The test project's TypeScript export plugin (test/addons/ts_plugin/) reads the Android preset as the pack
begins, and every editor process here exits cleanly (run_logs.editor_exit_problems). Run after test/import.sh
(test/run.sh does), so Godot's first-import crash cannot end an export."""

import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
EXTENSION = PROJECT.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
import export_presets  # noqa: E402
import run_logs  # noqa: E402

GODOT = os.environ.get("GODOT", "godot")
OUTPUT = EXTENSION / "build" / "intermediate" / "test-exports" / "pack"
# This computer's CMake build, which extracts amaro's package: its preset is named for the platform.
HOST_BUILD = EXTENSION / "build" / "intermediate" / "cmake" / {"Darwin": "macos", "Linux": "linux"}.get(platform.system(), "")
SOURCES = PROJECT / "src"
# Only files typescript/modules/exclude leaves out.
EXCLUDED = SOURCES / "excluded"
REFUSED = SOURCES / "export-check-refused.ts"
REFUSED_LINES = ["// Written by test/export/check.py, which deletes it.", "export const before = 1;", "enum Refused { A }", ""]
REFUSED_POSITION = "res://src/export-check-refused.ts:3:1: "
DECLARATIONS = ".godot/typescript/declarations.json"
DEPENDENCY_SCAN = PROJECT / ".godot" / "typescript" / "dependency-scan.json"
FILESYSTEM_CACHE = PROJECT / ".godot" / "editor" / "filesystem_cache10"
# The files Godot reads again at its next start, written by EditorFileSystem::update_file.
FILESYSTEM_UPDATE = PROJECT / ".godot" / "editor" / "filesystem_update4"
DEPENDENCIES = "src/dependencies/"
# The modules lists-its-imports.ts reaches through static imports, by-path.ts aside: the preset's exclude filter
# names it.
SELECTED_SCENE_MODULES = ["imported/imported-statically.ts", *(DEPENDENCIES + name for name in
                          ["cycle-a.ts", "cycle-b.ts", "helper.ts", "lists-its-imports.ts", "reexported.ts"])]
TS_PLUGIN_EXPORT_BEGIN = '[ts-plugin] _export_begin preset "Android" custom features ""'
MISSING_IMPORT_WARNING = ("TypeScript: res://broken-imports/missing.ts doesn't exist, and "
                          "res://broken-imports/imports-missing-and-excluded.ts imports it: the export leaves it out")


def expect(name: str, condition: bool, detail: str = "") -> None:
    print(f"{'ok' if condition else 'FAIL'} export: {name}")
    if not condition:
        if detail:
            print(detail)
        sys.exit(1)


def expect_clean_exit(name: str, ran: subprocess.CompletedProcess) -> None:
    problems = run_logs.editor_exit_problems((ran.stdout + ran.stderr).splitlines())
    expect(f"{name}: the editor exits with no object outliving its EditorSettings", not problems, "\n".join(problems))


def export_pack(path: Path, preset: str = export_presets.PRESET_NAMES["android"]) -> subprocess.CompletedProcess:
    path.unlink(missing_ok=True)
    ran = subprocess.run([GODOT, "--headless", "--path", str(PROJECT), "--export-pack", preset, str(path)],
                         capture_output=True, text=True, timeout=300)
    expect_clean_exit(f"the {preset} pack to {path.name}", ran)
    return ran


def amaro_package() -> tuple[str, Path]:
    found = re.search(r'set\(AMARO_VERSION "([^"]+)"\)', (EXTENSION / "cmake" / "engine_v8.cmake").read_text())
    if found is None:
        sys.exit("FAIL export: no AMARO_VERSION in cmake/engine_v8.cmake")
    return found.group(1), HOST_BUILD / f"amaro-{found.group(1)}" / "package"


def remove_written() -> None:
    for path in SOURCES.glob("export-check-*"):
        path.unlink()


def check_contents(pack: Path) -> None:
    sources = sorted(p.relative_to(PROJECT).as_posix() for p in SOURCES.rglob("*.ts") if not p.name.endswith(".d.ts") and EXCLUDED not in p.parents)
    excluded = EXCLUDED.relative_to(PROJECT).as_posix() + "/"
    with zipfile.ZipFile(pack) as archive:
        names = set(archive.namelist())
        missing = [source for source in sources if source not in names]
        expect(f"each of the {len(sources)} .ts files under its own path", not missing, "\n".join(missing))
        expect("no .ts.remap", not [n for n in names if n.endswith(".ts.remap")])
        expect("no .js of the project, test/src/stray/not-a-script.js included", not [n for n in names if n.startswith("src/") and n.endswith(".js")])
        expect("no .d.ts", not [n for n in names if n.endswith(".d.ts")])
        expect("no tsconfig.json", not [n for n in names if n.rsplit("/", 1)[-1] == "tsconfig.json"])
        expect("no amaro", not [n for n in names if "amaro" in n.split("/")[:-1]])
        expect(f"no .ts typescript/modules/exclude leaves out ({excluded})", not [n for n in names if n.startswith(excluded)], "\n".join(n for n in names if n.startswith(excluded)))
        expect("the declarations file", DECLARATIONS in names)
        declarations = json.loads(archive.read(DECLARATIONS))
        expect("the declarations file is marked stripped_at_export", declarations.get("stripped_at_export") is True)
        listed = [path for path in [*declarations["modules"], *declarations["scripts"], *declarations["failed"]] if path.startswith("res://" + excluded)]
        expect("the declarations file lists no excluded .ts", not listed, "\n".join(listed))
        extracted = Path(tempfile.mkdtemp(prefix="export-check-"))
        try:
            for name in names:
                if name.startswith("src/") and name.endswith(".ts"):
                    archive.extract(name, extracted)
            version, package = amaro_package()
            compared = subprocess.run(["node", str(Path(__file__).with_name("compare-with-node.mjs")), str(package), str(SOURCES), str(extracted / "src")],
                                      capture_output=True, text=True)
            print(compared.stdout, end="")
            expect(f"each .ts equals amaro {version}'s strip-only output of its source", compared.returncode == 0, compared.stderr)
        finally:
            shutil.rmtree(extracted, ignore_errors=True)


def check_exported_run(pack: Path) -> None:
    # Godot reads a res:// path the pack lacks from the working folder: there, only the extension's addon.
    folder = Path(tempfile.mkdtemp(prefix="export-check-run-"))
    try:
        (folder / "addons").mkdir()
        (folder / "addons" / "typescript").symlink_to(export_presets.ADDON, target_is_directory=True)
        ran = subprocess.run([GODOT, "--headless", "--main-pack", str(pack), "res://threads/probe.tscn", "--", "--mode=cold", "--case=exported"],
                             cwd=folder, capture_output=True, text=True, timeout=300)
        output = ran.stdout + ran.stderr
        ended = re.search(r"^\[threads\] end passed=[0-9]+ failed=0$", ran.stdout, re.MULTILINE) is not None
        failed = "\n".join(line for line in ran.stdout.splitlines() if line.startswith("[threads] FAIL"))
        expect("the exported pack answers a background load from its declarations file", ran.returncode == 0 and ended, failed or output[-4000:])
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def check_refused() -> None:
    try:
        REFUSED.write_text("\n".join(REFUSED_LINES))
        refused = OUTPUT / "refused.zip"
        exported = export_pack(refused)
        output = exported.stdout + exported.stderr
        expect("an export with a refused .ts exits non-zero", exported.returncode != 0, output[-4000:])
        expect("it names the refused file, line and column", REFUSED_POSITION in output, output[-4000:])
        expect("it leaves nothing at its path", not refused.exists())
    finally:
        remove_written()


def scripts_in(pack: Path) -> list[str]:
    with zipfile.ZipFile(pack) as archive:
        return sorted(name for name in archive.namelist() if name.endswith(".ts"))


def empty_cached_dependencies() -> None:
    """Empties every .ts's dependencies in Godot's file-system cache, as a cache written before the scripts reported
    any reads: Godot trusts a line while its file's time is unchanged."""
    lines = []
    for line in FILESYSTEM_CACHE.read_text().splitlines():
        fields = line.split("::")
        if not line.startswith("::") and fields[0].endswith(".ts") and len(fields) == 9:
            fields[8] = ""
        lines.append("::".join(fields))
    FILESYSTEM_CACHE.write_text("\n".join(lines) + "\n")


def cached_dependencies(path: str) -> list[str]:
    """The dependencies Godot's file-system cache holds for res://<path>."""
    folder = ""
    for line in FILESYSTEM_CACHE.read_text().splitlines():
        fields = line.split("::")
        if line.startswith("::"):
            folder = fields[1]
        elif folder + fields[0] == "res://" + path and len(fields) == 9:
            return [dependency for dependency in fields[8].split("<>") if dependency]
    sys.exit(f"FAIL export: Godot's file-system cache has no line for res://{path}")


def check_scene_packs() -> None:
    selected = OUTPUT / "selected-scene.zip"
    exported = export_pack(selected, "Selected scene")
    expect("a pack of one scene exits 0", exported.returncode == 0 and selected.exists(), (exported.stdout + exported.stderr)[-4000:])
    expect("it holds the scene's script and every module the script imports, through a cycle and typescript/imports, "
           "and none the preset's exclude filter names or the script imports only as a type or with import()",
           scripts_in(selected) == SELECTED_SCENE_MODULES, "\n".join(scripts_in(selected)))
    empty_cached_dependencies()
    exported = export_pack(selected, "Selected scene")
    expect("with every .ts's cached dependencies empty, the pack holds the same modules",
           exported.returncode == 0 and scripts_in(selected) == SELECTED_SCENE_MODULES, "\n".join(scripts_in(selected)) if selected.exists() else exported.stderr[-4000:])
    missing = OUTPUT / "missing-import.zip"
    exported = export_pack(missing, "Missing import")
    output = exported.stdout + exported.stderr
    expect("a pack whose script imports a missing file exits 0", exported.returncode == 0 and missing.exists(), output[-4000:])
    expect("it holds the script and the module it imports, and neither the missing file nor the excluded one",
           scripts_in(missing) == ["broken-imports/imports-missing-and-excluded.ts", DEPENDENCIES + "helper.ts"], "\n".join(scripts_in(missing)))
    expect("it warns that the missing file is left out, naming its importer", MISSING_IMPORT_WARNING in output, output[-4000:])


def check_dependency_refresh() -> None:
    """The upgrade to a release whose dependency rules changed: with no dependency-scan.json, the editor plugin has
    Godot read every .ts's dependencies again, and Godot's next start writes them into its cache."""
    empty_cached_dependencies()
    DEPENDENCY_SCAN.unlink()
    for start in ("first", "second"):
        ran = subprocess.run([GODOT, "--headless", "--editor", "--path", str(PROJECT), "--", "--write-declarations"], capture_output=True, text=True, timeout=300)
        expect(f"the {start} editor start after the dependency hash went exits 0", ran.returncode == 0, (ran.stdout + ran.stderr)[-4000:])
        expect_clean_exit(f"the {start} editor start after the dependency hash went", ran)
        if start == "first":
            expect("it writes dependency-scan.json", DEPENDENCY_SCAN.exists())
            expect("and has Godot read the scripts again", FILESYSTEM_UPDATE.exists() and "res://src/dependencies/lists-its-imports.ts" in FILESYSTEM_UPDATE.read_text())
    dependencies = cached_dependencies(DEPENDENCIES + "lists-its-imports.ts")
    expect("Godot's cache then holds a script's imports as its dependencies", dependencies == ["res://" + module for module in [
        "imported/imported-statically.ts", DEPENDENCIES + "by-path.ts", DEPENDENCIES + "cycle-a.ts", DEPENDENCIES + "helper.ts", DEPENDENCIES + "reexported.ts"]],
        str(dependencies))
    expect("and the second start, whose dependency hash matched, had Godot read nothing again", not FILESYSTEM_UPDATE.exists())


def main() -> None:
    remove_written()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    pack = OUTPUT / "test.zip"
    exported = export_pack(pack)
    expect("the export exits 0", exported.returncode == 0 and pack.exists(), (exported.stdout + exported.stderr)[-4000:])
    expect("the TypeScript export plugin reads the preset as the export begins", TS_PLUGIN_EXPORT_BEGIN in exported.stdout.splitlines(),
           "\n".join(line for line in exported.stdout.splitlines() if line.startswith("[ts-plugin]")))
    check_contents(pack)
    check_exported_run(pack)
    check_refused()
    check_scene_packs()
    check_dependency_refresh()


if __name__ == "__main__":
    main()
