#pragma once

#include <cstdint>

#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/string.hpp>

namespace jsb {

// What a path is to the language, decided in one place: every rule about .ts and .d.ts reads this.
enum class ScriptFileKind { TypeScript, TypeDeclaration, Other };
ScriptFileKind script_file_kind(const godot::String& path); // .d.ts is TypeDeclaration, never TypeScript

// "<path>:<line>:<column>: <message>", lines and columns counted from 1: the form terminals and editors link. Strip
// errors and V8's compile errors both read this way.
godot::String compile_error_text(const godot::String& path, int64_t line, int64_t column, const godot::String& message);

struct ImportResolution {
	godot::String path;  // a res:// .ts path
	godot::String error; // why a project file's specifier is refused
};
// Every import natively, and the web export's import map: a name in `imports` (typescript/imports, its value read
// from res://), a relative specifier joined to the referrer's folder, or a res:// one. A project file named other
// than by its .ts gets `error`; any other bare name gets neither, and the caller names the rule.
ImportResolution resolve_import(const godot::String& specifier, const godot::String& referrer, const godot::Dictionary& imports);

}
