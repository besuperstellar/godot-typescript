#!/usr/bin/env python3
"""Puts a release together from each release job's addon folder.

    python3 tools/release.py <dist> <folder>...

Each <folder> is one job's `make install ADDON_DIR=<folder> PLATFORMS=<platform>`, a fresh folder, so it holds only
the files CMake's install rules declare. Every file goes once into <dist>/godot-typescript.zip under
addons/typescript/, which a person unzips into a project, and the zip's SHA-256 into <dist>/SHA256SUMS. A file in
several folders must have the same bytes in each. Prints every problem and exits 1 when there is one, writing nothing.
Standard library only.
"""
from __future__ import annotations

import hashlib
import sys
import zipfile
from dataclasses import dataclass
from pathlib import Path

SUMS_ASSET = "SHA256SUMS"
ZIP_ASSET = "godot-typescript.zip"
ZIP_ROOT = "addons/typescript"
GDEXTENSION = "typescript.gdextension"


@dataclass(frozen=True)
class ReleaseFile:
    path: str  # its place in the addon, e.g. "bin/web/page.js"
    folder: str  # the job's folder it is copied from


@dataclass(frozen=True)
class ReleasePlan:
    files: list[ReleaseFile]
    problems: list[str]  # every problem at once; the release goes ahead only when it is empty


@dataclass(frozen=True)
class ZipEntry:
    archive_path: str  # its path in the zip, e.g. "addons/typescript/bin/web/page.js"
    source_file: str  # the file in its job's folder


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
        files.append(ReleaseFile(path, holders[0]))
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
    write_zip(dist / ZIP_ASSET, zip_entries(plan))
    (dist / SUMS_ASSET).write_text(f"{hashlib.sha256((dist / ZIP_ASSET).read_bytes()).hexdigest()}  {ZIP_ASSET}\n")
    return [ZIP_ASSET, SUMS_ASSET]


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    for name in release(Path(argv[0]), [Path(folder) for folder in argv[1:]]):
        print(name)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
