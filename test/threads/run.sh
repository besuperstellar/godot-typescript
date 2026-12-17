#!/bin/sh
# The threads runner: background loads of scripted resources, worker threads, and their set-up on the main thread,
# each case in a fresh Godot process (a cold mode needs a process with no JavaScript before its load). Every run
# must end with its end line and no failure, and every ERROR line must follow an "[expected error]" announcement.
# ROUNDS=<n> repeats the matrix. Run from test/run.sh, after the project is imported.
set -e
cd "$(dirname "$0")"
GODOT="${GODOT:-godot}"
ROUNDS="${ROUNDS:-1}"
mkdir -p generated
for count in 200 2000; do
	python3 - "$count" > "generated/many-$count.tscn" <<'EOF'
import sys
count = int(sys.argv[1])
print('[gd_scene format=3]\n')
print('[ext_resource type="Script" path="res://src/threads/threaded-data.ts" id="1"]\n')
for at in range(count):
    print(f'[sub_resource type="Resource" id="m{at}"]\nscript = ExtResource("1")\nvalue = {at}\nlabel = "m{at}"\n')
items = ", ".join(f'SubResource("m{at}")' for at in range(count))
print(f'[node name="Many" type="Node"]\nmetadata/items = [{items}]')
EOF
done
# The project's import (test/import.sh) ran before the scenes were written: import them.
"$GODOT" --headless --path .. --import > /dev/null 2>&1 || true
# The declarations file test/import.sh wrote, with threaded-undeclared.ts's entry removed and threaded-stale.ts's
# source hash changed; stale-layer runs with a copy whose layer hash differs.
declarations=../.godot/typescript/declarations.json
cp "$declarations" generated/declarations-written.json
python3 edit_declarations.py "$declarations" missing-and-stale
cp "$declarations" generated/declarations.json

log="$(mktemp)"
# The project is left with the file as test/import.sh wrote it.
trap 'rm -f "$log"; cp generated/declarations-written.json "$declarations"' EXIT
failures=0
# Every case takes under a second, on CI and on a Mac. 60 s leaves a wide margin for a loaded machine, and ends a hung
# case well within CI's job time limit.
case_timeout=60
run() {
	mode="$1"
	case="$2"
	shift 2
	status=0
	timeout "$case_timeout" "$GODOT" --headless --path .. res://threads/probe.tscn -- --mode="$mode" --case="$case" "$@" > "$log" 2>&1 || status=$?
	if [ "$status" -ne 0 ] || ! grep -q '^\[threads\] end passed=[0-9]* failed=0$' "$log"; then
		if [ "$status" -eq 124 ]; then
			echo "FAIL threads: $mode $case (timed out after $case_timeout s, exit status 124)"
		else
			echo "FAIL threads: $mode $case (exit status $status)"
		fi
		grep -E '^\[threads\] FAIL|ERROR|signal|Abort|crash' "$log" | head -20
		echo "the last lines of its output:"
		tail -n 20 "$log" | sed 's/^/  /'
		failures=$((failures + 1))
		return
	fi
	# Every ERROR line must follow an [expected error] announcement, except expected exit/compile errors below.
	# default-cycle and stress retain the cyclic looped.tres <-> script pair at exit; agreement compiles every script,
	# including intentional error fixtures and editor-plugin scripts (template builds like TSAN_GODOT lack Editor*Plugin).
	allowed='^$'
	case "$case" in
		default-cycle | stress) allowed='^ERROR: 2 resources still in use at exit' ;;
		agreement) allowed="missing\.tres|names no method of the class|Tool buttons can only be used in tool scripts|uses top-level await|^ERROR: 2 resources still in use at exit|^ERROR: Cannot get class 'Editor(Export)?Plugin'\." ;;
	esac
	unannounced="$(grep -Ev "$allowed" "$log" | awk '/^\[expected error\]/ { announced = 1; next } /^ERROR:/ { if (!announced) print; announced = 0 }')"
	if [ -n "$unannounced" ]; then
		echo "FAIL threads: $mode $case: an ERROR nobody announced"
		echo "$unannounced" | head -10
		failures=$((failures + 1))
		return
	fi
	if [ "$case" = quit ] && ! grep -q '^\[threads\] quit callback ran$' "$log"; then
		echo "FAIL threads: $mode $case: the promise callback queued at quit did not run"
		failures=$((failures + 1))
		return
	fi
	echo "ok threads: $mode $case ($(grep -c '^\[threads\] ok' "$log") checks)"
}

round=0
while [ "$round" -lt "$ROUNDS" ]; do
	round=$((round + 1))
	for mode in cold cold-sub; do
		for case in nested default-cycle many; do run "$mode" "$case"; done
	done
	for case in undeclared stale; do run cold "$case"; done
	python3 edit_declarations.py "$declarations" other-layer
	run cold stale-layer
	cp generated/declarations-written.json "$declarations"
	run file agreement
	cp generated/declarations.json "$declarations"
	run first first-compile
	for mode in warm warm-sub; do
		for case in nested dynamic joined many default-cycle; do run "$mode" "$case"; done
	done
	# Not with sub-threads: there Godot 4.7.2 fails a deep cache-ignoring load's dependencies, with GDScript too.
	for case in ignore-cache worker early stress quit; do run warm "$case"; done
	run warm many --count=2000
	for case in nested many; do run gd "$case"; done
	run sync nested
done
if [ "$failures" -gt 0 ]; then
	echo "threads: $failures failed"
	exit 1
fi
echo "threads: all passed"
