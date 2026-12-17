// Companion test GDExtension for test/native_bridge_peer/run-native-bridge-command.ts. Exercises
// addon/include/typescript_native_bridge.h like a native audio plugin: allocates a shared ring buffer, streams float32
// frames from a background thread while signalling the worker, and verifies processed speaker frames. Listed before
// typescript.gdextension in .godot/extension_list.cfg to verify that Engine metadata lookup is deferred past SCENE init.
#include <atomic>
#include <chrono>
#include <cstdint>
#include <thread>

#include <gdextension_interface.h>
#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/classes/ref_counted.hpp>
#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/core/defs.hpp>
#include <godot_cpp/godot.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/string.hpp>

#include "typescript_native_bridge.h"

using godot::Dictionary;
using godot::String;

namespace {

bool bridge_at_scene_init = false;

#ifdef TYPESCRIPT_TSAN_POSITIVE_CONTROL
// Intentional data race for test/threads/run_tsan.sh --positive-control across the peer audio thread and worker callback.
int64_t unsynchronized_touches = 0;
#endif

// Shared ring-buffer layout read by native-bridge.worker.ts: four 64-byte-padded int32 frame counters, ring geometry,
// and float32 microphone (native -> worker) and speaker (worker -> native) rings.
constexpr int32_t MICROPHONE_WRITTEN = 0;
constexpr int32_t MICROPHONE_READ = 16;
constexpr int32_t SPEAKER_WRITTEN = 32;
constexpr int32_t SPEAKER_READ = 48;
constexpr int32_t RING_FRAMES_AT = 64;
constexpr int32_t FRAME_SAMPLES_AT = 65;
constexpr int32_t MICROPHONE_AT = 66; // the microphone ring's first sample, as a float32 index
constexpr int32_t SPEAKER_AT = 67;
constexpr int32_t RING_FRAMES = 256;
constexpr int32_t FRAME_SAMPLES = 160;
constexpr size_t HEADER_BYTES = 512;
constexpr size_t RING_BYTES = static_cast<size_t>(RING_FRAMES) * FRAME_SAMPLES * sizeof(float);
constexpr size_t STREAM_BYTES = HEADER_BYTES + 2 * RING_BYTES;

// A microphone sample, exact in float32, from -0.5 to 0.499; the worker writes back sample * 0.5 + 0.25.
float microphone_sample(int32_t frame, int32_t at) {
	return static_cast<float>((frame * FRAME_SAMPLES + at) % 1000) / 1000.0f - 0.5f;
}

const TypeScriptNativeBridge* resolve_bridge() {
	godot::Engine* engine = godot::Engine::get_singleton();
	if (!engine->has_meta(TYPESCRIPT_NATIVE_BRIDGE_META)) return nullptr;
	int64_t address = engine->get_meta(TYPESCRIPT_NATIVE_BRIDGE_META);
	const auto* bridge = reinterpret_cast<const TypeScriptNativeBridge*>(static_cast<intptr_t>(address));
	if (bridge == nullptr || bridge->version != TYPESCRIPT_NATIVE_BRIDGE_VERSION || bridge->struct_size < sizeof(TypeScriptNativeBridge)) return nullptr;
	return bridge;
}

void sleep_usec(int64_t usec) {
	std::this_thread::sleep_for(std::chrono::microseconds(usec));
}

}

class NativeBridgePeer : public godot::RefCounted {
	GDCLASS(NativeBridgePeer, godot::RefCounted);

	// The user_data of the region's on_worker_notify, freed as soon as close_shared_region returns.
	struct NotifyTarget {
		NativeBridgePeer* peer;
		int64_t callback_usec;
	};

	const TypeScriptNativeBridge* bridge = nullptr;
	int32_t region_id = 0;
	void* data = nullptr;
	NotifyTarget* target = nullptr;
	std::thread audio_thread;
	std::atomic<bool> stopping{false};
	std::atomic<bool> finished{false};
	std::atomic<int64_t> frames_sent{0};
	std::atomic<int64_t> frames_verified{0};
	std::atomic<int64_t> sample_errors{0};
	std::atomic<int64_t> notifications_sent{0};
	std::atomic<int64_t> callbacks_entered{0};
	std::atomic<int64_t> callbacks_left{0};
	// The id notify() passes: the region's id, or any id set_notified_region gives.
	std::atomic<int32_t> notified_region{0};

	static void on_worker_notify(void* user_data) {
		auto* notified = static_cast<NotifyTarget*>(user_data);
		notified->peer->callbacks_entered.fetch_add(1, std::memory_order_relaxed);
		if (notified->callback_usec > 0) sleep_usec(notified->callback_usec);
#ifdef TYPESCRIPT_TSAN_POSITIVE_CONTROL
		unsynchronized_touches += 1;
#endif
		notified->peer->callbacks_left.fetch_add(1, std::memory_order_relaxed);
	}

