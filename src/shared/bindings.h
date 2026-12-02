#pragma once

#include <cstdint>

#include <gdextension_interface.h>
#include <godot_cpp/variant/dictionary.hpp>

// One Binding per engine object a script has seen, kept as the object's instance binding (our own token). The policy
// here is the same for every engine: when a wrapper must stay alive, when a RefCounted's reference is released, and
// what shut-down takes back. Each engine allocates its own subclass (script_engine::new_binding) holding the wrapper
// itself, and is told of every change through script_engine::set_wrapper_strength and forget_wrapper.
namespace jsb {

struct Binding {
	GDExtensionObjectPtr owner = nullptr;
	bool wrapped = false; // the engine holds a wrapper for the object (it may since have been collected: then false)
	bool ref_counted = false;
	bool scripted = false;
	bool weak = false;
	// The wrapper holds one of the object's references, which shut_down_bindings releases.
	bool holds_reference = false;
	Binding* previous_live = nullptr;
	Binding* next_live = nullptr;
};

// Main thread, when the engine starts: reads typescript/release_budget_ms and looks up RefCounted's methods.
void start_bindings();
// The object's binding, made on first ask; existing_binding never makes one.
Binding* binding_of(GDExtensionObjectPtr owner);
Binding* existing_binding(GDExtensionObjectPtr owner);
bool is_ref_counted(GDExtensionObjectPtr owner);
void reference(GDExtensionObjectPtr owner);
// Releases one reference, and destroys the object when it was the last.
void unreference(GDExtensionObjectPtr owner);
int64_t reference_count(GDExtensionObjectPtr owner);
// The wrapper is strong while a RefCounted has a reference besides the wrapper's, or while the object is scripted.
void update_strength(Binding* binding);
// After the engine made `binding`'s wrapper, strong: the wrapper takes a reference of a RefCounted (unless the caller
// hands it the one it owns), and releases the one the wrapper it replaced held, when `releases_old`.
void adopt_wrapper(Binding* binding, bool releases_old, bool owns_reference);
// A collected wrapper's RefCounted, released within typescript/release_budget_ms each frame (release_queued), so the
// engine never destroys an object inside a collection.
void queue_release(GDExtensionObjectPtr owner);
void release_queued();
// TypeScript.runtime_statistics()'s "release": released, release_usec, queue, queue_max.
godot::Dictionary release_statistics(bool drain);
// True from shut_down_bindings on: a collection's callbacks queue nothing.
bool bindings_shutting_down();
// Releases the queued objects, then every reference a wrapper holds (forgetting those wrappers), while the engine
// still runs.
void shut_down_bindings();
// After the engine stopped: takes back every instance binding, so no object that outlives the library calls into it.
void free_bindings();

}
