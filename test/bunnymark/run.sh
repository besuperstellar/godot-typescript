#!/bin/sh
# BunnyMark on this computer, one process per language and mode, in a 1920×1080 GL Compatibility window (HEADLESS=1:
# the dummy renderer); each run writes <language>-<mode>.json and .log into OUT, and report.py reads them.
set -e
cd "$(dirname "$0")/.."
ROOT="$(cd .. && pwd)"
OUT="${OUT:-$ROOT/build/test-results/bunnymark}"
DURATION="${DURATION:-300}"
WARMUP="${WARMUP:-5}"
COUNT="${COUNT:-10000}"
MODES="${MODES:-per-node manager}"
LANGUAGES="${LANGUAGES:-gdscript typescript}"
ANIMATIONS="${ANIMATIONS:-all}"
SCREENSHOT="${SCREENSHOT:-300}"
HEADLESS="${HEADLESS:-0}"
HUD="${HUD:-1}"
V8_FLAGS="${V8_FLAGS:-}"
if [ "$HEADLESS" = 1 ]; then
	DISPLAY_FLAGS="--headless"
else
	DISPLAY_FLAGS="--rendering-method gl_compatibility --rendering-driver opengl3 --resolution 1920x1080 --position 0,0"
fi
AWAKE=""
if command -v caffeinate > /dev/null; then
	AWAKE="caffeinate -dims"
fi
./require-addon.sh make
./import.sh
mkdir -p "$OUT"
for mode in $MODES; do
	for language in $LANGUAGES; do
		rm -f "$OUT/$language-$mode.json" "$OUT/$language-$mode.png"
		$AWAKE "${GODOT:-godot}" $DISPLAY_FLAGS --path . res://bunnymark/bunnymark.tscn -- \
			--language="$language" --mode="$mode" --count="$COUNT" --duration="$DURATION" --warmup="$WARMUP" \
			--animations="$ANIMATIONS" --screenshot="$SCREENSHOT" --hud="$HUD" --out="$OUT" \
			${V8_FLAGS:+"--v8-flags=$V8_FLAGS"} > "$OUT/$language-$mode.log" 2>&1 || true
		grep BUNNYMARK "$OUT/$language-$mode.log" || { echo "bunnymark: $language $mode did not finish, see $OUT/$language-$mode.log" >&2; exit 1; }
	done
done
python3 bunnymark/report.py "$OUT" > "$OUT/report.md"
cat "$OUT/report.md"
