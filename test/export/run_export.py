#!/usr/bin/env python3
"""Runs the test project's suite and the hello game (examples/hello) where a game runs: exported for macOS, Linux or the
web, and headless in the hello game's own project. For Android, it exports the APKs and checks them without running
them.

    GODOT=<editor> python3 test/export/run_export.py --target macos|linux|web|headless|android [--target …]

Each target runs in turn. The hello game's exports go in build/hello/<target>/ (hello.app, hello.x86_64, the web's
index.html and its files, hello.apk); the test project's in build/intermediate/test-exports/<target>/. The logs a
target's runs read (suite.log, on the web suite-<browser>.log, and hello.log) and shots/<name>.png, one per hello
game screenshot, go in build/test-results/<target>/. A run passes when each suite run ended with failed=0 and the
hello game's log passed run_logs.py's checks: its events equal to examples/hello/expected-events.txt, no error line,
no module evaluated on demand, and, where it renders, its screenshots' pixels. When two or more of the targets render,
their screenshots are compared (compare_exports.py).

The hello game is a project of its own, as a game is: its addon, examples/hello/addons/typescript/, is installed from
this repository's build by `make test-export` (`make install` with the platforms it runs), and its exports and its APK
are checked by that addon's checks/, as a game's are. Its runs here ask for its scripted play (HELLO_SCRIPTED,
`?scripted` on the web); without it, the game starts for a player.

- macos, linux: the test project and the hello game exported (release) through checks/godot_export.py, each scene run
  in its export until its end line or RUN_SECONDS: the suite headless, the hello game with the Compatibility renderer.
- web: test/web/run.sh exports and runs the suite in headless Chromium, Firefox and WebKit (with its own checks: the
  guards, the skip list); the hello game's Web preset is exported, served and run the same way, in Chromium only, so
  its screenshots are Chrome's.
- headless: the hello game in its project, in the editor's runtime, headless: no export, no screenshots.
- android: the hello game's APK exported (debug) and checked with its addon's checks/apk_typescript.py, and the test
  project's APK exported and checked by test/android/run_on_android.py --export-only; no device. Needs ANDROID_HOME
  and JAVA_HOME (tools/godot_android_settings.py) and Godot's Android export template.

Standard library only.
"""
from __future__ import annotations

import argparse
import os
import platform
import shutil
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools"))
import compare_exports  # noqa: E402
import export_presets  # noqa: E402
import godot_android_settings  # noqa: E402
import run_logs  # noqa: E402

EXTENSION = export_presets.EXTENSION
PROJECT = export_presets.PROJECT
HELLO = EXTENSION / "examples" / "hello"
HELLO_ADDON = HELLO / "addons" / "typescript"
HELLO_EXTENSION = "res://addons/typescript/typescript.gdextension"
SUITE_SCENE = "res://suite.tscn"
# After `--`: the hello game's start scene (examples/hello/main.ts) then starts its scripted play, not the game.
HELLO_SCRIPTED = "--scripted"
RUN_SECONDS = 180
# How long a run that printed its end line gets to quit before it is stopped.
QUIT_SECONDS = 15
SUITE_END = "[typescript-test] end"
HELLO_EXPORTS = EXTENSION / "build" / "hello"
TEST_EXPORTS = EXTENSION / "build" / "intermediate" / "test-exports"
RESULTS = EXTENSION / "build" / "test-results"

Target = Literal["macos", "linux", "web", "headless", "android"]
TARGETS: list[Target] = ["macos", "linux", "web", "headless", "android"]
Desktop = Literal["macos", "linux"]


def rendering_targets(targets: list[Target]) -> list[Target]:
    """The targets whose hello game renders, in order: their screenshots can be compared."""
    return [target for target in targets if target in ("macos", "linux", "web")]


@dataclass(frozen=True)
class ExportedRun:
    lines: list[str]
    result: run_logs.RunResult


def export_file(target: Desktop, out: Path, name: str) -> Path:
    return out / (f"{name}.app" if target == "macos" else f"{name}.x86_64")


def desktop_command(binary: Path, user_argument: str, renders: bool) -> list[str]:
    """The command that runs a desktop export: headless when it doesn't render, else the Compatibility renderer the
    targets ship; silent either way; `user_argument` after `--`, for the start scene (the test project's launch.tscn
    reads --scene=res://…, the hello game's main.ts --scripted)."""
    display = (["--rendering-method", "gl_compatibility", "--rendering-driver", "opengl3"] if renders
               else ["--headless"])
    return [str(binary), *display, "--audio-driver", "Dummy", "--", user_argument]


