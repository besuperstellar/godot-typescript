#include <godot_cpp/classes/editor_plugin_registration.hpp>
#include <godot_cpp/core/class_db.hpp>

#include "export_plugin.h"
#include "language.h"
#include "register_types.h"
#include "shared_memory_bridge.h"
#include "threads.h"

using namespace godot;

// The library's minimum level is SCENE, so Godot calls this at EDITOR too, in the editor only.
void initialize_typescript(ModuleInitializationLevel level) {
	if (level == MODULE_INITIALIZATION_LEVEL_EDITOR) {
		GDREGISTER_CLASS(TypeScriptExportPlugin);
		GDREGISTER_CLASS(TypeScriptEditorPlugin);
		EditorPlugins::add_by_type<TypeScriptEditorPlugin>();
		return;
	}
	if (level != MODULE_INITIALIZATION_LEVEL_SCENE) return;
	jsb::set_main_thread();
	register_language();
	jsb::publish_native_bridge();
}

void uninitialize_typescript(ModuleInitializationLevel level) {
	if (level == MODULE_INITIALIZATION_LEVEL_EDITOR) {
		EditorPlugins::remove_by_type<TypeScriptEditorPlugin>();
		return;
	}
	if (level != MODULE_INITIALIZATION_LEVEL_SCENE) return;
	jsb::withdraw_native_bridge();
	unregister_language();
}
