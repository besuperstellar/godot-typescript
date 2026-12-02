#pragma once

#include <godot_cpp/variant/packed_string_array.hpp>
#include <godot_cpp/variant/string.hpp>

namespace godot {

// Every path Godot's file system lists whose script_file_kind is TypeScript (never a .d.ts). Godot's scan skips
// folders starting with '.', .godot, and folders holding a .gdignore or a nested project.godot, so every writer and
// the export see the same list.
bool is_project_module(const String& path);

struct DeclarationsCompletion {
	PackedStringArray modules;  // every project module, sorted: the file's `modules`
	PackedStringArray failures; // "<res:// path>: <message>", each module not listed in expected_to_fail that threw
};

// Main thread, in the editor: the declarations file's table made current for every project module. Each one not
// listed in typescript/modules/expected_to_fail whose script entry is missing or stale is evaluated as a module, not
// compiled as a script: import() in the editor's V8, then one microtask checkpoint (a module graph without top-level
// await evaluates during its import() call). A default export that is a script class gets its entry from its
// script's compile; a plain module gets none; a module that threw, or whose import hasn't settled, goes into `failed`
// and `failures`. A listed module is never evaluated and never gets an entry. The export and the headless writer
// (--write-declarations) share it.
DeclarationsCompletion complete_declarations();

}
