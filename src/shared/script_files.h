#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include <godot_cpp/variant/string.hpp>

#include "module_settings.h"

namespace jsb {

// What a path is to the language, decided in one place: every rule about .ts and .d.ts reads this.
enum class ScriptFileKind { TypeScript, TypeDeclaration, Other };
ScriptFileKind script_file_kind(const godot::String& path); // .d.ts is TypeDeclaration, never TypeScript
// A path the loader takes as a script and the module list holds.
bool is_script_path(const godot::String& path, const ModuleSettings& settings);

// Whether a list of folders (each ending in "/", naming everything under it) and files names `path`, as
// typescript/modules/evaluate_at_start's entries do. src/js/modules.js's evaluate_ahead applies the same rule in
// JavaScript.
bool folders_and_files_name(const std::vector<std::string>& entries, const std::string& path);

// "<path>:<line>:<column>: <message>", lines and columns counted from 1: the form terminals and editors link. Strip
// errors and V8's compile errors both read this way.
godot::String compile_error_text(const godot::String& path, int64_t line, int64_t column, const godot::String& message);

enum class ImportOutcome {
	Script,             // `path` is the res:// .ts it names
	NamedOtherThanByTs, // a relative or res:// path not ending in .ts: a .js, a .d.ts, or no extension
	Unmapped,           // a bare name typescript/imports doesn't map to a path
};
struct ImportResolution {
	ImportOutcome outcome = ImportOutcome::Unmapped;
	godot::String path; // set for Script only
};
// Every import natively, and the web export's import map: a name in typescript/imports (its value read from res://),
// a relative specifier joined to the referrer's folder, or a res:// one.
ImportResolution resolve_import(const godot::String& specifier, const godot::String& referrer, const ModuleSettings& settings);
// Why an import that resolved to no script fails; empty for a Script.
godot::String import_error_text(const ImportResolution& resolution);

std::string utf8_std_string(const godot::String& text);
godot::String string_from_utf8(const std::string& text);

}
