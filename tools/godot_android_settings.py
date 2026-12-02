#!/usr/bin/env python3
"""Android for this repository's builds, from the standard variables: ANDROID_HOME (the SDK), ANDROID_NDK_ROOT (the
NDK, for the android CMake preset), JAVA_HOME (a JDK 17, for Godot's Android export and apksigner) and the standard
debug keystore. Nothing is searched for: a missing variable is named.

Godot's Android export reads the SDK, the JDK and the keystore from its editor settings, so an export runs with a Godot
home of its own, build/intermediate/godot-home, whose editor settings this file writes (godot_export_environment). The
developer's own editor settings are never read or written; the export templates, Gradle's cache and ~/.android (adb's
keys) stay the developer's own.

  python3 tools/godot_android_settings.py check <variable>...
      exit 1, naming each variable that is unset or not a folder (ANDROID_HOME, ANDROID_NDK_ROOT, JAVA_HOME)
"""
from __future__ import annotations

import os
import platform
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

ROOT = Path(__file__).resolve().parents[1]
GODOT_HOME = ROOT / "build" / "intermediate" / "godot-home"
VARIABLES = {
    "ANDROID_HOME": "the Android SDK",
    "ANDROID_NDK_ROOT": "the Android NDK (27.1 or later)",
    "JAVA_HOME": "a JDK 17",
}


class Keystore(NamedTuple):
    path: str
    alias: str
    password: str


# Android's standard debug keystore, with the alias and password Android's own tools give it.
DEBUG_KEYSTORE = Keystore(str(Path.home() / ".android" / "debug.keystore"), "androiddebugkey", "android")


def missing_variables(names: list[str], environment: dict[str, str]) -> list[str]:
    """One line for each of `names` that `environment` leaves unset or that names no folder."""
    problems = []
    for name in names:
        value = environment.get(name, "")
        if not value:
            problems.append(f"{name} is not set: set it to {VARIABLES[name]}")
        elif not Path(value).is_dir():
            problems.append(f"{name} is {value}, which is not a folder: set it to {VARIABLES[name]}")
    return problems


def require(*names: str) -> None:
    problems = missing_variables(list(names), dict(os.environ))
    if problems:
        raise SystemExit("\n".join(problems))


def sdk_dir() -> Path:
    require("ANDROID_HOME")
    return Path(os.environ["ANDROID_HOME"])


def java_home() -> Path:
    require("JAVA_HOME")
    return Path(os.environ["JAVA_HOME"])


def debug_keystore() -> Keystore:
    """The keystore debug APKs are signed with, by Godot's export and by apk_with_command_line.py:
    GODOT_ANDROID_KEYSTORE_DEBUG_PATH, _USER and _PASSWORD (which Godot's export also reads first), else
    DEBUG_KEYSTORE."""
    return Keystore(os.environ.get("GODOT_ANDROID_KEYSTORE_DEBUG_PATH") or DEBUG_KEYSTORE.path,
                    os.environ.get("GODOT_ANDROID_KEYSTORE_DEBUG_USER") or DEBUG_KEYSTORE.alias,
                    os.environ.get("GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD") or DEBUG_KEYSTORE.password)


def tool_environment_from(environment: dict[str, str], sdk: Path, jdk: Path) -> dict[str, str]:
    """`environment` with ANDROID_HOME and JAVA_HOME, and the JDK's bin/ first on PATH."""
    result = dict(environment)
    result["ANDROID_HOME"] = str(sdk)
    result["JAVA_HOME"] = str(jdk)
    path = environment.get("PATH", "")
    result["PATH"] = str(jdk / "bin") + (os.pathsep + path if path else "")
    return result


def tool_environment() -> dict[str, str]:
    """The environment for a tool these scripts start (apksigner, Godot's export)."""
    return tool_environment_from(dict(os.environ), sdk_dir(), java_home())


