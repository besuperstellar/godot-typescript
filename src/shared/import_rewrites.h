#pragma once

#include <cstddef>
#include <map>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "module_settings.h"

namespace jsb {

// An import of a module, as the module's text holds it, and what it named before the move.
struct ImportBeforeMove {
	size_t literal_begin = 0; // the byte range of the specifier's string literal, quotes included
	size_t literal_end = 0;
	std::string specifier;
	std::string target; // the res:// .ts it resolved to from the module's old path, or empty when it names no .ts
};
// A project .ts, at its path after the move. `old_path` is where it was before, the same path when it didn't move.
struct ModuleBeforeMove {
	std::string path;
	std::string old_path;
	std::string text; // UTF-8
	std::vector<ImportBeforeMove> imports;
};
struct RewrittenModule {
	std::string path;
	std::string text;
};
struct ImportRewrites {
	std::vector<RewrittenModule> modules;            // each module whose text changes, in the order given
	std::map<std::string, std::string> import_names; // each typescript/imports name whose value named a moved file, with its new value
};
// What a move of files (`renames`, each old res:// path to its new one) changes in the project's .ts files. Each import
// whose target moved, or whose own module moved, is written to name the target's new place: a res:// specifier as
// the new path, a relative one relative to the module's new folder. A relative specifier that still names the right
// file is kept as written. A name in typescript/imports is never rewritten; its value is, in `import_names`, keeping
// its res:// or relative form. Planning the rewritten modules again, at their new paths, changes nothing. Std only,
// so the host tests (test/native/) run it.
ImportRewrites plan_import_rewrites(const std::map<std::string, std::string>& renames, const std::vector<ModuleBeforeMove>& modules,
		const ModuleSettings& settings);

// Whether a _rename_dependencies call whose renames are `renames` is one of the FileSystem dock's calls for its latest
// move, whose files_moved pairs are `dock_move`: the dock passes those pairs as the renames, after or before
// plan_import_rewrites has planned that move whole. Such a call must change nothing, since planning a module the plan
// rewrote again, from its old path, names the wrong files.
bool renames_of_dock_move(const std::map<std::string, std::string>& renames, const std::map<std::string, std::string>& dock_move);

// The specifier that names `to` from the module at `from`, both res:// paths: "./x.ts", "../a/x.ts".
std::string relative_specifier(const std::string& from, const std::string& to);

struct SpecifierEdit {
	size_t literal_begin = 0; // a string literal's byte range, quotes included, as ImportBeforeMove gives it
	size_t literal_end = 0;
	std::string specifier;
};
// `text` with each literal replaced by the edit's specifier, quoted with the literal's own quote character. Nothing
// outside the literals changes.
std::string rewrite_import_specifiers(std::string_view text, std::vector<SpecifierEdit> edits);

// A static import of a pack module's JavaScript, resolved from the module's path.
struct PackModuleImport {
	size_t literal_begin = 0; // the byte range of the specifier's string literal, quotes included
	size_t literal_end = 0;
	std::string specifier;
	std::string target; // the res:// .ts it names, or empty when it names none: `godot`, a .js
};
// The edits that make a pack module's imports resolve on the page, where the pack's modules are files in a folder
// beside the .pck and the main build's import map names only the main build's modules, by res:// path and by
// typescript/imports name. An import of a module of the pack (pack_modules), by any specifier, becomes relative to
// `module`. A relative or res:// import of any other module becomes its res:// path. A bare name of another module
// stays, since the map names it, and so does an import of no .ts. A specifier already as wanted gets no edit.
std::vector<SpecifierEdit> plan_pack_import_edits(const std::string& module, const std::vector<PackModuleImport>& imports,
		const std::set<std::string>& pack_modules);

}
