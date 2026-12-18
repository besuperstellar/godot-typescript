#include "file_system_pass.h"

#include "module_patterns.h"

namespace godot {

namespace {

constexpr size_t LEFTOVER_UID_FILES_NAMED = 5;

}

FileSystemPass plan_file_system_pass(const std::vector<TsFileInFileSystem>& files, const jsb::ModuleSettings& settings, bool scan_hash_matches,
		const std::vector<std::string>& plugin_scripts) {
	FileSystemPass pass;
	for (const TsFileInFileSystem& file : files) {
		jsb::ScriptFileKind kind = jsb::script_file_kind(file.path, settings);
		bool typed_as_script = file.cached_type == "TypeScript";
		if (!scan_hash_matches || typed_as_script != (kind == jsb::ScriptFileKind::TypeScript)) pass.to_update.push_back(file.path);
		bool no_script = kind == jsb::ScriptFileKind::ExcludedTypeScript || kind == jsb::ScriptFileKind::WorkerTypeScript;
		if (no_script && file.has_uid_file) pass.leftover_uid_files.push_back(file.path + ".uid");
	}
	for (const std::string& script : plugin_scripts)
		if (jsb::script_file_kind(script, settings) == jsb::ScriptFileKind::ExcludedTypeScript) pass.plugin_scripts_left_out.push_back(script);
	return pass;
}

std::string leftover_uid_warning(const std::vector<std::string>& uid_files) {
	std::string text = "TypeScript: " + std::to_string(uid_files.size()) + (uid_files.size() == 1 ? " .uid file belongs" : " .uid files belong") +
			" to a .ts that is no script, a worker's .worker.ts or one typescript/modules/include or exclude leaves out: ";
	for (size_t at = 0; at < uid_files.size() && at < LEFTOVER_UID_FILES_NAMED; ++at) text += (at == 0 ? "" : ", ") + uid_files[at];
	if (uid_files.size() > LEFTOVER_UID_FILES_NAMED) text += ", and " + std::to_string(uid_files.size() - LEFTOVER_UID_FILES_NAMED) + " more";
	return text + ". Godot keeps their uids registered and ships them in exports' uid caches. Delete these .uid files.";
}

std::string plugin_scripts_left_out_warning(const std::vector<std::string>& plugin_scripts, const jsb::ModuleSettings& settings) {
	std::string text = "TypeScript: Godot can't load " + std::string(plugin_scripts.size() == 1 ? "an editor plugin" : "editor plugins") +
			" whose script the module settings leave out.";
	for (const std::string& script : plugin_scripts) {
		std::optional<jsb::ModuleExclusion> exclusion = jsb::module_exclusion(script, settings);
		if (!exclusion) continue;
		if (exclusion->setting == jsb::ModuleSetting::Include)
			text += " " + script + ": typescript/modules/include leaves it out; add \"" + script.substr(0, script.rfind('/') + 1) + "\" to it.";
		else
			text += " " + script + ": typescript/modules/exclude leaves it out (\"" + exclusion->pattern + "\"); take that pattern out of it.";
	}
	return text;
}

}
