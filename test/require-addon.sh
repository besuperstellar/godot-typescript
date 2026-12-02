#!/bin/sh
# test/require-addon.sh <make target> [<path>...]: exits 1, naming the make target that installs it, unless
# build/addon/ (the test project's addons/typescript) holds typescript.gdextension, this computer's library and each
# <path>. The scripts here build nothing.
addon="$(cd "$(dirname "$0")/.." && pwd)/build/addon"
target="$1"
shift
case "$(uname -s)" in
	Darwin) library=bin/libtypescript.macos.arm64.dylib ;;
	*) library=bin/libtypescript.linux.x64.so ;;
esac
for path in typescript.gdextension "$library" "$@"; do
	[ -f "$addon/$path" ] || { echo "no build/addon/$path: $target installs it" >&2; exit 1; }
done
