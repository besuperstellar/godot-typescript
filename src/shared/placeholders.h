#pragma once

#include <atomic>
#include <functional>
#include <memory>
#include <mutex>
#include <utility>
#include <vector>

#include <godot_cpp/classes/object.hpp>
#include <godot_cpp/templates/hash_set.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/string_name.hpp>
#include <godot_cpp/variant/variant.hpp>

#include "declarations.h"

// A placeholder is a script instance made off the main thread: C++ only, answering Godot from the declarations and
// recording what Godot sets, until the main thread sets it up (makes its JavaScript object, then applies the recorded
// values in order). Not Godot's editor placeholder (PlaceHolderScriptInstance). No V8 here: the language supplies
// the steps that need it (SetUpActions).
namespace godot {

enum class InstanceState { live, placeholder, setting_up, failed };
// What set a placeholder up, for the counters: its first use, or the walk in a load binding.
enum class PlaceholderSetUpBy { use, load };

struct PlaceholderState {
	// Set once, when made. An instance made on the main thread never reads the fields below.
	bool made_off_main_thread = false;
	// The lock's fast path: true while the main thread has work for this instance (no JS object yet, or values
	// recorded off the main thread). Written under placeholder_mutex, read without it.
	std::atomic<bool> needs_main{false};
	// Guarded by placeholder_mutex. Only the main thread changes state once the instance exists.
	InstanceState state = InstanceState::live;
	std::vector<std::pair<StringName, Variant>> recorded; // in the order Godot set them
	std::shared_ptr<const ScriptDeclarations> declarations; // what it answers with until set up; null: blind
	std::shared_ptr<const HashSet<StringName>> native_names; // the owner class's ClassDB properties
};

extern std::mutex placeholder_mutex;

// What a set off the main thread does: keep it for set-up, leave it to the owner object, or refuse it.
enum class OffThreadSet { record, leave_to_owner, refuse };
OffThreadSet off_thread_set(const PlaceholderState& state, const StringName& name); // under placeholder_mutex
// Under placeholder_mutex: records the value and counts it.
void record_set(PlaceholderState& state, const StringName& name, const Variant& value);
// Under placeholder_mutex: the last value recorded for `name` and not applied yet.
bool recorded_value(const PlaceholderState& state, const StringName& name, Variant& value);

// Set-up, planned under placeholder_mutex: whether the JS object must be made, and the values to apply, in order.
struct SetUpPlan {
	bool construct = false;
	bool blind = false;
	std::vector<std::pair<StringName, Variant>> apply;
};
SetUpPlan plan_set_up(PlaceholderState& state);

// Set-up, executed on the main thread outside the mutex, through the language's callbacks.
struct SetUpActions {
	std::function<bool()> construct; // the class constructed around the existing owner; false if it failed
	std::function<bool(const StringName&, const Variant&)> set_on_script; // false: the script has no such property
	std::function<void(const StringName&, const Variant&)> set_on_owner;
	std::function<void(const StringName&)> report_unknown; // blind: "'x' was set while loading off the main thread …"
};
// Main thread: plans, executes, and loops if a loader thread recorded more meanwhile. False while it has no object
// (its script failed, or this is a call from its own constructor).
bool set_up_placeholder(PlaceholderState& state, const SetUpActions& actions, PlaceholderSetUpBy by);

// Made off the main thread: counts it as waiting until it is set up or freed.
void placeholder_made(PlaceholderState& state);
// Freed before it was set up.
void placeholder_freed(const PlaceholderState& state);

// The owner class's ClassDB property names, cached per class, mutex-guarded, any thread: the one cache the recorder
// and Runtime::native_property_names_of both read.
std::shared_ptr<const HashSet<StringName>> native_property_names_of(const StringName& class_name);
// uninitialize_typescript, beside Runtime::shut_down.
void clear_placeholder_caches();

// Supplied by the language (src/shared/language.cpp): the placeholder state of `object`'s script instance when it is one of
// ours made off the main thread, else null.
PlaceholderState* placeholder_state_of(Object* object);
// Supplied by the language: sets up `object`'s placeholder if it has one waiting (main thread).
void set_up_placeholder_of(Object* object, PlaceholderSetUpBy by);

// Main thread: sets up every placeholder reachable from `root` through stored values, inner objects first. Returns at
// once while no placeholder is waiting.
void set_up_placeholders_reachable_from(Object* root);
// What it gathers, in set-up order (post-order: what an object holds before the object).
std::vector<ObjectID> placeholders_reachable_from(Object* root);

// The counters TypeScript.thread_statistics() reports. Relaxed: they count, they order nothing.
struct ThreadCounters {
	std::atomic<int64_t> placeholders_made{0};
	std::atomic<int64_t> placeholders_waiting{0};
	std::atomic<int64_t> set_up_on_use{0};
	std::atomic<int64_t> set_up_by_load{0};
	// A placeholder's end other than set-up: its object freed first, or its constructor failed. With the two above and
	// the waiting count they add up to placeholders_made.
	std::atomic<int64_t> freed_before_set_up{0};
	std::atomic<int64_t> set_up_failed{0};
	std::atomic<int64_t> set_up_usec{0};
	std::atomic<int64_t> set_up_max_usec{0};
	std::atomic<int64_t> walks{0};
	std::atomic<int64_t> walks_skipped{0};
	std::atomic<int64_t> walk_objects{0};
	std::atomic<int64_t> walk_usec{0};
	std::atomic<int64_t> walk_max_usec{0};
	std::atomic<int64_t> recorded_sets{0};
	std::atomic<int64_t> late_sets{0};
	std::atomic<int64_t> calls_refused_off_main_thread{0};
	std::atomic<int64_t> missing_methods_off_main_thread{0};
	std::atomic<int64_t> notifications_dropped{0};
	std::atomic<int64_t> unknown_names{0};
	std::atomic<int64_t> constructed_off_main_thread{0};
	std::atomic<int64_t> runtime_refused_off_main_thread{0};
};
extern ThreadCounters thread_counters;
void count(std::atomic<int64_t>& counter, int64_t by = 1);
Dictionary thread_statistics();

}
