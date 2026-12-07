#pragma once

#include <string>
#include <utility>
#include <vector>

#include "extension_files.h"
#include "import_rewrites.h"

// How a web export writes its modules as files the page imports: a main build's in scripts/ beside index.html
// (web_export.h), a pack's in <pack>.scripts/ beside the .pck. Std only, so the host tests (test/native/) run it.
namespace godot {

// "<pack>.scripts": the folder beside a pack's .pck that holds its modules.
std::string web_pack_scripts_folder(const std::string& pack);
// The file of the module at res_path in `folder`: res://a/b.ts in scripts is scripts/a/b.ts.
std::string web_module_file(const std::string& folder, const std::string& res_path);
// A module as the page runs it: the line at its end imports the module by `self_specifier` and registers its namespace
// with the page under its res:// `path` as its evaluation ends, so page.js's registry holds exactly the modules the
// browser evaluated, at start, through evaluate_ahead, as another's static import or through import(). Appended, so no
// line or column of the module moves.
std::string registering_module(const std::string& path, const std::string& self_specifier, const std::string& javascript);

struct WebPackModule {
	std::string path;                           // res://
	std::string javascript;                     // what the browser runs: the stripped module
	std::vector<jsb::PackModuleImport> imports; // its static imports, resolved from `path`
};
struct WebPackGathered {
	std::string name; // the pack's: its .pck's file name without the extension
	std::vector<WebPackModule> modules;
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

}
