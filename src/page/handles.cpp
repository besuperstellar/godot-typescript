#include <vector>

#include <godot_cpp/classes/class_db_singleton.hpp>
#include <godot_cpp/godot.hpp>
#include <godot_cpp/templates/hash_map.hpp>

#include "page.h"
#include "page_classes.h"
#include "script_engine.h"

using godot::StringName;

namespace jsb::page {

namespace {

std::vector<PageSlot>* slots = nullptr; // slot 0 is never used: handle 0 is null
std::vector<int32_t>* free_slots = nullptr;
godot::HashMap<StringName, int32_t>* class_by_name = nullptr;

std::vector<PageSlot>& table() {
	if (slots == nullptr) {
		slots = new std::vector<PageSlot>(1);
		free_slots = new std::vector<int32_t>();
	}
	return *slots;
}

void free_slot(int32_t handle) {
	table()[static_cast<size_t>(handle)] = PageSlot();
	free_slots->push_back(handle);
}

}

void start_classes() {
	class_by_name = new godot::HashMap<StringName, int32_t>();
	for (int index = 0; index < class_count; ++index) class_by_name->insert(StringName(classes[index].name), index);
}

PageSlot* slot_at(int32_t handle) {
	std::vector<PageSlot>& all = table();
	if (handle <= 0 || handle >= static_cast<int32_t>(all.size())) return nullptr;
	return &all[static_cast<size_t>(handle)];
}

int32_t class_index_of(GDExtensionObjectPtr owner) {
	StringName name;
	godot::gdextension_interface::object_get_class_name(owner, godot::gdextension_interface::library, name._native_ptr());
	godot::ClassDBSingleton* class_db = godot::ClassDBSingleton::get_singleton();
	while (name != StringName()) {
		const int32_t* found = class_by_name->getptr(name);
		if (found != nullptr) return *found;
		name = class_db->get_parent_class(name);
	}
	return 0;
}

int32_t object_result(GDExtensionObjectPtr owner, bool owns_reference) {
	if (owner == nullptr) return 0;
	PageBinding* binding = page_binding(binding_of(owner));
	PageSlot& slot = table()[static_cast<size_t>(binding->handle)];
	if (binding->wrapped) {
		if (owns_reference) unreference(owner);
		return binding->handle;
	}
	slot.live_wrappers += 1;
	slot.strong = true;
	adopt_wrapper(binding, false, owns_reference);
	side_results()[0] = slot.class_index;
	side_results()[1] = slot.strong ? 1 : 0;
	return -binding->handle;
}

// Each collected wrapper held one reference of a RefCounted (a new wrapper takes one, a wrapper made again while an
// old one waited to be taken takes its own): released here, within the frame. The last one leaves the object with no
// wrapper.
void take_collected() {
	int32_t handles = typescript_page_take_collected();
	int32_t callables = side_results()[0];
	std::vector<int32_t> taken(static_cast<size_t>(handles + callables));
	const int32_t* listed = reinterpret_cast<const int32_t*>(byte_area());
	for (int32_t at = 0; at < handles + callables; ++at) taken[static_cast<size_t>(at)] = listed[at];
	for (int32_t at = 0; at < handles; ++at) {
		int32_t handle = taken[static_cast<size_t>(at)];
		PageSlot* slot = slot_at(handle);
		if (slot == nullptr || slot->live_wrappers <= 0) continue;
		slot->live_wrappers -= 1;
		PageBinding* binding = slot->binding;
		if (binding == nullptr) {
			if (slot->live_wrappers == 0) free_slot(handle);
			continue;
		}
		bool last = slot->live_wrappers == 0;
		if (last) {
			binding->wrapped = false;
			binding->weak = false;
		}
		if (binding->ref_counted && !bindings_shutting_down()) {
			if (last) binding->holds_reference = false;
			queue_release(binding->owner);
		}
	}
	for (int32_t at = handles; at < handles + callables; ++at) release_held_callable(taken[static_cast<size_t>(at)]);
}

void release_all_slots() {
	delete slots;
	slots = nullptr;
	delete free_slots;
	free_slots = nullptr;
	delete class_by_name;
	class_by_name = nullptr;
}

}

namespace jsb::script_engine {

using page::PageBinding;
using page::PageSlot;

Binding* new_binding(GDExtensionObjectPtr owner) {
	PageBinding* binding = new PageBinding();
	std::vector<PageSlot>& all = page::table();
	int32_t handle;
	if (!page::free_slots->empty()) {
		handle = page::free_slots->back();
		page::free_slots->pop_back();
	} else {
		handle = static_cast<int32_t>(all.size());
		all.emplace_back();
	}
	PageSlot& slot = all[static_cast<size_t>(handle)];
	slot = PageSlot();
	slot.owner = owner;
	slot.binding = binding;
	slot.class_index = page::class_index_of(owner);
	binding->handle = handle;
	return binding;
}

void delete_binding(Binding* binding) {
	PageBinding* page_binding = page::page_binding(binding);
	PageSlot* slot = page::slot_at(page_binding->handle);
	if (slot != nullptr) {
		slot->owner = nullptr;
		slot->binding = nullptr;
		if (slot->live_wrappers == 0) page::free_slot(page_binding->handle);
	}
	delete page_binding;
}

void set_wrapper_strength(Binding& binding, bool strong) {
	int32_t handle = page::page_binding(&binding)->handle;
	PageSlot* slot = page::slot_at(handle);
	if (slot != nullptr) slot->strong = strong;
	typescript_page_set_wrapper_strength(handle, strong ? 1 : 0);
}

// Every export checks a receiver's and an argument's owner first, so a call through any wrapper of a freed object
// throws.
void forget_wrapper(Binding& binding) {
	PageSlot* slot = page::slot_at(page::page_binding(&binding)->handle);
	if (slot != nullptr) slot->owner = nullptr;
	binding.wrapped = false;
}

}
