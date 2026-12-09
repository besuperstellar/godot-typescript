#!/usr/bin/env python3
"""Runs the test project on an Android device or the emulator: the suite, a benchmark, or a debugger session; or,
with --export-only, exports and checks its APK with no device.

    python3 test/android/run_on_android.py [--device usb|emulator|<serial>] [--scene res://…]
        [--inspect | --inspect-brk] [--local-port <port>] [--while-running "<command>" | --until-interrupted]
        [--pull <file> ... --pull-to <folder>] [--export-only] [-- <user arguments>]

The project is exported on macOS or Linux, by an editor that loads its own platform's library (an export without it
drops every script), once, to build/intermediate/test-exports/android/, and again only when a script, a scene, a
setting, the presets file (test/export/export_presets.py, shared by every export of the project) or a library differs
from what the APK was exported from. Each run gets a copy of that APK with its own user arguments in assets/_cl_
(tools/apk_with_command_line.py), which is installed and launched, and the app's log is followed until its
`[typescript-test] end` line (tools/adb.py). Godot's Android export templates refuse a scene on the command line, so
--scene becomes the user argument --scene=res://…, which test/launch.tscn, every export's main scene, changes to. The
exit status is 0 only for a run that printed its end line and, for the suite, failed nothing.

--export-only stops after the export, with no device and no adb. It checks the APK with addon/checks/apk_typescript.py,
the check a game's addon ships, and prints the APK's path. That check covers the extension's library and its 16 KB
alignment, the APK's extension list, the declarations file, and each module the export's fingerprint files name, one
file per shipped module.

--inspect and --inspect-brk ask for port 0; the runner reads the port from the app's "Debugger listening" line,
forwards a port of this computer to it with `adb forward` (a free one, or --local-port: 9229 for
.vscode/launch.json's "Godot TypeScript: attach to Android"), and prints the url. --while-running runs a shell
command with that url in V8_INSPECTOR_URL, then stops the app and removes the forward, however the command ends; its
exit status is the runner's. --until-interrupted keeps the forward for an editor to attach until Ctrl-C or the app
quits, then cleans up the same way.

--pull copies a file the run wrote under user:// (the app's files/ folder, which only `run-as` can read) into
--pull-to once the run has passed: BunnyMark's JSON and screenshot (test/bunnymark/run_on_android.sh).
"""
from __future__ import annotations

import argparse
import hashlib
import os
import platform
import re
import subprocess
import sys
import threading
from pathlib import Path
from typing import Literal

EXTENSION = Path(__file__).resolve().parents[2]
PROJECT = EXTENSION / "test"
sys.path.insert(0, str(EXTENSION / "tools"))
sys.path.insert(0, str(PROJECT / "export"))
import adb  # noqa: E402
import apk_with_command_line  # noqa: E402
import export_presets  # noqa: E402
import godot_android_settings  # noqa: E402
from run_logs import description_of_result, is_passing, run_result_from_lines  # noqa: E402

PACKAGE = export_presets.ANDROID_PACKAGE
LAUNCHER_ACTIVITY = "com.godot.game.GodotAppLauncher"
PRESET_NAME = export_presets.PRESET_NAMES["android"]
END_MARKER = "[typescript-test] end"
LISTENING = re.compile(r"Debugger listening on ws://127\.0\.0\.1:(\d+)(/\S*)")
ANDROID_LIBRARY = export_presets.ADDON / "bin" / "libtypescript.android.arm64.so"
OUTPUT = EXTENSION / "build" / "intermediate" / "test-exports" / "android"
EXPORTED_APK = OUTPUT / "typescript-test.apk"
EXPORTED_INPUTS = OUTPUT / "typescript-test.inputs"
RUN_APK = OUTPUT / "typescript-test-run.apk"


def run_user_arguments(scene: str, inspect: Literal["", "inspect", "inspect-brk"],
                       user_arguments: list[str]) -> list[str]:
    """The run's user arguments: its scene (test/launch.tscn's default, the suite, when empty), the arguments
    given after `--`, and port 0 for the inspector, so the app prints the port it got."""
    scene_argument = [f"--scene={scene}"] if scene else []
    inspector = [f"--{inspect}=0"] if inspect else []
    return [*scene_argument, *user_arguments, *inspector]


