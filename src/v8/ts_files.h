#pragma once

#include <string>
#include <vector>

namespace godot {

struct TsFileInFileSystem {
	std::string path;        // res://, any .ts, .d.ts included
	std::string cached_type; // the type Godot's file system holds for it: "TypeScript", or empty
	bool has_uid_file = false;
};

// Editor only, main thread: every .ts Godot's file system lists. Its scan skips folders starting with '.', .godot,
// and folders holding a .gdignore or a nested project.godot.
std::vector<TsFileInFileSystem> ts_files_in_file_system();

}
