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
// Returns why `path` cannot be used as a script (.d.ts, .worker.ts, or excluded .ts), or "" when allowed or unrelated.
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
	WorkerScript,       // `path` is an included res:// .worker.ts, which cannot be imported
	ExcludedTypeScript, // `path` is a .ts the module settings leave out, and `exclusion` says how
	NamedOtherThanByTs, // a relative or res:// path not ending in .ts: a .js, a .d.ts, or no extension
	Unmapped,           // a bare name typescript/imports doesn't map to a path
};
struct ImportResolution {
	ImportOutcome outcome = ImportOutcome::Unmapped;
	godot::String path;        // set for Script, WorkerScript and ExcludedTypeScript
	ModuleExclusion exclusion; // set for ExcludedTypeScript
};
// Resolves `specifier` from `referrer` to a res:// path (via typescript/imports, relative to `referrer`, or direct
// res://), regardless of what file exists there, or "" for an unmapped bare specifier. Backs import.meta.resolve.
godot::String specifier_path(const godot::String& specifier, const godot::String& referrer, const ModuleSettings& settings);
// Resolves `specifier` for native imports and the web export's import map, classifying specifier_path by file kind.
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
// Returns unique non-type static Script imports of `text` in source order, excluding `path` itself (missing files included).
std::vector<godot::String> imported_scripts(std::string_view text, const godot::String& path, const ModuleSettings& settings);
// Resolves every import.meta.resolve string literal in `text` (scan_module_references) from `path`.
std::vector<ResolvedImport> resolved_module_references(std::string_view text, const godot::String& path, const ModuleSettings& settings);
// Returns Godot and export dependencies for `path`: imported_scripts followed by unique worker modules named via
// import.meta.resolve (missing worker files included, `path` itself excluded).
std::vector<godot::String> module_dependencies(std::string_view text, const godot::String& path, const ModuleSettings& settings);
// Builds plan_import_rewrites' input for `path` with UTF-8 `text`, resolving static imports (including type-only) and
// import.meta.resolve literals from `old_path`.
ModuleBeforeMove module_before_move(const godot::String& path, const godot::String& old_path, std::string text, const ModuleSettings& settings);

std::string utf8_std_string(const godot::String& text);
godot::String string_from_utf8(const std::string& text);

}
