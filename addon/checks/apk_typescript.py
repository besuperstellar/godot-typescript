#!/usr/bin/env python3
"""A game's APK check for the TypeScript script language: its library is in lib/arm64-v8a/ with every LOAD segment
16 KB aligned, the pack's extension list names typescript.gdextension, every script the preset exports is in the APK
under its own path, with the declarations file marked stripped_at_export when there is a script, and no .ts.remap or
amaro/ file reached it. An editor that cannot load the extension exits 0 and still copies the library, but leaves the
scripts out; without the declarations file, which the export plugin adds, every answer Godot asks of a script off the
main thread is missing, and without its mark the runtime tries to strip each script again; a library aligned to 4 KB
fails to load on a device with 16 KB pages, which Google Play requires apps to support.

Which scripts the preset exports is worked out as Godot 4.7.2 does it (editor/export/editor_export_platform.cpp,
_edit_filter_list and _edit_files_with_filter; EditorFileSystem::_should_skip_directory): the project walked as
its scan walks, and the preset's exclude_filter matched as String::matchn matches.

    python3 addons/typescript/checks/apk_typescript.py <apk> --preset <name> [--project <dir>]

reads <project>/export_presets.cfg, prints a summary or the problems, and exits 1 on a problem (2 when the preset
can't be read). A release ships this file in checks/; its arguments and exit codes are part of what a game relies on.
Standard library only.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import struct
import sys
import zipfile
from pathlib import Path

SCRIPT_EXTENSION = ".ts"   # the files the language loads; a .d.ts is not one
LIBRARY = "lib/arm64-v8a/libtypescript.android.arm64.so"
EXTENSION_LIST = "assets/.godot/extension_list.cfg"
DECLARATIONS = "assets/.godot/typescript/declarations.json"
PAGE_SIZE = 16384


def exclude_patterns(presets_text: str, preset: str) -> list[str]:
    """The named preset's exclude_filter from export_presets.cfg, split on ',' and trimmed, as Godot does."""
    name = None
    exclude = None
    for line in presets_text.splitlines() + ["[end]"]:
        if line.startswith("["):
            if name == preset:
                return [p.strip() for p in (exclude or "").split(",") if p.strip()]
            name = exclude = None
            continue
        found = re.match(r'(name|exclude_filter)="(.*)"$', line)
        if found:
            if found.group(1) == "name":
                name = found.group(2)
            else:
                exclude = found.group(2)
    raise KeyError(f"export_presets.cfg has no preset named {preset!r}")


def project_scripts(project: Path) -> list[str]:
    """Every file under `project` with the SCRIPT_EXTENSION suffix but no .d.ts, res-relative and sorted, walked as
    Godot's scan walks: skipping folders whose name starts with '.', the project's .godot, and folders (other than
    the root) holding a project.godot or a .gdignore."""
    scripts = []
    for folder, dirs, files in os.walk(project):
        here = Path(folder)
        dirs[:] = [d for d in dirs if not d.startswith(".")
                   and not (here / d / "project.godot").exists() and not (here / d / ".gdignore").exists()]
        for name in files:
            if name.endswith(SCRIPT_EXTENSION) and not name.endswith(".d.ts") and not name.startswith("."):
                scripts.append((here / name).relative_to(project).as_posix())
    return sorted(scripts)


def _matchn(text: str, pattern: str) -> bool:
    """Godot's String::matchn: case-insensitive; '*' any run of characters, '/' included; '?' one character."""
    expression = "".join(".*" if c == "*" else "." if c == "?" else re.escape(c) for c in re.sub(r"\*+", "*", pattern))
    return re.fullmatch(expression, text, re.IGNORECASE | re.DOTALL) is not None


def exported_scripts(scripts: list[str], patterns: list[str]) -> list[str]:
    """The scripts no pattern excludes, matched as Godot's String::matchn does: case-insensitive, '*' any
    run of characters including '/', '?' one character, against 'res://<path>' and against '<path>'."""
    return [s for s in scripts if not any(_matchn(f"res://{s}", p) or _matchn(s, p) for p in patterns)]


def expected_apk_files(scripts: list[str]) -> list[str]:
    """What the APK must hold for these scripts: each as assets/<path>, holding the JavaScript the export stripped it
    to."""
    return [f"assets/{s}" for s in scripts]


