#include "shared_memory_bridge.h"

#include <algorithm>
#include <condition_variable>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <mutex>
#include <optional>

#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "runtime.h"
#include "script_files.h"
#include "shared_region_ids.h"
#include "typescript_native_bridge.h"

using godot::String;

namespace jsb {

namespace {

// Static lock-free table read by notify_shared_region so real-time callers never touch freed memory or take a mutex.
// Structural mutations hold regions_mutex; only SUBSCRIBER_NOTIFIED bit transitions happen lock-free via CAS/fetch_and.
struct RegionSlot {
	std::atomic<int32_t> active_id{0}; // open region id occupying this slot, or 0 once closed
	// Non-zero entries hold active worker mappings. Only worker unmap clears an entry to 0, keeping the slot reserved
	// until active_id == 0 and every mapping has unmapped.
	std::atomic<uint64_t> subscribers[REGION_SUBSCRIBERS]{};
};

static_assert(std::atomic<int32_t>::is_always_lock_free && std::atomic<uint64_t>::is_always_lock_free);
// Diagnostic strings in create_shared_region and open_region hard-code these two capacities.
static_assert(REGION_SLOTS == 64 && REGION_SUBSCRIBERS == 16);

RegionSlot region_slots[REGION_SLOTS];

// Metadata for an open region; mutable fields are guarded by regions_mutex.
struct SharedRegion {
	const int32_t id;
	const std::string name;
	// Single BackingStore shared across all worker SharedArrayBuffers: V8 forbids passing the same raw pointer to
	// SharedArrayBuffer::NewBackingStore more than once (v8-array-buffer.h).
	std::shared_ptr<v8::BackingStore> memory;
	void (*on_worker_notify)(void* user_data) = nullptr;
	void* user_data = nullptr;
	int32_t callbacks_running = 0; // in-flight on_worker_notify invocations

