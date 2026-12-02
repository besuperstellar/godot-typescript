#include "language.h"
#include "register_types.h"
#include "threads.h"

using namespace godot;

namespace jsb::page {
void install();
}

void initialize_typescript(ModuleInitializationLevel level) {
	if (level != MODULE_INITIALIZATION_LEVEL_SCENE) return;
	jsb::set_main_thread();
	register_language();
	jsb::page::install();
}

void uninitialize_typescript(ModuleInitializationLevel level) {
	if (level != MODULE_INITIALIZATION_LEVEL_SCENE) return;
	unregister_language();
}
