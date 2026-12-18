"""Parses ThreadSanitizer logs (run_tsan.sh's log_path) and counts total reports and reports with any stack frame in
libtypescript (catching races inside Godot or V8 triggered from extension or worker threads). Exits 0 under
--positive-control only when a report touches language.cpp or placeholders.cpp, and otherwise only when zero reports
touch libtypescript."""

import pathlib
import re
import sys

ACCESS = re.compile(r"^\s+(Write|Read|Previous write|Previous read|Atomic write|Atomic read)\b")
FRAME = re.compile(r"^\s+#\d+ ")
folder = pathlib.Path(sys.argv[1])
control = "--positive-control" in sys.argv[2:]
reports = []
for path in sorted(folder.glob("tsan*")):
    reports += [part for part in path.read_text(errors="replace").split("WARNING: ThreadSanitizer:")[1:]]
in_extension = []
for report in reports:
    lines = report.splitlines()
    frames = []
    for at, line in enumerate(lines):
        if not ACCESS.match(line):
            continue
        for frame in lines[at + 1:]:
            if not FRAME.match(frame):
                break
            frames.append(frame)
    if any("libtypescript" in frame for frame in frames):
        in_extension.append(report)
in_recording = [report for report in in_extension if "language.cpp" in report or "placeholders.cpp" in report]
print(f"ThreadSanitizer: {len(reports)} reports, {len(in_extension)} with an access in the extension, {len(in_recording)} in language.cpp or placeholders.cpp")
for report in in_extension[:3]:
    print("WARNING: ThreadSanitizer:" + report[:3000])
if control:
    sys.exit(0 if in_recording else 1)
sys.exit(1 if in_extension else 0)