	SharedRegion(int32_t id, std::string name, std::shared_ptr<v8::BackingStore> memory) : id(id), name(std::move(name)), memory(std::move(memory)) {}
};

constexpr size_t REGION_ALIGNMENT = 64;

std::mutex regions_mutex;
std::condition_variable callbacks_returned;
std::map<int32_t, std::shared_ptr<SharedRegion>> regions_by_id;
std::map<std::string, int32_t> region_ids_by_name;
uint32_t next_generation = 1;
std::atomic<int64_t> regions_open{0};
std::atomic<int64_t> mappings_open{0};

#ifdef TYPESCRIPT_TSAN_POSITIVE_CONTROL
// Intentional data race enabled only by test/threads/run_tsan.sh --positive-control to verify TSan coverage across
// notify_shared_region and take_notified.
int64_t unsynchronized_notifications = 0;
#endif

void free_region_memory(void* data, size_t, void*) {
	std::free(data);
}

void trace(const String& text) {
	godot::UtilityFunctions::print_verbose("TypeScript: ", text);
}

String region_text(int32_t id, const std::string& name) {
	return String("shared region ") + String::num_int64(id) + " '" + String::utf8(name.c_str()) + "'";
}

// Caller holds regions_mutex. Returns the lowest index with active_id == 0 and all subscriber words == 0, or REGION_SLOTS.
uint32_t free_slot() {
	for (uint32_t slot = 0; slot < REGION_SLOTS; ++slot) {
		const RegionSlot& candidate = region_slots[slot];
		if (candidate.active_id.load(std::memory_order_relaxed) != 0) continue;
		if (std::ranges::all_of(candidate.subscribers, [](const std::atomic<uint64_t>& word) { return word.load(std::memory_order_relaxed) == 0; })) return slot;
	}
	return REGION_SLOTS;
}

int32_t create_shared_region(const char* name, size_t byte_length, void (*on_worker_notify)(void* user_data), void* user_data, void** out_data) {
	std::string text = name == nullptr ? std::string() : std::string(name);
	auto refuse = [&](const char* reason) {
		godot::UtilityFunctions::push_error("TypeScript: create_shared_region('", String::utf8(text.c_str()), "', ", static_cast<int64_t>(byte_length), "): ", reason);
		return 0;
	};
	if (out_data == nullptr) return refuse("out_data is NULL");
	*out_data = nullptr;
	if (text.empty()) return refuse("the name is empty");
	if (byte_length == 0) return refuse("byte_length is 0");
	if (byte_length > v8::ArrayBuffer::kMaxByteLength) return refuse("byte_length is more than V8 lets a SharedArrayBuffer hold");
	// std::aligned_alloc requires the byte size to be an exact multiple of the alignment.
	size_t allocated = (byte_length + REGION_ALIGNMENT - 1) / REGION_ALIGNMENT * REGION_ALIGNMENT;
	void* data = std::aligned_alloc(REGION_ALIGNMENT, allocated);
	if (data == nullptr) return refuse("the memory couldn't be allocated");
	std::memset(data, 0, allocated);
	std::shared_ptr<v8::BackingStore> memory = v8::SharedArrayBuffer::NewBackingStore(data, byte_length, free_region_memory, nullptr);
	int32_t id = 0;
	const char* refusal = nullptr;
	{
		std::lock_guard<std::mutex> lock(regions_mutex);
		uint32_t slot = REGION_SLOTS;
		if (region_ids_by_name.contains(text)) refusal = "another open region has that name";
		else if (next_generation == REGION_GENERATIONS) refusal = "the library has given out all 16,777,215 region ids since it loaded";
		else if ((slot = free_slot()) == REGION_SLOTS) refusal = "64 regions are open or still mapped by a worker, the most there can be";
		else {
			id = encode_region_id(next_generation++, slot);
			auto region = std::make_shared<SharedRegion>(id, text, memory);
			region->on_worker_notify = on_worker_notify;
			region->user_data = user_data;
			regions_by_id.emplace(id, std::move(region));
			region_ids_by_name.emplace(text, id);
			region_slots[slot].active_id.store(id, std::memory_order_release);
		}
	}
	if (id == 0) return refuse(refusal);
	regions_open.fetch_add(1, std::memory_order_relaxed);
	*out_data = data;
	trace(region_text(id, text) + " created, " + String::num_int64(static_cast<int64_t>(byte_length)) + " bytes");
	return id;
}

void close_shared_region(int32_t region_id) {
	std::shared_ptr<SharedRegion> region;
	std::shared_ptr<v8::BackingStore> memory;
	size_t mapped = 0;
	{
		std::unique_lock<std::mutex> lock(regions_mutex);
		auto found = regions_by_id.find(region_id);
		if (found == regions_by_id.end()) return;
		region = found->second;
		regions_by_id.erase(found);
		region_ids_by_name.erase(region->name);
		RegionSlot& slot = region_slots[decode_region_slot(region_id)];
		slot.active_id.store(0, std::memory_order_release);
		mapped = static_cast<size_t>(std::ranges::count_if(slot.subscribers, [region_id](const std::atomic<uint64_t>& word) { return subscriber_region(word.load(std::memory_order_relaxed)) == region_id; }));
		region->on_worker_notify = nullptr;
		region->user_data = nullptr;
		// Releases regions_mutex while waiting so in-flight callbacks can re-acquire it to decrement callbacks_running.
		callbacks_returned.wait(lock, [&region] { return region->callbacks_running == 0; });
		memory = std::move(region->memory);
	}
	regions_open.fetch_sub(1, std::memory_order_relaxed);
	String kept = mapped == 0 ? String() : String(", its memory kept while ") + String::num_int64(static_cast<int64_t>(mapped)) + (mapped == 1 ? " worker maps it" : " workers map it");
	trace(region_text(region->id, region->name) + " closed" + kept);
}

// Real-time safe: must remain lock-free and allocation-free. Neither TSan nor unit tests catch accidental locks or
// heap allocations, so keep this loop minimal and auditable by inspection.
void notify_shared_region(int32_t region_id) {
	if (region_id <= 0) return; // 0 marks unused slots and subscriber words
	RegionSlot& slot = region_slots[decode_region_slot(region_id)];
	if (slot.active_id.load(std::memory_order_acquire) != region_id) return;
	for (std::atomic<uint64_t>& subscriber : slot.subscribers) {
		uint64_t word = subscriber.load(std::memory_order_relaxed);
		// CAS ensures we set SUBSCRIBER_NOTIFIED only while `subscriber` still belongs to `region_id` (not cleared by
		// unmap or reassigned to a newer generation). Release ordering publishes caller writes to take_notified's acquire.
		while (subscriber_region(word) == region_id && !subscriber.compare_exchange_weak(word, word | SUBSCRIBER_NOTIFIED, std::memory_order_release, std::memory_order_relaxed)) {
		}
		if (subscriber_region(word) == region_id) wake_slot_at(subscriber_wake_index(word))->signal();
	}
#ifdef TYPESCRIPT_TSAN_POSITIVE_CONTROL
	unsynchronized_notifications += 1;
#endif
}

const TypeScriptNativeBridge NATIVE_BRIDGE_TABLE = {
	TYPESCRIPT_NATIVE_BRIDGE_VERSION,
	static_cast<uint32_t>(sizeof(TypeScriptNativeBridge)),
	create_shared_region,
	close_shared_region,
	notify_shared_region,
};

WorkerRegions& regions_of(const v8::FunctionCallbackInfo<v8::Value>& info) {
	return *static_cast<WorkerRegions*>(info.Data().As<v8::External>()->Value());
}

const RegionMapping* mapping_at(const WorkerRegions& regions, v8::Local<v8::Value> id) {
	if (!id->IsInt32()) return nullptr;
	auto found = regions.mappings.find(id.As<v8::Int32>()->Value());
	return found == regions.mappings.end() ? nullptr : &found->second;
}

void unmap(const WorkerRegions& regions, const RegionMapping& mapping, const char* suffix) {
	{
		std::lock_guard<std::mutex> lock(regions_mutex);
		mapping.subscriber->store(0, std::memory_order_relaxed);
	}
	mappings_open.fetch_sub(1, std::memory_order_relaxed);
	trace(String("worker ") + String::num_int64(regions.worker) + " unmapped " + region_text(mapping.region_id, mapping.region_name) + suffix);
}

void open_region(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	WorkerRegions& regions = regions_of(info);
	std::string name = utf8_std_string(string_from_js(isolate, info[0]));
	std::optional<RegionMapping> mapping;
	std::shared_ptr<v8::BackingStore> memory;
	bool full = false;
	{
		std::lock_guard<std::mutex> lock(regions_mutex);
		auto id = region_ids_by_name.find(name);
		if (id != region_ids_by_name.end()) {
			SharedRegion& region = *regions_by_id.at(id->second);
			RegionSlot& slot = region_slots[decode_region_slot(region.id)];
			auto unused = std::ranges::find_if(slot.subscribers, [](const std::atomic<uint64_t>& word) { return word.load(std::memory_order_relaxed) == 0; });
			if (unused == std::ranges::end(slot.subscribers)) full = true;
			else {
				unused->store(subscriber_word(region.id, wake_slot_index(regions.wake)), std::memory_order_release);
				mapping = RegionMapping{region.id, region.name, unused};
				memory = region.memory;
			}
		}
	}
	if (!mapping) {
		String reason = full ? String("16 mappings of the region are open, the most a region can have across every worker; a region.close() ends one") : String("no shared region of that name is open; another extension creates one with create_shared_region (addons/typescript/include/typescript_native_bridge.h)");
		isolate->ThrowException(v8::Exception::TypeError(string_to_js(isolate, String("openSharedMemory('") + String::utf8(name.c_str()) + "'): " + reason)));
		return;
	}
	mappings_open.fetch_add(1, std::memory_order_relaxed);
	int32_t id = regions.next_id++;
	trace(String("worker ") + String::num_int64(regions.worker) + " mapped " + region_text(mapping->region_id, mapping->region_name) + ", " + String::num_int64(static_cast<int64_t>(memory->ByteLength())) + " bytes");
	regions.mappings.emplace(id, std::move(*mapping));
	v8::Local<v8::Value> result[2] = {v8::Integer::New(isolate, id), v8::SharedArrayBuffer::New(isolate, std::move(memory))};
	info.GetReturnValue().Set(v8::Array::New(isolate, result, 2));
}

// Invokes on_worker_notify outside regions_mutex while pinning the callback with callbacks_running.
void notify_from_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	const RegionMapping* mapping = mapping_at(regions_of(info), info[0]);
	if (mapping == nullptr) return;
	std::shared_ptr<SharedRegion> region;
	void (*callback)(void* user_data) = nullptr;
	void* user_data = nullptr;
	{
		std::lock_guard<std::mutex> lock(regions_mutex);
		auto found = regions_by_id.find(mapping->region_id);
		if (found == regions_by_id.end() || found->second->on_worker_notify == nullptr) return;
		region = found->second;
		callback = region->on_worker_notify;
		user_data = region->user_data;
		region->callbacks_running += 1;
	}
	callback(user_data);
	std::lock_guard<std::mutex> lock(regions_mutex);
	if (--region->callbacks_running == 0) callbacks_returned.notify_all();
}

void close_from_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	WorkerRegions& regions = regions_of(info);
	const RegionMapping* mapping = mapping_at(regions, info[0]);
	if (mapping == nullptr) return;
	unmap(regions, *mapping, "");
	regions.mappings.erase(info[0].As<v8::Int32>()->Value());
}

}

