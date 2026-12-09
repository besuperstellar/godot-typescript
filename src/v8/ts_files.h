#pragma once

#include <vector>

#include "file_system_pass.h"

namespace godot {

// Editor only, main thread: every .ts Godot's file system lists. Its scan skips folders starting with '.', .godot,
// and folders holding a .gdignore or a nested project.godot.
std::vector<TsFileInFileSystem> ts_files_in_file_system();

}
