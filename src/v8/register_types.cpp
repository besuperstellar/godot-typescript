#include <godot_cpp/core/class_db.hpp>

#include "register_types.h"

using namespace godot;

void initialize_typescript(ModuleInitializationLevel level) {
	if (level != MODULE_INITIALIZATION_LEVEL_SCENE) return;
}

void uninitialize_typescript(ModuleInitializationLevel level) {
	if (level != MODULE_INITIALIZATION_LEVEL_SCENE) return;
}
