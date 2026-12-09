# Performance

TypeScript runs at about GDScript's speed. Calls into the engine are faster, a script on every node is slightly slower, and garbage collection adds pauses GDScript doesn't have. You also pay in download size, memory and startup time.

Unless noted, each number here is from a Galaxy Tab S10 FE, an Android tablet, against typed GDScript.

## At a glance

- **[Engine calls](#single-operations)** are 12–45% faster than GDScript's. Plain arithmetic is 12 times faster.
- **[A game frame](#a-game-frame)** is 24% faster with one manager script for 10,000 nodes, and 4% slower with a script on every node.
- **[Garbage collection](#garbage-collection)** makes a frame with a collection about 5 ms longer. A few frames in 5 minutes took over 100 ms.
- **[Startup](#startup)** takes 159 ms at the first script of a run.
- **[Memory](#memory)** is 127 MB more, and the APK's **[size](#size)** is 50 MB more.
- **Some things are slower than in GDScript.** `create_tween()` takes 1.8 µs against 1.0 µs, GDScript calling a TypeScript method 222 ns against 186 ns, and `emit_signal` 153 ns against 102 ns.

## TypeScript against GDScript

### Single operations

A call from TypeScript reaches the engine with no `Variant` and no lookup by name, so it's faster than GDScript's. V8 also compiles plain arithmetic to machine code. What goes through `Variant`s is slower. That's GDScript calling a TypeScript method, `emit_signal`, `call`, and a `PackedInt64Array` round trip.

On the Tab, each number is the median of five runs (2026-11-19, battery full):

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

BunnyMark ([below](#bunnymark)) moves 10,000 bunnies for 5 minutes. Each landing starts a Tween, an AnimationPlayer, a timer, a signal and a shader.

- **With one manager script,** TypeScript's loop takes 7.5 ms a frame, against GDScript's 9.9 ms.
- **With a script on every bunny,** the process step takes 1.3 ms more (33.3 against 32.0 ms).
- **The render dominates.** A material per bunny makes 10,001 draw calls, about 22 ms of render time a frame. So no run reaches 20 FPS, and the frame rates barely differ.

In the table, `per-node` puts a script on every bunny, and `manager` moves the 10,000 `Sprite2D`s from one script. `process_ms` is every `_process`, the timers and the Tweens, without the render.

There's one 300 s run per language and mode, with `ANIMATIONS=all` (2026-11-19, battery full, 21.6–22.2 °C). Every run reproduced GDScript's checksum and bounce count.

| 10,000 bunnies, 300 s | GDScript | TypeScript |
| --- | --- | --- |
| per-node: FPS, frame p50 / p99 / p99.9 / worst ms | 16.7, 59.9 / 62.4 / 68.3 / 69 | 16.0, 62.4 / 69.4 / 78.8 / 116 |
| per-node: `process_ms` | 32.0 | 33.3 |
| per-node: frames over 100 ms | 0 | 1 |
| per-node: frames with a collection, mean / worst ms (without, mean) | none | 369, 67.4 / 116 (62.2) |
| per-node: engine objects, first → most | 39k → 44k | 47k → 184k |
| manager: FPS, frame p50 / p99 / p99.9 / worst ms | 18.2, 55.0 / 57.1 / 62.8 / 64 | 18.3, 54.2 / 60.2 / 64.6 / 106 |
| manager: `process_ms` (the manager's own loop) | 27.7 (9.9) | 25.8 (7.5) |
| manager: frames over 100 ms | 0 | 2 |
| manager: frames with a collection, mean / worst ms (without, mean) | none | 319, 59.5 / 106 (54.2) |
| manager: engine objects, first → most | 45k → 45k | 55k → 207k |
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

GDScript frees each object as soon as its last reference goes. V8 frees memory in collection pauses instead. In BunnyMark, a frame with a collection took about 5 ms more than one without, and each TypeScript frame over 100 ms held a full collection.

- **Quick collections** (scavenges, of V8's young generation, where new objects start) took 2.4–2.6 ms on average. That's 0.94–1.03 s in all over each 5-minute run.
- **Full collections** (mark-sweep-compact, of the whole heap) happened twice a run, at 24–30 ms each.
- **Engine objects that only JavaScript holds wait for a collection.** A Tween's wrapper that survives two scavenges waits for a full collection. So TypeScript's object count climbed to 184k–207k, where GDScript's stayed at 44k–45k. V8's own heap stayed under 45 MB.

### Startup

The first use of JavaScript in a run starts V8 and builds the `godot` module. That takes 159 ms on the Tab once the code cache is written, 216–223 ms without it, and 33 ms on the M5 Max. Each later script loads in about 1.0–1.3 ms on the Tab, and 0.3 ms on the M5 Max. `make bench` prints these.

- **The code cache** is V8's compiled form of the `godot` module. It's written on the first run that lasts 30 frames, so a run's first start is the slower one.
- **On the M5 Max without the cache,** about 10 ms starts V8, 13 ms compiles the JavaScript layer, and 27 ms evaluates the `godot` module.
- **Modules evaluated at start** cost about 0.33 ms each. The test project's 49 modules took its first use of JavaScript from 41.1 to 57.4 ms on the M5 Max.

### Memory

On the Tab, 20 s into BunnyMark's manager mode with no animations (`adb shell dumpsys meminfo`, 2026-11-18), GDScript used 358 MB and TypeScript 485 MB. Of the 127 MB more, 104 MB is address space V8 reserves for its heaps, 11 MB is code, 8 MB native heap and 4 MB graphics.

### Size

About half of each library is ICU's data, which gives scripts Unicode regular expressions and `Intl`.

| Library                                   | Size    | `gzip -9` |
| ----------------------------------------- | ------- | --------- |
| macOS, `libtypescript.macos.arm64.dylib`  | 46.7 MB | 17.6 MB   |
| Linux, `libtypescript.linux.x64.so`       | 56.9 MB | 21.9 MB   |
| Android, `libtypescript.android.arm64.so` | 50.1 MB | 18.2 MB   |
| The web, `libtypescript.web.wasm32.wasm`  | 1.31 MB | 0.33 MB   |

Godot stores the Android library uncompressed in the APK, so Android maps it in place. The test project's APK is 78.4 MB with it, and 28.3 MB without.

### The web's download

The extension adds about 0.82 MB gzipped to a page. That's the side module at 0.33 MB, `typescript/godot.js` at 0.48 MB and `typescript/page.js` at 0.01 MB. Godot's dlink template, which extensions need, adds about 1.25 MB more over its threaded template.

A game measured both ways (2026-12-01) downloaded 12.24 MB gzipped against 10.17 MB. It took about 160 ms longer from page load to its first line.

At start, the page fetches the start modules at once through `modulepreload` links, while Godot's own wasm downloads. The test project's 54 start modules evaluate in 71–72 ms. A method's binding is looked up on its first call, since looking up every bind at start would take about 130 ms.

### Threads

These are the costs of placing scripts made off the main thread, measured on the M5 Max (2026-11-30, medians of 5 runs). For the rule itself, see [design.md](design.md#threads).

- **The engine calling `_process`** took 53.9 ns with promise callbacks run once a frame. With V8's default of running them after every call, it took 58.4 ns.
- **An object made by a background load** answers get, set and call within the runs' noise of one made on the main thread.
- **Setting up a background load's scripts** (`test/threads/bench.sh`) took 0.57 ms for 200 and 3.68 ms for 2,000, about 1.1–1.8 µs each.
- **Reading the declarations file** took 0.86–0.91 ms for the test project's 40 scripts, once a process.

### Type stripping

A development run (the editor, `godot --path`) strips each `.ts` as it loads it. An export holds stripped JavaScript, and pays none of this.

On the Apple Silicon Mac (amaro 1.1.9, 2026-11-26):

- **Once a run,** loading amaro takes 2.9 ms, and the first strip 5.2 ms.
- **Each file after that** takes about 0.1 ms. The test project's 56.7 KB `suite.ts` takes 1.45 ms.
- **Memory** is 10 MiB to load amaro, and about 26 MiB once a session's files are stripped.

### Fingerprints at export

Every export runs amaro a second time on each module, in its `transform` mode, to fingerprint it, and adds one small file per module. A game pays this even with no packs, since a pack may come later.

On the M5 Max (amaro 1.1.9, 2026-12-07), from `godot --headless --verbose --export-pack` (the line `TypeScript: stripped … and fingerprinted them in …`), the median of three exports:

| Export | Modules | Stripping | Fingerprinting |
| --- | --- | --- | --- |
| the test project's Android preset | 76 | 9.6 ms | 25.8 ms |
| a project of copies of every `.ts` in `test/`, `examples/` and `generator/` | 600 | 108.9 ms | 120.4 ms |

So fingerprints add about 0.2 ms a module to a large export.

### Properties added to some objects

A property your script adds to some engine objects of a class, and not to the others, slows every engine property access on that class. The class's objects then come in two shapes, and the layer's accessors, which every object of the class shares, see both.

On the M5 Max, four property changes by hand to a `Node2D` and a `Sprite2D` took 148.1 ns with an unrelated symbol property on some objects of those classes, against 139.6 ns with none. Add such a property to every object of the class, or keep the value in a field of your script.

## Tuning

Three `[typescript]` settings trade one cost for another. The defaults were chosen on the Tab. Change one only when `TypeScript.runtime_statistics()` shows the problem it fixes.

- **`release_budget_ms`** (2 ms) is how long each frame may spend releasing the engine objects of collected wrappers, at about 1 µs an object. The budget must empty the queue before the next collection. On the Tab, 2 ms was the smallest that did, and at 0.5 ms the queue grew all run. Raise it when `release.queue` keeps growing.
- **`v8/young_generation_mb`** (8 MB) is the size of each of V8's two young-generation halves. Smaller makes each quick collection shorter and more frequent. Larger lets collectable Tweens wait longer, so engine objects peak higher. On the Tab, 8 MB halved each scavenge against V8's default, and 64 or 128 MB made each frame with one 160–280 ms long. V8 rounds up to a power of two, and 0 keeps V8's default.
- **`v8/flags`** passes options to V8 as it starts. `--trace-gc-nvp` prints a line per collection.

### V8's flags

The runtime sets V8's flags once, before V8 starts. It takes them from four places, in this order, and a later flag wins:

1. `--verify-snapshot-checksum`, while `typescript/v8/code_cache` is on.
2. `typescript/v8/young_generation_mb`, as `--min-semi-space-size` and `--max-semi-space-size`.
3. `typescript/v8/flags`.
4. Each `--v8-flags=` user argument (after `--`), in a debug build only. A release build ignores it with a warning, so no one can pass a shipped game flags such as `--allow-natives-syntax`.

A flag V8 doesn't know stops it reading the rest of that place's flags, with `Error: unrecognized flag`. On Android, a process's standard output goes nowhere, so tracing flags print nothing there.

## Measuring again

`make bench` runs BunnyMark and the single operations on this computer. `make test-device RUN=bench` runs them on an Android device ([contributing.md](contributing.md#the-tests)). Each set of numbers above is dated. A change that affects them measures again, and replaces them.

### Devices

- **Apple M5 Max,** macOS, Godot 4.7.2, V8 13.6 (libnode 24.21.0).
- **Galaxy Tab S10 FE** (SM-X520, Exynos 1580, Android 16), with a 2304×1440 display at 90 Hz. Godot's Compatibility renderer runs there through ANGLE on Vulkan. The battery was full and on USB, with power saving off.
- **The arm64 emulator** renders in software, so only its APK's size counts.

A frame on the Tab never takes less than one display refresh, 11.1 ms, even with `--disable-vsync --max-fps 0`. So frame times can't show work below that. That's why BunnyMark also reads `process_ms` and the manager's own loop.

### BunnyMark

`test/bunnymark/` renders 10,000 bunnies for 5 minutes per language and mode, after a 5 s warm-up. Its harness and bunnies are ported from Allan Claghorn's. `harness.gd` does all the measuring. Each language supplies only its bunnies, written alike.

| Command | What it does |
| --- | --- |
| `make bench` | every language and mode on this computer |
| `DURATION=30 MODES=manager ANIMATIONS=tween make bench` | one mode and animation, for 30 s |
| `make test-device RUN=bench DEVICE=usb` | the same on an Android device |

- **The variables** are at the top of `test/bunnymark/run.sh`. They're `DURATION`, `WARMUP`, `COUNT`, `MODES`, `LANGUAGES`, `ANIMATIONS` (`tween`, `player`, `timer`, `signal`, `shader`, `all` or `none`), `HUD`, `SCREENSHOT` (the frame to capture, -1 for none) and `OUT`. On this computer there's also `HEADLESS=1`, which draws nothing, so `process_ms` reads 0. `V8_FLAGS=` passes flags to V8.
- **Parity.** Every run must reproduce GDScript's position checksum and bounce count at frame 600. `report.py` exits 1 when one differs.
- **The report** goes to `build/test-results/bunnymark/report.md` (`bunnymark-android/` from a device).
- **The emulator** proves the path with `COUNT=500 DURATION=10`, in minutes.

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

- **`release`** holds `released` and `release_usec`, the objects released and the time spent since V8 started. It also holds `queue`, the objects waiting now, and `queue_max`, the longest the queue was since the last drain.
- **`function_callables`** counts the JavaScript functions the engine holds as Callables now. A count that keeps growing is a connection that never goes away.
- **`heap`** holds `used`, `total` and `limit` in bytes, where the engine reports them.
- **`collections`** (V8 only) holds counts and times since V8 started, per type in `by_type`. Its `events` are each pause since the last drain, timed with the clock GDScript's `Time.get_ticks_usec` reads.
- **Draining** clears `collections.events` and resets `release.queue_max`.

`TypeScript.collect_garbage()` forces a full collection, about 4 ms on the M5 Max. It's for tests and measurements, not every frame.

### Run-to-run variance

The single operations vary by up to 20% between runs, as V8 compiles the benchmark function differently. `make bench` runs each side once. So run each side at least three times, and compare medians.
