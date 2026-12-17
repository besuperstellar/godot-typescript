# Design

When Godot loads a `.ts` script, the extension strips its types, runs it as an ES module, and exposes its default-exported class as the node's script. Calls into the engine go through generated bindings without `Variant` boxing or string lookups.

The first two sections trace a script from build time through a frame and map the source folders. The remaining sections explain the cross-file contracts and rejected designs behind each subsystem. Terms such as marshaller, seam and placeholder are defined in [glossary.md](glossary.md).

## How it fits together

### At build time

`make` invokes CMake, which runs four steps:

1. Runs `generator/generate.ts` over Godot 4.7.2's API (dumped by `stellar-build godot api` from the pinned editor) and `src/js/`. It writes the C++ bindings, the JavaScript layer, `godot.d.ts`, `godot-editor.d.ts` and `godot-worker.d.ts` into `build/intermediate/generated/`.
2. Compiles `src/` and the generated C++ against godot-cpp, linking V8 and ICU from the pinned `libnode` archive natively or compiling a WebAssembly side module under Emscripten.
3. Splits amaro, the type stripper, into standalone JavaScript glue and `.wasm` (`generator/split-amaro.ts`).
4. Installs every addon file into `build/addon/` through CMake's install rules.

### At run time

Follow `res://game/player.ts`, attached to a node in a scene:

1. **Godot loads the file.** `TypeScriptLoader` (`src/shared/language.cpp`) reads the `.ts` text after `script_file_kind` (`src/shared/module_patterns.h`) confirms the path is an included script rather than `.worker.ts`, `.d.ts` or an excluded `.ts`.
2. **The runtime strips and compiles it.** `Runtime::compiled_module` (`src/v8/runtime.cpp`) blanks each type annotation with spaces through amaro (`src/v8/type_stripper.cpp`) and compiles the result as an ES module under its `res://` path. Imports resolve `"godot"` first, then `typescript/imports`, then relative and `res://` paths.
3. **Its class becomes a script.** The module's default export must extend a Godot class. `$declaration_entry` (`src/js/declarations.js`) turns the class's `script()` metadata into JSON, and `declarations_from_entry` (`src/shared/declarations.cpp`) builds immutable C++ tables of properties, signals, onready paths, RPC settings and methods.
4. **Godot creates an instance.** `_instance_create` constructs the JavaScript class around the engine object. The innermost `script()` base constructor (`src/js/script.js`) installs declared defaults and signals before subclass field initializers run, and scene property overrides arrive next through `set`.
5. **Godot calls `_ready`.** `instance_call` (`src/shared/language.cpp`) populates `onready` fields, matches the method by `StringName` pointer, and calls across the engine seam (`src/shared/script_engine.h`, implemented by `src/v8/script_engine_v8.cpp`). The call runs inside `v8::TryCatch` so uncaught exceptions log with a stack trace and the game continues.
6. **The script sets a property.** `this.position = v` calls a generated shim in `layer.gen.cpp` that flattens `v` into two numbers and invokes a C++ callback holding the pre-resolved `MethodBind`. Its signature marshaller (`marshallers.gen.cpp`) executes a typed `ptrcall`.
7. **The frame ends.** `TypeScriptLanguage::_frame` runs queued Promise microtasks and drains collected wrappers from the release queue within `typescript/release_budget_ms`.

On the web, steps 2 through 6 run on the browser's JavaScript engine behind the same `script_engine.h` seam ([The web](#the-web)).

## Where each part lives

| Folder | What it holds |
| --- | --- |
| `src/shared/` | engine-agnostic C++ compiled into both native and web builds with zero V8 headers: `language.cpp`, `declarations.cpp`, `placeholders.cpp`, `threads.cpp`, `bindings.cpp`, `script_engine.h`, and pure module and pack rules (`module_settings.cpp`, `module_patterns.cpp`, `script_files.cpp`, `import_scanner.cpp`, `import_rewrites.cpp`, `extension_files.cpp`) |
| `src/v8/` | the native V8 runtime and editor plugins: `runtime.cpp`, `script_engine_v8.cpp`, `conversions.cpp`, `type_stripper.cpp`, export and file-system passes (`export_plugin.cpp`, `pack_export.cpp`, `web_export.cpp`, `web_modules.cpp`, `import_closure.cpp`, `file_system_pass.cpp`), workers (`worker_runtime.cpp`, `worker_wake.cpp`, `waking_platform.cpp`, `worker_websocket.cpp`, `websocket_handshake.cpp`, `shared_memory_bridge.cpp`), and the debugger (`inspector.cpp`) |
| `src/page/` | the WebAssembly side module (`handles.cpp`, `areas.cpp`, `values.cpp`, `script_engine_page.cpp`) and browser runtime (`js/page.js`, with `js/worker.js` for web workers) |
| `src/js/` | hand-written JavaScript shared verbatim by both engines: `values.js`, `edit.js`, `script.js`, `signals.js`, `modules.js`, `runtime.js`, `workers.js` |
| `generator/` | the API binding planner (`binding-plan.ts`) and code emitters (`emit-cpp.ts`, `emit-layer.ts`, `emit-declarations.ts`, `emit-worker-declarations.ts`, `emit-page.ts`, `emit-godot-module.ts`) |
| `addon/include/` | `typescript_native_bridge.h`, the C header another GDExtension includes to share memory with workers |
| `cmake/` | each engine's CMake build rules (`engine_v8.cmake`, `engine_page.cmake`) |

## Engine

The native library embeds V8 statically from `moluopro/libnode` (`libnode.a`) so engine calls beat GDScript's 60–145 ns baseline on Android. In return, the library adds about 51 MB and 160 ms of cold startup on the tablet ([performance.md](performance.md#size)).

- **Why not an interpreter.** QuickJS adds only about 1 MB, yet interpreting game loops and thousands of per-frame engine calls runs far slower than GDScript.
- **Why not N-API or generic wrappers.** Prior bindings (Gode on Node N-API and GodotJS) measured an order of magnitude slower than GDScript. Per-call N-API crossings, symbol `this` lookups, heap-copied arguments, and C++-wrapped `Vector2` objects with finalizers dominated every call.

### Two engines

WebAssembly forbids V8 from generating JIT machine code, and compiling an interpreter to wasm runs roughly ten times slower than native JavaScript. Everything above `src/shared/script_engine.h` is shared C++ and JavaScript, splitting only at the engine seam: V8 natively, and the browser's JavaScript engine on the web.

