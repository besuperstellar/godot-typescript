#!/bin/sh
# tools/install-emscripten.sh: installs and activates the Emscripten the web build needs into
# $TYPESCRIPT_CACHE_DIR/emsdk, once per machine; does nothing when it is there. Then `. "$EMSDK/emsdk_env.sh"`, with
# EMSDK that folder, sets up the shell for the web preset. The Makefile exports TYPESCRIPT_CACHE_DIR.
set -e
# A side module must match the main module's glue and ABI: the version Godot's web templates print
# ("Build configuration: Emscripten 4.0.20").
emscripten=4.0.20
[ -n "$TYPESCRIPT_CACHE_DIR" ] || { echo "install-emscripten.sh: set TYPESCRIPT_CACHE_DIR (the Makefile does)" >&2; exit 1; }
emsdk="$TYPESCRIPT_CACHE_DIR/emsdk"
if [ ! -x "$emsdk/emsdk" ]; then
	echo "Installing Emscripten $emscripten into $emsdk (once per machine)"
	mkdir -p "$(dirname "$emsdk")"
	git clone --quiet https://github.com/emscripten-core/emsdk.git "$emsdk"
fi
if [ "$(cat "$emsdk/upstream/emscripten/emscripten-version.txt" 2>/dev/null)" != "\"$emscripten\"" ]; then
	echo "Installing Emscripten $emscripten into $emsdk"
	"$emsdk/emsdk" install "$emscripten"
	"$emsdk/emsdk" activate "$emscripten"
fi