def _godot_string(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def godot_editor_settings_text(java_sdk: Path, android_sdk: Path, keystore: Keystore) -> str:
    """The editor settings Godot's Android export reads, and only those: Godot fills in every other setting."""
    settings = {
        "export/android/java_sdk_path": str(java_sdk),
        "export/android/android_sdk_path": str(android_sdk),
        "export/android/debug_keystore": keystore.path,
        "export/android/debug_keystore_user": keystore.alias,
        "export/android/debug_keystore_pass": keystore.password,
    }
    lines = [f"{key} = {_godot_string(value)}" for key, value in settings.items()]
    return '[gd_resource type="EditorSettings" format=3]\n\n[resource]\n' + "\n".join(lines) + "\n"


class GodotHomeLayout(NamedTuple):
    """Where a Godot started with `environment` keeps its editor settings, and where it looks for export
    templates."""
    environment: dict[str, str]
    settings_folder: Path
    templates_link: Path


def godot_home_layout(home: Path, system: str) -> GodotHomeLayout:
    """macOS's Godot finds its folders from HOME alone; Linux's from XDG_CONFIG_HOME and XDG_DATA_HOME."""
    if system == "Darwin":
        godot = home / "Library/Application Support/Godot"
        return GodotHomeLayout({"HOME": str(home)}, godot, godot / "export_templates")
    return GodotHomeLayout({"XDG_CONFIG_HOME": str(home / "config"), "XDG_DATA_HOME": str(home / "data")},
                           home / "config/godot", home / "data/godot/export_templates")


def templates_root(system: str, environment: dict[str, str], home: Path) -> Path:
    """The developer's export_templates folder, which holds one folder per Godot version."""
    if system == "Darwin":
        return home / "Library/Application Support/Godot/export_templates"
    return Path(environment.get("XDG_DATA_HOME") or str(home / ".local/share")) / "godot/export_templates"


def godot_minor_version(godot: str) -> str:
    """The "4.7" of `godot --version`, which names Godot's editor settings file."""
    out = subprocess.run([godot, "--version"], capture_output=True, text=True, timeout=60).stdout
    found = re.match(r"(\d+\.\d+)", out.strip())
    if not found:
        raise SystemExit(f"{godot} --version printed no version: {out.strip()!r}")
    return found.group(1)


def _link(link: Path, target: Path) -> None:
    if link.is_symlink() and link.resolve() == target.resolve():
        return
    if link.is_symlink() or link.is_file():
        link.unlink()
    elif link.is_dir():
        shutil.rmtree(link)
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(target)


def godot_export_environment(godot: str) -> dict[str, str]:
    """The environment for a Godot that exports for Android: tool_environment() with Godot's folders in
    GODOT_HOME, whose editor settings name ANDROID_HOME, JAVA_HOME and the debug keystore. The folder is kept
    between runs, so Godot's caches in it survive."""
    require("ANDROID_HOME", "JAVA_HOME")
    system = platform.system()
    layout = godot_home_layout(GODOT_HOME, system)
    layout.settings_folder.mkdir(parents=True, exist_ok=True)
    settings = layout.settings_folder / f"editor_settings-{godot_minor_version(godot)}.tres"
    settings.write_text(godot_editor_settings_text(java_home(), sdk_dir(), debug_keystore()))
    templates = templates_root(system, dict(os.environ), Path.home())
    templates.mkdir(parents=True, exist_ok=True)
    _link(layout.templates_link, templates)
    _link(GODOT_HOME / ".android", Path.home() / ".android")
    environment = tool_environment()
    environment.setdefault("GRADLE_USER_HOME", str(Path.home() / ".gradle"))
    environment.update(layout.environment)
    return environment


def main(argv: list[str]) -> int:
    if len(argv) < 2 or argv[0] != "check" or any(name not in VARIABLES for name in argv[1:]):
        print(__doc__, file=sys.stderr)
        return 2
    problems = missing_variables(argv[1:], dict(os.environ))
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
