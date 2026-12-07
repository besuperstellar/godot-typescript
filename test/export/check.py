"""The export of the test project's scripts: a pack-only Android export (no SDK, no template) holds each .ts under its
own path, and no .ts.remap, .js, .d.ts, tsconfig.json, amaro or .ts typescript/modules/exclude leaves out; its
declarations file is marked stripped_at_export and lists no excluded .ts, and each .ts in it equals the pinned amaro package's own strip-only output of the source, run by Node
(compare-with-node.mjs). The pack then runs the threads probe's exported case on this computer with this Godot and
the built addon, whose type stripper is present: the mark keeps it from stripping the scripts again, and the shipped
declarations file answers a background load and lists the modules evaluate_at_start evaluates, with the project's .ts
prelude. An export with a .ts that cannot be stripped exits non-zero, names the file, and leaves nothing at its path.
Run after test/import.sh (test/run.sh does), so Godot's first-import crash cannot end an export."""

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


def expect(name: str, condition: bool, detail: str = "") -> None:
    print(f"{'ok' if condition else 'FAIL'} export: {name}")
    if not condition:
        if detail:
            print(detail)
        sys.exit(1)


def export_pack(path: Path) -> subprocess.CompletedProcess:
    path.unlink(missing_ok=True)
    return subprocess.run([GODOT, "--headless", "--path", str(PROJECT), "--export-pack", export_presets.PRESET_NAMES["android"], str(path)],
                          capture_output=True, text=True, timeout=300)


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


def main() -> None:
    export_presets.write_export_presets()
    remove_written()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    pack = OUTPUT / "test.zip"
    exported = export_pack(pack)
    expect("the export exits 0", exported.returncode == 0 and pack.exists(), (exported.stdout + exported.stderr)[-4000:])
    check_contents(pack)
    check_exported_run(pack)
    check_refused()


if __name__ == "__main__":
    main()
