#!/bin/sh
# run_tsan.sh [--positive-control]: the threads runner, then 10 stress rounds, then the suite's worker tests
# (res://src/workers/worker-suite.tscn), then the worker WebSocket tests (../websocket/run-websocket-command.ts), then
# the shared-memory bridge tests (../native_bridge_peer/run-native-bridge-command.ts), under ThreadSanitizer; fails on
# any report with an access in the extension or the bridge tests' other extension (tsan_reports.py). Not a CI job: it
# needs Godot built from source.
#   TSAN_GODOT: Godot 4.7.2-stable built with ThreadSanitizer (macOS refuses an instrumented library inside the
#     official Godot.app, whose hardened runtime blocks it):
#     scons platform=macos arch=arm64 target=template_debug use_tsan=yes vulkan=no metal=no disable_path_overrides=no debug_symbols=yes
# It builds the extension with the tsan preset (CMakePresets.json: -fsanitize=thread -DTSAN_ENABLED, which godot-cpp
# needs with the flag) and installs that library into build/addon/, which the test project loads, while it runs; then
# it installs this computer's normal build's library again. Run `make` first.
# --positive-control builds the tsan-control preset, with TYPESCRIPT_TSAN_POSITIVE_CONTROL (the recording path skips
# placeholder_mutex, and both sides of the shared-memory bridge count notifications without a lock), and passes only
# when ThreadSanitizer reports races in language.cpp or placeholders.cpp, in shared_memory_bridge.cpp and in
# native_bridge_peer.cpp: so 0 reports otherwise means the tool is looking, in both extensions.
set -e
cd "$(dirname "$0")"
control=""
[ "$1" = --positive-control ] && control=--positive-control
[ -n "$TSAN_GODOT" ] && [ -x "$TSAN_GODOT" ] || { echo "run_tsan.sh: set TSAN_GODOT to Godot built with use_tsan=yes" >&2; exit 1; }
extension="$(cd ../.. && pwd)"
case "$(uname -s)" in
	Darwin) platform=macos ;;
	*) platform=linux ;;
esac
../require-addon.sh make
preset=tsan
[ -n "$control" ] && preset=tsan-control
# godot-cpp's build rules run Python inside stellar-build's shared source cache; suppress __pycache__/ writes there.
export PYTHONDONTWRITEBYTECODE=1
(cd "$extension" && make --no-print-directory -s node_modules && cmake --preset "$preset" > /dev/null &&
	cmake --build --preset "$preset")
reports="$(mktemp -d)"
# Installing replaces the file rather than rewriting it: macOS kills a process whose loaded library is rewritten.
install_library() {
	cmake --install "$extension/build/intermediate/cmake/$1" --prefix "$extension/build/addon" --component "$platform" > /dev/null
}
trap 'install_library "$platform"; rm -rf "$reports"' EXIT
# Re-import test/ cleanly before TSan runs: make test's editor check leaves deleted scratch paths in declarations.json,
# and TSAN_GODOT is a template binary that cannot run --import.
rm -rf ../.godot
GODOT="$(cd "$extension" && make --no-print-directory -s godot-path)" ../import.sh
install_library "$preset"
export TSAN_OPTIONS="suppressions=$(pwd)/tsan_suppressions.txt log_path=$reports/tsan halt_on_error=0 second_deadlock_stack=1"
status=0
GODOT="$TSAN_GODOT" ./run.sh || status=$?
timeout 1800 "$TSAN_GODOT" --headless --path .. res://threads/probe.tscn -- --mode=warm --case=stress --rounds=10 > "$reports/stress.log" 2>&1 || status=$?
grep -q '^\[threads\] end passed=[0-9]* failed=0$' "$reports/stress.log" || { echo "FAIL threads: 10 stress rounds"; status=1; }
# Worker tests run concurrent V8 worker isolates alongside the main isolate.
timeout 1800 "$TSAN_GODOT" --headless --path .. res://src/workers/worker-suite.tscn > "$reports/workers.log" 2>&1 || status=$?
grep -q '^\[typescript-test\] end passed=[0-9]* failed=0$' "$reports/workers.log" || { echo "FAIL threads: the worker tests"; grep -E '^FAIL' "$reports/workers.log"; status=1; }
# Four workers stream 4 MiB over wss: concurrently with main-thread GC and mid-handshake/mid-stream termination.
GODOT="$TSAN_GODOT" node ../websocket/run-websocket-command.ts > "$reports/websocket.log" 2>&1 || { echo "FAIL threads: the worker WebSocket tests"; grep -E '^(websocket:|FAIL )' "$reports/websocket.log"; status=1; }
# Another extension streams audio frames through a region a worker maps, closes a region the worker still uses,
# notifies a region every 200 µs while its worker is terminated, and notifies a region without sleeping while two
# workers map and unmap it and its slot is reused.
GODOT="$TSAN_GODOT" node ../native_bridge_peer/run-native-bridge-command.ts --build "$preset" > "$reports/native-bridge.log" 2>&1 || { echo "FAIL threads: the shared-memory bridge tests"; grep -E '^(native-bridge:|FAIL )' "$reports/native-bridge.log"; status=1; }
if [ -n "$control" ]; then
	# The control's runs may fail: without the lock its recorded values can be lost. Only its reports count.
	python3 tsan_reports.py "$reports" --positive-control
	exit $?
fi
python3 tsan_reports.py "$reports" || status=$?
exit "$status"
