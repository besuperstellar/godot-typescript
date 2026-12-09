"""Exports the test project, and checks what each export holds and how it runs. It exports the main build, its scene
packs (export_presets.SCENE_PACKS) and its packs (export_presets.PACKS) with this Godot.

The main build is a pack-only Android export, which needs no SDK and no template. It holds each .ts under its own path.
It holds no .ts.remap, .js, .d.ts or tsconfig.json, and nothing of amaro, the type stripper. It holds no .ts that the
typescript/modules/exclude setting leaves out, and no file of test/addons/ts_plugin/, which the preset's exclude filter
leaves out. Its declarations file is marked stripped_at_export, and lists no module and no excluded .ts. Each .ts in it
equals the pinned amaro package's strip-only output of the source, run by Node (compare-with-node.mjs), and
addon/checks/apk_typescript.py's module rules pass on it. The main build then runs the threads probe's exported case on
this computer with this Godot and the built addon, whose type stripper is present: the stripped_at_export mark keeps it
from stripping the scripts again, the shipped declarations file answers a background load, and the fingerprint files
list the modules the typescript/modules/evaluate_at_start setting evaluates, with the project's .ts prelude. An export
with a .ts that cannot be stripped exits non-zero, names the file, and leaves nothing at its path. A pack of one scene
(export_presets.SCENE_PACKS) holds its script and every module the script imports, also when Godot's cached dependencies
are empty, but no module the preset's exclude filter names, and no .ts that doesn't exist. A cache with every .ts's
dependencies emptied and no dependency-scan.json is filled again by the next two editor starts. The main export holds
each module's fingerprint and no other, and writes the same fingerprints file into the project and beside the pack. The
"Pack" preset (export_presets.PACKS) then exports res://pack/ against it: the pack holds its modules, its header and an
entry per module, which lists the main modules it relies on with their fingerprints, and no module of the main build, no
fingerprint file and no declarations file. The check's other pack exports each fail and name the fix: before the main
build's fingerprints file exists, with that file from another build, with both pack options set, with an import of a
missing file or of a module the pack's preset excludes, and after a main module the pack relies on changed in the
checkout, but not after a change only to its comments and whitespace. Mounted into the main build it was exported
against, the pack's modules stay out of the godot module's evaluate_ahead until add_pack_modules, then evaluate through
it, and a background load of its scene is answered by the pack's declarations, not the main build's; mounted into a main
build whose res://src/packs/shared.ts changed after, add_pack_modules refuses it, naming that module, and merges nothing
(test/src/packs/mount-probe.ts). The test project's TypeScript export plugin (test/addons/ts_plugin/) reads the Android
preset as the pack begins, and every editor process here exits cleanly (run_logs.editor_exit_problems). Run after
test/import.sh (test/run.sh does), so Godot's first-import crash cannot end an export."""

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
sys.path.insert(0, str(EXTENSION / "addon" / "checks"))
import apk_typescript  # noqa: E402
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
TS_PLUGIN = "addons/ts_plugin/"
TS_PLUGIN_EXPORT_BEGIN = '[ts-plugin] _export_begin preset "Android" custom features ""'
TYPESCRIPT_FILES = ".godot/typescript/"
MAIN_BUILD_FINGERPRINTS = PROJECT / ".godot" / "typescript" / "main-builds" / "Android.json"
MAIN_BUILD_FINGERPRINTS_FORMAT = "godot-typescript-main-build-fingerprints/1"
PACK_MODULES = ["pack/sibling.ts", "pack/thing-data.ts", "pack/thing.ts"]
# What thing.ts reaches in the main build: imported by res:// path, relatively, through typescript/imports, and
# through shared.ts.
PACK_RELIES_ON = ["res://imported/imported-statically.ts", "res://src/packs/relative.ts", "res://src/packs/shared-base.ts", "res://src/packs/shared.ts"]
SHARED = SOURCES / "packs" / "shared.ts"
# The pack's files check_mounted_pack exports with pieces renamed, so that only the pack's declarations declare it.
RENAMED_IN_MOUNTED_PACK = [PROJECT / "pack" / "thing-data.ts", PROJECT / "pack" / "thing.tscn"]
MOUNT_PROBE = "res://src/packs/mount-probe.tscn"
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
        plugin = [n for n in names if n.startswith(TS_PLUGIN)]
        expect(f"nothing under {TS_PLUGIN}, which the preset's exclude filter leaves out", not plugin, "\n".join(plugin))
        expect(f"no .ts typescript/modules/exclude leaves out ({excluded})", not [n for n in names if n.startswith(excluded)], "\n".join(n for n in names if n.startswith(excluded)))
        expect("the declarations file", DECLARATIONS in names)
        declarations = json.loads(archive.read(DECLARATIONS))
        expect("the declarations file is marked stripped_at_export", declarations.get("stripped_at_export") is True)
        expect("it lists no modules: the fingerprint files record what the export shipped", "modules" not in declarations, str(declarations.get("modules"))[:400])
        listed = [path for path in [*declarations["scripts"], *declarations["failed"]] if path.startswith("res://" + excluded)]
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