	void notify() {
		bridge->notify_shared_region(notified_region.load(std::memory_order_relaxed));
		notifications_sent.fetch_add(1, std::memory_order_relaxed);
#ifdef TYPESCRIPT_TSAN_POSITIVE_CONTROL
		unsynchronized_touches += 1;
#endif
	}

	// The audio thread: writes `frames` microphone frames, notifying the worker after each, and checks each speaker frame
	// the worker writes back.
	void stream(int32_t frames, int64_t interval_usec) {
		auto* header = static_cast<int32_t*>(data);
		auto* microphone = reinterpret_cast<float*>(static_cast<uint8_t*>(data) + HEADER_BYTES);
		auto* speaker = reinterpret_cast<float*>(static_cast<uint8_t*>(data) + HEADER_BYTES + RING_BYTES);
		int32_t written = 0;
		int32_t verified = 0;
		auto check_speaker = [&] {
			int32_t ready = __atomic_load_n(&header[SPEAKER_WRITTEN], __ATOMIC_ACQUIRE);
			for (; verified < ready; ++verified) {
				const float* frame = speaker + static_cast<size_t>(verified % RING_FRAMES) * FRAME_SAMPLES;
				for (int32_t at = 0; at < FRAME_SAMPLES; ++at)
					if (frame[at] != microphone_sample(verified, at) * 0.5f + 0.25f) sample_errors.fetch_add(1, std::memory_order_relaxed);
				__atomic_store_n(&header[SPEAKER_READ], verified + 1, __ATOMIC_RELEASE);
			}
			frames_verified.store(verified, std::memory_order_relaxed);
		};
		while (written < frames && !stopping.load(std::memory_order_acquire)) {
			// The worker stops moving frames while the speaker ring is full: notified again, it goes on.
			if (written - __atomic_load_n(&header[MICROPHONE_READ], __ATOMIC_ACQUIRE) >= RING_FRAMES) {
				check_speaker();
				notify();
				sleep_usec(100);
				continue;
			}
			float* frame = microphone + static_cast<size_t>(written % RING_FRAMES) * FRAME_SAMPLES;
			for (int32_t at = 0; at < FRAME_SAMPLES; ++at) frame[at] = microphone_sample(written, at);
			written += 1;
			__atomic_store_n(&header[MICROPHONE_WRITTEN], written, __ATOMIC_RELEASE);
			notify();
			frames_sent.store(written, std::memory_order_relaxed);
			check_speaker();
			sleep_usec(interval_usec);
		}
		auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(30);
		while (verified < written && !stopping.load(std::memory_order_acquire) && std::chrono::steady_clock::now() < deadline) {
			check_speaker();
			notify();
			sleep_usec(200);
		}
		finished.store(true, std::memory_order_release);
	}

	void stop_audio_thread() {
		stopping.store(true, std::memory_order_release);
		if (audio_thread.joinable()) audio_thread.join();
		stopping.store(false, std::memory_order_release);
	}

protected:
	static void _bind_methods() {
		godot::ClassDB::bind_method(godot::D_METHOD("saw_bridge_at_scene_init"), &NativeBridgePeer::saw_bridge_at_scene_init);
		godot::ClassDB::bind_method(godot::D_METHOD("find_bridge"), &NativeBridgePeer::find_bridge);
		godot::ClassDB::bind_method(godot::D_METHOD("create_region", "name", "byte_length", "callback_usec"), &NativeBridgePeer::create_region);
		godot::ClassDB::bind_method(godot::D_METHOD("create_stream_region", "name"), &NativeBridgePeer::create_stream_region);
		godot::ClassDB::bind_method(godot::D_METHOD("write_int32", "index", "value"), &NativeBridgePeer::write_int32);
		godot::ClassDB::bind_method(godot::D_METHOD("start_stream", "frames", "interval_usec"), &NativeBridgePeer::start_stream);
		godot::ClassDB::bind_method(godot::D_METHOD("start_notifying", "interval_usec"), &NativeBridgePeer::start_notifying);
		godot::ClassDB::bind_method(godot::D_METHOD("set_notified_region", "region_id"), &NativeBridgePeer::set_notified_region);
		godot::ClassDB::bind_method(godot::D_METHOD("is_finished"), &NativeBridgePeer::is_finished);
		godot::ClassDB::bind_method(godot::D_METHOD("close_region"), &NativeBridgePeer::close_region);
		godot::ClassDB::bind_method(godot::D_METHOD("counts"), &NativeBridgePeer::counts);
	}

public:
	~NativeBridgePeer() override {
		stop_audio_thread();
		if (region_id > 0) bridge->close_shared_region(region_id);
		delete target;
	}

