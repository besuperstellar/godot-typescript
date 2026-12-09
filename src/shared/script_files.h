#pragma once

#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

#include <godot_cpp/variant/string.hpp>

#include "import_rewrites.h"
#include "module_patterns.h"
#include "module_settings.h"

namespace jsb {

// module_patterns.h's script_file_kind, for a Godot path.
ScriptFileKind script_file_kind(const godot::String& path, const ModuleSettings& settings);
// A path the loader takes as a script and the module list holds.
bool is_script_path(const godot::String& path, const ModuleSettings& settings);
// Why a path can't be a script, for the new-script dialog and an import of it: a .d.ts, or a .ts the module settings
// leave out. Empty for a script, and for a file of another kind.
godot::String why_not_a_script(const godot::String& path, const ModuleSettings& settings);

// Whether a list of folders (each ending in "/", naming everything under it) and files names `path`, as
// typescript/modules/evaluate_at_start's entries do. src/js/modules.js's evaluate_ahead applies the same rule in
// JavaScript.
bool folders_and_files_name(const std::vector<std::string>& entries, const std::string& path);

// "<path>:<line>:<column>: <message>", lines and columns counted from 1: the form terminals and editors link. Strip
// errors and V8's compile errors both read this way.
godot::String compile_error_text(const godot::String& path, int64_t line, int64_t column, const godot::String& message);

enum class ImportOutcome {
	Script,             // `path` is the res:// .ts it names
	ExcludedTypeScript, // `path` is a .ts the module settings leave out, and `exclusion` says how
	NamedOtherThanByTs, // a relative or res:// path not ending in .ts: a .js, a .d.ts, or no extension
	Unmapped,           // a bare name typescript/imports doesn't map to a path
};
struct ImportResolution {
	ImportOutcome outcome = ImportOutcome::Unmapped;
	godot::String path;        // set for Script and ExcludedTypeScript
	ModuleExclusion exclusion; // set for ExcludedTypeScript
};
// Every import natively, and the web export's import map: a name in typescript/imports (its value read from res://),
// a relative specifier joined to the referrer's folder, or a res:// one.
ImportResolution resolve_import(const godot::String& specifier, const godot::String& referrer, const ModuleSettings& settings);
// Why an import that resolved to no script fails; empty for a Script.
godot::String import_error_text(const ImportResolution& resolution);

// A static import of a module's text (import_scanner.h), resolved from the module's path.
struct ResolvedImport {
	size_t literal_begin = 0; // the byte range of the specifier's string literal, quotes included
	size_t literal_end = 0;
	godot::String specifier;
	ImportResolution resolution;
	bool type_only = false; // `import type` or `export type`, which stripping removes
};
// Any thread, without V8: each static import of `text`, the UTF-8 text of the module at `path`, type-only ones
// included, in source order.
std::vector<ResolvedImport> resolved_imports(std::string_view text, const godot::String& path, const ModuleSettings& settings);
// The scripts a module imports statically, each once, in source order, leaving out type-only imports and the module
// itself: its dependencies, for Godot and for an export. A script that doesn't exist is listed.
std::vector<godot::String> imported_scripts(std::string_view text, const godot::String& path, const ModuleSettings& settings);
// plan_import_rewrites' view of the .ts at `path`, whose UTF-8 text is `text`: each import, type-only ones included,
// resolved from `old_path`, where the module was before the move.
ModuleBeforeMove module_before_move(const godot::String& path, const godot::String& old_path, std::string text, const ModuleSettings& settings);

std::string utf8_std_string(const godot::String& text);
godot::String string_from_utf8(const std::string& text);

}
