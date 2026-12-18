# Glossary

These definitions cover the terms the docs and code use across scripts, exports and the runtime.

## Scripts and modules

- **Script.** A `.ts` file Godot loads, named by `typescript/modules/include` and not excluded by `typescript/modules/exclude`. Its default export is a script class. Game developers call every `.ts` file a script, so [scripting.md](scripting.md) and [game-setup.md](game-setup.md) say which `.ts` files Godot loads instead. A `.worker.ts` file isn't a script; it runs in a worker isolate instead.
- **Module.** Any script, a `.worker.ts` entry file, or a `.ts` file either one imports.
- **Tool script.** A script with `tool: true` in its `script()` flags. It runs in the editor and in the game, and reaches the editor through `this.editor_interface`.
- **Stand-in.** The object the `godot` module holds for a singleton the run lacks, such as `EditorInterface` in a game. Using it throws a `TypeError` that explains why.
- **Module list.** The non-worker modules `evaluate_ahead` and `typescript/modules/evaluate_at_start` can evaluate before Godot loads their scripts. Outside an export, it is the declarations file's `modules` array of every project script. In an export, it lists every shipped non-worker module (scripts and their imports), read from a native export's fingerprint files or written into a web export's `typescript/loader.js`. Each pack mounted and registered with `add_pack_modules` adds its non-worker modules to the list.
- **Declarations file.** `res://.godot/typescript/declarations.json`. It holds each script's declared properties, signals and methods so Godot can query a script off the main thread. Outside an export, it also holds the module list.

## Exports and packs

- **Main build.** A full game export that downloadable packs mount into.
- **Pack.** A partial export built for one main build, holding only the modules that main build lacks. Its preset names the main build with `typescript/pack/main_preset` or `typescript/pack/main_fingerprints`.
- **Fingerprint.** A hash of a module's code that ignores comments, whitespace and types. It is the SHA-256 of amaro's version and of the module printed by amaro's `transform` mode.
- **Fingerprint file.** A per-module file inside a main build's export, at `res://.godot/typescript/fingerprints/<path under res://>`, holding that module's fingerprint. Together they record which modules the export shipped.
- **Fingerprints file.** The whole-build JSON manifest of a main build's modules and fingerprints, written outside the export at `res://.godot/typescript/main-builds/<preset>.json` and beside the exported binary. A pack export reads it.

## Runtime and bindings

- **Binding.** The generated code that lets JavaScript call one engine method.
- **Marshaller.** A generated C++ function that converts the arguments for one call signature and calls the engine. Methods with the same signature share one.
- **The layer.** The generated JavaScript that installs every class, constant and utility into the `godot` module.
- **Shim.** The layer's function for one method, which flattens value types into numbers before the native call.
- **Wrapper.** The JavaScript object that represents an engine object. Each engine object has at most one.
- **Instance binding.** Godot's slot on an engine object for an extension's data, where the runtime stores the wrapper.
- **`MethodBind`.** Godot's handle for one engine method.
- **`ptrcall`.** A call through a `MethodBind`, passing each argument as a pointer to its native type.
- **Value types.** `Vector2`, `Color`, `Transform3D` and Godot's other built-in structs, which copy on read rather than sharing a reference.
- **Isolate.** One V8 instance with a separate heap. The extension runs one isolate on the main thread and one per active worker.
- **Worker isolate.** The V8 isolate a `Worker` runs on a dedicated thread, executing its `.worker.ts` entry file and static imports. It shares no objects with the main isolate, communicating only through messages and shared regions (on the web, a browser `Worker` takes its place).
- **Shared region.** Memory created by another GDExtension via `create_shared_region` (`addons/typescript/include/typescript_native_bridge.h`) and mapped by a native worker via `self.openSharedMemory(name)` as a `SharedArrayBuffer`. `libtypescript` allocates and refcounts the memory, freeing it once the region is closed and no worker holds a reference.
- **Wake slot.** A coalescing binary semaphore (`WorkerWakeSlot`, `src/v8/worker_wake.h`) that a sleeping worker thread blocks on, signaled lock-free by messages, shared-region notifications, V8 foreground tasks, and `terminate()`.
- **Scavenge.** V8's quick garbage collection of its young generation. A full collection (mark-sweep-compact) covers the whole heap.
- **The seam.** `src/shared/script_engine.h`, the interface the shared C++ code calls to reach a JavaScript engine. V8 and the web page implement it.
- **Placeholder.** A C++-only script instance created off the main thread. It answers Godot's queries from the declarations and records property writes until the main thread sets up the JavaScript object. It is separate from Godot's editor placeholder.
- **Side module.** A WebAssembly library that Emscripten's dynamic linker loads into a main module, as the extension loads into Godot's web build.
- **dlink.** Godot's web export templates built to load side modules, used when a preset enables Extensions Support.
- **libnode.** A static-library build of Node. The extension links only V8 and ICU from it.
- **ICU.** International Components for Unicode, the library behind Unicode regular expressions, `normalize` and `Intl`.
