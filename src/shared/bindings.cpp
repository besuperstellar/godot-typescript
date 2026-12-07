#include "bindings.h"

#include <chrono>
#include <cmath>
#include <deque>
#include <vector>

#include <godot_cpp/classes/object.hpp>
#include <godot_cpp/classes/project_settings.hpp>
#include <godot_cpp/godot.hpp>
#include <godot_cpp/variant/string_name.hpp>

#include "script_engine.h"

using godot::StringName;

namespace jsb {

namespace {

constexpr double DEFAULT_RELEASE_BUDGET_MS = 2.0;
// RefCounted's method hashes in extension_api.json (Godot 4.7).
constexpr int64_t REFERENCE_HASH = 2240911060;
constexpr int64_t REFERENCE_COUNT_HASH = 3905245786;

enum class BindingsPhase {
	Stopped,      // before start_bindings and from free_bindings on: the binding callbacks leave the engine's wrappers alone
	Running,      // a RefCounted's wrapper holds a reference
	Detached,     // from detach_bindings: a wrapper takes no reference of an object that already exists
	ShuttingDown, // from shut_down_bindings: a collection's callbacks queue nothing
};

// What release_held_references does to the wrappers whose references it releases.
enum class WrapperFate {
	Keep,   // each stays a handle that owns nothing, as a Node's wrapper is, until its object is freed
	Forget, // each is invalidated
};

int binding_token = 0;
BindingsPhase phase = BindingsPhase::Stopped;
GDExtensionMethodBindPtr reference_bind = nullptr;
GDExtensionMethodBindPtr unreference_bind = nullptr;
GDExtensionMethodBindPtr reference_count_bind = nullptr;
std::deque<GDExtensionObjectPtr> release_queue;
size_t release_queue_max = 0;
int64_t release_budget_usec = 0;
int64_t released_count = 0;
int64_t release_nsec = 0;

// Every binding Godot holds for this library, so free_bindings can take them back: an object that outlives the
// library would otherwise call binding_free after the library is unloaded, which Android does at quit.
// An intrusive list: a hash set costs a malloc per wrapper and a free per release, and one collection can release
// tens of thousands of wrappers.
Binding* live_bindings = nullptr;

void* binding_create(void*, void* owner) {
	Binding* binding = script_engine::new_binding(owner);
	binding->owner = owner;
	binding->next_live = live_bindings;
	if (live_bindings != nullptr) live_bindings->previous_live = binding;
	live_bindings = binding;
	return binding;
}

void binding_free(void*, void*, void* data) {
	Binding* binding = static_cast<Binding*>(data);
	if (binding->previous_live != nullptr) binding->previous_live->next_live = binding->next_live;
	else live_bindings = binding->next_live;
	if (binding->next_live != nullptr) binding->next_live->previous_live = binding->previous_live;
	if (phase != BindingsPhase::Stopped) script_engine::forget_wrapper(*binding);
	script_engine::delete_binding(binding);
}

// binding_free and binding_reference run on the thread that frees the object or changes its count, and touch the
// engine's wrapper there: off the main thread that is unsynchronised (docs/design.md, "Threads").
GDExtensionBool binding_reference(void*, void* data, GDExtensionBool) {
	Binding* binding = static_cast<Binding*>(data);
	if (phase != BindingsPhase::Stopped && binding->wrapped) update_strength(binding);
	return true;
}

const GDExtensionInstanceBindingCallbacks binding_callbacks = {binding_create, binding_free, binding_reference};

GDExtensionMethodBindPtr ref_counted_bind(const char* method, int64_t hash) {
	StringName class_name("RefCounted");
	StringName method_name(method);
	return godot::gdextension_interface::classdb_get_method_bind(class_name._native_ptr(), method_name._native_ptr(), hash);
}

}

void start_bindings() {
	double release_budget_ms = godot::ProjectSettings::get_singleton()->get_setting("typescript/release_budget_ms", DEFAULT_RELEASE_BUDGET_MS);
	release_budget_usec = static_cast<int64_t>(std::llround(release_budget_ms * 1000.0));
	reference_bind = ref_counted_bind("reference", REFERENCE_HASH);
	unreference_bind = ref_counted_bind("unreference", REFERENCE_HASH);
	reference_count_bind = ref_counted_bind("get_reference_count", REFERENCE_COUNT_HASH);
	phase = BindingsPhase::Running;
}

Binding* binding_of(GDExtensionObjectPtr owner) {
	return static_cast<Binding*>(godot::gdextension_interface::object_get_instance_binding(owner, &binding_token, &binding_callbacks));
}

Binding* existing_binding(GDExtensionObjectPtr owner) {
	return static_cast<Binding*>(godot::gdextension_interface::object_get_instance_binding(owner, &binding_token, nullptr));
}

bool is_ref_counted(GDExtensionObjectPtr owner) {
	static void* tag = godot::gdextension_interface::classdb_get_class_tag(StringName("RefCounted")._native_ptr());
	return godot::gdextension_interface::object_cast_to(owner, tag) != nullptr;
}

void reference(GDExtensionObjectPtr owner) {
	GDExtensionBool result = 0;
	godot::gdextension_interface::object_method_bind_ptrcall(reference_bind, owner, nullptr, &result);
}

void unreference(GDExtensionObjectPtr owner) {
	GDExtensionBool last = 0;
	godot::gdextension_interface::object_method_bind_ptrcall(unreference_bind, owner, nullptr, &last);
	if (last) godot::gdextension_interface::object_destroy(owner);
}

int64_t reference_count(GDExtensionObjectPtr owner) {
	int64_t count = 0;
	godot::gdextension_interface::object_method_bind_ptrcall(reference_count_bind, owner, nullptr, &count);
	return count;
}

void update_strength(Binding* binding) {
	bool weak = binding->ref_counted && binding->holds_reference ? reference_count(binding->owner) <= 1 : !binding->scripted;
	if (weak == binding->weak) return;
	binding->weak = weak;
	script_engine::set_wrapper_strength(*binding, !weak);
}

void adopt_wrapper(Binding* binding, bool releases_old, bool owns_reference) {
	binding->wrapped = true;
	binding->weak = false;
	binding->ref_counted = is_ref_counted(binding->owner);
	if (binding->ref_counted && phase != BindingsPhase::Detached) {
		if (!owns_reference) reference(binding->owner);
		binding->holds_reference = true;
		if (releases_old) unreference(binding->owner);
	} else if (binding->ref_counted) {
		// A reference kept now lasts until shut_down_bindings, after the editor has gone: keep one only when giving it
		// back would destroy the object as JavaScript gets it.
		if (releases_old) {
			if (owns_reference) unreference(binding->owner);
			binding->holds_reference = true;
		} else if (owns_reference && reference_count(binding->owner) > 1) {
			unreference(binding->owner);
			binding->holds_reference = false;
		} else {
			binding->holds_reference = owns_reference;
		}
	}
	update_strength(binding);
}

void queue_release(GDExtensionObjectPtr owner) {
	if (release_budget_usec <= 0) {
		std::chrono::steady_clock::time_point started = std::chrono::steady_clock::now();
		unreference(owner);
		released_count += 1;
		release_nsec += std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now() - started).count();
		return;
	}
	release_queue.push_back(owner);
	if (release_queue.size() > release_queue_max) release_queue_max = release_queue.size();
}