def stripped_at_export(declarations: str) -> bool:
    """Whether the declarations file's text is an export's, marked "stripped_at_export": true."""
    try:
        data = json.loads(declarations)
    except ValueError:
        return False
    return isinstance(data, dict) and data.get("stripped_at_export") is True


def load_alignments(elf: bytes) -> list[int]:
    """The p_align of each PT_LOAD segment of a 64-bit little-endian ELF."""
    program_headers, entry_size, count = struct.unpack_from("<Q", elf, 32)[0], *struct.unpack_from("<HH", elf, 54)
    headers = (struct.unpack_from("<IIQQQQQQ", elf, program_headers + i * entry_size) for i in range(count))
    return [header[7] for header in headers if header[0] == 1]


def alignment_problems(library: bytes) -> list[str]:
    """One problem when a LOAD segment of the library is aligned to less than 16 KB."""
    small = sorted({alignment for alignment in load_alignments(library) if alignment < PAGE_SIZE})
    if not small:
        return []
    return [f"{LIBRARY} has LOAD segments aligned to {', '.join(str(a) for a in small)} bytes, not 16 KB: it fails "
            "to load on a device with 16 KB pages (an extension release built without 16 KB pages)"]


def apk_typescript_problems(apk_names: set[str], extension_list: str, expected: list[str], declarations: str) -> list[str]:
    """The library missing from lib/arm64-v8a/, no line of extension_list naming a typescript.gdextension, each
    expected file missing (naming the cause: 'the exporting editor did not load the TypeScript extension'), the
    declarations file (its text in `declarations`) missing or not marked stripped_at_export when a script is expected,
    and each entry that is a .ts.remap or under an amaro/ folder (the export strips every .ts in place, and ships no
    stripper)."""
    problems = []
    if LIBRARY not in apk_names:
        problems.append(f"no {LIBRARY}: the TypeScript script language's library is not in the APK "
                        "(addons/typescript/bin, from the extension's release; the preset's exclude_filter)")
    if not any(line.strip().rsplit("/", 1)[-1] == "typescript.gdextension" for line in extension_list.splitlines()):
        problems.append(f"{EXTENSION_LIST} names no typescript.gdextension: the TypeScript script language "
                        "will not load")
    for name in expected:
        if name not in apk_names:
            problems.append(f"no {name}: the exporting editor did not load the TypeScript extension")
    if expected and DECLARATIONS not in apk_names:
        problems.append(f"no declarations file ({DECLARATIONS})")
    elif expected and not stripped_at_export(declarations):
        problems.append(f"{DECLARATIONS} is not marked stripped_at_export: the exporting editor did not strip the scripts")
    for name in sorted(apk_names):
        if name.endswith(".ts.remap"):
            problems.append(f"{name}: a .ts remap reached the export, which ships each .ts stripped under its own path")
        elif "amaro" in name.split("/")[:-1]:
            problems.append(f"{name}: the type stripper reached the export (addons/typescript/amaro/.gdignore keeps it out)")
    return problems


def summary(scripts: int, problems: list[str]) -> str:
    """'TypeScript: library present, extension listed, <n>/<n> scripts, declarations present' when there are no
    problems (no declarations claimed with no script)."""
    if not problems:
        declarations = ", declarations present" if scripts else ""
        return f"TypeScript: library present, extension listed, {scripts}/{scripts} scripts{declarations}"
    return "\n".join(f"FAIL: TypeScript: {p}" for p in problems)


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("apk", type=Path)
    ap.add_argument("--preset", required=True, help="the export preset the APK was built with")
    ap.add_argument("--project", type=Path, default=Path("."), help="the Godot project (default: this folder)")
    args = ap.parse_args(argv)
    try:
        patterns = exclude_patterns((args.project / "export_presets.cfg").read_text(), args.preset)
    except (OSError, KeyError) as err:
        print(f"apk_typescript.py: {err}", file=sys.stderr)
        return 2
    scripts = exported_scripts(project_scripts(args.project), patterns)
    with zipfile.ZipFile(args.apk) as apk:
        names = set(apk.namelist())
        extension_list = apk.read(EXTENSION_LIST).decode(errors="replace") if EXTENSION_LIST in names else ""
        library = apk.read(LIBRARY) if LIBRARY in names else b""
        declarations = apk.read(DECLARATIONS).decode(errors="replace") if DECLARATIONS in names else ""
    problems = apk_typescript_problems(names, extension_list, expected_apk_files(scripts), declarations)
    if library:
        problems += alignment_problems(library)
    print(summary(len(scripts), problems))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
