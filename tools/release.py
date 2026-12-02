#!/usr/bin/env python3
"""Puts a release together from each release job's addon folder.

    python3 tools/release.py <dist> <folder>...

Each <folder> is one job's `make install ADDON_DIR=<folder> PLATFORMS=<platform>`, a fresh folder, so it holds only
the files CMake's install rules declare. Every file goes into <dist> once, under its asset name (its path with "/"
made "-"), with release-files.txt (`<path> <asset name>` lines, which a game reads to lock and install a release) and
SHA256SUMS. A file in several folders must have the same bytes in each. Prints every problem and exits 1 when there is
one, writing nothing. Standard library only.

The same files go into godot-typescript.zip under addons/typescript/, which a person unzips into a project to install
the addon; the per-file assets are for tooling that pins and checks each file. SHA256SUMS lists the zip with the
other assets.
"""
from __future__ import annotations

import hashlib
import re
import shutil
import sys
import zipfile
from dataclasses import dataclass
from pathlib import Path

MANIFEST_ASSET = "release-files.txt"
SUMS_ASSET = "SHA256SUMS"
ZIP_ASSET = "godot-typescript.zip"
ZIP_ROOT = "addons/typescript"
GDEXTENSION = "typescript.gdextension"
# An empty file's SHA-256: GitHub refuses an empty asset ("HTTP 400: Bad Content-Length").
EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
# GitHub renames an asset whose name holds another character or starts with a dot.
ASSET_NAME = re.compile(r"[A-Za-z0-9._-]+")


@dataclass(frozen=True)
class ReleaseFile:
    path: str  # its place in the addon, e.g. "bin/web/page.js"
    asset: str  # its asset name: the path with "/" made "-", e.g. "bin-web-page.js"
    folder: str  # the job's folder it is copied from


@dataclass(frozen=True)
class ReleasePlan:
    files: list[ReleaseFile]
    problems: list[str]  # every problem at once; the release goes ahead only when it is empty


@dataclass(frozen=True)
class ZipEntry:
    archive_path: str  # its path in the zip, e.g. "addons/typescript/bin/web/page.js"
    source_file: str  # the file in its job's folder


def asset_name(path: str) -> str:
    return path.replace("/", "-")


def gdextension_libraries(gdextension_text: str) -> list[str]:
    """The library paths typescript.gdextension's [libraries] section names, each once, in order."""
    libraries: list[str] = []
    section = ""
    for line in gdextension_text.splitlines():
        line = line.strip()
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1]
        elif section == "libraries" and "=" in line:
            library = line.split("=", 1)[1].strip().strip('"')
            if library not in libraries:
                libraries.append(library)
    return libraries


def plan_release(folders: dict[str, dict[str, str]], gdextension_text: str) -> ReleasePlan:
    """The release of `folders` ({job folder: {path: SHA-256}}), given the typescript.gdextension they hold."""
    problems: list[str] = []
    files: list[ReleaseFile] = []
    for path in sorted({path for contents in folders.values() for path in contents}):
        holders = [folder for folder in sorted(folders) if path in folders[folder]]
        if len({folders[folder][path] for folder in holders}) > 1:
            problems.append(f"{path}: its bytes differ between {', '.join(holders)}")
        if any(folders[folder][path] == EMPTY_SHA256 for folder in holders):
            problems.append(f"{path}: it's empty, and GitHub refuses an empty release asset")
        files.append(ReleaseFile(path, asset_name(path), holders[0]))
    assets: dict[str, str] = {}
    for file in files:
        if file.asset in assets:
            problems.append(f"{file.path}: its asset name {file.asset} is also {assets[file.asset]}'s")
        assets.setdefault(file.asset, file.path)
        if not ASSET_NAME.fullmatch(file.asset):
            problems.append(f"{file.path}: its asset name {file.asset} holds a character outside A-Z, a-z, 0-9, ., _ and -")
        if file.asset.startswith("."):
            problems.append(f"{file.path}: its asset name {file.asset} starts with a dot")
        if file.asset in (MANIFEST_ASSET, SUMS_ASSET, ZIP_ASSET):
            problems.append(f"{file.path}: its asset name {file.asset} is the release's own")
    paths = {file.path for file in files}
    for library in gdextension_libraries(gdextension_text):
        if library not in paths:
            problems.append(f"{library}: {GDEXTENSION} names it and no folder holds it")
    return ReleasePlan(files, problems)


def zip_entries(plan: ReleasePlan) -> list[ZipEntry]:
    return sorted((ZipEntry(f"{ZIP_ROOT}/{file.path}", str(Path(file.folder) / file.path)) for file in plan.files),
                  key=lambda entry: entry.archive_path)


def write_zip(path: Path, entries: list[ZipEntry]) -> None:
    """Writes the same bytes for the same entries with one zlib: a fixed timestamp and mode, no folder entries."""
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for entry in entries:
            info = zipfile.ZipInfo(entry.archive_path, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            # A regular file, mode 644: without the type bits some unzip tools mistake what the entry is.
            info.external_attr = 0o100644 << 16
            archive.writestr(info, Path(entry.source_file).read_bytes())


def folder_contents(folder: Path) -> dict[str, str]:
    return {path.relative_to(folder).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in sorted(folder.rglob("*")) if path.is_file()}


def release(dist: Path, folders: list[Path]) -> list[str]:
    """Writes the release into `dist` and returns its asset names; raises SystemExit naming every problem."""
    contents = {str(folder): folder_contents(folder) for folder in folders}
    holders = [folder for folder in folders if (folder / GDEXTENSION).is_file()]
    if not holders:
        raise SystemExit(f"release.py: no folder holds {GDEXTENSION}")
    plan = plan_release(contents, (holders[0] / GDEXTENSION).read_text())
    if plan.problems:
        raise SystemExit("\n".join(f"release.py: {problem}" for problem in plan.problems))
    dist.mkdir(parents=True, exist_ok=True)
    for file in plan.files:
        shutil.copyfile(Path(file.folder) / file.path, dist / file.asset)
    width = max(len(file.path) for file in plan.files)
    (dist / MANIFEST_ASSET).write_text("".join(f"{file.path.ljust(width)}  {file.asset}\n" for file in plan.files))
    write_zip(dist / ZIP_ASSET, zip_entries(plan))
    names = sorted([file.asset for file in plan.files] + [MANIFEST_ASSET, ZIP_ASSET])
    (dist / SUMS_ASSET).write_text(
        "".join(f"{hashlib.sha256((dist / name).read_bytes()).hexdigest()}  {name}\n" for name in names))
    return names + [SUMS_ASSET]


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    for name in release(Path(argv[0]), [Path(folder) for folder in argv[1:]]):
        print(name)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