// Releasing can free an object whose script runs JS, which may queue more: take each owner off the queue first.
void release_queued() {
	if (release_queue.empty()) return;
	std::chrono::steady_clock::time_point started = std::chrono::steady_clock::now();
	std::chrono::steady_clock::time_point deadline = started + std::chrono::microseconds(release_budget_usec);
	std::chrono::steady_clock::time_point now = started;
	do {
		GDExtensionObjectPtr owner = release_queue.front();
		release_queue.pop_front();
		unreference(owner);
		released_count += 1;
		now = std::chrono::steady_clock::now();
	} while (!release_queue.empty() && now < deadline);
	release_nsec += std::chrono::duration_cast<std::chrono::nanoseconds>(now - started).count();
}

godot::Dictionary release_statistics(bool drain) {
	godot::Dictionary release;
	release["released"] = released_count;
	release["release_usec"] = release_nsec / 1000;
	release["queue"] = static_cast<int64_t>(release_queue.size());
	release["queue_max"] = static_cast<int64_t>(release_queue_max);
	if (drain) release_queue_max = release_queue.size();
	return release;
}

bool bindings_shutting_down() {
	return phase == BindingsPhase::ShuttingDown;
}

namespace {

void release_held_references(WrapperFate fate) {
	// Queued releases run destructors that can call JS and wrap objects: release them while the held references
	// below can still catch those wrappers. Collected wrappers' releases wait in the queue for a frame, and no frame
	// runs once the tree is gone.
	while (!release_queue.empty()) {
		GDExtensionObjectPtr owner = release_queue.front();
		release_queue.pop_front();
		unreference(owner);
	}
	std::vector<Binding*> held;
	for (Binding* binding = live_bindings; binding != nullptr; binding = binding->next_live)
		if (binding->holds_reference) held.push_back(binding);
	std::vector<GDExtensionObjectPtr> owners;
	for (Binding* binding : held) {
		binding->holds_reference = false;
		owners.push_back(binding->owner);
	}
	for (Binding* binding : held) {
		if (fate == WrapperFate::Keep) {
			if (binding->wrapped) update_strength(binding);
			continue;
		}
		script_engine::forget_wrapper(*binding);
		binding->wrapped = false;
		binding->weak = false;
	}
	// Releasing one object can destroy it and free its binding.
	for (GDExtensionObjectPtr owner : owners) unreference(owner);
}

}

void detach_bindings() {
	if (phase != BindingsPhase::Running) return;
	phase = BindingsPhase::Detached;
	release_held_references(WrapperFate::Keep);
}

void shut_down_bindings() {
	phase = BindingsPhase::ShuttingDown;
	release_held_references(WrapperFate::Forget);
}

void free_bindings() {
	phase = BindingsPhase::Stopped;
	std::vector<GDExtensionObjectPtr> bound;
	for (Binding* binding = live_bindings; binding != nullptr; binding = binding->next_live) bound.push_back(binding->owner);
	for (GDExtensionObjectPtr owner : bound) godot::gdextension_interface::object_free_instance_binding(owner, &binding_token);
}

}
