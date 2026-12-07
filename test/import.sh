#!/bin/sh
# Imports the test project, then writes its declarations file (res://.godot/typescript/declarations.json) with the
# headless writer, and fails when either fails or exits uncleanly (export/run_logs.py check-editor-exit). Godot 4.7
# crashes on exit from an --import that is the first run to find the extension (../docs/contributing.md, "Godot
# 4.7.2's first-import crash"), so the extension goes into .godot/extension_list.cfg first, as Godot writes it after a
# run.
set -e
cd "$(dirname "$0")"
mkdir -p .godot
[ -f .godot/extension_list.cfg ] || echo "res://addons/typescript/typescript.gdextension" > .godot/extension_list.cfg
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
"${GODOT:-godot}" --headless --path . --import > "$log" 2>&1 || { cat "$log"; echo "import.sh: Godot's import failed" >&2; exit 1; }
python3 export/run_logs.py check-editor-exit "$log" > /dev/null || { cat "$log"; echo "import.sh: the import's exit was unclean" >&2; exit 1; }
"${GODOT:-godot}" --headless --editor --path . -- --write-declarations > "$log" 2>&1 || { cat "$log"; echo "import.sh: the declarations writer failed" >&2; exit 1; }
python3 export/run_logs.py check-editor-exit "$log" > /dev/null || { cat "$log"; echo "import.sh: the declarations writer's exit was unclean" >&2; exit 1; }
