#include "ts_files.h"

#include <godot_cpp/classes/editor_file_system.hpp>
#include <godot_cpp/classes/editor_file_system_directory.hpp>
#include <godot_cpp/classes/editor_interface.hpp>
#include <godot_cpp/classes/file_access.hpp>

#include "script_files.h"

namespace godot {

namespace {

void add_ts_files(EditorFileSystemDirectory* directory, std::vector<TsFileInFileSystem>& files) {
	if (directory == nullptr) return;
	for (int32_t at = 0; at < directory->get_file_count(); ++at) {
		String path = directory->get_file_path(at);
		if (!path.to_lower().ends_with(".ts")) continue;
		files.push_back({jsb::utf8_std_string(path), jsb::utf8_std_string(String(directory->get_file_type(at))), FileAccess::file_exists(path + ".uid")});
	}
	for (int32_t at = 0; at < directory->get_subdir_count(); ++at) add_ts_files(directory->get_subdir(at), files);
}

}

std::vector<TsFileInFileSystem> ts_files_in_file_system() {
	std::vector<TsFileInFileSystem> files;
	EditorInterface* editor = EditorInterface::get_singleton();
	if (editor != nullptr && editor->get_resource_filesystem() != nullptr) add_ts_files(editor->get_resource_filesystem()->get_filesystem(), files);
	return files;
}

}
