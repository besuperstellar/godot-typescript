#!/bin/sh
set -e
cd "$(dirname "$0")/.."
./require-addon.sh make
./import.sh
node debugger/run.mjs "$@"