def check_module_problems(pack: Path) -> None:
    """Runs the APK check's module rules on the pack, which holds its res:// files at its root, not under assets/."""
    with zipfile.ZipFile(pack) as archive:
        names = set(archive.namelist())
        declarations = archive.read(DECLARATIONS).decode(errors="replace") if DECLARATIONS in names else ""
    problems = apk_typescript.module_problems(names, declarations, root="")
    modules = len(apk_typescript.fingerprinted_modules(names, root=""))
    expect(f"addon/checks/apk_typescript.py finds each of its {modules} fingerprinted modules, and no other .ts",
           modules > 0 and not problems, "\n".join(problems))


def run_exported(main: Path, scene: str, *user_arguments: str) -> subprocess.CompletedProcess:
    """Runs a scene of the main build exported to main, with this Godot and the built addon."""
    # Godot reads a res:// path the pack lacks from the working folder: there, only the extension's addon.
    folder = Path(tempfile.mkdtemp(prefix="export-check-run-"))
    try:
        (folder / "addons").mkdir()
        (folder / "addons" / "typescript").symlink_to(export_presets.ADDON, target_is_directory=True)
        return subprocess.run([GODOT, "--headless", "--main-pack", str(main), scene, "--", *user_arguments],
                              cwd=folder, capture_output=True, text=True, timeout=300)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def check_exported_run(pack: Path) -> None:
    ran = run_exported(pack, "res://threads/probe.tscn", "--mode=cold", "--case=exported")
    output = ran.stdout + ran.stderr
    ended = re.search(r"^\[threads\] end passed=[0-9]+ failed=0$", ran.stdout, re.MULTILINE) is not None
    failed = "\n".join(line for line in ran.stdout.splitlines() if line.startswith("[threads] FAIL"))
    expect("the exported pack answers a background load from its declarations file", ran.returncode == 0 and ended, failed or output[-4000:])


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
        return sorted(name for name in archive.namelist() if name.endswith(".ts") and not name.startswith(TYPESCRIPT_FILES))


def check_fingerprints(pack: Path) -> dict[str, str]:
    """Checks the main export's fingerprints. The export holds one fingerprint file for each module it holds, and no
    other. Its fingerprints file is the same in the project and beside the export. Returns the fingerprints file's
    modules."""
    beside = pack.with_name(pack.stem + ".typescript-fingerprints.json")
    expect("the main export writes its fingerprints file beside it and into the project", beside.is_file() and MAIN_BUILD_FINGERPRINTS.is_file())
    expect("the two copies are the same", beside.read_bytes() == MAIN_BUILD_FINGERPRINTS.read_bytes())
    fingerprints = json.loads(beside.read_text())
    expect("the file is stamped with its format and this build's hashes",
           fingerprints.get("format") == MAIN_BUILD_FINGERPRINTS_FORMAT and bool(fingerprints.get("layer")) and bool(fingerprints.get("settings")), str(fingerprints)[:400])
    modules: dict[str, str] = fingerprints["modules"]
    exported = scripts_in(pack)
    expect("it lists each module the export holds", sorted(modules) == ["res://" + name for name in exported],
           f"listed {sorted(modules)[:5]}…\nexported {exported[:5]}…")
    expect("it lists no module of res://pack/", not [module for module in modules if module.startswith("res://pack/")])
    with zipfile.ZipFile(pack) as archive:
        names = set(archive.namelist())
        unequal = [name for name in exported
                   if f"{TYPESCRIPT_FILES}fingerprints/{name}" not in names or archive.read(f"{TYPESCRIPT_FILES}fingerprints/{name}").decode() != modules["res://" + name]]
    expect("the pack holds each module's fingerprint beside it, the one the file lists", not unequal, "\n".join(unequal))
    unshipped = [name for name in names if name.startswith(f"{TYPESCRIPT_FILES}fingerprints/") and name.removeprefix(f"{TYPESCRIPT_FILES}fingerprints/") not in exported]
    expect("it holds no fingerprint file without its module", not unshipped, "\n".join(unshipped))
    expect("each fingerprint is a SHA-256", all(re.fullmatch(r"[0-9a-f]{64}", fingerprint) for fingerprint in modules.values()))
    return modules


