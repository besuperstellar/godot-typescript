# Performance

TypeScript runs at about GDScript's speed. Calls into the engine are faster, a script on every node is slightly slower, and garbage collection adds pauses GDScript doesn't have. You also pay in download size, memory and startup time.

Unless noted, each number here is from a Galaxy Tab S10 FE, an Android tablet, against typed GDScript.

## At a glance

- **[Engine calls](#single-operations)** are 12–45% faster than GDScript's. Plain arithmetic is 12 times faster.
- **[A game frame](#a-game-frame)** is 24% faster with one manager script for 10,000 nodes, and 4% slower with a script on every node.
- **[Garbage collection](#garbage-collection)** makes a frame with a collection about 5 ms longer. A few frames in 5 minutes took over 100 ms.
- **[Startup](#startup)** takes 159 ms at the first script of a run.
- **[Memory](#memory)** is 127 MB more, and the APK's **[size](#size)** is about 50 MB more.
- **Some things are slower than in GDScript.** `create_tween()` takes 1.8 µs against 1.0 µs, GDScript calling a TypeScript method 222 ns against 186 ns, and `emit_signal` 153 ns against 102 ns.

## TypeScript against GDScript

### Single operations

Typed calls reach Godot with no `Variant` boxing and no lookup by name, and V8 compiles plain arithmetic to machine code. Operations that cross through `Variant`s (GDScript calling TypeScript, `emit_signal`, `call` and `PackedInt64Array` round trips) run slower.

Medians of five runs on the Tab (2026-11-19, battery full):

| Per operation | GDScript | TypeScript |
| --- | --- | --- |
| Static call (`Time.get_ticks_usec()`) | 69 ns | 61 ns |
| Instance call returning an int (`get_child_count()`) | 64 ns | 35 ns |
| Instance call or property with a float | 108–113 ns | 86–92 ns |
| Instance call or property with a `Vector2` | 136–144 ns | 100–103 ns |
| Instance call or property returning a `Vector2` | 57–61 ns | 38–40 ns |
| `Vector2` arithmetic | 20 ns | 20 ns |
| Plain arithmetic loop | 25.6 ns | 2.1 ns |
| GDScript calling a script method | 186 ns | 222 ns |
| The engine calling `_process` | 229 ns | 199 ns |
| `emit_signal("landed", node)` | 102 ns | 153 ns |
| `call("get_child_count")` | 178 ns | 203 ns |
| `set_shader_parameter("landed_at", i)` | 69 ns | 52 ns |
| A 1,024-element `PackedInt64Array` set and read back | 8.7 µs | 13.8 µs |
| 10,000 `MultiMesh` instances, one call each | 1.44 ms/frame | 1.13 ms/frame |
| 10,000 instances, one bulk buffer write | 1.43 ms/frame | 0.15 ms/frame |

### A game frame

[BunnyMark](#bunnymark) moves 10,000 bunnies for 5 minutes. Each landing starts a Tween, an AnimationPlayer, a timer, a signal and a shader.

- **With one manager script,** TypeScript's loop takes 7.5 ms a frame against GDScript's 9.9 ms.
- **With a script on every bunny,** the process step takes 1.3 ms more (33.3 against 32.0 ms).
- **Rendering dominates.** One material per bunny issues 10,001 draw calls (~22 ms a frame), keeping both languages below 20 FPS.

`per-node` attaches a script to every bunny, `manager` updates all 10,000 `Sprite2D`s from one script, and `process_ms` sums `_process`, timers and Tweens without rendering. One 300 s `ANIMATIONS=all` run per language and mode (2026-11-19, battery full, 21.6–22.2 °C), each matching GDScript's checksum and bounce count:

| 10,000 bunnies, 300 s | GDScript | TypeScript |
| --- | --- | --- |
| per-node: FPS, frame p50 / p99 / p99.9 / worst ms | 16.7, 59.9 / 62.4 / 68.3 / 69 | 16.0, 62.4 / 69.4 / 78.8 / 116 |
| per-node: `process_ms` | 32.0 | 33.3 |
| per-node: frames over 100 ms | 0 | 1 |
| per-node: frames with a collection, mean / worst ms (without, mean) | none | 369, 67.4 / 116 (62.2) |
| per-node: engine objects, first to peak | 39k to 44k | 47k to 184k |
| manager: FPS, frame p50 / p99 / p99.9 / worst ms | 18.2, 55.0 / 57.1 / 62.8 / 64 | 18.3, 54.2 / 60.2 / 64.6 / 106 |
| manager: `process_ms` (the manager loop) | 27.7 (9.9) | 25.8 (7.5) |
| manager: frames over 100 ms | 0 | 2 |
| manager: frames with a collection, mean / worst ms (without, mean) | none | 319, 59.5 / 106 (54.2) |
| manager: engine objects, first to peak | 45k to 45k | 55k to 207k |
| `position` setter, ns per call (manager) | 168 | 85 |
| `create_tween()` and `kill()`, ns per call (manager) | 966 | 1,802 |

### On the web

Typed calls go through one wasm export per call shape. `emit_signal` and `call` go through `Variant`s, which costs more there.

Measured in headless Chrome 158 on an Apple M5 Max (`test/web/run.sh --bench`, three runs, 2026-12-01), against GDScript in the same page. Each range spans the three medians.

| Per operation | GDScript | TypeScript |
| --- | --- | --- |
| Static call (`Time.get_ticks_usec()`) | 127–133 ns | 152–157 ns |
| Instance call returning an int (`get_child_count()`) | 28–29 ns | 25–26 ns |
| Instance call or property with a float | 60–78 ns | 58–67 ns |
| Instance call or property with a `Vector2` | 68–83 ns | 64–69 ns |
| Instance call or property returning a `Vector2` | 32–55 ns | 60–66 ns |
| Plain arithmetic loop | 22–23 ns | 0.6 ns |
| GDScript calling a script method | 66–67 ns | 131–137 ns |
| The engine calling `_process` | 93–101 ns | 122–129 ns |
| `emit_signal("landed", node)` | 47–48 ns | 242–244 ns |
| 10,000 instances, one bulk buffer write | 1.18–1.20 ms/frame | 0.045–0.049 ms/frame |

## What it costs

### Garbage collection

GDScript frees objects immediately when their last reference drops, whereas V8 collects memory in pauses. In BunnyMark, a frame with a collection took about 5 ms longer, and every TypeScript frame over 100 ms included a full collection.

- **Quick collections** (young-generation scavenges) averaged 2.4–2.6 ms, totaling 0.94–1.03 s per 5-minute run.
- **Full collections** (mark-sweep-compact across the heap) ran twice per 5-minute run at 24–30 ms each.
- **Engine objects held only by JavaScript wait for GC.** A `Tween` wrapper surviving two scavenges waits for a full collection, pushing live engine objects to 184k–207k against GDScript's 44k–45k while V8's JavaScript heap stayed under 45 MB.

### Startup

The first use of JavaScript in a run starts V8 and builds the `godot` module. That takes 159 ms on the Tab once the code cache is written, 216–223 ms without it, and 33 ms on the M5 Max. Each later script loads in about 1.0–1.3 ms on the Tab, and 0.3 ms on the M5 Max. `make bench` prints these.

- **The code cache** is V8's compiled form of the `godot` module. The runtime writes it on the first run that lasts 30 frames, so the first start is the slower one.
- **On the M5 Max without the cache,** about 10 ms starts V8, 13 ms compiles the JavaScript layer, and 27 ms evaluates the `godot` module.
- **Modules evaluated at start** cost about 0.33 ms each. The test project's 49 modules took its first use of JavaScript from 41.1 to 57.4 ms on the M5 Max.

### Memory

On the Tab, 20 s into BunnyMark's manager mode with no animations (`adb shell dumpsys meminfo`, 2026-11-18), GDScript used 358 MB and TypeScript 485 MB. Of the 127 MB more, 104 MB is address space V8 reserves for its heaps, 11 MB is code, 8 MB native heap and 4 MB graphics.

### Size

About half of each library is ICU's data, which gives scripts Unicode regular expressions and `Intl`.

| Library                                   | Size    | `gzip -9` |
| ----------------------------------------- | ------- | --------- |
| macOS, `libtypescript.macos.arm64.dylib`  | 44.9 MB | 17.1 MB   |
| Linux, `libtypescript.linux.x64.so`       | 55.6 MB | 21.6 MB   |
| Android, `libtypescript.android.arm64.so` | 51.1 MB | 18.5 MB   |
| The web, `libtypescript.web.wasm32.wasm`  | 1.41 MB | 0.36 MB   |

Godot stores the Android library uncompressed in the APK, so Android maps it in place. The test project's APK is 79.4 MB with it, and 28.3 MB without.

### The web's download

The extension adds about 0.88 MB gzipped to a page. That's the side module at 0.36 MB, `typescript/godot.js` at 0.51 MB and `typescript/page.js` at 0.01 MB. Godot's dlink template, which extensions need, adds about 1.25 MB more over its threaded template.

A game measured both ways (2026-12-01) downloaded 12.24 MB gzipped against 10.17 MB. It took about 160 ms longer from page load to its first line.

At start, the page fetches the start modules at once through `modulepreload` links, while Godot's wasm downloads. The test project's 54 start modules evaluate in 71–72 ms. The page looks up each method's binding on its first call, since looking up every bind at start would take about 130 ms.

### Threads

These are the costs of placing scripts made off the main thread, measured on the M5 Max (2026-11-30, medians of 5 runs). For the rule itself, see [design.md](design.md#threads).

- **The engine calling `_process`** took 53.9 ns with promise callbacks run once a frame. With V8's default of running them after every call, it took 58.4 ns.
- **An object made by a background load** answers get, set and call within the runs' noise of one made on the main thread.
- **Setting up a background load's scripts** (`test/threads/bench.sh`) took 0.57 ms for 200 and 3.68 ms for 2,000, about 1.1–1.8 µs each.
- **Reading the declarations file** took 0.86–0.91 ms for the test project's 40 scripts, once a process.

### Workers

Measured on the M5 Max in a Release build (2026-12-16):

- **Starting a worker** takes about 0.5 ms (1.0 ms for the first worker in a run), and its V8 isolate adds about 2.5 MB before script allocations.
- **A 4 MiB pthread stack** reserves virtual address space up front while committing physical pages only as deep calls touch them.
- **Development-mode worker type stripping** runs on the main thread inside `new Worker`. For a worker importing a 759 KB bundle of zod 4.6.7 with amaro already warm, the first `new Worker` took 24.8–26.2 ms (2026-12-17, three runs). Repeat `new Worker` calls took 4.9–5.7 ms because unchanged files hit `Runtime::strip_worker_module`'s SHA-256 cache (still reading, hashing, and scanning imports). Exported builds skip stripping altogether.
- **Transferring an `ArrayBuffer` copies zero bytes** regardless of buffer size. Because native workers deliver replies at the end of `Runtime::frame`, a main-thread round trip spans at least one frame.
- **An idle worker without open sockets blocks on its wake semaphore,** measuring 0.004% of one core over a 60 s idle window.
- **An idle open `wss:` WebSocket uses 0.7% of one core** due to 5 ms polling (2026-12-17, worker thread CPU time across two 60 s runs, dominated by `StreamPeerTLS::poll`'s non-blocking `recv`). Incoming server frames wait up to 5 ms for the next poll, whereas `send`, `postMessage`, and shared-region notifications wake the worker immediately.
- **WebSocket buffers scale with active payloads.** Sockets allocate no fixed receive buffer, holding incoming bytes only until `onmessage` runs and outgoing bytes only until flushed.
- **Shared-region notifications** reach a worker's `onnotify` callback in ~13 µs (12.6–13.5 µs median and 17–20 µs p95 across four 400-notification runs).

Web builds run the browser's `Worker` directly, so these numbers don't apply.

### Type stripping

A development run (the editor, `godot --path`) strips each `.ts` as it loads it. An export holds stripped JavaScript, and pays none of this.

On the Apple Silicon Mac (amaro 1.1.9, 2026-11-26):

- **Once a run,** loading amaro takes 2.9 ms, and the first strip 5.2 ms.
- **Each file after that** takes about 0.1 ms. The test project's 56.7 KB `suite.ts` takes 1.45 ms.
- **Memory** is 10.5 MB to load amaro, and about 27 MB once a session's files are stripped.

### Fingerprints at export

Every export runs amaro's `transform` mode to fingerprint each module and pack a small fingerprint file, even when the project exports no packs yet. Medians of three `godot --headless --verbose --export-pack` runs on the M5 Max (amaro 1.1.9, 2026-12-07):

| Export | Modules | Stripping | Fingerprinting |
| --- | --- | --- | --- |
| the test project's Android preset | 76 | 9.6 ms | 25.8 ms |
| copies of every `.ts` in `test/`, `examples/` and `generator/` | 600 | 108.9 ms | 120.4 ms |

Fingerprinting adds roughly 0.2 ms per module on large exports.

### Properties added to some objects

Adding a custom JavaScript property to only *some* instances of an engine class gives that class two V8 shapes, turning shared property accessors polymorphic across every instance of the class. On the M5 Max, four manual property updates on `Node2D` and `Sprite2D` rose from 139.6 ns to 148.1 ns when some instances carried an extra symbol property. Define extra properties on every instance or store the state on your script subclass.

## Tuning

Three `[typescript]` settings trade one cost for another. The defaults come from measurements on the Tab. Change one only when `TypeScript.runtime_statistics()` shows the problem it fixes.

- **`release_budget_ms`** (2 ms) is how long each frame may spend releasing the engine objects of collected wrappers, at about 1 µs an object. The budget must empty the queue before the next collection. On the Tab, 2 ms was the smallest that did, and at 0.5 ms the queue grew all run. Raise it when `release.queue` keeps growing.
- **`v8/young_generation_mb`** (8 MB) sets each of V8's two young-generation halves. A smaller value makes quick collections shorter and more frequent, while a larger value lets collectable Tweens wait longer so engine objects peak higher. On the Tab, 8 MB halved each scavenge against V8's default, and 64 or 128 MB stretched collection frames to 160–280 ms. V8 rounds up to a power of two, and 0 keeps V8's default.
- **`v8/flags`** passes options to V8 as it starts. `--trace-gc-nvp` prints a line per collection.

### V8's flags

The runtime sets V8's flags once, before V8 starts. It takes them from four places, in this order, and a later flag wins:

1. `--verify-snapshot-checksum`, while `typescript/v8/code_cache` is on.
2. `typescript/v8/young_generation_mb`, as `--min-semi-space-size` and `--max-semi-space-size`.
3. `typescript/v8/flags`.
4. Each `--v8-flags=` user argument (after `--`), in a debug build only. A release build ignores it with a warning, so no one can pass a shipped game flags such as `--allow-natives-syntax`.

A flag V8 doesn't know stops it reading the rest of that place's flags, with `Error: unrecognized flag`. On Android, a process's standard output goes nowhere, so tracing flags print nothing there.

## Measuring again

`make bench` runs BunnyMark and the single operations on a checkout of this repository. `make test-device RUN=bench` runs them on an Android device ([contributing.md](contributing.md#benchmarks)). Each measurement set is dated, and a change that shifts the numbers replaces them.

### Devices

- **Apple M5 Max,** macOS, Godot 4.7.2, V8 13.6 (libnode 24.21.0).
- **Galaxy Tab S10 FE** (SM-X520, Exynos 1580, Android 16), with a 2304×1440 display at 90 Hz. Godot's Compatibility renderer runs there through ANGLE on Vulkan. The battery was full and on USB, with power saving off.
- **The arm64 emulator** renders in software, so only its APK's size counts.

A frame on the Tab never takes less than one display refresh, 11.1 ms, even with `--disable-vsync --max-fps 0`. Frame times can't show work below that floor, so BunnyMark also reads `process_ms` and the manager loop.

### BunnyMark

`test/bunnymark/` renders 10,000 bunnies for 5 minutes per language and mode, after a 5 s warm-up. Its harness and bunnies are ported from Allan Claghorn's. `harness.gd` does all the measuring. Each language supplies only its bunnies, written alike.

| Command | What it does |
| --- | --- |
| `make bench` | every language and mode on this computer |
| `DURATION=30 MODES=manager ANIMATIONS=tween make bench` | one mode and animation, for 30 s |
| `make test-device RUN=bench DEVICE=usb` | the same on an Android device |

- **Parity.** Every run must reproduce GDScript's position checksum and bounce count at frame 600. `report.py` exits 1 when one differs.
- **Options and output.** `report.py` writes `build/test-results/bunnymark/report.md` (`bunnymark-android/` from a device). For all `test/bunnymark/run.sh` environment variables and emulator runs, see [contributing.md](contributing.md#benchmarks).

### Runtime statistics

`TypeScript.runtime_statistics(drain = true)` reports what the collector and the release queue cost the main thread. BunnyMark reads it once a second. GDScript calls it as `ClassDB.class_call_static("TypeScript", "runtime_statistics", true)`.

```ts
import { TypeScript } from "godot";

const statistics = TypeScript.runtime_statistics();
console.log(
  statistics.engine,
  statistics.release.queue,
  statistics.function_callables,
);
for (const [type, start_usec, duration_usec] of statistics.collections
  ?.events ?? []) {
  console.log(`${type} at ${start_usec} took ${duration_usec} µs`);
}
```

- **`release`** reports cumulative `released` count and `release_usec`, current `queue` length, and `queue_max` since the last drain.
- **`function_callables`** counts JavaScript callbacks currently retained by the engine as `Callable`s (steady growth indicates an undisconnected signal).
- **`heap`** reports `used`, `total` and `limit` in bytes where available, and **`collections`** (V8 only) reports cumulative `by_type` totals plus per-pause `events` timed on `Time.get_ticks_usec`'s clock.
- **`workers`** (V8 only) reports current `active` workers, `active_sockets` (connecting, open, or closing), `shared_regions` (open regions created by other extensions), `open_region_mappings` (unclosed worker mappings), and `pending_events` (worker messages and errors awaiting end-of-frame delivery), alongside cumulative `started`, `terminated` (`terminate()` or `self.close()`), `errors`, and `socket_polls`. Because `pending_events` is neither capped nor dropped while frames are paused (such as when Android backgrounds an app), steady growth indicates workers producing events while the main loop is suspended.
- **`drain = true`** clears `collections.events` and resets `release.queue_max`.

`TypeScript.collect_garbage()` forces a full GC (~4 ms on the M5 Max) for tests and benchmarks.

### Run-to-run variance

Single-operation timings vary by up to 20% across runs depending on V8 JIT compilation layout. Because `make bench` runs each benchmark once, run at least three times and compare medians.