def inputs_digest() -> str:
    """A digest of what the APK is exported from: the project's files (the presets file among them), the Android
    library and the exporting editor's own. Contents, not times, so a file written again with the same bytes exports
    nothing."""
    digest = hashlib.sha256()
    paths = [ANDROID_LIBRARY, export_presets.host_library(platform.system())]
    for path in sorted(PROJECT.rglob("*")):
        relative = path.relative_to(PROJECT).parts
        # Python's bytecode of the runners and their tests, which Godot does not export.
        if relative[0] in (".godot", "android") or "__pycache__" in relative or not path.is_file():
            continue
        paths.append(path)
    for path in paths:
        digest.update(str(path.relative_to(EXTENSION)).encode() + b"\0" + path.read_bytes())
    return digest.hexdigest()


def godot() -> str:
    return os.environ.get("GODOT", "godot")


def export_when_stale() -> None:
    digest = inputs_digest()
    if EXPORTED_APK.exists() and EXPORTED_INPUTS.exists() and EXPORTED_INPUTS.read_text() == digest:
        return
    OUTPUT.mkdir(parents=True, exist_ok=True)
    print(f"run_on_android: exporting {EXPORTED_APK.relative_to(EXTENSION)}", flush=True)
    environment = godot_android_settings.godot_export_environment(godot())
    subprocess.run([str(PROJECT / "import.sh")], env={**environment, "GODOT": godot()}, check=True)
    EXPORTED_APK.unlink(missing_ok=True)
    # Through checks/godot_export.py, as a game's exports: an editor that did not load the extension fails the export
    # instead of leaving every script out of the APK.
    subprocess.run([sys.executable, str(export_presets.ADDON / "checks" / "godot_export.py"), godot(), "--headless",
                    "--path", str(PROJECT), "--export-debug", PRESET_NAME, str(EXPORTED_APK)],
                   env=environment, check=False)
    if not EXPORTED_APK.exists():
        sys.exit("run_on_android: Godot wrote no APK; read its errors above")
    EXPORTED_INPUTS.write_text(digest)


def check_apk() -> int:
    """Checks the exported APK with the addon's checks/apk_typescript.py: the library and its alignment,
    typescript.gdextension in the APK's extension list, the declarations file, and each module the export's fingerprint
    files name. Returns the check's exit status."""
    status = subprocess.run([sys.executable, str(export_presets.ADDON / "checks" / "apk_typescript.py"),
                             str(EXPORTED_APK)]).returncode
    print(f"run_on_android: {'checked' if status == 0 else 'FAILED the check of'} {EXPORTED_APK}", flush=True)
    return status


def user_file_commands(path: str) -> tuple[list[str], list[str]]:
    """adb arguments that test whether `path`, relative to the app's user:// folder, exists, and that print it.
    `exec-out` prints a missing file's error with the output, so the test comes first."""
    device_path = f"files/{path}"
    return (["shell", "run-as", PACKAGE, "test", "-f", device_path],
            ["exec-out", "run-as", PACKAGE, "cat", device_path])