def run_problems(suites: dict[str, ExportedRun], hello: ExportedRun, expected_events: list[str],
                 renders: bool) -> list[str]:
    """Why a target's runs failed; empty when each suite run (`suites`, by the name of the log keep() writes) and the
    hello game passed."""
    problems = [f"{name}.log: {run_logs.description_of_result(suite.result)}"
                for name, suite in suites.items() if not run_logs.is_passing(suite.result)]
    problems.extend(run_logs.hello_problems(hello.lines, expected_events))
    if renders:
        problems.extend(run_logs.shot_problems(run_logs.hello_shots(hello.lines)))
    return problems


def godot() -> str:
    return os.environ.get("GODOT", "godot")


def require_hello_addon(platform_files: str) -> None:
    """Stops unless the hello game's addon holds typescript.gdextension and `platform_files` (a path in the addon)."""
    for path in ("typescript.gdextension", platform_files):
        if not (HELLO_ADDON / path).exists():
            sys.exit(f"run_export: no {(HELLO_ADDON / path).relative_to(EXTENSION)}; make test-export installs it")


def import_hello(environment: dict[str, str] | None = None) -> None:
    """Imports the hello project and writes its declarations file, whose module list evaluate_ahead reads, as
    test/import.sh does for the test project. Godot 4.7.2 crashes on exit from an import that is the first run to find
    an extension (docs/contributing.md, "Godot 4.7.2's first-import crash"), so the extension goes into
    .godot/extension_list.cfg first."""
    listing = HELLO / ".godot" / "extension_list.cfg"
    listing.parent.mkdir(parents=True, exist_ok=True)
    if not listing.exists():
        listing.write_text(HELLO_EXTENSION + "\n")
    for step, arguments in (("import", ["--import"]), ("declarations writer", ["--editor", "--", "--write-declarations"])):
        command = [godot(), "--headless", "--path", str(HELLO), *arguments]
        result = subprocess.run(command, env=environment, capture_output=True, text=True, errors="replace")
        if result.returncode != 0:
            print(result.stdout + result.stderr)
            sys.exit(f"run_export: the hello project's {step} failed")


def export_hello(preset: str, exported: Path, release: bool = True, environment: dict[str, str] | None = None) -> None:
    """Exports the hello project's `preset` through its addon's checks/godot_export.py, as a game exports."""
    if exported.is_dir():
        shutil.rmtree(exported)
    exported.unlink(missing_ok=True)
    exported.parent.mkdir(parents=True, exist_ok=True)
    print(f"run_export: exporting {exported.relative_to(EXTENSION)} ({preset})", flush=True)
    command = [sys.executable, str(HELLO_ADDON / "checks" / "godot_export.py"), godot(), "--headless",
               "--path", str(HELLO), "--export-release" if release else "--export-debug", preset, str(exported)]
    if subprocess.run(command, env=environment).returncode != 0:
        sys.exit("run_export: the hello game's export failed; read its errors above")
    if not exported.exists():
        sys.exit("run_export: Godot wrote no export of the hello game; read its errors above")


def executable(target: Desktop, exported: Path) -> Path:
    if target == "linux":
        return exported
    binaries = sorted((exported / "Contents" / "MacOS").iterdir())
    if len(binaries) != 1:
        sys.exit(f"run_export: expected one executable in {exported}/Contents/MacOS, found {len(binaries)}")
    return binaries[0]


def export_test_project(target: Desktop, exported: Path) -> None:
    library = export_presets.host_library(platform.system())
    if not library.exists():
        sys.exit(f"run_export: no {library.relative_to(EXTENSION)}; make builds it")
    subprocess.run([str(PROJECT / "import.sh")], env={**os.environ, "GODOT": godot()}, check=True)
    if exported.is_dir():
        shutil.rmtree(exported)
    exported.unlink(missing_ok=True)
    exported.parent.mkdir(parents=True, exist_ok=True)
    preset = export_presets.PRESET_NAMES[target]
    print(f"run_export: exporting {exported.relative_to(EXTENSION)} ({preset}, release)", flush=True)
    command = [sys.executable, str(export_presets.ADDON / "checks" / "godot_export.py"), godot(), "--headless",
               "--path", str(PROJECT), "--export-release", preset, str(exported)]
    if subprocess.run(command).returncode != 0:
        sys.exit("run_export: the export failed; read its errors above")
    if not exported.exists():
        sys.exit("run_export: Godot wrote no export; read its errors above")


