#!/usr/bin/env python3
"""A copy of a debug APK with a different engine command line, for one run (the Android
runner, test/android/run_on_android.py).

Godot's Android build reads its engine command line from the APK's assets/_cl_ (a little-endian
uint32 count, then each argument as a uint32 length and UTF-8 bytes; the export writes it). The
launcher alias drops intent extras and GodotApp itself is not exported, so `am start` cannot pass
arguments; instead this rewrites _cl_, then zipaligns and signs the copy with the same debug keystore
Godot's export used, so `adb install -r` replaces the installed app and keeps its data.

    python3 tools/apk_with_command_line.py build/game.apk build/game-profile.apk \
        --arg=--remote-debug --arg=tcp://127.0.0.1:6007

`--arg` adds an engine argument (before `--`). `--user-arg` (repeated) replaces the user arguments, those after
`--` that the game reads with OS.get_cmdline_user_args(); without it they are kept.

The keystore is godot_android_settings.debug_keystore(): ~/.android/debug.keystore, which Godot's export also
signs with (or GODOT_ANDROID_KEYSTORE_DEBUG_PATH, _USER, _PASSWORD). The SDK is ANDROID_HOME's, and apksigner runs
with JAVA_HOME's JDK.
After profiling, install the plain APK again: the profile copy waits for a debugger at every start.
"""

import argparse
import glob
import os
import struct
import subprocess
import sys
import tempfile
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import godot_android_settings  # noqa: E402

COMMAND_LINE_ENTRY = "assets/_cl_"
USER_ARGUMENTS_SEPARATOR = "--"


def command_line_from_cl(data):
    count = struct.unpack_from("<I", data, 0)[0]
    arguments, offset = [], 4
    for _ in range(count):
        length = struct.unpack_from("<I", data, offset)[0]
        arguments.append(data[offset + 4:offset + 4 + length].decode())
        offset += 4 + length
    return arguments


def cl_from_command_line(arguments):
    data = struct.pack("<I", len(arguments))
    for argument in arguments:
        encoded = argument.encode()
        data += struct.pack("<I", len(encoded)) + encoded
    return data


def command_line_with(arguments, engine_arguments, user_arguments=None):
    """`arguments` with each of `engine_arguments` added once before `--`, and its user arguments replaced by
    `user_arguments` unless that is None."""
    if USER_ARGUMENTS_SEPARATOR in arguments:
        at = arguments.index(USER_ARGUMENTS_SEPARATOR)
        engine, user = arguments[:at], arguments[at + 1:]
    else:
        engine, user = list(arguments), []
    engine = [argument for argument in engine if argument not in engine_arguments] + list(engine_arguments)
    if user_arguments is not None:
        user = list(user_arguments)
    return engine + ([USER_ARGUMENTS_SEPARATOR, *user] if user else [])


def build_tool(sdk, name):
    tools = sorted(glob.glob(os.path.join(sdk, "build-tools", "*", name)))
    if not tools:
        sys.exit("apk_with_command_line: no %s under %s/build-tools" % (name, sdk))
    return tools[-1]


def write_apk_with_command_line(apk, out, engine_arguments, user_arguments=None, sdk=""):
    """Writes `out`, a signed copy of `apk` whose command line is command_line_with(its own, ...), and returns
    that command line."""
    sdk = sdk or str(godot_android_settings.sdk_dir())
    keystore, alias, password = godot_android_settings.debug_keystore()
    if not os.path.exists(keystore):
        sys.exit("apk_with_command_line: no debug keystore at %s (Android Studio, or keytool -genkey, creates it)" % keystore)
    environment = godot_android_settings.tool_environment()
    with tempfile.TemporaryDirectory() as folder:
        unaligned = os.path.join(folder, "unaligned.apk")
        with zipfile.ZipFile(apk) as source, zipfile.ZipFile(unaligned, "w") as copy:
            names = source.namelist()
            existing = command_line_from_cl(source.read(COMMAND_LINE_ENTRY)) if COMMAND_LINE_ENTRY in names else []
            arguments = command_line_with(existing, engine_arguments, user_arguments)
            for info in source.infolist():
                if info.filename.startswith("META-INF/"):
                    continue   # the old signature
                data = cl_from_command_line(arguments) if info.filename == COMMAND_LINE_ENTRY else source.read(info.filename)
                copy.writestr(info, data, compress_type=info.compress_type)
            if COMMAND_LINE_ENTRY not in names:
                copy.writestr(COMMAND_LINE_ENTRY, cl_from_command_line(arguments), compress_type=zipfile.ZIP_STORED)
        aligned = os.path.join(folder, "aligned.apk")
        subprocess.run([build_tool(sdk, "zipalign"), "-f", "-P", "16", "4", unaligned, aligned], check=True)
        subprocess.run([build_tool(sdk, "apksigner"), "sign", "--ks", keystore, "--ks-key-alias", alias,
                        "--ks-pass", "pass:" + password, "--out", out, aligned], check=True, env=environment)
    return arguments


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("apk")
    parser.add_argument("out")
    parser.add_argument("--arg", action="append", default=[], help="an engine argument to add (repeat)")
    parser.add_argument("--user-arg", action="append", default=None,
                        help="a user argument, after -- (repeat); replaces the APK's user arguments")
    parser.add_argument("--sdk", default="")
    options = parser.parse_args()
    arguments = write_apk_with_command_line(options.apk, options.out, options.arg, options.user_arg, options.sdk)
    print("apk_with_command_line: %s (command line: %s)" % (options.out, " ".join(arguments)))


if __name__ == "__main__":
    main()
