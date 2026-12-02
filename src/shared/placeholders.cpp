#include "placeholders.h"

#include <chrono>

#include <godot_cpp/classes/class_db_singleton.hpp>
#include <godot_cpp/classes/script.hpp>
#include <godot_cpp/core/object.hpp>
#include <godot_cpp/templates/hash_map.hpp>
#include <godot_cpp/variant/array.hpp>
#include <godot_cpp/variant/typed_array.hpp>

#include "threads.h"

namespace godot {

std::mutex placeholder_mutex;
ThreadCounters thread_counters;

void count(std::atomic<int64_t>& counter, int64_t by) {
	counter.fetch_add(by, std::memory_order_relaxed);
}

namespace {

int64_t usec_since(std::chrono::steady_clock::time_point started) {
	return std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - started).count();
}

void count_max(std::atomic<int64_t>& counter, int64_t value) {
	int64_t seen = counter.load(std::memory_order_relaxed);
	while (value > seen && !counter.compare_exchange_weak(seen, value, std::memory_order_relaxed)) {
	}
}

bool is_declared_variable(const ScriptDeclarations& declarations, const StringName& name) {
	const int* found = declarations.property_index.getptr(name);
	return found != nullptr && declarations.properties[*found].press.is_empty();
}

bool is_metadata(const StringName& name) {
	return String(name).begins_with("metadata/");
}

}

OffThreadSet off_thread_set(const PlaceholderState& state, const StringName& name) {
	if (!state.made_off_main_thread || state.state == InstanceState::failed) return state.made_off_main_thread ? OffThreadSet::leave_to_owner : OffThreadSet::refuse;
	if (state.declarations != nullptr) return is_declared_variable(*state.declarations, name) ? OffThreadSet::record : OffThreadSet::leave_to_owner;
	if (is_metadata(name) || (state.native_names != nullptr && state.native_names->has(name))) return OffThreadSet::leave_to_owner;
	return OffThreadSet::record;
}

void record_set(PlaceholderState& state, const StringName& name, const Variant& value) {
	state.recorded.emplace_back(name, value);
	state.needs_main.store(true, std::memory_order_release);
	count(thread_counters.recorded_sets);
	if (state.state == InstanceState::live) count(thread_counters.late_sets);
}

bool recorded_value(const PlaceholderState& state, const StringName& name, Variant& value) {
	for (auto at = state.recorded.rbegin(); at != state.recorded.rend(); ++at) {
		if (at->first != name) continue;
		value = at->second;
		return true;
	}
	return false;
}

SetUpPlan plan_set_up(PlaceholderState& state) {
	SetUpPlan plan;
	plan.blind = state.declarations == nullptr;
	if (state.state == InstanceState::placeholder) {
		plan.construct = true;
		state.state = InstanceState::setting_up;
	}
	plan.apply.swap(state.recorded);
	if (!plan.construct && plan.apply.empty()) state.needs_main.store(false, std::memory_order_release);
	return plan;
}

bool set_up_placeholder(PlaceholderState& state, const SetUpActions& actions, PlaceholderSetUpBy by) {
	std::chrono::steady_clock::time_point started = std::chrono::steady_clock::now();
	bool constructed = false;
	for (;;) {
		SetUpPlan plan;
		InstanceState now;
		{
			std::lock_guard<std::mutex> lock(placeholder_mutex);
			// Its own constructor, or a recorded setter, asked again: the object is not there yet.
			if (state.state == InstanceState::setting_up) return false;
			plan = plan_set_up(state);
			now = state.state;
		}
		if (plan.construct) {
			bool made = actions.construct();
			{
				std::lock_guard<std::mutex> lock(placeholder_mutex);
				state.state = made ? InstanceState::live : InstanceState::failed;
				now = state.state;
			}
			count(thread_counters.placeholders_waiting, -1);
			if (!made) count(thread_counters.set_up_failed);
			constructed = made;
		}
		if (plan.apply.empty() && !plan.construct) break;
		for (const std::pair<StringName, Variant>& set : plan.apply) {
			if (now == InstanceState::live && actions.set_on_script(set.first, set.second)) continue;
			actions.set_on_owner(set.first, set.second);
			if (now == InstanceState::live && plan.blind) {
				count(thread_counters.unknown_names);
				actions.report_unknown(set.first);
			}
		}
	}
	if (constructed) {
		count(by == PlaceholderSetUpBy::load ? thread_counters.set_up_by_load : thread_counters.set_up_on_use);
		int64_t took = usec_since(started);
		count(thread_counters.set_up_usec, took);
		count_max(thread_counters.set_up_max_usec, took);
	}
	std::lock_guard<std::mutex> lock(placeholder_mutex);
	return state.state == InstanceState::live;
}

