#!/bin/sh
# The suite passes only when it prints its end line with no failure, so a run that stops early fails; so does the
# editor check, which also fails when the test project's TypeScript plugin's lines are missing or its exit is unclean
# (export/run-logs-command.ts check-ts-plugin). It imports into a new .godot each time, so a crash on a project's
# first import fails it too.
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
GODOT="${GODOT:-godot}" node websocket/run-websocket-command.ts
GODOT="${GODOT:-godot}" node native_bridge_peer/run-native-bridge-command.ts
"${GODOT:-godot}" --headless --editor --path . -- --editor-check 2>&1 | tee "$log"
grep -q '^\[editor-check\] end passed=[0-9]* failed=0$' "$log"
node export/run-logs-command.ts check-ts-plugin "$log"
GODOT="${GODOT:-godot}" node export/check-command.ts