def pull_user_files(target: adb.DeviceTarget, paths: list[str], folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for path in paths:
        exists, cat = user_file_commands(path)
        if adb.run_adb(target, *exists).returncode != 0:
            print(f"run_on_android: no user://{path} on the device", flush=True)
            continue
        result = subprocess.run(adb.adb_command(target, *cat), capture_output=True, check=True)
        (folder / Path(path).name).write_bytes(result.stdout)
        print(f"run_on_android: pulled user://{path} into {folder}", flush=True)


def forward_inspector(target: adb.DeviceTarget, device_port: str, local_port: int) -> str:
    """Forwards `local_port` of this computer (a free one when 0) to the device's inspector port and returns
    the local port."""
    result = adb.run_adb(target, "forward", f"tcp:{local_port}", f"tcp:{device_port}", check=True)
    return result.stdout.strip() or str(local_port)


def main(argv: list[str]) -> int:
    user_arguments: list[str] = []
    if "--" in argv:
        at = argv.index("--")
        argv, user_arguments = argv[:at], argv[at + 1:]
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--device", default="usb", help="usb (the default), emulator, or a serial number")
    parser.add_argument("--scene", default="", help="a res:// scene; the project's main scene, the suite, by default")
    inspector = parser.add_mutually_exclusive_group()
    inspector.add_argument("--inspect", action="store_true")
    inspector.add_argument("--inspect-brk", action="store_true")
    parser.add_argument("--local-port", type=int, default=0,
                        help="the port of this computer the inspector is forwarded to; a free one by default")
    session = parser.add_mutually_exclusive_group()
    session.add_argument("--while-running", default="", help="a command run once the inspector is forwarded")
    session.add_argument("--until-interrupted", action="store_true",
                         help="keep the inspector forwarded for an editor until Ctrl-C or the app quits")
    parser.add_argument("--pull", action="append", default=[], metavar="FILE",
                        help="a file under the app's user:// to copy into --pull-to once the run has passed; repeatable")
    parser.add_argument("--pull-to", default="", metavar="FOLDER", help="the folder --pull copies into")
    parser.add_argument("--export-only", action="store_true",
                        help="export the APK when stale and check it (checks/apk_typescript.py), with no device")
    options = parser.parse_args(argv)
    run_options = [name for name, given in (
        ("--scene", options.scene), ("--inspect", options.inspect), ("--inspect-brk", options.inspect_brk),
        ("--while-running", options.while_running), ("--until-interrupted", options.until_interrupted),
        ("--pull", options.pull), ("arguments after --", user_arguments)) if given]
    if options.export_only and run_options:
        parser.error(f"--export-only runs nothing: drop {', '.join(run_options)}")
    if options.pull and not options.pull_to:
        parser.error("--pull needs --pull-to")
    is_session = bool(options.while_running) or options.until_interrupted
    inspect: Literal["", "inspect", "inspect-brk"] = (
        "inspect-brk" if options.inspect_brk else "inspect" if options.inspect or is_session else "")

    target = None if options.export_only else adb.device_target_from_argument(options.device)
    godot_android_settings.require("ANDROID_HOME", "JAVA_HOME")
    host_library = export_presets.host_library(platform.system())
    for library in (ANDROID_LIBRARY, host_library):
        if not library.exists():
            sys.exit(f"run_on_android: no {library.relative_to(EXTENSION)}; make PLATFORMS=android builds it")
    export_when_stale()
    if options.export_only:
        return check_apk()
    assert target is not None
    run_arguments = run_user_arguments(options.scene, inspect, user_arguments)
    command_line = apk_with_command_line.write_apk_with_command_line(
        str(EXPORTED_APK), str(RUN_APK), [], run_arguments)
    print(f"run_on_android: {' '.join(command_line)}", flush=True)
    adb.install_with_retries(target, RUN_APK)

    inspector_url: list[str] = []
    listening = threading.Event()
    forwarded: list[str] = []

    def on_line(line: str) -> None:
        print(line, flush=True)
        found = LISTENING.search(line)
        if found and not listening.is_set():
            local_port = forward_inspector(target, found.group(1), options.local_port)
            forwarded.append(local_port)
            inspector_url.append(f"ws://127.0.0.1:{local_port}{found.group(2)}")
            print(f"run_on_android: the inspector is at {inspector_url[0]} (adb forward)", flush=True)
            listening.set()

    if not is_session:
        try:
            lines = adb.launch_and_follow(target, PACKAGE, LAUNCHER_ACTIVITY, END_MARKER, on_line)
        finally:
            for local_port in forwarded:
                adb.run_adb(target, "forward", "--remove", f"tcp:{local_port}")
        result = run_result_from_lines(lines)
        print(f"run_on_android: {description_of_result(result)}", flush=True)
        if not is_passing(result):
            return 1
        pull_user_files(target, options.pull, Path(options.pull_to))
        return 0

    follower = threading.Thread(
        target=adb.launch_and_follow, args=(target, PACKAGE, LAUNCHER_ACTIVITY, END_MARKER, on_line), daemon=True)
    follower.start()
    status = 1
    try:
        if not listening.wait(timeout=60):
            print("run_on_android: the app printed no \"Debugger listening\" line", flush=True)
            return 1
        if options.until_interrupted:
            print(f"run_on_android: attach a debugger to {inspector_url[0]}; Ctrl-C stops the app", flush=True)
            try:
                follower.join()
            except KeyboardInterrupt:
                pass
            return 0
        command_environment = dict(os.environ, V8_INSPECTOR_URL=inspector_url[0])
        status = subprocess.run(options.while_running, shell=True, env=command_environment).returncode
        return status
    finally:
        adb.run_adb(target, "shell", "am", "force-stop", PACKAGE)
        follower.join(timeout=10)
        for local_port in forwarded:
            adb.run_adb(target, "forward", "--remove", f"tcp:{local_port}")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
