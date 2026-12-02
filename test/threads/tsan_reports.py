"""Reads ThreadSanitizer's report files (run_tsan.sh's log_path) and prints how many reports there are and how many
have an access in the extension: an access stack whose top frame is in the TypeScript library. With
--positive-control, exits 0 only when some report has an access in language.cpp or placeholders.cpp; otherwise exits
0 only when no report has an access in the extension."""

import pathlib
import re
import sys

ACCESS = re.compile(r"^\s+(Write|Read|Previous write|Previous read|Atomic write|Atomic read)\b")
folder = pathlib.Path(sys.argv[1])
control = "--positive-control" in sys.argv[2:]
reports = []
for path in sorted(folder.glob("tsan*")):
    reports += [part for part in path.read_text(errors="replace").split("WARNING: ThreadSanitizer:")[1:]]
in_extension = []
for report in reports:
    lines = report.splitlines()
    tops = [lines[at + 1] for at, line in enumerate(lines[:-1]) if ACCESS.match(line)]
    if any("libtypescript" in top for top in tops):
        in_extension.append(report)
in_recording = [report for report in in_extension if "language.cpp" in report or "placeholders.cpp" in report]
print(f"ThreadSanitizer: {len(reports)} reports, {len(in_extension)} with an access in the extension, {len(in_recording)} in language.cpp or placeholders.cpp")
for report in in_extension[:3]:
    print("WARNING: ThreadSanitizer:" + report[:3000])
if control:
    sys.exit(0 if in_recording else 1)
sys.exit(1 if in_extension else 0)
