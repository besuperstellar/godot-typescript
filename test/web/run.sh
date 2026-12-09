#!/bin/sh
# test/web/run.sh [--bench] [res://scene.tscn …]: the test project on the web, from the addon `make PLATFORMS=web`
# installs into build/addon/ (the editor loads this computer's library from it to load the project's scripts and run
# the export plugin; the export takes the web side). Imports with ../import.sh, exports the Web preset of
# test/export_presets.cfg (Extensions Support on, Thread Support off) into build/intermediate/test-exports/web/
# through the addon's checks/godot_export.py and checks the page part (check_export.py). It exports the Web pack
# preset into the same folder, as pack.pck and pack.scripts/, and checks that too (check_export.py --pack); the suite
# downloads and mounts it (../src/packs/mount-probe.ts checkPackOnWeb). Then it exports five refused variants into
# temporary folders, each expected to fail with its guard's "typescript web export:" error and leave no index.html:
# the presets "Web, Thread Support on", "Web, Extensions Support off" and "Web, extension excluded"
# (../export/export_presets.py), and the Web preset with the addon's wasm library moved aside, then with its page
# files moved aside. It serves the export (../../tools/serve_web.py, a free port) and runs each scene in each headless
# browser BROWSERS= names (run_browser.mjs) as index.html?scene=<scene>, each writing
# build/test-results/web/console-<scene's base name>-<browser>.log, and passes when every run ends with a passing end
# line and each suite run skips exactly the checks expected-skips.txt lists for its browser. With no scene it runs the
# suite; --bench runs res://bench/bench.tscn. BROWSERS= is any of chromium, firefox and webkit: by default the suite
# runs in all three, and every other scene in chromium only, since docs/performance.md's numbers are Chrome's.
# GODOT=, CHROME= and TIMEOUT= (seconds per run) as in run_browser.mjs, which finds Firefox and WebKit in
# PLAYWRIGHT_BROWSERS_PATH (the Makefile sets it); SKIP_GUARDS=1 leaves out the refused exports.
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
}
trap cleanup EXIT INT TERM

GODOT="$godot" "$project/import.sh"

rm -rf "$out"
mkdir -p "$out" "$results"
python3 "$addon/checks/godot_export.py" "$godot" --headless --path "$project" --export-release Web "$out/index.html" \
	> "$results/export.log" 2>&1 || { cat "$results/export.log"; echo "run.sh: the web export failed" >&2; exit 1; }
[ -f "$out/index.html" ] || { cat "$results/export.log"; echo "run.sh: the web export wrote no index.html" >&2; exit 1; }
python3 "$web/check_export.py" "$out" "$project"
cp "$out/index.html" "$results/index-before-pack.html"
python3 "$addon/checks/godot_export.py" "$godot" --headless --path "$project" --export-pack "Web pack" "$out/pack.pck" \
	> "$results/export-pack.log" 2>&1 || { cat "$results/export-pack.log"; echo "run.sh: the web pack's export failed" >&2; exit 1; }
python3 "$web/check_export.py" "$out" "$project" --pack pack "$results/index-before-pack.html"

# refused <what> <the error's words> <preset's name>: an export the guards must refuse, with nothing left at its path.
refused() {
	folder="$(mktemp -d)"
	if python3 "$addon/checks/godot_export.py" "$godot" --headless --path "$project" --export-release "$3" "$folder/index.html" > "$folder/export.log" 2>&1; then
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
	refused "Thread Support on" "turn Thread Support off" "Web, Thread Support on"
	refused "Extensions Support off" "turn Extensions Support on" "Web, Extensions Support off"
	mv "$library" "$library.aside"
	refused "the wasm library missing" "is missing: install the extension's web files" Web
	mv "$library.aside" "$library"
	mv "$page_file" "$page_file.aside"
	refused "the page files missing" "are missing beside .*: install the extension's web files" Web
	mv "$page_file.aside" "$page_file"
	refused "the extension excluded" "stop excluding it" "Web, extension excluded"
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

# expected_skips <browser>: expected-skips.txt's checks for a run in <browser>. Only Chromium's runs give the page a
# collector, so the [needs gc] checks are expected in every other browser, and in Chromium's runs the lines without it.
expected_skips() {
	if [ "$1" = chromium ]; then
		grep -v -e '^#' -e '^\[needs gc\] ' "$web/expected-skips.txt"
	else
		grep -v '^#' "$web/expected-skips.txt" | sed 's/^\[needs gc\] //'
	fi
}

failed=""
for scene in $scenes; do
	name="$(basename "$scene" .tscn)"
	if [ -n "$BROWSERS" ]; then
		browsers="$BROWSERS"
	elif [ "$scene" = "res://suite.tscn" ]; then
		browsers="chromium firefox webkit"
	else
		browsers="chromium"
	fi
	for browser in $browsers; do
		log="$results/console-$name-$browser.log"
		echo "run.sh: $scene in headless $browser"
		run_failed=""
		node "$web/run_browser.mjs" "$browser" "http://127.0.0.1:$port/index.html?scene=$scene" "$log" > /dev/null \
			|| run_failed=1
		grep -E '^FAIL|^\[typescript-test\] end|^\[typescript loader\]' "$log" || true
		grep '^\[typescript-test\] skipped:' "$log" || true
		if [ "$scene" = "res://suite.tscn" ]; then
			sed -n 's/^\[typescript-test\] skipped: //p' "$log" | sort > "$results/skipped-$browser.txt"
			expected_skips "$browser" | sort > "$results/expected-skips-$browser.txt"
			if ! diff "$results/expected-skips-$browser.txt" "$results/skipped-$browser.txt"; then
				echo "run.sh: the suite's skipped checks in $browser differ from test/web/expected-skips.txt (< expected, > skipped)" >&2
				run_failed=1
			fi
		fi
		[ -z "$run_failed" ] || failed="$failed $scene($browser)"
	done
done
[ -z "$failed" ] || { echo "run.sh: failed:$failed (logs in $results)" >&2; exit 1; }
echo "run.sh: passed:$scenes"