	bool saw_bridge_at_scene_init() const { return bridge_at_scene_init; }

	// Main thread, as the bridge's header asks.
	bool find_bridge() {
		bridge = resolve_bridge();
		return bridge != nullptr;
	}

	// Returns the region's id, or 0 when the bridge refused it.
	int32_t create_region(const String& name, int64_t byte_length, int64_t callback_usec) {
		if (bridge == nullptr || region_id > 0) return 0;
		target = new NotifyTarget{this, callback_usec};
		region_id = bridge->create_shared_region(name.utf8().get_data(), static_cast<size_t>(byte_length), on_worker_notify, target, &data);
		if (region_id <= 0) {
			delete target;
			target = nullptr;
		}
		notified_region.store(region_id, std::memory_order_relaxed);
		return region_id;
	}

	int32_t create_stream_region(const String& name) {
		if (create_region(name, static_cast<int64_t>(STREAM_BYTES), 0) <= 0) return 0;
		auto* header = static_cast<int32_t*>(data);
		header[RING_FRAMES_AT] = RING_FRAMES;
		header[FRAME_SAMPLES_AT] = FRAME_SAMPLES;
		header[MICROPHONE_AT] = static_cast<int32_t>(HEADER_BYTES / sizeof(float));
		header[SPEAKER_AT] = static_cast<int32_t>((HEADER_BYTES + RING_BYTES) / sizeof(float));
		return region_id;
	}

	void write_int32(int64_t index, int64_t value) {
		if (data != nullptr && index >= 0 && index < 16) static_cast<int32_t*>(data)[index] = static_cast<int32_t>(value);
	}

	void start_stream(int64_t frames, int64_t interval_usec) {
		if (data == nullptr || audio_thread.joinable()) return;
		finished.store(false, std::memory_order_release);
		audio_thread = std::thread([this, frames, interval_usec] { stream(static_cast<int32_t>(frames), interval_usec); });
	}

	// Calls notify() every interval_usec, or without sleeping when it is 0, until close_region.
	void start_notifying(int64_t interval_usec) {
		if (bridge == nullptr || audio_thread.joinable()) return;
		audio_thread = std::thread([this, interval_usec] {
			while (!stopping.load(std::memory_order_acquire)) {
				notify();
				if (interval_usec > 0) sleep_usec(interval_usec);
			}
		});
	}

	// Makes notify() pass `id`, which may name a region another peer created, a closed one, or none.
	void set_notified_region(int64_t id) { notified_region.store(static_cast<int32_t>(id), std::memory_order_relaxed); }

	bool is_finished() const { return finished.load(std::memory_order_acquire); }

	// Stops the audio thread, closes the region, and frees the callback's user_data at once. Returns the on_worker_notify
	// calls under way as close_shared_region returned, which must be 0.
	Dictionary close_region() {
		Dictionary result;
		stop_audio_thread();
		if (region_id <= 0) return result;
		bridge->close_shared_region(region_id);
		result["under_way_after_close"] = callbacks_entered.load() - callbacks_left.load();
		delete target;
		target = nullptr;
		data = nullptr;
		region_id = 0;
		return result;
	}

	Dictionary counts() const {
		Dictionary result;
		result["frames_sent"] = frames_sent.load();
		result["frames_verified"] = frames_verified.load();
		result["sample_errors"] = sample_errors.load();
		result["notifications_sent"] = notifications_sent.load();
		result["callbacks_entered"] = callbacks_entered.load();
		result["callbacks_left"] = callbacks_left.load();
		return result;
	}
};

namespace {

void initialize_native_bridge_peer(godot::ModuleInitializationLevel level) {
	if (level != godot::MODULE_INITIALIZATION_LEVEL_SCENE) return;
	bridge_at_scene_init = godot::Engine::get_singleton()->has_meta(TYPESCRIPT_NATIVE_BRIDGE_META);
	GDREGISTER_CLASS(NativeBridgePeer);
}

void uninitialize_native_bridge_peer(godot::ModuleInitializationLevel) {}

}

extern "C" {
GDExtensionBool GDE_EXPORT native_bridge_peer_library_init(GDExtensionInterfaceGetProcAddress get_proc_address, GDExtensionClassLibraryPtr library, GDExtensionInitialization* initialization) {
	godot::GDExtensionBinding::InitObject init_object(get_proc_address, library, initialization);
	init_object.register_initializer(initialize_native_bridge_peer);
	init_object.register_terminator(uninitialize_native_bridge_peer);
	init_object.set_minimum_library_initialization_level(godot::MODULE_INITIALIZATION_LEVEL_SCENE);
	return init_object.init();
}
}
