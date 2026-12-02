#include <godot_cpp/core/class_db.hpp>

#include "language.h"
#include "register_types.h"
#include "threads.h"

using namespace godot;

void initialize_typescript(ModuleInitializationLevel level) {
	if (level != MODULE_INITIALIZATION_LEVEL_SCENE) return;
	jsb::set_main_thread();
	register_language();
}

void uninitialize_typescript(ModuleInitializationLevel level) {
	if (level != MODULE_INITIALIZATION_LEVEL_SCENE) return;
	unregister_language();
}
