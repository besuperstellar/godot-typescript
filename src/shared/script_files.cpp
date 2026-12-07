#include "script_files.h"

#include <godot_cpp/variant/char_string.hpp>

using godot::String;

namespace jsb {

ScriptFileKind script_file_kind(const String& path) {
	String lower = path.to_lower();
	if (lower.ends_with(".d.ts")) return ScriptFileKind::TypeDeclaration;
	if (lower.ends_with(".ts")) return ScriptFileKind::TypeScript;
	return ScriptFileKind::Other;
}

bool is_script_path(const String& path, const ModuleSettings&) {
	return script_file_kind(path) == ScriptFileKind::TypeScript;
}

bool folders_and_files_name(const std::vector<std::string>& entries, const std::string& path) {
	for (const std::string& entry : entries) {
		bool is_folder = !entry.empty() && entry.back() == '/';
		if (is_folder ? path.starts_with(entry) : path == entry) return true;
	}
	return false;
}

String compile_error_text(const String& path, int64_t line, int64_t column, const String& message) {
	return path + String(":") + String::num_int64(line) + ":" + String::num_int64(column) + ": " + message;
}

ImportResolution resolve_import(const String& specifier, const String& referrer, const ModuleSettings& settings) {
	ImportResolution resolution;
	String path = specifier;
	String base = referrer;
	auto mapped = settings.imports.find(utf8_std_string(specifier));
	if (mapped != settings.imports.end()) {
		path = string_from_utf8(mapped->second);
		base = "res://";
	}
	if (path.begins_with("./") || path.begins_with("../")) path = base.get_base_dir().path_join(path).simplify_path();
	else if (!path.begins_with("res://")) return resolution;
	// Nothing guesses an extension, as neither Node nor a browser would.
	if (script_file_kind(path) == ScriptFileKind::TypeScript) {
		resolution.outcome = ImportOutcome::Script;
		resolution.path = path;
	} else {
		resolution.outcome = ImportOutcome::NamedOtherThanByTs;
	}
	return resolution;
}

String import_error_text(const ImportResolution& resolution) {
	switch (resolution.outcome) {
		case ImportOutcome::Script: return String();
		case ImportOutcome::NamedOtherThanByTs: return "an import names its .ts file";
		case ImportOutcome::Unmapped: return "only 'godot', names in the import map, relative paths and res:// scripts can be imported; bundle packages into the script";
	}
	return String();
}

std::string utf8_std_string(const String& text) {
	godot::CharString utf8 = text.utf8();
	return std::string(utf8.get_data(), static_cast<size_t>(utf8.length()));
}

String string_from_utf8(const std::string& text) {
	return String::utf8(text.c_str(), static_cast<int64_t>(text.size()));
}

}
