#pragma once

#include <godot_cpp/core/class_db.hpp>

// entry.cpp's typescript_library_init registers these. Each engine side defines them (src/v8/register_types.cpp,
// src/page/register_types.cpp), so both builds export the one entry symbol typescript.gdextension names.
void initialize_typescript(godot::ModuleInitializationLevel level);
void uninitialize_typescript(godot::ModuleInitializationLevel level);
