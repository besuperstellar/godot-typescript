#include "script_files.h"

#include <algorithm>

#include <godot_cpp/variant/char_string.hpp>

#include "import_scanner.h"

using godot::String;

namespace jsb {

namespace {

String excluded_text(const String& path, const ModuleExclusion& exclusion) {
	if (exclusion.setting == ModuleSetting::Include) return path + String(" is not a script: typescript/modules/include leaves it out");
	return path + String(" is not a script: typescript/modules/exclude leaves it out (\"") + string_from_utf8(exclusion.pattern) + "\")";
}

}

ScriptFileKind script_file_kind(const String& path, const ModuleSettings& settings) {
	return script_file_kind(utf8_std_string(path), settings);
}

bool is_script_path(const String& path, const ModuleSettings& settings) {
	return script_file_kind(path, settings) == ScriptFileKind::TypeScript;
}

String why_not_a_script(const String& path, const ModuleSettings& settings) {
	switch (script_file_kind(path, settings)) {
		case ScriptFileKind::TypeDeclaration: return "A .d.ts file declares types; a script needs another name.";
		case ScriptFileKind::WorkerTypeScript: return "A .worker.ts file is a worker's module, started with new Worker(); a script needs another name.";
		case ScriptFileKind::ExcludedTypeScript: return excluded_text(path, *module_exclusion(utf8_std_string(path), settings));
		case ScriptFileKind::TypeScript:
		case ScriptFileKind::Other: return String();
	}
	return String();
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

String specifier_path(const String& specifier, const String& referrer, const ModuleSettings& settings) {
	String path = specifier;
	String base = referrer;
	auto mapped = settings.imports.find(utf8_std_string(specifier));
	if (mapped != settings.imports.end()) {
		path = string_from_utf8(mapped->second);
		base = "res://";
	}
	if (path.begins_with("./") || path.begins_with("../")) return base.get_base_dir().path_join(path).simplify_path();
	return path.begins_with("res://") ? path : String();
}

ImportResolution resolve_import(const String& specifier, const String& referrer, const ModuleSettings& settings) {
	ImportResolution resolution;
	String path = specifier_path(specifier, referrer, settings);
	if (path.is_empty()) return resolution;
	// Nothing guesses an extension, as neither Node nor a browser would.
	switch (script_file_kind(path, settings)) {
		case ScriptFileKind::TypeScript:
			resolution.outcome = ImportOutcome::Script;
			resolution.path = path;
			break;
		case ScriptFileKind::WorkerTypeScript:
			resolution.outcome = ImportOutcome::WorkerScript;
			resolution.path = path;
			break;
		case ScriptFileKind::ExcludedTypeScript:
			resolution.outcome = ImportOutcome::ExcludedTypeScript;
			resolution.path = path;
			resolution.exclusion = *module_exclusion(utf8_std_string(path), settings);
			break;
		case ScriptFileKind::TypeDeclaration:
		case ScriptFileKind::Other: resolution.outcome = ImportOutcome::NamedOtherThanByTs; break;
	}
	return resolution;
}

String import_error_text(const ImportResolution& resolution) {
	switch (resolution.outcome) {
		case ImportOutcome::Script: return String();
		case ImportOutcome::WorkerScript:
			return resolution.path + " is a worker's module, which runs on a thread of its own and no module imports: start it with new Worker(import.meta.resolve(\"./" +
					resolution.path.get_file() + "\"))";
		case ImportOutcome::ExcludedTypeScript: return excluded_text(resolution.path, resolution.exclusion);
		case ImportOutcome::NamedOtherThanByTs: return "an import names its .ts file";
		case ImportOutcome::Unmapped: return "only 'godot', names in the import map, relative paths and res:// scripts can be imported; bundle packages into the script";
	}
	return String();
}

std::vector<ResolvedImport> resolved_imports(std::string_view text, const String& path, const ModuleSettings& settings) {
	std::vector<ResolvedImport> resolved;
	for (const ScannedImport& scanned : scan_static_imports(text)) {
		String specifier = string_from_utf8(scanned.specifier);
		resolved.push_back(ResolvedImport{scanned.literal_begin, scanned.literal_end, specifier, resolve_import(specifier, path, settings), scanned.type_only});
	}
	return resolved;
}

std::vector<String> imported_scripts(std::string_view text, const String& path, const ModuleSettings& settings) {
	std::vector<String> scripts;
	for (const ResolvedImport& imported : resolved_imports(text, path, settings)) {
		const ImportResolution& resolution = imported.resolution;
		if (imported.type_only || resolution.outcome != ImportOutcome::Script || resolution.path == path) continue;
		if (std::find(scripts.begin(), scripts.end(), resolution.path) == scripts.end()) scripts.push_back(resolution.path);
	}
	return scripts;
}

std::vector<ResolvedImport> resolved_module_references(std::string_view text, const String& path, const ModuleSettings& settings) {
	std::vector<ResolvedImport> resolved;
	for (const ScannedImport& scanned : scan_module_references(text)) {
		String specifier = string_from_utf8(scanned.specifier);
		resolved.push_back(ResolvedImport{scanned.literal_begin, scanned.literal_end, specifier, resolve_import(specifier, path, settings), false});
	}
	return resolved;
}

std::vector<String> module_dependencies(std::string_view text, const String& path, const ModuleSettings& settings) {
	std::vector<String> dependencies = imported_scripts(text, path, settings);
	for (const ResolvedImport& referenced : resolved_module_references(text, path, settings)) {
		const ImportResolution& resolution = referenced.resolution;
		if (resolution.outcome != ImportOutcome::WorkerScript || resolution.path == path) continue;
		if (std::find(dependencies.begin(), dependencies.end(), resolution.path) == dependencies.end()) dependencies.push_back(resolution.path);
	}
	return dependencies;
}

ModuleBeforeMove module_before_move(const String& path, const String& old_path, std::string text, const ModuleSettings& settings) {
	ModuleBeforeMove module{utf8_std_string(path), utf8_std_string(old_path), std::move(text), {}};
	std::vector<ResolvedImport> named = resolved_imports(module.text, old_path, settings);
	std::vector<ResolvedImport> referenced = resolved_module_references(module.text, old_path, settings);
	named.insert(named.end(), referenced.begin(), referenced.end());
	for (const ResolvedImport& imported : named) {
		ImportOutcome outcome = imported.resolution.outcome;
		bool names_a_ts = outcome == ImportOutcome::Script || outcome == ImportOutcome::WorkerScript || outcome == ImportOutcome::ExcludedTypeScript;
		module.imports.push_back(ImportBeforeMove{imported.literal_begin, imported.literal_end, utf8_std_string(imported.specifier),
				names_a_ts ? utf8_std_string(imported.resolution.path) : std::string()});
	}
	return module;
}

std::string utf8_std_string(const String& text) {
	godot::CharString utf8 = text.utf8();
	return std::string(utf8.get_data(), static_cast<size_t>(utf8.length()));
}

String string_from_utf8(const std::string& text) {
	return String::utf8(text.c_str(), static_cast<int64_t>(text.size()));
}

}