def run_until_end(command: list[str], end_line: str) -> ExportedRun:
    """Runs `command`, its stdout and stderr together as its lines, until it quits, or until QUIT_SECONDS after
    `end_line`, or RUN_SECONDS."""
    print(f"run_export: {' '.join(command)}", flush=True)
    lines: list[str] = []
    ended = threading.Event()
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")

    def read() -> None:
        assert process.stdout is not None
        for line in process.stdout:
            lines.append(line.rstrip("\n"))
            if line.startswith(end_line):
                ended.set()

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    deadline = time.monotonic() + RUN_SECONDS
    while process.poll() is None and time.monotonic() < deadline and not ended.is_set():
        time.sleep(0.2)
    try:
        process.wait(timeout=QUIT_SECONDS if ended.is_set() else max(0.0, deadline - time.monotonic()))
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
    reader.join(timeout=5)
    return ExportedRun(lines, run_logs.run_result_from_lines(lines))


def run_desktop(target: Desktop) -> tuple[ExportedRun, ExportedRun]:
    require_hello_addon(f"bin/{export_presets.host_library(platform.system()).name}")
    suite_export = export_file(target, TEST_EXPORTS / target, "typescript-test")
    export_test_project(target, suite_export)
    import_hello()
    hello_export = export_file(target, HELLO_EXPORTS / target, "hello")
    export_hello(export_presets.PRESET_NAMES[target], hello_export)
    suite = run_until_end(desktop_command(executable(target, suite_export), f"--scene={SUITE_SCENE}", renders=False),
                          SUITE_END)
    hello = run_until_end(desktop_command(executable(target, hello_export), HELLO_SCRIPTED, renders=True),
                          run_logs.HELLO_END)
    return suite, hello


def run_headless() -> ExportedRun:
    require_hello_addon(f"bin/{export_presets.host_library(platform.system()).name}")
    import_hello()
    return run_until_end([godot(), "--headless", "--audio-driver", "Dummy", "--path", str(HELLO), "--", HELLO_SCRIPTED],
                         run_logs.HELLO_END)


def check_hello_apk(apk: Path) -> int:
    """Exports the hello game's APK for its Android preset, and checks it with its addon's checks/apk_typescript.py,
    as a game does. Returns the check's exit status."""
    require_hello_addon("bin/libtypescript.android.arm64.so")
    environment = godot_android_settings.godot_export_environment(godot())
    import_hello(environment)
    export_hello(export_presets.PRESET_NAMES["android"], apk, release=False, environment=environment)
    return subprocess.run([sys.executable, str(HELLO_ADDON / "checks" / "apk_typescript.py"), str(apk)]).returncode


def check_test_project_apk() -> int:
    """Exports the test project's APK for its Android preset when run_on_android.py's export_when_stale finds it stale,
    and checks it, with test/android/run_on_android.py --export-only. Returns that run's exit status."""
    return subprocess.run([sys.executable, str(PROJECT / "android" / "run_on_android.py"), "--export-only"],
                          env={**os.environ, "GODOT": godot()}).returncode


