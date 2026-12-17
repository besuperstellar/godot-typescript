#!/bin/sh
# BunnyMark on an Android device (DEVICE=usb, emulator or a serial number), one run per language and mode through
# android/run-on-android-command.ts, which pulls each run's JSON and screenshot into OUT; report.py reads them.
# V8_FLAGS= passes V8 flags as the runtime's --v8-flags= argument, without exporting the app again.
set -e
cd "$(dirname "$0")/.."
ROOT="$(cd .. && pwd)"
OUT="${OUT:-$ROOT/build/test-results/bunnymark-android}"
DEVICE="${DEVICE:-usb}"
DURATION="${DURATION:-300}"
WARMUP="${WARMUP:-5}"
COUNT="${COUNT:-10000}"
MODES="${MODES:-per-node manager}"
LANGUAGES="${LANGUAGES:-gdscript typescript}"
ANIMATIONS="${ANIMATIONS:-all}"
SCREENSHOT="${SCREENSHOT:-300}"
HUD="${HUD:-1}"
V8_FLAGS="${V8_FLAGS:-}"
mkdir -p "$OUT"
for mode in $MODES; do
	for language in $LANGUAGES; do
		rm -f "$OUT/$language-$mode.json" "$OUT/$language-$mode.png"
		node android/run-on-android-command.ts --device "$DEVICE" --scene res://bunnymark/bunnymark.tscn \
			--pull "bunnymark/$language-$mode.json" --pull "bunnymark/$language-$mode.png" --pull-to "$OUT" -- \
			--language="$language" --mode="$mode" --count="$COUNT" --duration="$DURATION" --warmup="$WARMUP" \
			--animations="$ANIMATIONS" --screenshot="$SCREENSHOT" --hud="$HUD" --out=user://bunnymark \
			${V8_FLAGS:+"--v8-flags=$V8_FLAGS"} > "$OUT/$language-$mode.log" 2>&1 || true
		grep BUNNYMARK "$OUT/$language-$mode.log" || { echo "bunnymark: $language $mode did not finish, see $OUT/$language-$mode.log" >&2; exit 1; }
		[ -f "$OUT/$language-$mode.json" ] || { echo "bunnymark: no $language-$mode.json from the device, see $OUT/$language-$mode.log" >&2; exit 1; }
	done
done
python3 bunnymark/report.py "$OUT" > "$OUT/report.md"
cat "$OUT/report.md"
