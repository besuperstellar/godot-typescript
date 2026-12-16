#!/usr/bin/env python3
"""Checks that a Godot Android APK contains the TypeScript extension and its scripts.

During export, the TypeScript plugin writes a fingerprint file at .godot/typescript/fingerprints/<path> for each
module it includes. Because the APK itself records which modules should be present, this script needs no project
directory or export preset.

The check passes when:
- the extension's library is in lib/arm64-v8a/, with every LOAD segment 16 KB aligned;
- the APK's extension list names typescript.gdextension;
- declarations.json is present and marked "stripped_at_export": true;
- each fingerprinted module is present under assets/<path>;
- no other .ts file exists under assets/ outside assets/.godot/;
- no .ts.remap or amaro/ file reached the APK.

Why these checks matter:
- An editor that fails to load the TypeScript extension still exits 0 and copies the .so library, while silently
  dropping declarations.json (added by src/v8/export_plugin.cpp) and every TypeScript module.
- Without "stripped_at_export": true, the runtime tries to strip types at load time, which fails because exports do
  not include the type stripper (amaro/).
- A library aligned to 4 KB fails to load on devices with 16 KB pages, which Google Play requires.

Limitation: the check only sees modules the export plugin received. For example, a module loaded only via dynamic
import() in a "selected scenes" preset will not be checked if Godot did not include it in the export.

    python3 addons/typescript/checks/apk_typescript.py <apk>

Prints a summary line on success, or one FAIL line per problem. Exits 0 on pass, 1 on a problem, and 2 if the APK
cannot be read or arguments are invalid (argparse's exit status). Releases ship this file in checks/, so its
arguments and exit codes are part of what games rely on. Standard library only.
"""
from __future__ import annotations

import argparse
import json
import struct
import sys
import zipfile
from pathlib import Path

# An APK stores res:// files under assets/, while a .pck or .zip export stores them at the archive root. The module
# checks take `root` as a parameter, as their port in tools/checks/apk-typescript.ts does: test/export/check.ts runs
# the port's module checks on a .zip export.
APK_ROOT = "assets/"
LIBRARY = "lib/arm64-v8a/libtypescript.android.arm64.so"
EXTENSION_LIST = APK_ROOT + ".godot/extension_list.cfg"
# DECLARATIONS, FINGERPRINTS and PROJECT_DATA are paths under the root, which is APK_ROOT in an APK.
DECLARATIONS = ".godot/typescript/declarations.json"
FINGERPRINTS = ".godot/typescript/fingerprints/"
PROJECT_DATA = ".godot/"
PAGE_SIZE = 16384


def fingerprinted_modules(names: set[str], root: str) -> list[str]:
    """Returns sorted res://-relative paths for every module with a fingerprint file under `root` in `names`."""
    prefix = root + FINGERPRINTS
    return sorted(name[len(prefix):] for name in names if name.startswith(prefix) and not name.endswith("/"))


def stripped_at_export(declarations: str) -> bool:
    """Returns True if `declarations` is valid JSON with "stripped_at_export": true."""
    try:
        data = json.loads(declarations)
    except ValueError:
        return False
    return isinstance(data, dict) and data.get("stripped_at_export") is True


