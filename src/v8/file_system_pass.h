#pragma once

#include <string>
#include <vector>

#include "module_settings.h"

namespace godot {

struct TsFileInFileSystem {
	std::string path;        // res://, any .ts, .d.ts included
	std::string cached_type; // the type Godot's file system holds for it: "TypeScript", or empty
	bool has_uid_file = false;
};

// What the editor plugin does to Godot's file system after a scan, and after include or exclude changed. Godot keeps
// a file's cached type while its modification time is unchanged, so a .ts scanned under other module settings keeps
// the type those gave it until EditorFileSystem::update_file asks the loader again.
struct FileSystemPass {
	std::vector<std::string> to_update;          // each .ts whose cached type disagrees with script_file_kind
	std::vector<std::string> leftover_uid_files; // the .uid beside each .ts the module settings leave out
};
// Std only, so the host tests (test/native/) run it. With scan_hash_matches false, every .ts is to be updated.
FileSystemPass plan_file_system_pass(const std::vector<TsFileInFileSystem>& files, const jsb::ModuleSettings& settings, bool scan_hash_matches);
// The editor's warning about leftover .uid files: how many, up to five paths, and that they can be deleted.
std::string leftover_uid_warning(const std::vector<std::string>& uid_files);

}
