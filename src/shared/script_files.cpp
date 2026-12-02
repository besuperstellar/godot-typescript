#include "script_files.h"

#include <godot_cpp/variant/variant.hpp>

using godot::Dictionary;
using godot::String;

namespace jsb {

ScriptFileKind script_file_kind(const String& path) {
	String lower = path.to_lower();
	if (lower.ends_with(".d.ts")) return ScriptFileKind::TypeDeclaration;
	if (lower.ends_with(".ts")) return ScriptFileKind::TypeScript;
	return ScriptFileKind::Other;
}

String compile_error_text(const String& path, int64_t line, int64_t column, const String& message) {
	return path + String(":") + String::num_int64(line) + ":" + String::num_int64(column) + ": " + message;
}

ImportResolution resolve_import(const String& specifier, const String& referrer, const Dictionary& imports) {
	ImportResolution resolution;
	String path;
	String base = referrer;
	if (imports.has(specifier)) {
		path = imports[specifier];
		base = "res://";
	} else {
		path = specifier;
	}
	if (path.begins_with("./") || path.begins_with("../")) path = base.get_base_dir().path_join(path).simplify_path();
	else if (!path.begins_with("res://")) return resolution;
	// Nothing guesses an extension, as neither Node nor a browser would.
	if (script_file_kind(path) == ScriptFileKind::TypeScript) resolution.path = path;
	else resolution.error = "an import names its .ts file";
	return resolution;
}

}
