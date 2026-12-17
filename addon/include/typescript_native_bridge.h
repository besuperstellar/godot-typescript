/* C ABI table for sharing 64-byte-aligned memory regions between another GDExtension and native TypeScript worker
 * isolates (`self.openSharedMemory(name)`), without copying or hopping through the main thread. To avoid exporting
 * extra dynamic symbols from libtypescript, the runtime publishes a `const TypeScriptNativeBridge*` pointer as an
 * integer on Godot's `Engine` singleton metadata under `TYPESCRIPT_NATIVE_BRIDGE_META`.
 *
 * Look up the table on the main thread when starting native streaming (for example, when audio capture begins):
 *
 *   const TypeScriptNativeBridge* bridge = NULL;
 *   if (engine->has_meta(TYPESCRIPT_NATIVE_BRIDGE_META)) {
 *       bridge = (const TypeScriptNativeBridge*)(intptr_t)(int64_t)engine->get_meta(TYPESCRIPT_NATIVE_BRIDGE_META);
 *   }
 *   if (bridge != NULL && (bridge->version != TYPESCRIPT_NATIVE_BRIDGE_VERSION ||
 *           bridge->struct_size < sizeof(TypeScriptNativeBridge))) bridge = NULL;
 *
 * Do not query `Engine` metadata during your extension's `SCENE` initializer (Godot initializes GDExtensions in
 * `.godot/extension_list.cfg` order, so TypeScript may not have published the metadata yet), and do not query it off
 * the main thread (`Object` metadata has no lock). The table remains valid until TypeScript's `SCENE` teardown. */
#ifndef TYPESCRIPT_NATIVE_BRIDGE_H
#define TYPESCRIPT_NATIVE_BRIDGE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define TYPESCRIPT_NATIVE_BRIDGE_META "_typescript_native_bridge"
#define TYPESCRIPT_NATIVE_BRIDGE_VERSION 1u

typedef struct TypeScriptNativeBridge {
	uint32_t version;     /* TYPESCRIPT_NATIVE_BRIDGE_VERSION */
	uint32_t struct_size; /* sizeof(TypeScriptNativeBridge) when libtypescript was compiled */

	/* Allocates a zeroed, 64-byte-aligned region of `byte_length` bytes published under `name` for workers to map via
	 * `self.openSharedMemory(name)`, writing its address to `*out_data` (valid for native access until
	 * `close_shared_region(region_id)` returns). Returns a positive `region_id` (>= 64, never reused), or 0 after
	 * logging an error if `out_data` is NULL, `name` is NULL/empty or already open, `byte_length` is 0 or exceeds V8's
	 * `SharedArrayBuffer` limit, allocation fails, all 64 region slots are occupied (regions closed while still mapped
	 * by a worker hold their slot until every worker calls `region.close()` or exits), or all 16,777,215 region IDs
	 * have been issued. At most 16 concurrent worker mappings are allowed per region across all workers.
	 *
	 * libtypescript allocates and refcounts `*out_data`, so callers must never free it; if workers still hold
	 * `SharedArrayBuffer` views after `close_shared_region`, the backing memory survives until those views are
	 * released.
	 *
	 * `on_worker_notify` (optional, may be NULL) runs synchronously on the calling worker thread each time JS calls
	 * `region.notify()`. It must return promptly and must never call `close_shared_region` (which waits for in-flight
	 * callbacks and would deadlock). */
	int32_t (*create_shared_region)(const char* name, size_t byte_length, void (*on_worker_notify)(void* user_data),
			void* user_data, void** out_data);

	/* Unregisters `region_id` so workers can no longer open it, releases its `name` for reuse, stops future wakes and
	 * `on_worker_notify` calls, and blocks until any in-flight `on_worker_notify` calls return so `user_data` can be
	 * freed immediately. Unknown or already-closed IDs are ignored. */
	void (*close_shared_region)(int32_t region_id);

	/* Coalesces a notification and wakes every worker currently mapping `region_id` to run `region.onnotify` on its
	 * event loop. Lock-free and allocation-free, safe to call from real-time audio threads. Unknown or closed IDs are
	 * ignored. */
	void (*notify_shared_region)(int32_t region_id);
} TypeScriptNativeBridge;

#ifdef __cplusplus
}
#endif

#endif