def expect_pack_refused(name: str, preset: str, *message: str) -> None:
    refused = OUTPUT / "refused-pack.zip"
    exported = export_pack(refused, preset)
    output = exported.stdout + exported.stderr
    expect(f"{name}: the pack export exits non-zero and leaves nothing at its path", exported.returncode != 0 and not refused.exists(), output[-4000:])
    expect(f"{name}: it says why and what to do", all(part in output for part in message), output[-4000:])


def check_packs(main: Path, main_fingerprints: dict[str, str]) -> None:
    pack = OUTPUT / "pack.zip"
    exported = export_pack(pack, "Pack")
    expect("a pack of the main build exits 0", exported.returncode == 0 and pack.exists(), (exported.stdout + exported.stderr)[-4000:])
    expect("it holds its own modules and none of the main build's", scripts_in(pack) == PACK_MODULES, "\n".join(scripts_in(pack)))
    with zipfile.ZipFile(pack) as archive:
        names = set(archive.namelist())
        expect("it holds no declarations file, which would replace the main build's", DECLARATIONS not in names)
        header = json.loads(archive.read(f"{TYPESCRIPT_FILES}packs/pack.json"))
        with zipfile.ZipFile(main) as main_archive:
            declarations_stamp = {key: json.loads(main_archive.read(DECLARATIONS)).get(key) for key in ("format", "layer", "settings")}
        expect("its header is a declarations file's stamp with no module list and no entry, marked stripped_at_export",
               {key: header.get(key) for key in declarations_stamp} == declarations_stamp and header.get("stripped_at_export") is True
               and "modules" not in header and header["scripts"] == {} and header["failed"] == {}, str(header))
        entries = sorted(name for name in names if name.startswith(f"{TYPESCRIPT_FILES}packs/pack/"))
        expect("it holds one entry per module", entries == [f"{TYPESCRIPT_FILES}packs/pack/{module}.json" for module in PACK_MODULES], "\n".join(entries))
        thing = json.loads(archive.read(f"{TYPESCRIPT_FILES}packs/pack/pack/thing.ts.json"))
        expect("a script's entry holds its declarations", "declaration" in thing.get("script", {}), str(thing)[:400])
        expect("and the main modules it relies on, through any number of imports, with the main build's fingerprints",
               thing["relies_on"] == {module: main_fingerprints[module] for module in PACK_RELIES_ON}, str(thing["relies_on"]))
        fingerprints = sorted(name for name in names if name.startswith(f"{TYPESCRIPT_FILES}fingerprints/"))
        expect("it holds no fingerprint file: only a main build's modules have one", not fingerprints, "\n".join(fingerprints))
    expect("a pack writes no fingerprints file", not pack.with_name("pack.typescript-fingerprints.json").exists())

    expect_pack_refused("both pack options set", "Pack naming its main build twice",
                        "typescript/pack/main_preset and typescript/pack/main_fingerprints are both set")
    expect_pack_refused("an import of a missing file", "Pack missing import",
                        "res://pack/missing.ts doesn't exist, and res://pack/imports-missing.ts imports it: the pack can't carry it, and the main build doesn't have it")
    expect_pack_refused("an import of a module the pack's preset excludes", "Pack excluding a module",
                        "res://pack/thing.ts imports res://pack/sibling.ts, which the pack's preset excludes and the main build doesn't have")
    recorded = MAIN_BUILD_FINGERPRINTS.read_bytes()
    try:
        stale = json.loads(recorded)
        stale["layer"] = "another build"
        MAIN_BUILD_FINGERPRINTS.write_text(json.dumps(stale))
        expect_pack_refused("a fingerprints file from another build", "Pack",
                            "res://.godot/typescript/main-builds/Android.json was written by another build of the extension: export the main build again")
        MAIN_BUILD_FINGERPRINTS.unlink()
        expect_pack_refused("no fingerprints file", "Pack", "no fingerprints file at res://.godot/typescript/main-builds/Android.json: export the preset Android first")
    finally:
        MAIN_BUILD_FINGERPRINTS.write_bytes(recorded)
    source = SHARED.read_bytes()
    try:
        SHARED.write_text(source.decode() + "export const changed = 1;\n")
        expect_pack_refused("a main module the pack relies on changed", "Pack", "res://src/packs/shared.ts, which ",
                            "has changed since the main build: its fingerprint here isn't the one res://.godot/typescript/main-builds/Android.json holds. "
                            "Export the main build again, or export the pack from the main build's sources")
        SHARED.write_text("// A comment the main build's copy doesn't have.\n" + source.decode().replace("export const token = { base };", "export  const token = {\n\tbase,\n};"))
        exported = export_pack(pack, "Pack")
        expect("a change to only its comments and whitespace doesn't refuse the pack", exported.returncode == 0 and pack.exists(), (exported.stdout + exported.stderr)[-4000:])
    finally:
        SHARED.write_bytes(source)