void placeholder_made(PlaceholderState& state) {
	state.made_off_main_thread = true;
	state.state = InstanceState::placeholder;
	state.needs_main.store(true, std::memory_order_release);
	count(thread_counters.placeholders_made);
	count(thread_counters.placeholders_waiting);
}

void placeholder_freed(const PlaceholderState& state) {
	if (state.state != InstanceState::placeholder) return;
	count(thread_counters.placeholders_waiting, -1);
	count(thread_counters.freed_before_set_up);
}

namespace {

// Both hold StringNames, so clear_placeholder_caches empties them while the engine's StringName table still exists.
std::mutex native_names_mutex;
HashMap<StringName, std::shared_ptr<const HashSet<StringName>>> native_names_cache;
HashMap<StringName, std::vector<StringName>> object_holding_cache;

}

void clear_placeholder_caches() {
	std::lock_guard<std::mutex> lock(native_names_mutex);
	native_names_cache.clear();
	object_holding_cache.clear();
}

std::shared_ptr<const HashSet<StringName>> native_property_names_of(const StringName& class_name) {
	std::mutex& mutex = native_names_mutex;
	HashMap<StringName, std::shared_ptr<const HashSet<StringName>>>& cache = native_names_cache;
	{
		std::lock_guard<std::mutex> lock(mutex);
		const std::shared_ptr<const HashSet<StringName>>* found = cache.getptr(class_name);
		if (found != nullptr) return *found;
	}
	ClassDBSingleton* class_db = ClassDBSingleton::get_singleton();
	StringName parent = class_db->get_parent_class(class_name);
	// Each class adds its own properties to its parent's set, so a class's first use reads only the property lists
	// of the classes no earlier use has read.
	auto names = parent == StringName() ? std::make_shared<HashSet<StringName>>() : std::make_shared<HashSet<StringName>>(*native_property_names_of(parent));
	TypedArray<Dictionary> own = class_db->class_get_property_list(class_name, true);
	const Variant usage_key("usage"), name_key("name");
	for (int64_t at = 0; at < own.size(); ++at) {
		Dictionary property = own[at];
		if (int64_t(property[usage_key]) & (PROPERTY_USAGE_CATEGORY | PROPERTY_USAGE_GROUP | PROPERTY_USAGE_SUBGROUP)) continue;
		names->insert(property[name_key]);
	}
	std::lock_guard<std::mutex> lock(mutex);
	const std::shared_ptr<const HashSet<StringName>>* found = cache.getptr(class_name);
	if (found != nullptr) return *found;
	cache.insert(class_name, names);
	return names;
}

namespace {

// A class's registered stored properties that can hold an object, cached per class (main thread).
const std::vector<StringName>& object_holding_properties(const StringName& class_name) {
	HashMap<StringName, std::vector<StringName>>& cache = object_holding_cache;
	std::vector<StringName>* found = cache.getptr(class_name);
	if (found != nullptr) return *found;
	std::vector<StringName> names;
	TypedArray<Dictionary> list = ClassDBSingleton::get_singleton()->class_get_property_list(class_name, false);
	const Variant usage_key("usage"), name_key("name"), type_key("type");
	const StringName script_name("script");
	for (int64_t at = 0; at < list.size(); ++at) {
		Dictionary property = list[at];
		if (!(int64_t(property[usage_key]) & PROPERTY_USAGE_STORAGE)) continue;
		int64_t type = property[type_key];
		if (type != Variant::OBJECT && type != Variant::ARRAY && type != Variant::DICTIONARY && type != Variant::NIL) continue;
		StringName name = property[name_key];
		if (name == script_name) continue;
		names.push_back(name);
	}
	cache.insert(class_name, names);
	return *cache.getptr(class_name);
}

struct Gathering {
	HashSet<uint64_t> visited;
	std::vector<ObjectID> found;
	size_t wanted = 0;
	int64_t objects = 0;
	bool done() const { return found.size() >= wanted; }
};

void gather_object(Gathering& gathering, Object* object);

void gather_value(Gathering& gathering, const Variant& value) {
	if (gathering.done()) return;
	switch (value.get_type()) {
		case Variant::OBJECT: {
			Object* object = value;
			if (object != nullptr) gather_object(gathering, object);
			break;
		}
		case Variant::ARRAY: {
			Array items = value;
			for (int64_t at = 0; at < items.size() && !gathering.done(); ++at) gather_value(gathering, items[at]);
			break;
		}
		case Variant::DICTIONARY: {
			Dictionary entries = value;
			Array keys = entries.keys();
			for (int64_t at = 0; at < keys.size() && !gathering.done(); ++at) {
				gather_value(gathering, keys[at]);
				gather_value(gathering, entries[keys[at]]);
			}
			break;
		}
		default:
			break;
	}
}

void gather_object(Gathering& gathering, Object* object) {
	uint64_t id = object->get_instance_id();
	if (gathering.visited.has(id) || Object::cast_to<Script>(object) != nullptr) return;
	gathering.visited.insert(id);
	gathering.objects += 1;
	for (const StringName& name : object_holding_properties(object->get_class())) {
		if (gathering.done()) return;
		gather_value(gathering, object->get(name));
	}
	TypedArray<StringName> meta = object->get_meta_list();
	for (int64_t at = 0; at < meta.size() && !gathering.done(); ++at) gather_value(gathering, object->get_meta(meta[at]));
	PlaceholderState* placeholder = placeholder_state_of(object);
	if (placeholder != nullptr) {
		std::vector<std::pair<StringName, Variant>> recorded;
		bool waiting = false;
		{
			std::lock_guard<std::mutex> lock(placeholder_mutex);
			recorded = placeholder->recorded;
			waiting = placeholder->state == InstanceState::placeholder;
		}
		for (const std::pair<StringName, Variant>& set : recorded) gather_value(gathering, set.second);
		if (waiting && !gathering.done()) gathering.found.push_back(ObjectID(id));
		return;
	}
	// A script's own properties are not in ClassDB: a set-up TypeScript object's declared ones, a GDScript's members.
	Ref<Script> script = object->get_script();
	if (script.is_null()) return;
	TypedArray<Dictionary> properties = script->get_script_property_list();
	const Variant name_key("name"), usage_key("usage");
	for (int64_t at = 0; at < properties.size() && !gathering.done(); ++at) {
		Dictionary property = properties[at];
		if (int64_t(property.get(usage_key, 0)) & (PROPERTY_USAGE_CATEGORY | PROPERTY_USAGE_GROUP | PROPERTY_USAGE_SUBGROUP)) continue;
		gather_value(gathering, object->get(property.get(name_key, StringName())));
	}
}

}

