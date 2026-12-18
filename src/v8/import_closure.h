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
	std::vector<ImportedModule> modules; // to strip and add: the roots, then the modules reached, in the order reached
	std::vector<ImportedModule> missing; // each module whose file doesn't exist
};
// What an export adds for the modules Godot hands it (roots): each, and every script each imports statically, through
// any number of imports. The export reads the files itself, since Godot's cached dependencies are stale after an
// upgrade and for files changed outside the editor.
//   imports_of(path): the module's imported scripts, or nothing when its file doesn't exist.
//   provided_elsewhere(path): whether an imported module needn't be carried, which is then neither added nor followed.
//     A main build's preset excludes it; a pack's main build has it.
//   added: the modules an earlier call returned, which are neither returned nor read again.
// Std only, so the host tests (test/native/) run it.
ImportClosure import_closure(const std::vector<std::string>& roots,
		const std::function<std::optional<std::vector<std::string>>(const std::string&)>& imports_of,
		const std::function<bool(const std::string&)>& provided_elsewhere, const std::set<std::string>& added);

// Non-type static import scanned from a module in a worker's graph.
struct WorkerModuleImport {
	std::string specifier;
	std::string target;  // resolved res:// .ts path, or "" when unmapped or non-.ts (such as "godot" or .js)
	bool worker = false; // true when `target` is a .worker.ts module
};
struct RefusedWorkerImport {
	std::vector<std::string> chain; // import path from the entry .worker.ts to the module with the forbidden import
	std::string imported;           // "godot", or the .worker.ts path imported by `chain.back()`
};
struct WorkerClosure {
	std::vector<std::string> modules;           // existing modules in breadth-first discovery order, starting at `worker`
	std::optional<RefusedWorkerImport> refused; // shortest-path import of "godot" or of another .worker.ts, if any
};
// Walks static imports breadth-first from `worker` (`imports_of` returns nullopt when a file is missing). Uses std
// types only so test/native/ exercises it directly.
WorkerClosure worker_closure(const std::string& worker, const std::function<std::optional<std::vector<WorkerModuleImport>>(const std::string&)>& imports_of);
// Formats `refused` as "res://w.worker.ts imports res://a.ts, which imports 'godot': ..." with the fix.
std::string refused_worker_import_text(const RefusedWorkerImport& refused);

}
