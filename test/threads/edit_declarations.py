"""Edits the test project's declarations file for the threads runner (run.sh): `missing-and-stale` removes
threaded-undeclared.ts's entry and changes threaded-stale.ts's source hash; `other-layer` changes the layer hash, as a
file written by another build of the extension would have."""

import json
import sys

path, edit = sys.argv[1], sys.argv[2]
with open(path) as file:
    data = json.load(file)
if edit == "missing-and-stale":
    data["scripts"].pop("res://src/threads/threaded-undeclared.ts", None)
    data["scripts"]["res://src/threads/threaded-stale.ts"]["sources"]["res://src/threads/threaded-stale.ts"] = "0" * 64
elif edit == "other-layer":
    data["layer"] = "another build"
else:
    sys.exit(f"edit_declarations.py: no edit named {edit}")
with open(path, "w") as file:
    json.dump(data, file, separators=(",", ":"), sort_keys=True)