def module_problems(names: set[str], declarations: str, root: str) -> list[str]:
    """Checks the TypeScript files in an export and returns a list of problem messages.

    `names` is the set of archive entry paths, `root` is the prefix for res:// files ("assets/" in an APK, "" in a
    .zip), and `declarations` is the contents of declarations.json (empty if missing). Flags a missing or unmarked
    declarations file, missing fingerprinted modules, stray .ts files outside `root`.godot/, and any .ts.remap or
    amaro/ files."""
    problems = []
    if root + DECLARATIONS not in names:
        problems.append(f"no declarations file ({root}{DECLARATIONS}): the exporting editor did not load the "
                        "TypeScript extension, so it left every module out")
    elif not stripped_at_export(declarations):
        problems.append(f"{root}{DECLARATIONS} is not marked stripped_at_export: the exporting editor did not strip "
                        "the modules")
    modules = fingerprinted_modules(names, root)
    for module in modules:
        if root + module not in names:
            problems.append(f"no {root}{module}: the export fingerprinted it, but doesn't hold it")
    shipped = {root + module for module in modules}
    for name in sorted(names):
        if (name.startswith(root) and name.endswith(".ts") and not name.startswith(root + PROJECT_DATA)
                and name not in shipped):
            problems.append(f"{name} has no fingerprint file ({root}{FINGERPRINTS}{name[len(root):]}): the export "
                            "holds TypeScript it didn't ship as a module")
        elif name.endswith(".ts.remap"):
            problems.append(f"{name}: a .ts remap reached the export, which ships each .ts stripped under its own path")
        elif "amaro" in name.split("/")[:-1]:
            problems.append(f"{name}: the type stripper reached the export (addons/typescript/amaro/.gdignore keeps it out)")
    return problems


def load_alignments(elf: bytes) -> list[int]:
    """Returns the p_align of each PT_LOAD segment of a 64-bit little-endian ELF."""
    program_headers, entry_size, count = struct.unpack_from("<Q", elf, 32)[0], *struct.unpack_from("<HH", elf, 54)
    headers = (struct.unpack_from("<IIQQQQQQ", elf, program_headers + i * entry_size) for i in range(count))
    return [header[7] for header in headers if header[0] == 1]


def alignment_problems(library: bytes) -> list[str]:
    """Returns one problem when a LOAD segment of the library is aligned to less than 16 KB."""
    small = sorted({alignment for alignment in load_alignments(library) if alignment < PAGE_SIZE})
    if not small:
        return []
    return [f"{LIBRARY} has LOAD segments aligned to {', '.join(str(a) for a in small)} bytes, not 16 KB: it fails "
            "to load on a device with 16 KB pages (an extension release built without 16 KB pages)"]


def library_problems(names: set[str], extension_list: str, library: bytes) -> list[str]:
    """Checks `names`, `extension_list`, and the .so bytes in `library`, returning a list of problem messages.

    Flags a missing lib/arm64-v8a/ library, LOAD segments aligned to less than 16 KB, and an extension_list.cfg that
    does not list typescript.gdextension."""
    problems = []
    if LIBRARY not in names:
        problems.append(f"no {LIBRARY}: the TypeScript script language's library is not in the APK "
                        "(addons/typescript/bin, from the extension's release; the preset's exclude_filter)")
    elif library:
        problems += alignment_problems(library)
    if not any(line.strip().rsplit("/", 1)[-1] == "typescript.gdextension" for line in extension_list.splitlines()):
        problems.append(f"{EXTENSION_LIST} names no typescript.gdextension: the TypeScript script language "
                        "will not load")
    return problems


def summary(modules: int, problems: list[str]) -> str:
    """Returns 'TypeScript: library present, extension listed, <n>/<n> modules, declarations present' when there are
    no problems, else one FAIL line per problem."""
    if not problems:
        return f"TypeScript: library present, extension listed, {modules}/{modules} modules, declarations present"
    return "\n".join(f"FAIL: TypeScript: {p}" for p in problems)


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("apk", type=Path)
    args = ap.parse_args(argv)
    try:
        with zipfile.ZipFile(args.apk) as apk:
            names = set(apk.namelist())
            extension_list = apk.read(EXTENSION_LIST).decode(errors="replace") if EXTENSION_LIST in names else ""
            library = apk.read(LIBRARY) if LIBRARY in names else b""
            declarations_path = APK_ROOT + DECLARATIONS
            declarations = apk.read(declarations_path).decode(errors="replace") if declarations_path in names else ""
    except (OSError, zipfile.BadZipFile) as err:
        print(f"apk_typescript.py: can't read {args.apk}: {err}", file=sys.stderr)
        return 2
    problems = library_problems(names, extension_list, library) + module_problems(names, declarations, APK_ROOT)
    print(summary(len(fingerprinted_modules(names, APK_ROOT)), problems))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
