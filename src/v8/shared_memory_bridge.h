#pragma once

#include <atomic>
#include <cstdint>
#include <map>
#include <string>
#include <vector>

#include <v8.h>

#include "worker_wake.h"

// Shared-memory bridge between companion GDExtensions (addon/include/typescript_native_bridge.h) and native worker
// isolates (`self.openSharedMemory`). `notify_shared_region` is lock-free over a static atomic table; creation,
// close, map, and unmap synchronize under `regions_mutex`, which is never held across `on_worker_notify` callbacks.
namespace jsb {

// Publishes and removes the TypeScriptNativeBridge pointer on Engine metadata during SCENE init/uninit (main thread).
void publish_native_bridge();
void withdraw_native_bridge();

struct RegionMapping {
	int32_t region_id;
	std::string region_name;
	std::atomic<uint64_t>* subscriber; // slot entry reserved by this mapping until unmap
};

// Per-worker shared-region mappings, accessed exclusively on that worker's thread.
struct WorkerRegions {
	const int64_t worker;
	WorkerWakeSlot* const wake;                // wake slot encoded into each subscriber word
	std::map<int32_t, RegionMapping> mappings; // keyed by worker-local JS handle id
	int32_t next_id = 1;

	WorkerRegions(int64_t worker, WorkerWakeSlot* wake);

	void add_natives(v8::Local<v8::Context> local, v8::Local<v8::Object> natives);
	// Clears SUBSCRIBER_NOTIFIED and returns local handle ids for mappings notified since the previous check.
	std::vector<int32_t> take_notified();
	// Releases all mapping slots on worker exit; BackingStores survive until V8 disposes the worker's SharedArrayBuffers.
	void unmap_all();
};

// Current count of unclosed regions for runtime_statistics().workers.shared_regions.
int64_t open_shared_regions();
// Current count of active worker mappings for runtime_statistics().workers.open_region_mappings.
int64_t open_region_mappings();

}