def run_web(out: Path) -> tuple[dict[str, ExportedRun], ExportedRun, int]:
    """test/web/run.sh's export and runs of the suite, one per browser, each read from the console log it wrote and
    named suite-<browser>; its exit status (it also fails on what no log shows: a guard, a run's skip list); and the
    hello game's Web export run in headless Chromium the same way. The last runs' logs are deleted first, so a run
    that stopped early leaves no lines."""
    require_hello_addon("bin/libtypescript.web.wasm32.wasm")
    for log in out.glob("console-*.log"):
        log.unlink()
    status = subprocess.run([str(PROJECT / "web" / "run.sh"), SUITE_SCENE],
                            env={**os.environ, "GODOT": godot()}).returncode
    suite_logs = sorted(out.glob(f"console-{Path(SUITE_SCENE).stem}-*.log"))
    suites = {log.stem.removeprefix("console-"): web_run(log) for log in suite_logs}
    if not suites:
        # run.sh stopped before any browser ran the suite: a run with no lines, which fails.
        suites = {"suite": ExportedRun([], run_logs.run_result_from_lines([]))}
    hello_export = HELLO_EXPORTS / "web"
    hello_log = out / "hello-console.log"
    hello_log.unlink(missing_ok=True)
    shutil.rmtree(hello_export, ignore_errors=True)
    import_hello()
    export_hello(export_presets.PRESET_NAMES["web"], hello_export / "index.html")
    # serve-web's first line is its address, http://127.0.0.1:<port>.
    stellar_build = EXTENSION / "node_modules" / ".bin" / "stellar-build"
    server = subprocess.Popen([str(stellar_build), "serve-web", str(hello_export), "--port", "0"],
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    try:
        assert server.stdout is not None
        address = server.stdout.readline().strip()
        if not address.startswith("http://127.0.0.1:"):
            sys.exit(f"run_export: stellar-build serve-web did not start: {address!r}")
        subprocess.run(["node", str(PROJECT / "web" / "run_browser.mjs"), "chromium",
                        f"{address}/index.html?scripted", str(hello_log)], stdout=subprocess.DEVNULL)
    finally:
        server.kill()
        server.wait()
    return suites, web_run(hello_log), status


def web_run(log: Path) -> ExportedRun:
    lines = log.read_text(errors="replace").splitlines() if log.exists() else []
    return ExportedRun(lines, run_logs.run_result_from_lines(lines))


def keep(out: Path, suites: dict[str, ExportedRun], hello: ExportedRun) -> None:
    out.mkdir(parents=True, exist_ok=True)
    for name, suite in suites.items():
        (out / f"{name}.log").write_text("\n".join(suite.lines) + "\n")
    (out / "hello.log").write_text("\n".join(hello.lines) + "\n")
    shots = out / "shots"
    shutil.rmtree(shots, ignore_errors=True)
    shots.mkdir()
    for name, png in run_logs.hello_shots(hello.lines).items():
        (shots / f"{name}.png").write_bytes(png)


def run_target(target: Target, out: Path) -> int:
    """Runs one target, keeping its logs and shots in `out`; 0 when it passed."""
    out.mkdir(parents=True, exist_ok=True)
    if target == "android":
        apk = HELLO_EXPORTS / "android" / "hello.apk"
        statuses = [check_hello_apk(apk), check_test_project_apk()]
        passed = not any(statuses)
        print(f"run_export: android: {'passed' if passed else 'FAILED'}: the hello game's APK, {apk}, and the test "
              f"project's, {TEST_EXPORTS / 'android' / 'typescript-test.apk'}", flush=True)
        return 0 if passed else 1
    suites: dict[str, ExportedRun] = {}
    web_status = 0
    if target == "web":
        suites, hello, web_status = run_web(out)
    elif target == "headless":
        hello = run_headless()
    else:
        suite, hello = run_desktop(target)
        suites = {"suite": suite}
    keep(out, suites, hello)
    for name, suite in suites.items():
        print(f"run_export: {target}: {name}: {run_logs.description_of_result(suite.result)}", flush=True)
    problems = run_problems(suites, hello, run_logs.expected_events(), renders=target != "headless")
    if web_status != 0:
        problems.append(f"test/web/run.sh exited {web_status}; read its errors above")
    for problem in problems:
        print(f"run_export: {target}: {problem}", file=sys.stderr)
    if problems:
        return 1
    print(f"run_export: {target}: passed; logs and shots in {out}", flush=True)
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--target", required=True, action="append", choices=TARGETS,
                        help="a target to run; repeatable, each runs in turn")
    options = parser.parse_args(argv)
    targets: list[Target] = list(dict.fromkeys(options.target))
    failed = [target for target in targets if run_target(target, RESULTS / target) != 0]
    compared = rendering_targets(targets)
    if len(compared) >= 2:
        problems = compare_exports.comparison_problems([RESULTS / target for target in compared])
        for problem in problems:
            print(f"run_export: the screenshots: {problem}", file=sys.stderr)
        if problems:
            failed.append("the screenshots' comparison")
        else:
            print(f"run_export: the screenshots of {', '.join(compared)} are equal within {compare_exports.TOLERANCE}")
    if failed:
        print(f"run_export: failed: {', '.join(failed)}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