def expect_mount_probe(name: str, main: Path, pack: Path, *user_arguments: str) -> None:
    ran = run_exported(main, MOUNT_PROBE, f"--pack={pack}", *user_arguments)
    output = ran.stdout + ran.stderr
    ended = re.search(r"^\[typescript-test\] end passed=[0-9]+ failed=0$", ran.stdout, re.MULTILINE) is not None
    failed = "\n".join(line for line in ran.stderr.splitlines() if line.startswith("FAIL "))
    expect(name, ran.returncode == 0 and ended, failed or output[-4000:])


def check_mounted_pack(main: Path) -> None:
    """The pack mounted into the main build it was exported against, and into one whose res://src/packs/shared.ts
    changed after (test/src/packs/mount-probe.ts)."""
    pack = OUTPUT / "mounted" / "pack.zip"
    pack.parent.mkdir(exist_ok=True)
    originals = {path: path.read_bytes() for path in RENAMED_IN_MOUNTED_PACK}
    try:
        for path, text in originals.items():
            path.write_bytes(text.replace(b"pieces", b"mounted_pieces"))
        exported = export_pack(pack, "Pack")
        expect("the pack with pieces renamed exits 0", exported.returncode == 0 and pack.exists(), (exported.stdout + exported.stderr)[-4000:])
    finally:
        for path, text in originals.items():
            path.write_bytes(text)
    expect_mount_probe("add_pack_modules adds the mounted pack's declarations and modules to its main build", main, pack)

    changed_main = OUTPUT / "changed-main.zip"
    source = SHARED.read_bytes()
    recorded = MAIN_BUILD_FINGERPRINTS.read_bytes()
    try:
        SHARED.write_text(source.decode() + "export const changed = 1;\n")
        exported = export_pack(changed_main)
        expect("a main build whose shared.ts changed exits 0", exported.returncode == 0 and changed_main.exists(), (exported.stdout + exported.stderr)[-4000:])
    finally:
        SHARED.write_bytes(source)
        MAIN_BUILD_FINGERPRINTS.write_bytes(recorded)
    expect_mount_probe("add_pack_modules refuses the pack in a main build whose shared.ts changed, and merges nothing", changed_main, pack,
                       "--refused-by=res://src/packs/shared.ts")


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
    check_module_problems(pack)
    main_fingerprints = check_fingerprints(pack)
    check_exported_run(pack)
    check_refused()
    check_scene_packs()
    check_packs(pack, main_fingerprints)
    check_mounted_pack(pack)
    check_dependency_refresh()


if __name__ == "__main__":
    main()
