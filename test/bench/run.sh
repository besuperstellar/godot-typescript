#!/bin/sh
set -e
cd "$(dirname "$0")/.."
./require-addon.sh make
./import.sh
"${GODOT:-godot}" --headless --path . res://bench/bench.tscn 2>&1 | grep -v "^Godot Engine"
