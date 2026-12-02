#!/bin/sh
# test/web/run.sh [--bench] [res://scene.tscn …]: the test project on the web, from the addon `make PLATFORMS=web`
# installs into build/addon/ (the editor loads this computer's library from it to load the project's scripts and run
# the export plugin; the export takes the web side). Writes test/export_presets.cfg (../export/export_presets.py:
# every export's presets, the same file for every runner; this exports its Web preset, Extensions Support on, Thread
# Support off), imports with ../import.sh, exports into build/intermediate/test-exports/web/ through the addon's
# checks/godot_export.py and checks the page part (check_export.py). Then it exports five refused variants into
# temporary folders, each expected to fail with its guard's "typescript web export:" error and leave no index.html:
# Thread Support on, Extensions Support off, the addon's wasm library moved aside, its page files moved aside,
# typescript.gdextension excluded. It serves the export (../../tools/serve_web.py, a free port) and runs each scene in
# headless Chrome (run_chrome.mjs) as index.html?scene=<scene>, each writing
# build/test-results/web/console-<scene's base name>.log, and passes when every scene ends with a passing end line and
# the suite skips exactly the checks expected-skips.txt lists. With no scene it runs the suite; --bench runs
# res://bench/bench.tscn. GODOT=, CHROME= and TIMEOUT= (seconds per scene) as in run_chrome.mjs; SKIP_GUARDS=1 leaves
# out the refused exports.
set -e
cd "$(dirname "$0")"
web="$(pwd)"
project="$(cd .. && pwd)"
extension="$(cd ../.. && pwd)"
godot="${GODOT:-godot}"
scenes=""
for argument in "$@"; do
	case "$argument" in
		--bench) scenes="$scenes res://bench/bench.tscn" ;;
		res://*) scenes="$scenes $argument" ;;
		*) echo "usage: run.sh [--bench] [res://scene.tscn …]" >&2; exit 2 ;;
	esac
done
[ -n "$scenes" ] || scenes="res://suite.tscn"

addon="$extension/build/addon"
"$project/require-addon.sh" "make PLATFORMS=web" bin/libtypescript.web.wasm32.wasm bin/web/page.js bin/web/godot.js
out="$extension/build/intermediate/test-exports/web"
results="$extension/build/test-results/web"
library="$addon/bin/libtypescript.web.wasm32.wasm"
page_file="$addon/bin/web/page.js"
server=""
cleanup() {
	[ -z "$server" ] || kill "$server" 2>/dev/null || true
	[ ! -f "$library.aside" ] || mv -f "$library.aside" "$library"
	[ ! -f "$page_file.aside" ] || mv -f "$page_file.aside" "$page_file"
	if [ -n "$preset" ] && [ "$(cat "$project/export_presets.cfg" 2>/dev/null)" != "$preset" ]; then printf '%s\n' "$preset" > "$project/export_presets.cfg"; fi
}
trap cleanup EXIT INT TERM

# The presets, written only when they differ; the refused exports below change a copy of them and put them back.
python3 "$project/export/export_presets.py" write
preset="$(cat "$project/export_presets.cfg")"
GODOT="$godot" "$project/import.sh"

rm -rf "$out"
mkdir -p "$out" "$results"
python3 "$addon/checks/godot_export.py" "$godot" --headless --path "$project" --export-release Web "$out/index.html" \
	> "$results/export.log" 2>&1 || { cat "$results/export.log"; echo "run.sh: the web export failed" >&2; exit 1; }
[ -f "$out/index.html" ] || { cat "$results/export.log"; echo "run.sh: the web export wrote no index.html" >&2; exit 1; }
python3 "$web/check_export.py" "$out" "$project"

# refused <what> <the error's words> <preset>: an export the guards must refuse, with nothing left at its path.
refused() {
	printf '%s\n' "$3" > "$project/export_presets.cfg"
	folder="$(mktemp -d)"
	if python3 "$addon/checks/godot_export.py" "$godot" --headless --path "$project" --export-release Web "$folder/index.html" > "$folder/export.log" 2>&1; then
		cat "$folder/export.log"; echo "run.sh: an export with $1 succeeded" >&2; exit 1
	fi
	# Godot checks its export templates before any export plugin runs: a missing template refuses the export first.
	if grep -q "No export template found" "$folder/export.log"; then
		cat "$folder/export.log"; echo "run.sh: Godot refused the export with $1 before its guard ran: install the template named above" >&2; exit 1
	fi
	grep -q "typescript web export: .*$2" "$folder/export.log" || { cat "$folder/export.log"; echo "run.sh: an export with $1 did not name its guard ($2)" >&2; exit 1; }
	[ ! -f "$folder/index.html" ] || { echo "run.sh: an export with $1 left index.html" >&2; exit 1; }
	rm -rf "$folder"
	echo "ok web export: refused with $1"
}
if [ -z "$SKIP_GUARDS" ]; then
	refused "Thread Support on" "turn Thread Support off" "$(printf '%s\n' "$preset" | sed 's#variant/thread_support=false#variant/thread_support=true#')"
	refused "Extensions Support off" "turn Extensions Support on" "$(printf '%s\n' "$preset" | sed 's#variant/extensions_support=true#variant/extensions_support=false#')"
	mv "$library" "$library.aside"
	refused "the wasm library missing" "is missing: install the extension's web files" "$preset"
	mv "$library.aside" "$library"
	mv "$page_file" "$page_file.aside"
	refused "the page files missing" "are missing beside .*: install the extension's web files" "$preset"
	mv "$page_file.aside" "$page_file"
	refused "the extension excluded" "stop excluding it" "$(printf '%s\n' "$preset" | sed 's#^exclude_filter="\(.*\)"#exclude_filter="\1, addons/typescript/typescript.gdextension"#')"
	printf '%s\n' "$preset" > "$project/export_presets.cfg"
fi

python3 "$extension/tools/serve_web.py" "$out" 0 > "$out/serve.out" 2> "$out/serve.log" &
server=$!
port=""
for _ in $(seq 1 50); do
	port="$(sed -n 's#.*http://127\.0\.0\.1:\([0-9]*\).*#\1#p' "$out/serve.out" | head -n 1)"
	[ -n "$port" ] && break
	sleep 0.1
done
[ -n "$port" ] || { echo "run.sh: serve_web.py did not start" >&2; exit 1; }

failed=""
for scene in $scenes; do
	name="$(basename "$scene" .tscn)"
	echo "run.sh: $scene in headless Chrome"
	node "$web/run_chrome.mjs" "http://127.0.0.1:$port/index.html?scene=$scene" "$results/console-$name.log" > /dev/null \
		|| failed="$failed $scene"
	grep -E '^FAIL|^\[typescript-test\] end|^\[typescript loader\]' "$results/console-$name.log" || true
	grep '^\[typescript-test\] skipped:' "$results/console-$name.log" || true
	if [ "$scene" = "res://suite.tscn" ]; then
		sed -n 's/^\[typescript-test\] skipped: //p' "$results/console-$name.log" | sort > "$results/skipped.txt"
		grep -v '^#' "$web/expected-skips.txt" | sort > "$results/expected-skips.txt"
		if ! diff "$results/expected-skips.txt" "$results/skipped.txt"; then
			echo "run.sh: the suite's skipped checks differ from test/web/expected-skips.txt (< expected, > skipped)" >&2
			failed="$failed $scene"
		fi
	fi
done
[ -z "$failed" ] || { echo "run.sh: failed:$failed (logs in $results)" >&2; exit 1; }
echo "run.sh: passed:$scenes"
