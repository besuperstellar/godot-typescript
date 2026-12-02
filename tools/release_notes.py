#!/usr/bin/env python3
"""Writes a release's notes, in markdown, to stdout.

    python3 tools/release_notes.py <repository> <tag> <previous tag> <titles> <SHA256SUMS>

<repository> is the GitHub repository, e.g. besuperstellar/godot-typescript. <previous tag> is "" for a first
release. <titles> is a file holding the titles of the commits since the previous tag, one per line, newest first
(`git log --no-merges --format=%s <previous>..<tag>`). .github/workflows/release.yml runs it. Standard library only.
"""
from __future__ import annotations

import sys
from pathlib import Path


def release_notes(repository: str, tag: str, previous_tag: str | None, titles: list[str], sums: str) -> str:
    # By tag, not latest/: the notes of an old release still install that release.
    download = f"https://github.com/{repository}/releases/download/{tag}"
    lines = [
        f"TypeScript as a Godot script language. [The README](https://github.com/{repository}/blob/{tag}/README.md) "
        "says how to start.",
        "",
        "## Install",
        "",
        "From your Godot project's folder:",
        "",
        "```sh",
        f"curl -fLO {download}/godot-typescript.zip",
        "unzip godot-typescript.zip && rm godot-typescript.zip   # the zip holds addons/typescript/",
        "```",
        "",
        "To upgrade, delete `addons/typescript/` first. `unzip` keeps the files a new release dropped.",
        "",
    ]
    if previous_tag is None:
        lines += ["## Changes", "", "The first release.", ""]
    else:
        lines += [f"## Changes since {previous_tag}", ""]
        lines += [f"- {title}" for title in titles] if titles else ["None."]
        lines += [""]
    lines += [
        "<details>",
        "<summary>SHA-256 checksums</summary>",
        "",
        "```",
        *sums.splitlines(),
        "```",
        "",
        "</details>",
    ]
    return "\n".join(lines) + "\n"


def main(argv: list[str]) -> int:
    if len(argv) != 5:
        print(__doc__, file=sys.stderr)
        return 2
    repository, tag, previous_tag, titles_file, sums_file = argv
    titles = [title for title in Path(titles_file).read_text().splitlines() if title.strip()]
    sys.stdout.write(release_notes(repository, tag, previous_tag or None, titles, Path(sums_file).read_text()))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
