#!/bin/sh
# The walk of the load bindings, timed (docs/performance.md, "Threads"): the 200- and 2,000-resource scenes, 5 runs
# each, warm (scripts compiled first) for the walk and the set-ups, cold for reading the declarations file. Prints
# the median of each; a warning when the walk alone for 2,000 exceeds 1 ms. Timing is not a pass/fail here: the
# machine may be busy. Run after test/threads/run.sh, which writes the scenes.
set -e
cd "$(dirname "$0")"
GODOT="${GODOT:-godot}"
[ -f generated/many-2000.tscn ] || { echo "bench.sh: run test/threads/run.sh first, which writes the scenes" >&2; exit 1; }
for mode in warm cold; do
	for count in 200 2000; do
		runs=""
		for run in 1 2 3 4 5; do
			line="$(timeout 600 "$GODOT" --headless --path .. res://threads/probe.tscn -- --mode="$mode" --case=bench --count="$count" 2>&1 | grep '^\[threads\] bench ' || true)"
			[ -n "$line" ] || { echo "bench.sh: $mode $count run $run printed no bench line" >&2; exit 1; }
			runs="$runs$line
"
		done
		printf '%s' "$runs" | python3 bench_summary.py "$mode"
	done
done
