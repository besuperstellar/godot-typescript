"""The layer's code cache across runs: written when missing, accepted on the next start, and a damaged file
rejected and written again without a crash, and a new file keeps the two newest other caches and a temporary file
that may still be written. Each run is a headless Godot that loads one script and quits after
enough frames for the deferred write. Reads the `--verbose` lines `install_layer` and `write_layer_code_cache`
print."""

import os
import re
import shutil
import subprocess
import sys
import time

PROJECT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GODOT = os.environ.get("GODOT", "godot")
SCENE = "res://code_cache/code_cache.tscn"
FRAMES = 90
CACHES_KEPT = 3
ACCEPTED = re.compile(r"TypeScript: code cache (\S+) accepted")
REJECTED = re.compile(r"TypeScript: code cache (\S+) rejected")
WRITTEN = re.compile(r"TypeScript: code cache (\S+) written, (\d+) bytes")


def run_godot() -> str:
    completed = subprocess.run(
        [GODOT, "--headless", "--verbose", "--path", PROJECT, SCENE, "--quit-after", str(FRAMES)],
        capture_output=True, text=True, timeout=120,
    )
    output = completed.stdout + completed.stderr
    if completed.returncode != 0:
        sys.exit(f"FAIL code cache: Godot exited with {completed.returncode}\n{output[-4000:]}")
    return output


def expect(name: str, condition: bool) -> None:
    print(f"{'ok' if condition else 'FAIL'} code cache: {name}")
    if not condition:
        sys.exit(1)


def damage(path: str) -> None:
    with open(path, "r+b") as file:
        size = file.seek(0, os.SEEK_END)
        file.seek(size // 2)
        middle = file.read(64)
        file.seek(size // 2)
        file.write(bytes(byte ^ 0xFF for byte in middle))


def main() -> None:
    first = run_godot()
    found = WRITTEN.search(first) or ACCEPTED.search(first) or REJECTED.search(first)
    expect("a run reports the cache file", found is not None)
    path = found.group(1)
    shutil.rmtree(os.path.dirname(path), ignore_errors=True)

    written = run_godot()
    expect("a run without the file writes it", WRITTEN.search(written) is not None and os.path.isfile(path))
    expect("a run without the file reads nothing", ACCEPTED.search(written) is None)

    accepted = run_godot()
    expect("the next run accepts the file", ACCEPTED.search(accepted) is not None)
    expect("an accepted file is not written again", WRITTEN.search(accepted) is None)

    damage(path)
    rejected = run_godot()
    expect("a damaged file is rejected without a crash", REJECTED.search(rejected) is not None)
    expect("a rejected file is written again", WRITTEN.search(rejected) is not None)

    again = run_godot()
    expect("the rewritten file is accepted", ACCEPTED.search(again) is not None)
    leftovers = [name for name in os.listdir(os.path.dirname(path)) if name.endswith(".tmp")]
    expect("no temporary file is left", not leftovers)

    directory = os.path.dirname(path)
    now = time.time()
    others = [f"layer-other{age}.bin" for age in range(1, 5)]
    for age, name in enumerate(others, start=1):
        place(os.path.join(directory, name), now - 600 * age)
    stale, recent = "layer-other.1.tmp", "layer-other.2.tmp"
    place(os.path.join(directory, stale), now - 120)
    place(os.path.join(directory, recent), now)
    os.remove(path)
    beside_others = run_godot()
    expect("a run beside other caches writes its file", WRITTEN.search(beside_others) is not None and os.path.isfile(path))
    left = set(os.listdir(directory))
    kept = others[:CACHES_KEPT - 1]
    expect("the newest other caches are kept", all(name in left for name in kept))
    expect("older caches are removed", not any(name in left for name in others[CACHES_KEPT - 1:]))
    expect("a temporary file older than a minute is removed", stale not in left)
    expect("a recent temporary file is kept", recent in left)
    for name in kept + [recent]:
        os.remove(os.path.join(directory, name))


def place(path: str, modified: float) -> None:
    with open(path, "wb") as file:
        file.write(b"not a code cache")
    os.utime(path, (modified, modified))


if __name__ == "__main__":
    main()