std::vector<ObjectID> placeholders_reachable_from(Object* root) {
	Gathering gathering;
	gathering.wanted = static_cast<size_t>(std::max<int64_t>(thread_counters.placeholders_waiting.load(std::memory_order_relaxed), 0));
	if (root != nullptr && gathering.wanted > 0) gather_object(gathering, root);
	count(thread_counters.walk_objects, gathering.objects);
	return gathering.found;
}

void set_up_placeholders_reachable_from(Object* root) {
	if (thread_counters.placeholders_waiting.load(std::memory_order_relaxed) <= 0 || root == nullptr) {
		count(thread_counters.walks_skipped);
		return;
	}
	std::chrono::steady_clock::time_point started = std::chrono::steady_clock::now();
	count(thread_counters.walks);
	// Gathered first, then set up: set-up runs constructors and setters, which could change or free what the walk
	// has not visited yet.
	for (ObjectID id : placeholders_reachable_from(root)) {
		Object* object = ObjectDB::get_instance(id);
		if (object != nullptr) set_up_placeholder_of(object, PlaceholderSetUpBy::load);
	}
	int64_t took = usec_since(started);
	count(thread_counters.walk_usec, took);
	count_max(thread_counters.walk_max_usec, took);
}

Dictionary thread_statistics() {
	Dictionary result;
	const std::pair<const char*, const std::atomic<int64_t>*> counters[] = {
		{"placeholders_made", &thread_counters.placeholders_made},
		{"placeholders_waiting", &thread_counters.placeholders_waiting},
		{"set_up_on_use", &thread_counters.set_up_on_use},
		{"set_up_by_load", &thread_counters.set_up_by_load},
		{"freed_before_set_up", &thread_counters.freed_before_set_up},
		{"set_up_failed", &thread_counters.set_up_failed},
		{"set_up_usec", &thread_counters.set_up_usec},
		{"set_up_max_usec", &thread_counters.set_up_max_usec},
		{"walks", &thread_counters.walks},
		{"walks_skipped", &thread_counters.walks_skipped},
		{"walk_objects", &thread_counters.walk_objects},
		{"walk_usec", &thread_counters.walk_usec},
		{"walk_max_usec", &thread_counters.walk_max_usec},
		{"recorded_sets", &thread_counters.recorded_sets},
		{"late_sets", &thread_counters.late_sets},
		{"calls_refused_off_main_thread", &thread_counters.calls_refused_off_main_thread},
		{"missing_methods_off_main_thread", &thread_counters.missing_methods_off_main_thread},
		{"notifications_dropped", &thread_counters.notifications_dropped},
		{"unknown_names", &thread_counters.unknown_names},
		{"constructed_off_main_thread", &thread_counters.constructed_off_main_thread},
		{"runtime_refused_off_main_thread", &thread_counters.runtime_refused_off_main_thread},
	};
	for (const auto& counter : counters) result[counter.first] = counter.second->load(std::memory_order_relaxed);
	add_declarations_statistics(result);
	return result;
}

}