- **`src/shared/script_engine.h`** declares free functions defined once per target by `script_engine_v8.cpp` or `script_engine_page.cpp`, paying zero virtual-dispatch cost. They load script classes and declarations, construct instances, call methods, access properties, toggle wrapper strength, and report runtime statistics.
- **`src/shared/` compiles as an isolated CMake target.** Its include path contains only `src/shared/` and godot-cpp, making an accidental V8 header include a compile error.
- **Each engine binds native calls beneath an identical JS layer.** Native builds bind `v8::FunctionTemplate` callbacks while web builds bind typed wasm exports, and both evaluate the same `src/js/` source.

### ICU

Linking ICU with its English data bundle accounts for roughly half of each native library. Without it, `\p{L}` in a regular expression fails to parse, `String.prototype.normalize` returns its input unchanged, and `Intl` is missing.

- **Explicit data registration.** `Runtime` calls `udata_setCommonData(icusmdt78_dat)` before `V8::InitializeICU()`, matching Node. Omitting that call leaves ICU's data unlinked and aborts on the first `Intl` call.
- **Link-time version check.** Because the symbol names include ICU's major version (`78`), upgrading `libnode` to a new ICU version fails to link until `src/v8/runtime.cpp` updates them ([contributing.md](contributing.md#upgrading-a-pin)).

## Calls

Each bound engine method runs through a generated C++ marshaller tailored to its parameter and return signature, calling Godot with no `Variant` boxing and no lookup by name:

1. **Resolved once.** `classdb_get_method_bind` resolves each `MethodBind` when its class initializes, storing the handle in V8 callback data.
2. **One marshaller per signature.** Methods sharing a signature share one generated marshaller (roughly ten methods each) that invokes `object_method_bind_ptrcall` with typed stack pointers.
3. **Value types cross as numbers.** Layer shims flatten `set_position(v)` into scalar arguments (`$set_position(v.x, v.y)`), and struct returns write into a shared `Float64Array` buffer rebuilt in JavaScript.
4. **Standard V8 callbacks.** V8 Fast API calls forbid re-entering JavaScript, which Godot methods regularly trigger through signals and notifications, and Fast API prototypes measured negligible speedup.
5. **No slow fallback path.** Methods taking raw C pointers or `Signal` values are skipped and audited in `generator/extension_api.exceptions.txt`. Virtual methods are omitted because Godot dispatches script overrides by name.

Vararg methods (`call`, `emit_signal`) and utilities (`print`) take `Variant` arrays because Godot's C interface defines them that way.

### Where calls save time

- **Hashed string caches.** `StringCache` (`src/v8/runtime.cpp`) caches JavaScript-to-`String`, `StringName` and `NodePath` conversions by V8 identity hash, retiring full 16,384-entry tables at frame end. Bucket entries live in `std::deque`s so references bound across a native call stay valid even when re-entrant JavaScript pushes new names.
- **In-place returns and stack varargs.** `set_result` constructs return `Variant`s in place, and `VariantArguments` (`src/v8/conversions.cpp`) keeps up to 8 vararg arguments on the stack without heap allocation.
- **Frequency-ordered `to_variant`.** `to_variant` tests numbers first and objects second, reducing V8 type-check calls on common arguments.

### Properties without public accessors

Godot omits methods starting with `_` (such as `Control._set_position`) from `extension_api.json`. When a property's getter or setter is absent from the API, the generator routes it through `Object.get(name)` and `Object.set(name, value)` like GDScript, recording `engine Class.property` in `extension_api.exceptions.txt`.

## Values

`Vector2`, `Color`, `Transform3D` and Godot's other value structs are immutable JavaScript objects. Because JavaScript evaluates `node.position` before seeing `.x += 1`, mutable wrappers would silently mutate a discarded copy. Declaring fields `readonly` catches that mistake in `tsc` and directs field updates through `edit()` or `with()`.

