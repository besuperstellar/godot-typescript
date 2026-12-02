"""The device operations of the Android runner (test/android/run_on_android.py), standard library only.

A device is a DeviceTarget: the one USB device (`adb -d`, the default, as some boards report no serial number,
so `-s` cannot address them), the one emulator (`adb -e`), or a serial number (`adb -s`).
"""
from __future__ import annotations

import queue
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Literal

sys.path.insert(0, str(Path(__file__).resolve().parent))
import godot_android_settings  # noqa: E402

INSTALL_ATTEMPTS = 4
START_TIMEOUT_S = 10.0
END_GRACE_S = 3.0


@dataclass(frozen=True)
class UsbDevice:
    kind: Literal["usb"] = "usb"


@dataclass(frozen=True)
class EmulatorDevice:
    kind: Literal["emulator"] = "emulator"


@dataclass(frozen=True)
class SerialDevice:
    serial: str
    kind: Literal["serial"] = "serial"


DeviceTarget = UsbDevice | EmulatorDevice | SerialDevice


def device_target_from_argument(argument: str) -> DeviceTarget:
    """`usb`, `emulator`, or a serial number, as `--device` and `DEVICE=` take them."""
    if argument == "usb":
        return UsbDevice()
    if argument == "emulator":
        return EmulatorDevice()
    return SerialDevice(argument)


def adb_arguments_for_device(target: DeviceTarget) -> list[str]:
    match target:
        case UsbDevice():
            return ["-d"]
        case EmulatorDevice():
            return ["-e"]
        case SerialDevice(serial=serial):
            return ["-s", serial]


def adb_executable() -> str:
    found = shutil.which("adb")
    return found if found else str(godot_android_settings.sdk_dir() / "platform-tools" / "adb")


def adb_command(target: DeviceTarget, *arguments: str) -> list[str]:
    return [adb_executable(), *adb_arguments_for_device(target), *arguments]


def run_adb(target: DeviceTarget, *arguments: str, check: bool = False) -> subprocess.CompletedProcess[str]:
    return subprocess.run(adb_command(target, *arguments), capture_output=True, text=True, check=check)


def wait_for_device(target: DeviceTarget) -> None:
    """Godot's export restarts adb's server, and a device takes a moment to come back after it."""
    subprocess.run(adb_command(target, "wait-for-device"), capture_output=True, timeout=120)


def install_with_retries(target: DeviceTarget, apk: Path) -> None:
    """`adb install -r`, again after a reconnect when it meets "protocol fault" (adb's server is restarted by
    other tools, Godot's export among them)."""
    last_error = ""
    for _ in range(INSTALL_ATTEMPTS):
        wait_for_device(target)
        result = run_adb(target, "install", "-r", str(apk))
        if result.returncode == 0:
            return
        last_error = (result.stdout + result.stderr).strip()
        time.sleep(4)
        subprocess.run([adb_executable(), "reconnect", "offline"], capture_output=True)
    raise RuntimeError(f"adb could not install {apk}: {last_error}")


def app_pid(target: DeviceTarget, package: str) -> str:
    return run_adb(target, "shell", "pidof", package).stdout.strip()


def _forward_lines(stream: IO[str], lines: queue.Queue[str | None]) -> None:
    for line in stream:
        lines.put(line.rstrip("\r\n"))
    lines.put(None)


def launch_and_follow(target: DeviceTarget, package: str, activity: str, end_marker: str,
                      on_line: Callable[[str], None] | None = None, timeout_s: float = 900.0) -> list[str]:
    """Starts the app and returns its log lines (`logcat -v raw --pid`) until a line starts with `end_marker`
    and the app has had END_GRACE_S to quit, or until the app exits or `timeout_s` passes. The app is
    force-stopped however this ends. `on_line(line)` sees each line as it arrives."""
    run_adb(target, "shell", "am", "force-stop", package)
    run_adb(target, "logcat", "-c")
    run_adb(target, "shell", "am", "start", "-n", f"{package}/{activity}", check=True)
    reader = None
    try:
        pid = ""
        started = time.monotonic()
        while not pid and time.monotonic() - started < START_TIMEOUT_S:
            pid = app_pid(target, package)
            if not pid:
                time.sleep(0.1)
        if not pid:
            raise RuntimeError(f"{package} did not start on the device")
        reader = subprocess.Popen(adb_command(target, "logcat", "-v", "raw", f"--pid={pid}"),
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, errors="replace")
        arriving: queue.Queue[str | None] = queue.Queue()
        if reader.stdout is not None:
            threading.Thread(target=_forward_lines, args=(reader.stdout, arriving), daemon=True).start()
        lines: list[str] = []
        ended_at: float | None = None
        exited_at: float | None = None
        checked_pid_at = 0.0
        deadline = started + timeout_s
        while time.monotonic() < deadline:
            try:
                line = arriving.get(timeout=0.2)
            except queue.Empty:
                line = None
            if line is not None:
                lines.append(line)
                if on_line:
                    on_line(line)
                if ended_at is None and line.startswith(end_marker):
                    ended_at = time.monotonic()
            now = time.monotonic()
            if ended_at is not None and now - ended_at >= END_GRACE_S:
                break
            if exited_at is not None and now - exited_at >= 1.0:
                break
            if exited_at is None and now - checked_pid_at >= 1.0:
                checked_pid_at = now
                if not app_pid(target, package):
                    exited_at = now
        return lines
    finally:
        if reader is not None:
            reader.kill()
            reader.wait()
        run_adb(target, "shell", "am", "force-stop", package)
