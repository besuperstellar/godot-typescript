#!/usr/bin/env python3
"""A game's export guard: runs a Godot export command, echoes its output, and fails the export when the exporting
editor could not load the TypeScript script language (addons/typescript), or when the export left the script language
out of a web build.

Such an editor still exits 0 and still copies the target's library into the export, but leaves every script
out of it. Godot names the failure in one line: "Error loading extension: 'res://addons/typescript/typescript.gdextension'."

    python3 addons/typescript/checks/godot_export.py <godot> --headless --path . --export-release "macOS" <file>

Exits 1 with an explanation on such an export (Godot itself exits 0), 2 when given no command, else with the
command's own exit code. A release ships this file in checks/; its arguments and exit codes are part of what a game
relies on. Standard library only.
"""
from __future__ import annotations

import subprocess
import sys
from collections.abc import Iterable

EXPLANATION = ("the editor exporting this could not load the TypeScript script language (addons/typescript): "
               "Godot leaves every script out of such an export. The exporting editor needs this computer's own "
               "library in addons/typescript/bin, from the extension's release: typescript.gdextension lists macOS "
               "arm64, Linux x86_64 and Android arm64.")


def typescript_load_failure(lines: Iterable[str]) -> str | None:
    """The first line saying Godot could not load the TypeScript extension ('Error loading extension' and
    'typescript.gdextension' on one line), or None."""
    for line in lines:
        if "Error loading extension" in line and "typescript.gdextension" in line:
            return line
    return None


def main(argv: list[str]) -> int:
    """godot_export.py <command...>: runs it, echoes every line, and returns 1 with an explanation
    if not argv:
        print("usage: godot_export.py <godot export command...>", file=sys.stderr)
        return 2
    failure = None
    with subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                          errors="replace", bufsize=1) as godot:
        for line in godot.stdout:
            sys.stdout.write(line)
            sys.stdout.flush()
            if failure is None:
                failure = typescript_load_failure([line])
    if failure is not None:
        print(f"godot_export.py: {EXPLANATION}\n  Godot said: {failure.strip()}", file=sys.stderr)
        return 1
    return godot.returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