void publish_native_bridge() {
	godot::Engine::get_singleton()->set_meta(TYPESCRIPT_NATIVE_BRIDGE_META, static_cast<int64_t>(reinterpret_cast<intptr_t>(&NATIVE_BRIDGE_TABLE)));
}

void withdraw_native_bridge() {
	godot::Engine::get_singleton()->remove_meta(TYPESCRIPT_NATIVE_BRIDGE_META);
}

WorkerRegions::WorkerRegions(int64_t worker, WorkerWakeSlot* wake) : worker(worker), wake(wake) {}

void WorkerRegions::add_natives(v8::Local<v8::Context> local, v8::Local<v8::Object> natives) {
	v8::Isolate* isolate = local->GetIsolate();
	v8::Local<v8::External> data = v8::External::New(isolate, this);
	auto add = [&](const char* name, v8::FunctionCallback callback) {
		natives->Set(local, v8::String::NewFromUtf8(isolate, name).ToLocalChecked(), v8::Function::New(local, callback, data).ToLocalChecked()).Check();
	};
	add("regionOpen", open_region);
	add("regionNotify", notify_from_worker);
	add("regionClose", close_from_worker);
}

std::vector<int32_t> WorkerRegions::take_notified() {
	std::vector<int32_t> notified;
	// Only this worker thread unmaps entries in `mappings`, so each subscriber pointer remains bound to this mapping.
	for (const auto& [id, mapping] : mappings)
		if ((mapping.subscriber->fetch_and(~SUBSCRIBER_NOTIFIED, std::memory_order_acquire) & SUBSCRIBER_NOTIFIED) != 0) notified.push_back(id);
#ifdef TYPESCRIPT_TSAN_POSITIVE_CONTROL
	if (!notified.empty()) unsynchronized_notifications += 1;
#endif
	return notified;
}

void WorkerRegions::unmap_all() {
	for (const auto& [id, mapping] : mappings) unmap(*this, mapping, ", with its worker");
	mappings.clear();
}

int64_t open_shared_regions() {
	return regions_open.load(std::memory_order_relaxed);
}

int64_t open_region_mappings() {
	return mappings_open.load(std::memory_order_relaxed);
}

}
