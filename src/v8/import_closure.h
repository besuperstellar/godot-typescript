#pragma once

#include <functional>
#include <optional>
#include <set>
#include <string>
#include <vector>

namespace godot {

struct ImportedModule {
	std::string path;
	std::string importer; // the module that imports it, or empty for a root
};
struct ImportClosure {
	std::vector<std::string> modules;     // to strip and add: the roots, then the modules reached, in the order reached
	std::vector<ImportedModule> missing; // each module whose file doesn't exist
};
// What an export adds for the modules Godot hands it (roots): each, and every script each imports statically, through
// any number of imports. The export reads the files itself, since Godot's cached dependencies are stale after an
// upgrade and for files changed outside the editor.
//   imports_of(path): the module's imported scripts, or nothing when its file doesn't exist.
//   excluded_by_preset(path): whether the preset's exclude filter names an imported module, which is then left out.
//   added: the modules an earlier call returned, which are neither returned nor read again.
// Std only, so the host tests (test/native/) run it.
ImportClosure import_closure(const std::vector<std::string>& roots,
		const std::function<std::optional<std::vector<std::string>>(const std::string&)>& imports_of,
		const std::function<bool(const std::string&)>& excluded_by_preset, const std::set<std::string>& added);

}
