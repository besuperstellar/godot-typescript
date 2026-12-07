#!/usr/bin/env python3
"""What every export of the test project shares: its presets, one test/export_presets.cfg (ignored by git) for every
target, and the library the exporting editor loads.

    python3 test/export/export_presets.py write

Every runner writes the same file (test/android/run_on_android.py, test/export/run_export.py and check.py through
write_export_presets, test/web/run.sh through `write`): the Android runner re-exports when the file changes, so
runners writing different files would re-export each other's every time. Standard library only.
"""
from __future__ import annotations

import sys
from pathlib import Path
from typing import Literal

EXTENSION = Path(__file__).resolve().parents[2]
PROJECT = EXTENSION / "test"
# The addon `make` installs, which the test project loads through its link test/addons/typescript.
ADDON = EXTENSION / "build" / "addon"
PRESETS_FILE = "export_presets.cfg"

Target = Literal["android", "macos", "linux", "web"]
PRESET_NAMES: dict[Target, str] = {"android": "Android", "macos": "macOS", "linux": "Linux", "web": "Web"}
ANDROID_PACKAGE = "com.adaptivelearninglabs.typescript.test"
MACOS_BUNDLE_ID = "com.adaptivelearninglabs.typescript.test"
HOST_LIBRARIES: dict[str, str] = {
    "Darwin": "libtypescript.macos.arm64.dylib",
    "Linux": "libtypescript.linux.x64.so",
}
# Each target's export leaves the other targets' libraries in the addon's bin/ out, as a game's presets do.
EXCLUDE_FILTERS: dict[Target, str] = {
    "android": "addons/typescript/bin/*.dylib, addons/typescript/bin/*.linux.*, addons/typescript/bin/*.wasm",
    "macos": "addons/typescript/bin/*.so, addons/typescript/bin/*.wasm",
    "linux": "addons/typescript/bin/*.dylib, addons/typescript/bin/*.android.*, addons/typescript/bin/*.wasm",
    "web": "addons/typescript/bin/*.dylib, addons/typescript/bin/*.so",
}

# arm64 only, no Gradle build (the plain export needs no Android project), its own package, and the internet
# permission the inspector needs.
ANDROID_OPTIONS = f"""gradle_build/use_gradle_build=false
architectures/armeabi-v7a=false
architectures/arm64-v8a=true
architectures/x86=false
architectures/x86_64=false
package/unique_name="{ANDROID_PACKAGE}"
package/name="TypeScript test"
package/signed=true
permissions/internet=true
command_line/extra_args=""
"""

# Universal, as the game's preset: Godot's macOS template holds only a universal binary, so an arm64 export finds
# none; the library is arm64 only, so the export runs on Apple Silicon. Ad hoc signed with Xcode's codesign as the
# game's preset is; it loads an ad-hoc-signed library, and V8 aborts under a hardened runtime without the JIT
# entitlement.
MACOS_OPTIONS = f"""binary_format/architecture="universal"
application/bundle_identifier="{MACOS_BUNDLE_ID}"
application/min_macos_version_arm64="12.00"
codesign/codesign=3
codesign/identity="-"
codesign/entitlements/disable_library_validation=true
codesign/entitlements/allow_jit_code_execution=true
notarization/notarization=0
"""

LINUX_OPTIONS = """binary_format/architecture="x86_64"
binary_format/embed_pck=false
"""

# Single-threaded with Extensions Support: the web build of the extension is a side module without threads, and its
# export plugin refuses anything else.
WEB_OPTIONS = """custom_template/debug=""
custom_template/release=""
variant/extensions_support=true
variant/thread_support=false
vram_texture_compression/for_desktop=true
vram_texture_compression/for_mobile=false
html/export_icon=false
html/custom_html_shell=""
html/head_include=""
html/canvas_resize_policy=2
html/focus_canvas_on_start=true
html/experimental_virtual_keyboard=false
progressive_web_app/enabled=false
"""

# Packs of one scene each, exported by test/export/check.py as Android packs, which need no template: Godot's export
# walks the scene's dependencies, and the export plugin adds every script the scene's script imports. "Selected
# scene"'s exclude filter names one of those modules.
SCENE_PACKS: dict[str, tuple[str, str]] = {
    "Selected scene": ("res://src/dependencies/lists-its-imports.tscn", "src/dependencies/by-path.ts"),
    "Missing import": ("res://broken-imports/imports-missing-and-excluded.tscn", ""),
}

OPTIONS: dict[Target, str] = {"android": ANDROID_OPTIONS, "macos": MACOS_OPTIONS, "linux": LINUX_OPTIONS,
                              "web": WEB_OPTIONS}
PLATFORMS: dict[Target, str] = {"android": "Android", "macos": "macOS", "linux": "Linux", "web": "Web"}


def host_library(system: str) -> Path:
    """The library the exporting editor on `system` (platform.system()) loads: an export by an editor without it
    drops every script."""
    if system not in HOST_LIBRARIES:
        raise SystemExit(f"export_presets: no TypeScript library for {system}: the test project exports on macOS or Linux")
    return ADDON / "bin" / HOST_LIBRARIES[system]


def preset(index: int, target: Target) -> str:
    return f"""[preset.{index}]

name="{PRESET_NAMES[target]}"
platform="{PLATFORMS[target]}"
runnable=true
advanced_options=false
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter=""
exclude_filter="{EXCLUDE_FILTERS[target]}"
export_path=""
patches=PackedStringArray()
encryption_include_filters=""
encryption_exclude_filters=""
seed=0
encrypt_pck=false
encrypt_directory=false

[preset.{index}.options]

{OPTIONS[target]}"""


def scene_pack_preset(index: int, name: str) -> str:
    scene, exclude_filter = SCENE_PACKS[name]
    return f"""[preset.{index}]

name="{name}"
platform="{PLATFORMS["android"]}"
runnable=false
advanced_options=false
dedicated_server=false
custom_features=""
export_filter="resources"
export_files=PackedStringArray("{scene}")
include_filter=""
exclude_filter="{exclude_filter}"
export_path=""
patches=PackedStringArray()
encryption_include_filters=""
encryption_exclude_filters=""
seed=0
encrypt_pck=false
encrypt_directory=false

[preset.{index}.options]

{ANDROID_OPTIONS}"""


def export_presets() -> str:
    """The test project's export presets, the same for every run: one per target, in PRESET_NAMES order, then the
    SCENE_PACKS."""
    return "\n".join([*(preset(index, target) for index, target in enumerate(PRESET_NAMES)),
                      *(scene_pack_preset(len(PRESET_NAMES) + index, name) for index, name in enumerate(SCENE_PACKS))])


def write_export_presets(project: Path = PROJECT) -> None:
    """Writes the project's export_presets.cfg only when it differs from export_presets(), so its time (and the
    Android runner's digest of it) changes only with its contents."""
    presets_file = project / PRESETS_FILE
    if not presets_file.exists() or presets_file.read_text() != export_presets():
        presets_file.write_text(export_presets())


def main(argv: list[str]) -> int:
    if argv != ["write"]:
        print("usage: export_presets.py write", file=sys.stderr)
        return 2
    write_export_presets()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
