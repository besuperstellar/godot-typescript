#include "file_system_pass.h"

#include "module_patterns.h"

namespace godot {

namespace {

constexpr size_t LEFTOVER_UID_FILES_NAMED = 5;

}

FileSystemPass plan_file_system_pass(const std::vector<TsFileInFileSystem>& files, const jsb::ModuleSettings& settings, bool scan_hash_matches) {
	FileSystemPass pass;
	for (const TsFileInFileSystem& file : files) {
		jsb::ScriptFileKind kind = jsb::script_file_kind(file.path, settings);
		bool typed_as_script = file.cached_type == "TypeScript";
		if (!scan_hash_matches || typed_as_script != (kind == jsb::ScriptFileKind::TypeScript)) pass.to_update.push_back(file.path);
		if (kind == jsb::ScriptFileKind::ExcludedTypeScript && file.has_uid_file) pass.leftover_uid_files.push_back(file.path + ".uid");
	}
	return pass;
}

std::string leftover_uid_warning(const std::vector<std::string>& uid_files) {
	std::string text = "TypeScript: " + std::to_string(uid_files.size()) + (uid_files.size() == 1 ? " .uid file belongs" : " .uid files belong") +
			" to a .ts typescript/modules/include or exclude leaves out: ";
	for (size_t at = 0; at < uid_files.size() && at < LEFTOVER_UID_FILES_NAMED; ++at) text += (at == 0 ? "" : ", ") + uid_files[at];
	if (uid_files.size() > LEFTOVER_UID_FILES_NAMED) text += ", and " + std::to_string(uid_files.size() - LEFTOVER_UID_FILES_NAMED) + " more";
	return text + ". Godot keeps their uids registered and ships them in exports' uid caches. Delete these .uid files.";
}

}
