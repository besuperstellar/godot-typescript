#!/usr/bin/env python3
"""Godot's export templates by name, read out of the release's 1.28 GB templates archive (a zip, .tpz) by HTTP range
requests: only the zip's directory and the named members cross the network (web_dlink_nothreads_release.zip, 11.5 MB,
in about ten requests). A template already there at its member's size is skipped.

    python3 tools/fetch_export_templates.py [--dir <folder>] <name>...

<name> is a member of the archive's templates/ folder (linux_release.x86_64, macos.zip, android_debug.apk,
web_dlink_nothreads_release.zip, version.txt). <folder> defaults to where Godot looks for the version of the Godot
that GODOT names (templates_dir()). For CI (.github/actions/godot-template). Standard library only.
"""
from __future__ import annotations

import argparse
import io
import os
import platform
import re
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from collections.abc import Callable
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import godot_android_settings  # noqa: E402

# Each read past the buffer asks for this much, so a member costs one request per 8 MB.
BLOCK_BYTES = 8 * 1024 * 1024
MEMBER_FOLDER = "templates/"


class RangeFile(io.RawIOBase):
    """A read-only, seekable file of `size` bytes whose reads call read_range(start, end_inclusive)."""

    def __init__(self, size: int, read_range: Callable[[int, int], bytes]) -> None:
        super().__init__()
        self.size = size
        self.read_range = read_range
        self.position = 0

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.position

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        base = {io.SEEK_SET: 0, io.SEEK_CUR: self.position, io.SEEK_END: self.size}[whence]
        self.position = max(0, base + offset)
        return self.position

    def readinto(self, buffer) -> int:
        count = min(len(buffer), self.size - self.position)
        if count <= 0:
            return 0
        data = self.read_range(self.position, self.position + count - 1)
        if len(data) != count:
            raise OSError(f"asked for {count} bytes at {self.position}, got {len(data)}")
        buffer[:count] = data
        self.position += count
        return count


def template_version() -> str:
    """The full version export templates are filed under ("4.7.2.stable"), from `$GODOT --version`."""
    godot = os.environ.get("GODOT", "").strip() or shutil.which("godot") or "godot"
    out = subprocess.run([godot, "--version"], capture_output=True, text=True, timeout=60).stdout
    found = re.match(r"(\d+\.\d+(?:\.\d+)?)\.(\w+)", out.strip())
    if not found:
        raise SystemExit(f"fetch_export_templates: {godot} --version printed no version: {out.strip()!r}")
    return f"{found.group(1)}.{found.group(2)}"


def templates_dir() -> Path:
    """Where the Godot that GODOT names looks for its export templates."""
    root = godot_android_settings.templates_root(platform.system(), dict(os.environ), Path.home())
    return root / template_version()


def templates_archive_url(version: str) -> str:
    """The release's templates archive for a Godot version such as 4.7.2 (its stable release)."""
    return (f"https://github.com/godotengine/godot/releases/download/{version}-stable/"
            f"Godot_v{version}-stable_export_templates.tpz")


def http_range_reader(url: str) -> tuple[int, Callable[[int, int], bytes]]:
    """The size of the file at `url` and a reader of its byte ranges. The first request follows GitHub's redirect to
    the file's storage; every range after it goes there directly."""
    request = urllib.request.Request(url, headers={"Range": "bytes=0-0"})
    with urllib.request.urlopen(request, timeout=60) as response:
        final_url = response.geturl()
        found = re.fullmatch(r"bytes 0-0/(\d+)", response.headers.get("Content-Range", ""))
        if response.status != 206 or found is None:
            raise OSError(f"{url} answered no range request (status {response.status})")
        size = int(found.group(1))

    def read_range(start: int, end: int) -> bytes:
        ranged = urllib.request.Request(final_url, headers={"Range": f"bytes={start}-{end}"})
        with urllib.request.urlopen(ranged, timeout=120) as answer:
            if answer.status != 206:
                raise OSError(f"{final_url} answered {answer.status} to a range request")
            return answer.read()

    return size, read_range


def fetch_from(archive: zipfile.ZipFile, names: list[str], destination: Path) -> list[str]:
    """Copies each named template out of `archive` into `destination`, skipping one already there at its member's
    size; returns the names it copied."""
    destination.mkdir(parents=True, exist_ok=True)
    fetched = []
    for name in names:
        member = archive.getinfo(MEMBER_FOLDER + name)
        target = destination / name
        if target.is_file() and target.stat().st_size == member.file_size:
            continue
        partial = target.with_name(target.name + ".partial")
        with archive.open(member) as source, partial.open("wb") as written:
            shutil.copyfileobj(source, written, BLOCK_BYTES)
        partial.replace(target)
        fetched.append(name)
    return fetched


def fetch_templates(version: str, names: list[str], destination: Path) -> list[str]:
    """The named templates of Godot `version` (4.7.2) into `destination`; returns the names it fetched."""
    size, read_range = http_range_reader(templates_archive_url(version))
    with io.BufferedReader(RangeFile(size, read_range), BLOCK_BYTES) as remote, zipfile.ZipFile(remote) as archive:
        return fetch_from(archive, names, destination)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dir", default="", help="where to put them; where Godot looks by default")
    parser.add_argument("names", nargs="+")
    options = parser.parse_args(argv)
    full_version = template_version()  # "4.7.2.stable"
    version = full_version.rsplit(".", 1)[0]
    destination = Path(options.dir) if options.dir else templates_dir()
    fetched = fetch_templates(version, options.names, destination)
    for name in options.names:
        print(f"fetch_export_templates: {name} {'fetched' if name in fetched else 'already there'} in {destination}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