- **Hot math in JavaScript, rare methods in C++.** Frequently called math (`Vector2` and `Vector3` arithmetic, `Basis` and `Transform3D` products, `Quaternion.slerp`, and `Color` channels) runs directly in `src/js/values.js` so V8 inlines it to a few nanoseconds. Remaining struct methods call `$value_method` or `$value_static` (`value … engine` in `extension_api.exceptions.txt`).
- **`with()`** follows Temporal's `date.with({ day: 1 })` idiom to build modified copies inside expressions where JavaScript has no struct-field assignment syntax.
- **`edit()` inlines with zero steady-state allocation.** Every wrapped object reserves its `$editable` slot at creation (`Runtime::build_classes` natively and `src/page/js/page.js` on the web), preventing two V8 hidden classes on partially edited node classes and keeping property accessors monomorphic ([performance.md](performance.md#properties-added-to-some-objects)). On the first edit of each `(class, property, valueClass)` combination, `src/js/edit.js` compiles a specialized helper that V8 inlines alongside the draft and callback ([scripting.md](scripting.md#use-godots-values)).
- **Checked against GDScript.** `test/src/value-type-tests.ts` runs sampled value methods and `edit()` / `with()` updates in both languages and asserts identical results.

## Enums

Godot's enums emit as ambient TypeScript `enum` declarations so distinct enums stay incompatible while numeric data still assigns cleanly:

| Assigned to `vertical_alignment`         | `enum`   | literal union |
| ---------------------------------------- | -------- | ------------- |
| `VERTICAL_ALIGNMENT_CENTER`              | accepted | accepted      |
| `HORIZONTAL_ALIGNMENT_CENTER` (also `1`) | rejected | accepted      |
| `7`                                      | rejected | rejected      |
| a `number` read from data                | accepted | rejected      |

- **Declaration layout.** Global enums sit at top level in `godot.d.ts`, class enums sit inside merged class namespaces (`Environment.BGMode.BG_SKY`), and GDScript flat names (`Environment.BG_SKY`) carry initializers so `let` variables widen to the enum type.
- **Ambient `enum`, never `const enum`.** amaro strips one file at a time and cannot inline `const enum` members across files from `godot.d.ts`.
- **Bitfields and runtime values.** `bitfield::` types emit as `number` so bitwise OR flags type-check, and at runtime each enum is a frozen forward-only object.

## Nulls

Methods that return `null` only when called invalidly (`create_tween()`, `Node.get_tree()`, `Node.get_node()`) are typed non-null and throw a `TypeError` instead, preventing `?.` chains from hiding bugs. Queries that legitimately fail (`get_node_or_null()`) keep `| null`.

Every narrowed return is recorded as `non-null` in `extension_api.exceptions.txt` under three reasons:

- **`error`** for methods marked `"meta": "required"` in `extension_api.json` that return `null` only after printing an engine error.
- **`outsideTree`** for methods listed in `NULL_ONLY_OUTSIDE_TREE` (`generator/binding-plan.ts`), such as `Node.get_tree()`.
- **`missingNode`** for `Node.get_node(path)`.

Both `get_node(path, Class)` and `get_node_or_null(path, Class)` check non-null results with `instanceof` (accepting native and script classes alike) and throw when an existing node has the wrong class.

## Ids

64-bit object instance IDs and `ResourceUID` values cross as exact `bigint`s because IEEE-754 doubles lose integer precision past `2^53`. Ordinary integer parameters remain `number`.

- **Audited name rule.** `exactInteger` (`generator/codecs.ts`) selects `uint64` parameters and returns named `id` or `*_id`, arguments to `instance_from_id` and `is_instance_id_valid`, and `ResourceUID`, `ResourceLoader` and `ResourceSaver` UIDs. Every match appears as `bigint` in `extension_api.exceptions.txt` for review.
- **64-bit arrays and arguments.** `PackedInt64Array` maps to `BigInt64Array` (rejecting `Float64Array`), while other 64-bit integer arguments accept `number | bigint` so values read from `BigInt64Array` pass straight back.

## Signals

Engine and script signals expose typed `Signal` properties (`src/js/signals.js`) so `button.pressed.connect(handler)` checks handler argument types:

- **Engine vs script signals.** Reading an engine signal allocates a lightweight `Signal(target, name)` wrapper. Declared script signals (`signal(...)`) are non-writable instance properties installed by `script()`, and also answer Godot's `Object.get(name)` with a native `Signal`.
- **Non-thenable `Signal`.** `to_signal(signal)` awaits a single emission without putting `.then` on `Signal`, which would otherwise cause `async` functions returning a `Signal` to unwrap it as a Promise.
- **Connected closures and `RefCounted` lifetimes.** Godot stores connected `Callable`s on the emitter outside V8's heap, so a callback closure capturing a `RefCounted` emitter pins both alive while connected. `to_signal` connects with `CONNECT_ONE_SHOT` using a helper created outside `to_signal`'s scope so only `resolve` is captured, and `runtime_statistics().function_callables` counts live `Callable` wrappers.

## Editor classes

`godot` binds `"editor"` API classes (`EditorPlugin`, `EditorExportPlugin`) beside `"core"` classes. Export templates omit editor classes at runtime, whereas running a game from the editor binary still registers them in `ClassDB`. Any test of what a shipped game sees must therefore run an exported build.

- **One build-time `isEditorOnly` bit.** The generator tags `"editor"` classes in `ClassBinding.isEditorOnly` (`generator/api.ts`) and emits the bit into native (`ClassEntry::editor_only`) and web (`CLASSES` in `godot.gen.js`) tables without runtime `ClassDB` queries.
- **Classes a game lacks.** When `classdb_get_class_tag` returns null in an exported game, `Runtime::build_classes` skips method-bind lookups (avoiding thousands of Godot `Parameter "mb" is null` errors) while keeping a JavaScript class constructor so imports still link. Calling `new` throws `TypeError: EditorPlugin could not be constructed`, and `instanceof` returns `false`.
- **Singletons a game lacks.** `G.$singleton_stand_in` (`src/js/runtime.js`) returns a Proxy that throws `<name> exists only in the editor` on any string property access, while forwarding symbol keys to an empty target so `===` and `console.log` succeed.
- **Tool script `editor_interface`.** When `script()` receives `{ tool: true }`, it installs a prototype getter that checks `Engine.is_editor_hint()` before reading `EditorInterface`, returning `null` in game runs without touching the stand-in.

### Declarations by program

Because both game scripts and editor plugins import `"godot"`, compile-time visibility comes from each folder's `tsconfig.json` and `script()`'s literal flags:

| File | Runs in | What tells TypeScript | What it sees |
| --- | --- | --- | --- |
| plugin (`addons/<name>/`) | editor | folder `tsconfig.json` including `godot-editor.d.ts` | editor classes and singletons as values |
| tool script (`tool: true`) | editor and game | literal `tool: true` (`ToolScriptMembers`) | `this.editor_interface: EditorInterfaceClass \| null` |
| game script | game | root `tsconfig.json` (`godot.d.ts` only) | editor classes as types only |

- **`$editor` namespace split.** TypeScript forbids splitting a class value export and a same-named type alias across two `declare module 'godot'` files. `godot.d.ts` therefore declares editor classes inside `export namespace $editor` with top-level `export type EditorPlugin = $editor.EditorPlugin` aliases, and `godot-editor.d.ts` adds `export const EditorPlugin: typeof $editor.EditorPlugin` values.
- **Diagnostics and checks.** Hovers show `$editor.EditorExportPreset` while type errors name `EditorExportPreset`, runtime `import { $editor } from "godot"` fails to link because `"godot"` exports no `$` names, and `test/types/check.mjs` verifies the exact `tsc` errors when game code imports plugin code.

## Scripts

Scripts declare inspector properties, signals and onready nodes as data in `script(Base, declarations, flags?)`. TC39 decorators were rejected because no JavaScript engine runs them without a build step, whereas data declarations strip cleanly in place, answer Godot's queries without constructing an instance, and run before subclass field initializers.

- **Side-effect-free builders.** Builders in `src/js/script.js` return plain descriptor objects without calling engine methods, merged base-first by `declarationOf(class)` and cached per class in a `WeakMap`.
- **Immutable C++ tables.** `declarations_from_entry` builds a `ScriptDeclarations` struct held via `std::shared_ptr`, letting background threads read safely even across hot reloads.

### The language

- **Only `.ts` is a script, decided in one function.** The language claims only `.ts` (skipping `.js` files everywhere), and `script_file_kind` (`src/shared/module_patterns.h`) classifies every path as `TypeScript`, `WorkerTypeScript` (`.worker.ts`), `TypeDeclaration` (`.d.ts`), `ExcludedTypeScript`, or other so the loader, module manifest, stripper, exporter and `resolve_import` never disagree.
- **Patterns match `tsconfig.json`.** `module_pattern_matches` implements `tsconfig.json` `exclude` semantics rather than Godot's `String.match` (where `*` crosses `/`), verified against TypeScript in the host tests ([contributing.md](contributing.md#the-host-tests)).
- **Settings live in one immutable snapshot.** `current_module_settings()` (`src/shared/module_settings.h`) publishes `std`-only module settings in an atomic `shared_ptr<const ModuleSettings>` swapped on `ProjectSettings::settings_changed`. Loader threads read lock-free, and avoiding static Godot types prevents crashes during library load before GDExtension initialization.
- **Refreshing Godot's cached file types and dependencies.** Godot caches resource types and dependencies across restarts while file modification times stay unchanged. `plan_file_system_pass` (`src/v8/file_system_pass.h`) calls `EditorFileSystem::update_file` whenever `script_file_kind` or `dependency_sources_hash` (`res://.godot/typescript/dependency-scan.json`) changes so upgrades and setting edits take effect immediately.
- **Leftover `.uid` files warn instead of deleting.** A prior `.uid` file beside a `.worker.ts` or excluded `.ts` file triggers a one-time startup warning rather than automatic deletion, so a mistaken pattern like `**` never deletes tracked `.uid` files.
- **One import resolver and a C++ static-import scanner.** `resolve_import` (`src/shared/script_files.cpp`, built on `specifier_path`) resolves specifiers for native execution, `import.meta.resolve` and web import maps, requiring explicit `.ts` extensions. Because Godot queries `_get_dependencies` on its background scan thread without V8, `scan_static_imports` and `scan_module_references` (`src/shared/import_scanner.h`) lex static imports and `import.meta.resolve('<literal>')` calls in C++, tested against V8 across the repository (with one documented lexer gap when `/` follows an identifier named `of`, `yield` or `await`).
- **Whole-project move rewrites and `ProgressDialog` ordering.** When files move in the FileSystem dock, `TypeScriptEditorPlugin` batches `files_moved` pairs and schedules `rewrite_imports_after_move` (`plan_import_rewrites` in `src/shared/import_rewrites.h`) via `call_deferred` to rewrite specifier literals across all `.ts` and `.d.ts` files and update `typescript/imports`. Moving a script in a windowed editor opens Godot's `ProgressDialog::_update_ui`, which pumps the main loop and runs the deferred rewrite *before* the dock's `_rename_dependencies` calls, whereas headless runs execute it *after* them. In both orders, `_rename_dependencies` skips calls matching `renames_of_dock_move` (re-resolving an already-rewritten relative import from its old folder would pick the wrong target), while outside a dock move (folder duplication or Dependency Editor fixes) it rewrites only that single file without altering `typescript/imports`. `_rename_dependencies` always returns `OK` so Godot never hides a specific write error behind a generic "Unable to update dependencies" alert.
- **Missing files, `get_script()` and dual construction.** Missing `.ts` files return open errors so nodes load unscripted like missing `.gd` files, script instances hold a `Ref<TypeScript>` for Godot 4.7's `get_script()`, and construction works both when Godot wraps an existing engine object and when JavaScript calls `new MyScript()`.

### Fields the engine reads and writes

Godot's `Object.get` and `Object.set` query the script instance first so `Tween`s and `AnimationPlayer` tracks reach TypeScript fields and accessors:

- **Dispatch order.** Declared `script()` names always belong to the script, while native base-class properties (`position`) return `false` immediately without entering V8. Undeclared names check `Object.hasOwn` on the JS instance first, then fall back to prototype `get` and `set` accessor names recorded at compile time.
- **Property-key caching.** Internalized V8 property keys are cached per `StringName` up to `PROPERTY_KEYS_KEPT`. Caching field existence per script was rejected because it misses fields added after `constructor()` and saved only 0.3–0.7 ms a frame on the Android tablet.

### Defaults, groups and statics

- **Per-instance defaults.** The innermost `script()` copies mutable defaults (`Array`, plain objects, `Map` and typed arrays via `copyDefault`) while sharing primitives and immutable value structs. `inspect_range` defaults to `float` unless given `int(...)`, live engine objects are rejected as defaults, and the first engine-constructed instance of each script warns once if a class field initializer overwrites a declared default.
- **Lazy, lock-free resource paths.** `TypeScript::default_of` loads `res://` or `uid://` resource defaults on first use without entering V8 or holding a lock across `ResourceLoader`, returning `null` on cyclic re-entry instead of deadlocking.
- **Groups, statics and `onready`.** `category`, `group` and `subgroup` generate numbered `"group#<n>: <name>"` and `"group end#<n>"` spread keys so repeated group names preserve property order. `static rpc` and `static buttons` merge along the inheritance chain (`tool` and `icon` inherit while `abstract` applies only to the declaring class), and `instance_call` populates `onready` fields before looking up `_ready` even when `_ready` isn't overridden.

### Modules

- **No top-level `await` in static module graphs.** Because Godot requires a script's class synchronously on load, the runtime checks `v8::Module::IsGraphAsync()` after instantiation and rejects async static graphs before running module code, leaving dynamic `import()` unrestricted. Constructing an imported script class with `new` before Godot has compiled its `Script` resource compiles it on the spot.
- **Template-backed `godot` module.** Evaluating the synthetic `"godot"` module exposes ~2,000 lazy getters through pre-built `v8::ObjectTemplate`s rather than adding properties incrementally and repeatedly copying V8 descriptor arrays.
- **Pre-evaluation and `module_manifest`.** `evaluate_ahead` and `typescript/modules/evaluate_at_start` pass matching paths from `module_manifest` (`src/shared/declarations.cpp`) to `$evaluate_modules`. Outside an export, the manifest reads `declarations.json`'s `modules` filtered by `ResourceLoader::exists`. In native exports, it lists per-module fingerprint files via `DirAccess` or `AssetManager` outside the declarations mutex, and on the web it reads `loader.js`.
- **Pack modules wait for `add_pack_modules`.** Packs omit main-build fingerprint files so mounting a `.pck` adds nothing to `module_manifest` prematurely. Calling `add_pack_modules` validates and merges the pack's declarations, appends its paths to `module_manifest`, and evaluates them through `$evaluate_modules` on every platform.

### The declarations file

Background threads never enter V8, answering Godot's script queries from `res://.godot/typescript/declarations.json` instead (`declarations_from_entry` builds identical C++ tables from live compiles and file entries).

- **Shape and staleness.** Project runs write `{ format, layer, settings, modules, scripts, failed }`, hashing the JS layer, `typescript/imports` and `prelude`, and every file a module evaluated. Missing or stale entries fall back to blind off-thread placeholders checked during main-thread setup, and modules throwing outside `typescript/modules/expected_to_fail` fail exports and `--write-declarations`.
- **Godot's export-hook constraint.** `EditorExportPlugin` allows adding files into the `.pck` in `_export_begin` and `_export_file`, never in `_export_end`. Main-build exports therefore write `declarations.json` in `_export_begin` with `"stripped_at_export": true` and *no* `modules` array (before `exclude_filter` and selected-scenes closures are known), recording shipped modules via per-module files added in `_export_file`.
- **Per-module pack declarations.** Packs never ship `declarations.json`, which would overwrite the main build's copy at mount. Instead, `_export_begin` adds `res://.godot/typescript/packs/<pack>.json` (header hashes) and `_export_file` adds `packs/<pack>/<module>.json` (`relies_on` fingerprints plus script metadata) per pack module, letting `DirAccess` isolate each pack's modules and `merge_pack_declarations` (`plan_pack_merge` in `src/shared/extension_files.h`) merge them atomically ahead of main-build entries.

### Type stripping

`src/v8/type_stripper.cpp` runs amaro in strip-only mode inside a second, uninspected V8 `Context` on the main isolate so the debugger never steps into amaro and user scripts cannot reach its globals. Splitting `amaro/` beside the native library keeps 2.8 MB of unused stripper wasm out of exported APKs, and strip or syntax errors share `<path>:<line>:<column>: <message>` formatting.

### Stripping at export

`TypeScriptExportPlugin` (`src/v8/export_plugin.cpp`) strips every exported `.ts` file under its original `res://` path so imports and stack traces match editor runs (storing empty `.ts` placeholders in web `.pck`s because the page loads modules from `scripts/`).

- **Disk-walked static import closure.** Rather than reading Godot's cached dependency table (which misses external edits), `import_closure` (`src/v8/import_closure.h`) scans static imports directly from disk, honoring `exclude_filter` and warning once per missing file.
- **Exiting non-zero on failed exports.** Because Godot 4.7.2 gives `EditorExportPlugin` no failure return, an export error deletes the partial output artifact and sets a flag that `TypeScriptEditorPlugin::_exit_tree` reads to call `SceneTree::quit(1)` after the editor's `quit(0)`.

### Packs

A pack contains only modules absent from its target main build. Shipping a duplicate main-build module would instantiate a second module copy with separate state on the web and overwrite the main build's file natively.

- **Unified `ExportKind` and closure predicate.** `_export_begin` computes `ExportKind` (`src/v8/pack_export.h`) once for all hooks. `import_closure`'s `provided_elsewhere(path)` tests `exclude_filter` in main builds and the main build's fingerprints list in packs, skipping main-module roots that Godot passes in as scene dependencies.
- **Recording and checking main-module dependencies.** Because `_export_end` is too late to add `.pck` files ([The declarations file](#the-declarations-file)), a main build writes its whole-build fingerprints file at `_export_end` to `res://.godot/typescript/main-builds/<preset>.json` and `<export>.typescript-fingerprints.json`. During a pack export, `main_modules_relied_on` verifies each imported main module's checkout fingerprint against that file (stopping at matching modules because equal fingerprints guarantee equal imports) and records those hashes for `plan_pack_merge` to check during `add_pack_modules`.
- **Why not `--export-patch`.** Godot's `--export-patch` re-bundles main modules after any comment or whitespace edit, cannot tell empty `.ts` placeholders apart in web `.pck`s, and deletes unrelated main-build files when exported from a selective preset.

### Fingerprints

A module's fingerprint is `SHA-256(amaro_version + amaro_transform_output)` (`fingerprint_text` in `src/v8/pack_export.h`). Running SWC's `transform` printer inside amaro drops comments, whitespace and types without adding another parser dependency to the editor:

| Two versions of a module | Same fingerprint? |
| --- | --- |
| with and without comments | yes |
| different whitespace and line breaks | yes |
| a type edit (`x: number` to `x: Speed`) | yes |
| `"a"` and `'a'`, or `1000` and `1_000` | no (SWC preserves literal spelling, causing a safe re-export rather than a bad pairing) |
| `return\n1` and `return 1`, or `x * 2` and `x * 3` | no |

- **Per-module fingerprint files inside main builds.** During `_export_file` ([The declarations file](#the-declarations-file)), main builds write `res://.godot/typescript/fingerprints/<path>` for each shipped module (packs write none). Those files drive both native exports' `module_manifest` and `checks/apk-typescript.mjs` ([performance.md](performance.md#fingerprints-at-export)).
- **Two distinct hashes per module.** Declarations entries hash raw file bytes so background loader threads detect edits without V8, whereas semantic fingerprints require V8 and amaro only during exports.

## Memory

Each engine object has at most one JavaScript wrapper stored in O(1) inside Godot's `GDExtensionInstanceBinding` slot. Live bindings link into an intrusive doubly linked list so mass scavenges and exit sweeps allocate nothing.

- **Weak vs strong `RefCounted` tracking.** A `RefCounted` wrapper holds one engine reference: weak while Godot's reference count is `1`, and upgraded to strong through Godot's reference callback whenever the engine holds another reference. Unscripted `Node` wrappers stay weak, whereas scripted objects stay strong to preserve JavaScript instance state.
- **Two-pass collection and budgeted release queue.** V8's first-pass weak callback clears the persistent handle, and the second-pass callback pushes the object pointer onto `release_queue` (`src/shared/bindings.cpp`). `TypeScriptLanguage::_frame` drains that queue within `typescript/release_budget_ms` so collecting thousands of `Tween`s never stalls a single frame ([performance.md](performance.md#garbage-collection)).

### Releasing references at exit

Once the scene tree finishes, `_frame` stops running and V8 collects nothing further. `src/shared/bindings.cpp` therefore releases remaining references explicitly across four `BindingsPhase` states (`Stopped`, `Running`, `Detached`, `ShuttingDown`).

In the editor, waiting until GDExtension `SCENE` teardown is too late because Godot's shutdown (`Main::cleanup`, `SceneTree::finalize`) runs in four steps:

1. Every node's `_exit_tree` runs, including open scenes' tool scripts.
2. `EditorNode` deletes its children, deleting `TypeScriptEditorPlugin` *before* `EditorExport` (which holds the export platforms).
3. `~EditorNode` destroys `EditorSettings`.
4. Script languages finish, and GDExtension `SCENE` teardown calls `shut_down_bindings()`.

Releasing an `EditorExportPlatformAndroid` reference at step 4 destroys it after `EditorSettings` is gone, printing `EditorSettings not instantiated` and leaving `adb` running. Releasing at step 1 (`_exit_tree`) is too early because open scenes' tool scripts haven't run their `_exit_tree` callbacks yet, and forcing a garbage collection before teardown frees nothing because wrappers stay strong while `EditorExport` still holds their objects.

- **Detaching on `NOTIFICATION_PREDELETE` (step 2).** When the in-tree `TypeScriptEditorPlugin` (`entered_tree`) receives `NOTIFICATION_PREDELETE`, `detach_bindings()` drains `release_queue`, drops held `RefCounted` references while keeping wrappers usable as handles that hold no reference, and switches `adopt_wrapper` to `Detached` (retaining a reference only on newly created objects with refcount `1` so late callbacks don't destroy `new RefCounted()` immediately).
- **Final teardown (step 4) and game exits.** Games have no editor plugin and transition straight from `Running` to `ShuttingDown` in `shut_down_bindings()`, draining `release_queue`, releasing held references, and invalidating wrappers before `free_bindings()` unregisters all live instance bindings.

## Frames

JavaScript runs one event-loop turn per Godot frame on the main thread. Setting V8's explicit microtask policy runs Promise callbacks at a single end-of-frame checkpoint, matching browser `requestAnimationFrame` completion on the web:

- **Per-frame order.** After drawing, `TypeScriptLanguage::_frame` destroys V8 handles queued from Godot's other threads, runs V8 platform tasks, delivers workers' messages and errors ([Workers](#workers)), runs the microtask checkpoint (reporting unhandled rejections), and drains `release_queue` within budget.
- **Exit checkpoint.** One final microtask checkpoint runs after scene-tree teardown, which in the editor follows `detach_bindings()` ([Releasing references at exit](#releasing-references-at-exit)).

## Threads

Scripts run only on the main thread (`jsb::on_main_thread`, `src/shared/threads.h`). Godot's other threads never enter V8 or block waiting on the main thread. A `Worker` runs JavaScript on another thread, in a separate isolate ([Workers](#workers)).

- **Off-thread placeholders.** Background `ResourceLoader` threads create C++ `Placeholder` instances (`src/shared/placeholders.h`, guarded off-thread by `placeholder_mutex` while main-thread creation tests one `bool`) that answer metadata queries from `ScriptDeclarations` and record property `set` calls in order. Placeholders report `instance_is_placeholder` as `false` so `Object::get` and `set` follow normal script dispatch.
- **Main-thread setup.** Placeholders construct their JavaScript object and replay recorded property writes on first main-thread use, or immediately before `ResourceLoader.load_threaded_get` or `load` returns to TypeScript (walking reachable sub-resources inner-first without holding `placeholder_mutex` across JavaScript). Godot's other threads queue C++ holders of V8 handles onto a lock-guarded list destroyed by `Runtime::frame`.
- **Binding callbacks off the main thread.** Godot calls `binding_reference` and `binding_free` on whichever thread changes an object's refcount or frees it, touching wrapper strength unsynchronized off the main thread. Simply queuing those callbacks to the main thread would let a garbage collection drop a wrapper that another thread just strengthened, so a full fix requires dedicated synchronization (`test/threads/run_tsan.sh` tracks TSan runs under `use_tsan=yes`).

## Workers

A `Worker` runs a `.worker.ts` entry module and its static import closure in an isolated V8 `Isolate` on a dedicated `pthread` (`src/v8/worker_runtime.h`). Worker isolates share no JavaScript objects or Godot bindings with the main isolate, communicating only through structured-cloned messages and shared memory regions.

- **Separate file classification.** `script_file_kind` classifies included `.worker.ts` files as `ScriptFileKind::WorkerTypeScript`. `TypeScriptLoader` refuses to load them as `Script` resources, `module_manifest` omits them so `evaluate_at_start` and `evaluate_ahead` never run worker entry code on the main thread, and static or dynamic imports of a `.worker.ts` file fail naming `new Worker(import.meta.resolve(...))`.
- **Shared `ArrayBuffer` allocator.** Every worker isolate shares the main isolate's `v8::ArrayBuffer::Allocator`, allowing transferred `ArrayBuffer` `BackingStore`s to move zero-copy across isolates until the last holder releases them. `postMessage` uses V8's default `ValueSerializer` without subclassing `ValueSerializer::Delegate` (compatible with `libnode.a`'s `-fno-rtti` build).
- **Main-thread stripping with SHA-256 caching.** Because amaro runs only on the main isolate ([Type stripping](#type-stripping)), `new Worker(url)` in development and editor runs walks the static import closure (`worker_closure` in `src/v8/import_closure.h`) and strips each file on the main thread before spawning the thread. `Runtime::strip_worker_module` caches stripped output by `res://` path and source SHA-256 until `Runtime::shut_down`, so subsequent `new Worker` calls re-strip only modified files ([performance.md](performance.md#workers)). Exported builds read pre-stripped files directly without stripping.
- **Static imports only in native workers.** Because worker threads cannot run amaro, native workers execute only the pre-loaded static closure and reject dynamic `import()`. Browser workers support `import()`, though web exports populate `workers/` from static imports only ([Workers on the web](#workers-on-the-web)).
- **4 MiB pthread stack with native headroom.** `WorkerRuntime::start` spawns threads with a 4 MiB stack (matching Node workers), avoiding macOS's 512 KiB secondary-pthread default, which falls below V8's 984 KiB stack budget and crashes on unbounded recursion before V8 throws `RangeError`. At thread entry, `Isolate::SetStackLimit` reserves the bottom 512 KiB for C++ frames entered from JavaScript (such as MbedTLS handshakes).
- **Coalescing wake semaphores in a permanent pool.** Each worker loop blocks on a `WorkerWakeSlot` (`src/v8/worker_wake.h`), a binary semaphore (`dispatch_semaphore_t` on Apple platforms and `sem_t` elsewhere) signaled lock-free and allocation-free by `postMessage`, shared-region notifications, V8 foreground tasks, and `terminate()`. Slots come from never-freed 64-slot chunks (up to 65,536 concurrent workers), so a late signal after worker teardown hits valid slot memory and at worst causes one extra wake for the slot's next occupant.
- **Waking on V8 foreground tasks.** Operations such as timed `Atomics.waitAsync` and `WebAssembly.compile` post completion callbacks to the isolate's foreground `TaskRunner`. `WakingPlatform` (`src/v8/waking_platform.h`) wraps libplatform's default `v8::Platform` so posted tasks signal the worker's `WorkerWakeSlot` and record delayed-task deadlines. Because V8 queries and caches `GetForegroundTaskRunner` inside `Isolate::Initialize`, each worker registers its isolate between `Isolate::Allocate` and `Isolate::Initialize`, while `Runtime::current_platform()` exposes the unwrapped default platform required by `v8::platform::PumpMessageLoop` and `NotifyIsolateShutdown`.
- **Deterministic task turns and frame-end delivery.** Each worker turn processes incoming messages, shared-region `onnotify` callbacks, due timers, V8 foreground tasks, and WebSocket events as distinct tasks, draining microtasks and reporting unhandled rejections after each task. On the main thread, `Runtime::frame` calls `deliver_worker_events` before its microtask checkpoint, forwarding uncaught errors to `push_error` and Godot's Debugger panel unless prevented.

### Workers on the web

Browser `Worker`s do not inherit the page's `<script type="importmap">`, cannot access `globalThis.typescriptPage`, omit stack traces on main-thread `Worker` `ErrorEvent`s, and fire no main-thread event for unhandled promise rejections inside a worker.

- **Relative-import worker trees.** `web_workers_plan` (`src/v8/web_modules.h`) writes each worker entry and its transitive static imports into `workers/` (`<pack>.workers/` for packs, each with `.gdignore`), rewriting all module specifiers to relative paths. Meanwhile, the page's import map points each `.worker.ts` `res://` path at a single-line throwing stub in `scripts/` so `import.meta.resolve` works from any main-thread module, and `page.js` translates that `scripts/` URL to `workers/`.
- **Appended error-reporting hook.** Each worker entry in `workers/` ends with a single-line static import of `typescript/worker.js` (`src/page/js/worker.js`), preserving `.ts` line numbers while running before the entry body during ES module evaluation. The hook forwards uncaught errors and unhandled rejections with full stacks to `page.js`, which deduplicates browser `ErrorEvent`s against hook reports and rewrites `workers/` URLs back to `res://` paths.

### WebSockets off the main thread

Native worker `WebSocket`s (`src/v8/worker_websocket.h`) run a dedicated RFC 6455 client created, polled, and destroyed solely on the worker thread, framing messages with a pinned wslay over godot-cpp's `StreamPeerTCP` and `StreamPeerTLS`. Godot's built-in `WebSocketPeer` cannot be used because its `WSLPeer` clears queued incoming messages when processing a close frame, and streams remain in C++ so they never register on the main isolate's object-binding list (`src/shared/bindings.cpp`).

- **Non-blocking state machine and pure handshake logic.** Sockets advance through `Resolving`, `Connecting`, `Securing` (`wss:`), `Handshaking`, `Open`, `Closing`, and `Closed` (`SocketPhase`). URL parsing, HTTP 101 upgrade generation and verification, and close-code resolution (`close_outcome`) live in `std`-only `src/v8/websocket_handshake.h` for host unit testing.
- **Single-record TLS reads.** `StreamPeerMbedTLS::get_partial_data` loops across TLS records until its requested byte count is met, discarding already-read bytes if a subsequent record is `close_notify` (`ERR_FILE_EOF`). `wss:` sockets therefore call `StreamPeerTLS::poll()` to decrypt one TLS record at a time and read at most `get_available_bytes()`, preserving data and close frames sent right before `close_notify`.
- **Browser-matching message and close ordering.** Running wslay in no-buffering mode lets each socket assemble arbitrarily large messages with `std::realloc` (closing with code `1009` only on allocation or V8 object-size failure) and dispatch `open`, all queued `message`s, and `close` in order. Empty peer close frames report clean code `1005`, while pre-open failures, abrupt EOFs, and 5 s close timeouts fire `error` followed by unclean code `1006`.
- **Hidden wslay symbols and main-thread TLS warm-up.** `cmake/engine_v8.cmake` compiles wslay statically with hidden symbol visibility so it never collides with Godot's internal wslay or adds exported symbols. Before spawning the first worker thread, `warm_tls_ciphersuites` runs on the main thread to touch `IP::get_singleton()` and `Marshalls::get_singleton()` (cached lazily without locks in godot-cpp) and start a dummy handshake over an empty `StreamPeerBuffer` (populating MbedTLS's unlocked static ciphersuite list in `mbedtls_ssl_list_ciphersuites`).
- **Per-worker test CAs and active-only polling.** Because `X509CertificateMbedTLS` counts active users in a non-atomic `int`, debug builds load `TYPESCRIPT_WORKER_TEST_CA_PEM` into a distinct `X509Certificate` per worker (release builds ignore the variable). Because `StreamPeerTCP` does not expose its file descriptor through godot-cpp, workers poll every 5 ms while at least one socket is active and block indefinitely on `WorkerWakeSlot` once all sockets close ([performance.md](performance.md#workers)).

### Shared regions

Companion GDExtensions share memory with native workers through the versioned C function table `TypeScriptNativeBridge` (`addon/include/typescript_native_bridge.h`). During `SCENE` initialization, `publish_native_bridge` (`src/v8/shared_memory_bridge.h`) stores the table's address on `Engine` metadata under `_typescript_native_bridge`, keeping `typescript_library_init` as the library's sole exported symbol ([contributing.md](contributing.md#platforms)).

- **Refcounted backing memory.** `create_shared_region` allocates 64-byte-aligned zeroed memory wrapped in a single `std::shared_ptr<v8::BackingStore>` shared by the open region entry and every worker `SharedArrayBuffer` (satisfying `v8-array-buffer.h`'s rule against wrapping the same raw pointer twice). Because Godot runs node `_exit_tree` callbacks before `Runtime::shut_down` joins worker threads, a peer extension can call `close_shared_region` while workers still access their buffers without risking use-after-free, and `close_shared_region` blocks until in-flight `on_worker_notify` callbacks finish so `user_data` can be freed immediately upon return.
- **Lock-free real-time notifications.** `region_slots` keeps 64 static `RegionSlot` entries, each holding an atomic `active_id` and 16 atomic 64-bit subscriber words (`[63..32] region_id | [31] SUBSCRIBER_NOTIFIED | [30..0] wake_slot_index`, `src/v8/shared_region_ids.h`). `notify_shared_region` performs no locking or heap allocation: it verifies `active_id`, sets `SUBSCRIBER_NOTIFIED` via release compare-and-swap on matching words, and signals each worker's `WorkerWakeSlot`. Because neither TSan nor unit tests catch accidental locks or allocations, `notify_shared_region` is kept short enough to audit directly.
- **Slot reservation and generation-tagged IDs.** Creation, close, map, and unmap hold `regions_mutex` (released before invoking `on_worker_notify`). `close_shared_region` zeroes `active_id` while leaving existing subscriber words intact until each worker calls `region.close()` or exits, reserving the slot until both `active_id` and all 16 words are zero. Encoding region IDs as `(generation << 6) | slot` (generations `1..2^24 - 1`, starting at ID 64) prevents stale `notify_shared_region` calls from matching a recycled slot, and exceeding 64 occupied slots or 16 mappings per region fails explicitly naming the limit.

### Rejected designs for workers

- **Peer-allocated shared memory.** V8 `SharedArrayBuffer`s cannot be detached, so freeing caller-allocated memory during `_exit_tree` while worker threads are still running would cause use-after-free.
- **POSIX `shm_open` or exported C functions.** Android's SELinux policy blocks `shm_open`, and `make check-libraries` permits only `typescript_library_init` as an exported symbol; GDExtensions in the same process already share virtual memory and `Engine` metadata.
- **Bundling worker closures at export.** Concatenating `res://` modules without source maps would shift `.ts` line numbers in worker error stacks, whereas native per-module compilation and relative-import web trees preserve every line number.

## Startup

Compiling the ~1.9 MB JavaScript layer dominates cold startup, so V8's compiled code cache is saved under `OS.get_cache_dir()/<project>/v8` (`user://v8_cache` outside Android, [performance.md](performance.md#startup)):

- **Delayed atomic write and strict filename key.** Writing waits `LAYER_CODE_CACHE_DELAY_FRAMES` (30 frames) so class installers that ran during boot are included after the first scene loads, renaming atomically and keeping the newest `LAYER_CODE_CACHES_KEPT` (3) files named by hashes of the layer source, Godot version, V8 version and active V8 flags.
- **Checksum verification.** Release builds of V8 skip snapshot checksums by default, so `typescript/v8/code_cache` passes `--verify-snapshot-checksum` (~0.5 ms) to reject damaged cache files instead of aborting on launch.

## The web

The web build compiles `src/shared/` and `src/page/` into a single-threaded `wasm32` side module loaded by Godot's `web_dlink_nothreads_release` template, running scripts as native browser ES modules:

- **Planned export page** (`web_export_plan` in `src/v8/web_export.cpp`). Beside `index.html`, the exporter writes stripped modules under `scripts/` (each ending with a self-registration call, or a throwing stub for `.worker.ts` entries), relative-import worker trees under `workers/` ([Workers on the web](#workers-on-the-web)), an exact-entry `<script type="importmap">`, `<link rel="modulepreload">` tags for start modules, `typescript/{loader,page,godot,worker}.js` (holding Godot's engine start until preloaded modules settle), and `csp-hashes.txt`.
- **Wasm calls and handle memory.** Typed calls cross generated wasm exports using UTF-32 string buffers and `[tag, payload…]` double areas (`src/page/areas.cpp`, `values.cpp`), resolving `MethodBind`s lazily on first call (saving ~130 ms at startup) and throwing JavaScript errors via `typescriptPage.throwError` before constructing C++ stack objects with destructors. Object handles (`src/page/handles.cpp`) pair `WeakRef`s with a `FinalizationRegistry` that queues handle IDs for `_frame` to release outside browser GC callbacks.
- **Browser module evaluation** (`importUntilEvaluated` in `src/page/js/page.js`). Because Godot's `load_class` is synchronous, scene scripts must register before instantiation. `$import_module` retries rejected fetches on subsequent frames (handling Chrome aborting requests begun during engine startup frames) and treats any resolved `import()` without self-registration as failed (handling Safari 26.5 resolving repeated imports of throwing modules with an empty namespace).
- **Web packs** (`web_pack_plan` in `src/v8/web_modules.h`, `plan_pack_import_edits` in `src/shared/import_rewrites.h`). Because Firefox 161 ignores dynamically injected import maps and Content Security Policy blocks inline maps, web pack exports write stripped modules into `<pack>.scripts/`, rewriting intra-pack imports to relative paths and main-build imports to `res://` import-map keys so `add_pack_modules(pack, { scripts_url })` evaluates each module once from its resolved URL.

## The debugger

`src/v8/inspector.cpp` serves Node's Chrome DevTools Protocol over Godot's `TCPServer` on the main thread so VS Code, Zed and Chrome attach directly:

- **Loopback and release isolation.** `LoopbackEndpoint::from_address` accepts only `127.0.0.0/8`, `::1` and `localhost` (Android connects over `adb forward`), `is_host_header_without_dns_name` blocks DNS-rebinding `Host` headers, and release builds ignore `--inspect` unless `typescript/v8/debugger/allow_in_release` is enabled (`TYPESCRIPT_V8_INSPECTOR=OFF` compiles an empty stub, saving 0.77 MB).
- **URLs, stripper isolation and Godot's Debugger panel.** `resourceNameToUrl` maps `res://` paths to `file://<project>/…` (`file:///res/…` in exports), `suspend_scheduled_pause` keeps `--inspect-brk` from stepping into amaro's context, and uncaught runtime errors always report V8 stack frames to Godot's `EngineDebugger.script_debug` panel even without `--inspect`.
