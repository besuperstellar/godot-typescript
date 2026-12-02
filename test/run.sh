#!/bin/sh
# The suite passes only when it prints its end line with no failure, so a run that stops early fails; so does the
# editor check. It imports into a new .godot each time, so a crash on a project's first import fails it too.
set -e
cd "$(dirname "$0")"
./require-addon.sh make
rm -rf .godot
./import.sh
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
"${GODOT:-godot}" --headless --path . 2>&1 | tee "$log"
grep -q '^\[typescript-test\] end passed=[0-9]* failed=0$' "$log"
GODOT="${GODOT:-godot}" python3 code_cache/check.py
GODOT="${GODOT:-godot}" threads/run.sh
"${GODOT:-godot}" --headless --editor --path . -- --editor-check 2>&1 | tee "$log"
grep -q '^\[editor-check\] end passed=[0-9]* failed=0$' "$log"
GODOT="${GODOT:-godot}" python3 export/check.py
