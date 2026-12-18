"""Parses ThreadSanitizer logs (run_tsan.sh's log_path) and counts total reports and reports with any stack frame in
libtypescript or libnative_bridge_peer (catching races inside Godot or V8 triggered from extension or worker threads).
Under --positive-control, exits 0 only when reports hit language.cpp or placeholders.cpp and top frames hit both
shared_memory_bridge.cpp and native_bridge_peer.cpp; otherwise exits 0 only when zero reports touch either extension."""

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
# Top frame (#0) of each access stack in reports touching either extension.
accesses = []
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
    if any("libtypescript" in frame or "libnative_bridge_peer" in frame for frame in frames):
        in_extension.append(report)
        accesses.append([frame for frame in frames if frame.lstrip().startswith("#0 ")])
in_recording = [report for report in in_extension if "language.cpp" in report or "placeholders.cpp" in report]
in_bridge = [tops for tops in accesses if any("shared_memory_bridge.cpp" in top for top in tops)]
in_peer = [tops for tops in accesses if any("native_bridge_peer.cpp" in top for top in tops)]
print(f"ThreadSanitizer: {len(reports)} reports, {len(in_extension)} with an access in the extension, {len(in_recording)} in language.cpp or placeholders.cpp, {len(in_bridge)} in shared_memory_bridge.cpp, {len(in_peer)} in native_bridge_peer.cpp")
for report in in_extension[:3]:
    print("WARNING: ThreadSanitizer:" + report[:3000])
if control:
    sys.exit(0 if in_recording and in_bridge and in_peer else 1)
sys.exit(1 if in_extension else 0)
