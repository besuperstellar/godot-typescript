#pragma once

#include <map>
#include <string>
#include <utility>
#include <vector>

#include "extension_files.h"
#include "import_rewrites.h"

// Pure planners for web module files: scripts/ beside index.html for main builds (web_export.h) and <pack>.scripts/
// beside .pck files for packs. Because browser Workers do not inherit the page's import map, worker closures are
// emitted separately into workers/ and <pack>.workers/ with relative imports. Std-only for test/native/.
namespace godot {

// "<pack>.scripts": the folder beside a pack's .pck that holds its modules.
std::string web_pack_scripts_folder(const std::string& pack);
// Returns "<pack>.workers", the folder beside <pack>.pck holding its worker module closures.
std::string web_pack_workers_folder(const std::string& pack);
// Filename ("worker.js") for the copy of typescript/worker.js placed inside <pack>.workers/; cannot collide with
// stripped modules because their filenames end in .ts.
extern const char* const WEB_PACK_WORKER_HOOK;
// The file of the module at res_path in `folder`: res://a/b.ts in scripts is scripts/a/b.ts.
std::string web_module_file(const std::string& folder, const std::string& res_path);
// A module as the page runs it: the line at its end imports the module by `self_specifier` and registers its namespace
// with the page under its res:// `path` as its evaluation ends, so page.js's registry holds exactly the modules the
// browser evaluated, at start, through evaluate_ahead, as another's static import or through import(). Appended, so no
// line or column of the module moves.
std::string registering_module(const std::string& path, const std::string& self_specifier, const std::string& javascript);
// Returns a single-line stub placed in scripts/ (or <pack>.scripts/) for a .worker.ts path; importing it on the main
// thread throws the same TypeError as a native import.
std::string worker_module_stub(const std::string& path);

struct WebPackModule {
	std::string path;                           // res://
	std::string javascript;                     // what the browser runs: the stripped module
	std::vector<jsb::PackModuleImport> imports; // its static imports, resolved from `path`
};
struct WebPackGathered {
	std::string name; // the pack's: its .pck's file name without the extension
	std::vector<WebPackModule> modules;
	std::vector<std::string> workers; // pack .worker.ts res:// paths, emitted as stubs in <pack>.scripts/
};
struct WebPackPlan {
	std::vector<std::string> errors; // each "typescript web export: <problem>: <fix>"
	// Paths relative to the .pck's folder: each module in <pack>.scripts/, and its .gdignore. None for a pack with no
	// module, and none when there are errors.
	std::vector<std::pair<std::string, std::string>> files;
};
// A web pack's files beside its .pck. Each module's imports are edited by plan_pack_import_edits, and its registration
// line imports it by its own file name, so the pack's modules run from any URL its game serves them at, sharing the
// main build's modules. An import of a module neither the pack nor its main build (main_build_fingerprints) has is an
// error, since the page could resolve it to nothing.
WebPackPlan web_pack_plan(const WebPackGathered& gathered, const jsb::ModuleFingerprints& main_build_fingerprints);

struct WebWorkersPlan {
	std::vector<std::string> errors; // each "typescript web export: <problem>: <fix>"
	// Relative to the export folder: rewritten worker-closure modules plus .gdignore; empty when `workers` is empty or
	// `errors` is non-empty.
	std::vector<std::pair<std::string, std::string>> files;
};
// Plans the worker tree under `folder` for `workers` and their transitive static imports in `modules` (keyed by
// res:// path). Rewrites module imports to relative paths so browser Workers need no import map, and appends an
// import of `hook` (relative to the export folder) at the bottom of each worker entry so line numbers stay intact.
// Fails if any worker closure reaches "godot", another .worker.ts, or a module missing from `modules`.
WebWorkersPlan web_workers_plan(const std::string& folder, const std::string& hook, const std::vector<WebPackModule>& workers,
		const std::map<std::string, WebPackModule>& modules);

}
