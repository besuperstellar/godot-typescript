# Design

When Godot loads your `.ts` script, the extension strips its types, runs it in V8 as a module, and makes its class the node's script. Your calls into the engine go through generated bindings, so they're typed and fast.

The first section follows a script through those steps, naming the extension's source file at each one. The rest explain the choices behind each part: why V8, why JavaScript runs on one thread, how memory is freed, and how the web differs. Words such as marshaller and placeholder are in the [glossary](glossary.md).

## How it fits together

### At build time

`make` runs CMake, which:

1. Runs the generator (`generator/generate.ts`). It reads Godot's API, which `stellar-build godot api` dumps from the Godot editor `pinned-files.json` pins, and the hand-written JavaScript in `src/js/`. It writes the C++ bindings, the JavaScript layer and `godot.d.ts` into `build/intermediate/generated/`.
2. Compiles the runtime and the generated C++ against godot-cpp, and links V8 and ICU from a pinned libnode archive.
3. Splits amaro, the type stripper Node bundles, into its JavaScript glue and its wasm (`generator/split-amaro.ts`).
4. Installs every file of the addon into `build/addon/`, by CMake's install rules.

### At run time

Follow `res://game/player.ts`, attached to a node in a scene:

1. **Godot loads the file.** The language's resource loader (`src/shared/language.cpp`) reads the `.ts` as text. `script_file_kind` (`src/shared/module_patterns.h`) decides whether a path is a script, a `.d.ts`, a `.ts` the module settings leave out, or none of them.
2. **The runtime strips and compiles it.** `Runtime::compiled_module` (`src/v8/runtime.cpp`) hands the text to amaro (`src/v8/type_stripper.cpp`), which replaces each type with spaces. Then it compiles the result as an ES module under the `.ts`'s own path. Imports resolve `godot` first, then the project's import map, then relative and `res://` paths.
3. **Its class becomes a script.** The module's default export must extend a Godot class. `$declaration_entry` (`src/js/declarations.js`) turns the class's `script()` declarations into a JSON entry. `declarations_from_entry` (`src/shared/declarations.cpp`) builds the script's immutable tables from it: properties, signals, onready names, rpc config and methods.
4. **Godot makes an instance.** `_instance_create` constructs the JavaScript class around the existing engine object. The innermost `script()` of the class chain (`src/js/script.js`) installs the declared defaults and signals in its constructor, before the class's own field initialisers run. The scene's saved values arrive next, through the instance's `set`.
5. **Godot calls `_ready`.** The engine calls the instance by name. `instance_call` (`src/shared/language.cpp`) sets the onready fields first, and finds the method by its name's address. It calls the method through the engine seam (`src/shared/script_engine.h`), which `src/v8/script_engine_v8.cpp` implements. That's a V8 call inside a `v8::TryCatch`, so an exception is reported with its stack and the game goes on.
6. **The script sets a property.** `this.position = v` runs the layer's shim for `Node2D.set_position` (generated into `layer.gen.cpp`). The shim flattens `v` into two numbers and calls a native function. That function holds the method's `MethodBind`, resolved once at load. The generated marshaller for its signature (`marshallers.gen.cpp`) makes a typed `ptrcall`, with no `Variant` and no lookup by name.
7. **The frame ends.** `TypeScriptLanguage::_frame` runs the promise callbacks queued during the frame. Then it releases engine objects whose wrappers V8 collected, within a time budget.

On the web, steps 2 to 6 run on the browser's JavaScript engine instead of V8, behind the same seam ([The web](#the-web)).

## Where each part lives

| Folder | What it holds |
| --- | --- |
| `src/shared/` | the part both builds compile: the script language (`language.cpp`), declarations (`declarations.cpp`), placeholders and the main-thread rule (`placeholders.cpp`, `threads.cpp`), the bindings' policy (`bindings.cpp`), and the engine seam (`script_engine.h`). The module rules are here too: the settings (`module_settings.cpp`), the patterns (`module_patterns.cpp`), imports (`script_files.cpp`, `import_scanner.cpp`) and moves (`import_rewrites.cpp`), and the extension's files and whether a pack fits (`extension_files.cpp`). It includes no V8 header. |
| `src/v8/` | the native engine: the runtime (`runtime.cpp`, `script_engine_v8.cpp`), conversions (`conversions.cpp`), the type stripper, the export plugin and the editor plugin (`export_plugin.cpp`, `pack_export.cpp`, `web_export.cpp`, `web_modules.cpp`, `import_closure.cpp`, `file_system_pass.cpp`), the declarations writer and the debugger (`inspector.cpp`) |
| `src/page/` | the web engine: the handle table, the values areas, the typed exports, and its JavaScript half, `js/page.js` |
| `src/js/` | the layer's hand-written JavaScript, the same text on both engines: value types (`values.js`), `edit()` (`edit.js`), `script()` and its builders (`script.js`), signals, modules, the console |
| `generator/` | the generator: the binding plan (`binding-plan.ts`), and one emitter per output (`emit-cpp.ts`, `emit-layer.ts`, `emit-declarations.ts`, `emit-page.ts`, `emit-godot-module.ts`) |
| `cmake/` | each engine's half of the build (`engine_v8.cmake`, `engine_page.cmake`) |

## Engine

The extension embeds V8 directly, linked from moluopro/libnode's static `libnode.a`. The binding does the least work it can per call. That makes engine calls faster than GDScript's. It costs about 50 MB of library and 160 ms of startup on an Android tablet ([performance.md](performance.md#size)).

- **Why not an interpreter.** QuickJS is about 1 MB, but it interprets, which is slow for game code that calls Godot thousands of times a frame.
- **Why not an existing binding.** Gode (TypeScript on Node) crosses into Godot an order of magnitude slower than GDScript. Every call goes through N-API, finds `this` through a symbol lookup, and copies arguments to the heap. A `Vector2` is a wrapped C++ object with a finalizer. GodotJS also measured an order of magnitude slower.
- **The bar is GDScript,** at 60–145 ns per engine call on the tablet.

### Two engines

The extension has one seam, the JavaScript engine. It's V8 natively, and the browser's own engine on the web. V8 can't generate machine code inside WebAssembly, and an interpreter compiled to wasm would be about ten times slower. Everything above the seam is one code base.

- **`src/shared/script_engine.h`** is what the shared part asks of an engine. It loads a script's class, its declarations and its methods. It makes an instance, calls, gets and sets, resolves an onready field, keeps a wrapper strong or weak, and reports statistics. These are free functions, defined once per build by `src/v8/script_engine_v8.cpp` or `src/page/script_engine_page.cpp`, so a call costs no virtual dispatch.
- **`src/shared/` compiles as its own library.** Its include path holds only itself and godot-cpp, so it can't include a V8 header.
- **Each engine keeps its own bindings.** They're V8 function templates natively, and typed wasm exports on the page. The layer over them is the same text.

### ICU

V8 is linked with ICU (International Components for Unicode) and its English data, about half the library. Without it, `\p{L}` in a regular expression is a syntax error, `normalize` returns its input, and `Intl` doesn't exist. Scripts written for the browser rely on all three.

- **The data.** The runtime calls `udata_setCommonData(icusmdt78_dat)` before `V8::InitializeICU()`, as Node does. Without it, the data isn't linked, and the first `Intl` call aborts.
- **The version is in the names** `icusmdt78_dat` and `udata_setCommonData_78`. So a libnode upgrade that moves ICU fails to link until they change ([contributing.md](contributing.md#upgrading-a-pin)).

## Calls

Each engine method is called through a C++ function generated for its signature. It converts the arguments by their declared types, and calls the engine with no `Variant` and no lookup by name. A method that can't be called this way isn't bound at all. That's a handful, listed in `generator/extension_api.exceptions.txt`, whose first line counts what's bound.

1. **Resolved once.** Each method's `MethodBind` comes from `classdb_get_method_bind` at load. V8 hands it to the method's callback on every call.
2. **One marshaller per signature.** Methods with the same signature share one marshaller, about ten methods each. Each makes a `ptrcall` with typed native arguments.
3. **Value types cross as numbers.** The layer's shim flattens `set_position(v)` into `$set_position(v.x, v.y)`. A returned struct is written into a shared `Float64Array` and rebuilt in JavaScript.
4. **Ordinary V8 callbacks.** V8's Fast API calls forbid re-entering JavaScript, which a Godot method may do (signals, notifications). They also measured almost no gain.
5. **No slow path.** A method the generator can't bind is skipped and listed in `generator/extension_api.exceptions.txt`. Three take raw pointers, and one a `Signal`. Virtual methods aren't bound, since the engine calls a script's override by name.

Vararg methods (`call`, `emit_signal`) and utilities (`print`) take `Variant`s, because Godot defines them so.

### Where calls save time

- **Names are converted once per string.** A `String`, `StringName` or `NodePath` argument given a JavaScript string goes through a cache (`cached_string_name` and its siblings, `src/v8/runtime.cpp`) keyed by V8's hash. A hit skips UTF-8 decoding and interning. Each cache holds at most 16,384 strings, and is freed at the next frame when full.
- **Cached names pass by reference,** so a call pays no atomic reference count. Entries live in `std::deque`s, which a push doesn't move. So a reference stays valid while a call runs JavaScript that makes new names.
- **Results are written in place** (`set_result`), and up to 8 vararg arguments live on the stack (`VariantArguments`).
- **`to_variant` checks numbers first,** then objects, ordered by how often each kind crosses.

### Properties whose accessors aren't in the API

Godot leaves methods starting with `_` out of `extension_api.json`. So `Control.position`, `Control.size` and the anchors, whose setters are `_set_position` and the like, have nothing to bind. Their accessors go through `Object.set(name, value)` and `Object.get(name)`, as GDScript's do. The exceptions file lists each as `engine Class.property: set`.

## Values

`Vector2`, `Color`, `Transform3D` and Godot's other value types are immutable JavaScript objects whose arithmetic runs in V8. `node.position.x += 1`, which would change a copy, is a type error. `edit(node).position((p) => { p.x += 1; })` is the way to change a field.

- **Why immutable.** Godot copies a value type on every read. With mutable objects, `node.position.x += 1` would silently change a copy. GDScript compiles that line into a read, a change and a write. JavaScript reads `node.position` before it sees `.x += 1`, so a binding can't do the same for that syntax. `edit()` does the three steps when asked.
- **Methods in JavaScript.** The methods a frame calls often are written in `src/js/values.js`, from Godot's `core/math/`. They're vector math, `Basis` and `Transform3D` products, `Quaternion.slerp` and `Color` channels. A call into the engine costs about 100 ns on the tablet, where `Vector3.add` inlines to a few.
- **Methods through the engine.** Every other method is generated as a call to `$value_method` or `$value_static`, which uses Godot's own Variant call. The exceptions file lists each as `value … engine`. A method added to `values.js` leaves that list.
- **`with()` has no Godot counterpart.** It's the layer's own, and stands in for GDScript's field assignment, which JavaScript has no syntax for. It follows the idiom of JavaScript's Temporal dates, `date.with({ day: 1 })`, which returns a copy with the named fields replaced.
- **`edit()` costs what the same change by hand costs,** because V8 inlines the whole edit into the caller and removes the draft (the block's mutable copy of the fields) and the block's closure. `src/js/edit.js` keeps that true in four ways. Each object has a slot for its editable (what `edit(object)` returns) from the moment it's made, from each class's instance template natively (`Runtime::build_classes`) and from `src/page/js/page.js` on the web. Added at the first edit, it would give objects of one class two shapes, and the layer's accessors, which every object of the class shares, would turn polymorphic: four changes by hand took 147.0 ns instead of 139.6. An editable's method for a property is compiled on that property's first edit, per concrete class, property and value class, from text with their names in it. A compile took 35–70 µs on the M5 Max, and the first in a process 110–140 µs. The method tests the value with `value?.constructor === Vector2`, since with `instanceof` V8 kept the block as an object and every edit allocated 40–130 bytes. The draft holds the value's stored fields, and the method itself compares them with the value it read and makes the new value: asking the draft through methods of its own put four edits in one function past V8's inlining budget. When a property's value changes class, the method compiles or reuses one for the new class and installs it in its place, and the property is still read once per edit.
- **Checked against GDScript.** `test/src/value-type-tests.ts` runs sampled methods and field changes in both languages and compares the results.

## Enums

Godot's enums are declared as TypeScript enums, so passing another enum's member is a type error.

| Assigned to `vertical_alignment`         | enum     | literal union |
| ---------------------------------------- | -------- | ------------- |
| `VERTICAL_ALIGNMENT_CENTER`              | accepted | accepted      |
| `HORIZONTAL_ALIGNMENT_CENTER` (also `1`) | rejected | accepted      |
| `7`                                      | rejected | rejected      |
| a `number` read from data                | accepted | rejected      |

- **Where they live.** A global enum is in `godot.d.ts`. A class enum is in a namespace merged with its class (`Environment.BGMode.BG_SKY`). GDScript's names (`Environment.BG_SKY`) are constants declared with an initializer, so they widen to the enum in a `let`.
- **Ambient enums, never `const enum`.** amaro compiles one file at a time, and can't inline a `const enum` from a `.d.ts`.
- **`bitfield::` values stay `number`,** since an OR of flags isn't a member.
- **At run time,** each enum is a frozen object with no reverse mapping, beside the GDScript names.

## Nulls

A method whose `null` only means a mistake, such as `create_tween()` or `get_tree()`, is declared non-null and throws. That way a `?.` chain can't hide the mistake. Methods that return `null` in normal use keep `| null`.

The exceptions file lists each `non-null` result with its reason:

- **`error`.** Godot marks the result required (`"meta": "required"`), and returns `null` only after printing an error, as `create_tween()` and the Tween methods do.
- **`outsideTree`.** `NULL_ONLY_OUTSIDE_TREE` in `generator/binding-plan.ts` lists methods such as `Node.get_tree()` that return `null` only outside a scene tree.
- **`missingNode`.** `Node.get_node(path)` throws `Node.get_node("HUD/Score"): node not found`.

`get_node(path, Class)` and `get_node_or_null(path, Class)` check the node with `instanceof`, so a script class works too. Both throw for a node of another class, because a node that exists with the wrong class is a mistake in the scene.

## Ids

Object ids and resource UIDs cross as exact `bigint`s, since a double would name a different object past 2^53. Other integers stay numbers.

- **What crosses as a `bigint`.** A `uint64` named `id` or `*_id`, the arguments of `instance_from_id` and `is_instance_id_valid`, and the UIDs of `ResourceUID`, `ResourceLoader` and `ResourceSaver` (`exactInteger` in `generator/codecs.ts`). The rule matches names, so the exceptions file lists each, and an id it misses shows in review.
- **`PackedInt64Array`** is a `BigInt64Array`. A `Float64Array` given for one is refused, since converting it is where precision would be lost.
- **Other 64-bit arguments** take a number or a `bigint`, so an id read from a `BigInt64Array` can go straight back.

## Signals

Every engine signal is a typed property. So `button.pressed.connect(handler)` reads as in GDScript, and a handler with the wrong arguments doesn't type-check.

- **The getter** returns a new `Signal` (`src/js/signals.js`) holding the object and the name. That's one small allocation per read.
- **A script signal** (`hit: signal(["damage", float])`) is an own property of each instance, non-writable and non-configurable, installed by the innermost `script()`. Godot's `get("hit")` answers with Godot's own `Signal`.
- **`to_signal`** resolves with the arguments typed. A `Signal` isn't a thenable. A Promise unwraps any object with `then`, so returning one from an `async` function would wait for it.
- **A connected function can keep its emitter alive.** The engine keeps the Callable in the emitter's connection list, where V8 can't see it. A function that reaches a `RefCounted` emitter keeps it alive while connected. It can reach it through `this`, or any variable its closure shares. `to_signal` connects with `CONNECT_ONE_SHOT`, with a function made outside its own scope, so the closure holds only the Promise's `resolve`. `TypeScript.runtime_statistics().function_callables` counts the functions the engine holds.

## Editor classes

The `godot` module binds Godot's editor classes, such as `EditorPlugin` and `EditorExportPlugin`, so a game's editor plugins can be TypeScript. An exported game has none of them, since Godot's export templates don't register editor classes. The editor binary registers them in every run, a game run included, so a check of what a game sees must run an export.

- **One bit says a class is editor-only.** The generator keeps classes whose `api_type` is `core` or `editor`, and marks the second kind (`ClassBinding.isEditorOnly`, from `isEditorOnly` in `generator/api.ts`). It writes the bit into the native class table (`ClassEntry::editor_only`), the page's (the sixth element of each `CLASSES` row in `godot.gen.js`), and the declarations' doc comments. Nothing asks `ClassDB` at run time.
- **A class a game lacks binds nothing.** `Runtime::build_classes` asks for no method binds of a class whose tag is null. Godot would print `Parameter "mb" is null` for every method of every editor class. The class still exists in JavaScript, so a module that imports it links. `new` throws `TypeError: EditorPlugin could not be constructed`, and `instanceof` is false.
- **A singleton a game lacks is a stand-in.** `G.$singleton_stand_in(name, editorOnly)` (`src/js/runtime.js`) returns a Proxy whose every string-keyed access throws `<name> exists only in the editor`, or `<name> isn't in this build of Godot`. A symbol key acts on an empty object, so `===` doesn't throw, and the layer's console prints the stand-in's message from `STAND_IN_MESSAGES`. Natively `lazy_singleton` returns one outside the editor for an editor singleton, and for any singleton Godot doesn't have. The page runs only exported games, so `page.js` makes a stand-in for each editor singleton. A `null` in its place would fail with "Cannot read properties of null", which doesn't say why.
- **A tool script's `editor_interface`** is a getter that `script()` (`src/js/script.js`) puts on the class's prototype when its flags say `tool: true`. It asks `Engine.is_editor_hint()` before it reads `EditorInterface`, so a game never touches the stand-in through it.

### Declarations by program

TypeScript can't tell a plugin file, which runs only in the editor, from a game file. Both import the one `godot` module. What it can tell is which `tsconfig.json` a file belongs to, and the literal flags given to `script()`:

| File | Runs in | What tells TypeScript | What it sees |
| --- | --- | --- | --- |
| a plugin, `addons/<name>/` | the editor | its folder's `tsconfig.json`, which includes `godot-editor.d.ts` | every editor class and singleton, as values |
| a tool script, `tool: true` | both | the `tool: true` literal, through `script()`'s types (`ToolScriptMembers`) | `this.editor_interface: EditorInterfaceClass \| null` |
| any other script | the game | the game's `tsconfig.json`, which includes `godot.d.ts` only | editor classes as types only |

- **`godot.d.ts` holds the editor classes in `export namespace $editor`.** Each public name is a type alias, `export type EditorPlugin = $editor.EditorPlugin`, and a class with enums gets a namespace of aliases for them. So a game file can `import type` an editor class, and importing one as a value fails.
- **`godot-editor.d.ts` adds the values,** a `const` for each editor class and singleton, in a second `declare module 'godot'`. An export and its type alias can't be split across two files, as TypeScript reports a duplicate identifier, so the classes themselves stay under `$editor`.
- **Hovers show `$editor.EditorExportPreset`,** while errors name `EditorExportPreset`.
- **`import { $editor } from "godot"` compiles in a game file,** and fails to link when it runs, since no `godot` module exports a `$` name.
- **`test/types/`** checks each program with `tsc`. `check.mjs` expects the exact errors of a game program that imports plugin code, so a broken configuration can't pass for them.

## Scripts

A script is an ES module whose default export is the script class. It declares its inspector properties, signals and onready nodes as data, in `script(Base, declarations, flags?)`. The engine reads and writes its fields as it does GDScript's.

- **Why not decorators.** No JavaScript engine runs TC39 decorators, so they'd need a build step. Stripping types as a script loads can't do that. Declarations as data are also readable without an instance, typed once, and in place before the class's own initialisers.
- **Declarations are data.** Every builder returns an entry. `declarationOf(class)` (`src/js/script.js`) merges a class chain's entries, base first, into one object. The builders call no engine method.
- **The intermediate class.** `script(Base, …)` returns `class extends Base`, holding the declarations under a symbol. Each class's merged declaration is cached in a `WeakMap`.
- **The tables are immutable.** `declarations_from_entry` builds a `ScriptDeclarations`, held through a `shared_ptr`. So any thread may read it, and a recompile can't free a list the engine is still reading.

### The language

- **Godot's dialog creates `.ts` files** (`_get_extension()`), in kebab-case, from typed templates that name the class for the file and import its base.
- **Only `.ts` is a script.** The language claims the `ts` extension alone, so Godot's scan skips a `.js` file (a `node_modules/` package, a web export's own files). It gets no `.uid`, and no loader or export takes it.
- **One function says which `.ts` is a script.** `script_file_kind` (`src/shared/module_patterns.h`) returns `TypeScript` for a `.ts` that `typescript/modules/include` names and `exclude` doesn't. A `.d.ts` is `TypeDeclaration`, and a `.ts` the settings leave out is `ExcludedTypeScript`. The loader gives both no type, so Godot neither lists, loads nor exports them, and writes no `.uid`. The module list, the export, the strip check and `resolve_import` read the same function, so none of them can disagree.
- **The patterns are tsconfig's.** `module_pattern_matches` reads them as `tsconfig.json`'s `exclude` does, so a package's own lines mean the same files in both. Godot's `String.match` doesn't: its `*` crosses `/`, and `res://**/*.test.ts` misses a file at the root. The host tests compare the matcher with TypeScript's own reading ([contributing.md](contributing.md#the-host-tests)). A call costs a few microseconds with patterns, and almost nothing without.
- **The settings are one immutable snapshot.** `current_module_settings()` (`src/shared/module_settings.h`) reads `include`, `exclude`, `evaluate_at_start`, `expected_to_fail` and `imports` on first use, and returns a `shared_ptr<const ModuleSettings>`. Every reader takes them from there. The editor plugin calls `reload_module_settings()` on `ProjectSettings::settings_changed`, which swaps in a new snapshot. A loader thread holding the old one reads it unchanged, with no lock held while it reads. The snapshot holds only `std` values, since a Godot value at namespace scope is constructed as the library loads, before Godot has handed over its interface, and crashes the load.
- **The editor fixes Godot's cached types.** Godot keeps a file's cached type, and its `.uid`, while the file's modification time is unchanged. So a `.ts` scanned before `exclude` named it stays a script. After the first scan, and after `include` or `exclude` changes, `plan_file_system_pass` (`src/v8/file_system_pass.h`) names each `.ts` whose cached type disagrees with `script_file_kind`, in either direction. The editor plugin calls `EditorFileSystem::update_file` on each, which asks the loader again. That takes under a millisecond a file.
- **Leftover `.uid` files are reported, never deleted.** An excluded `.ts`'s old `.uid` keeps its uid registered. The editor warns once per start. Deleting them would delete files the user tracks, and one mistaken pattern such as `**` would delete every script's `.uid`.
- **There's one import rule.** `resolve_import` (`src/shared/script_files.cpp`) resolves every import natively and the web export's import map, so the two can't disagree. A specifier names its `.ts` file. Nothing guesses an extension. An import of an excluded `.ts` fails with `why_not_a_script`'s reason, which the new-script dialog (`_validate_path`) gives too. The web's import map has no entry for such a file, so there the browser's own error stands.
- **A script's imports are its dependencies.** `TypeScriptLoader::_get_dependencies` returns the scripts a module imports statically (`imported_scripts`), leaving out `godot`, unmapped bare names, `import type` and `import()`. An import of a missing file is listed, so the Dependency Editor shows it in red and can fix it. Godot asks on its scan thread, where V8 can't run. So `scan_static_imports` (`src/shared/import_scanner.h`) finds the imports in the text without parsing it, in a few microseconds a file. The host tests compare it with V8's module requests for every `.ts` in `test/`, `examples/` and `generator/`. Its header describes the one known gap, a division after an identifier named `of`, `yield` or `await`.
- **An upgrade refreshes dependencies once.** Godot keeps a file's dependencies cached while its time is unchanged, so a release whose rules changed would otherwise go unseen. The build hashes the sources that decide dependencies (`import_scanner.cpp`, `script_files.cpp`, `module_patterns.cpp`) into `dependency_sources_hash`. The editor plugin keeps it in `res://.godot/typescript/dependency-scan.json`. When that file holds another hash, or none, the pass calls `update_file` on every `.ts`, under a millisecond a file, then writes the file. `update_file` lists the files in Godot's `filesystem_update4`, so Godot reads them again at the next start.
- **A move is planned once.** The FileSystem dock emits `files_moved` for each moved file. Then it updates Godot's file system for the moved files, and calls `_rename_dependencies` on each file whose cached dependencies name one, with the `files_moved` pairs as the renames. The editor plugin gathers the pairs, and has `rewrite_imports_after_move` run deferred. It reads every `.ts` and plans the whole move with `plan_import_rewrites` (`src/shared/import_rewrites.h`). It finds the importers by reading the files, since Godot's cache misses files changed outside the editor, and the moved files' own relative imports need rewriting too. It writes each changed file, and sets and saves a `typescript/imports` value that named a moved file.
- **In the editor window, the plan runs during the dock's move.** When the move includes a script, Godot's update of the file system shows a progress dialog, which runs the main loop and its deferred calls (`ProgressDialog::_update_ui`). So `rewrite_imports_after_move` runs before the dock's `_rename_dependencies` calls. The headless editor shows no dialog, and plans the move once the dock is done. Either way `_rename_dependencies` does nothing when its renames are the dock's latest move: read from a moved file's old folder, a relative import the plan already rewrote would name the wrong file. Outside a move, such as for a duplicated folder or a Dependency Editor fix, it rewrites only its own file and never changes `typescript/imports`. It always returns `OK`, since any other result has Godot report "Unable to update dependencies".
- **A move rewrites only specifier literals.** `rewrite_import_specifiers` replaces each literal's bytes and keeps its quote. A `res://` specifier stays `res://`. A relative one that no longer names its file is written from the module's new folder. A `typescript/imports` name stays. The scanner marks `import type` and `export type … from` as type-only, so moves rewrite them while dependencies leave them out. It never reports `import()`, so a move doesn't rewrite one.
- **A missing file** returns the open error instead of an empty source. So a scene naming it fails to load the script, as with a missing `.gd`.
- **The script instance holds a reference to its script,** since Godot 4.7's `get_script()` goes through the instance.
- **Constructing works from either side.** From the engine, the JavaScript class is constructed around the existing object. From `new Bunny()`, the engine object is created first, and the script is attached while the JavaScript constructor runs.

### Fields the engine reads and writes

Godot's `set` and `get` ask the script instance first, so an AnimationPlayer track or a Tween reaches the extension.

- **A declared name is the script's.** A property of the native base class (`position`) is the engine's. The call returns false without asking V8, as GDScript forbids such a member. Any other name is the script's if the JavaScript object has it as an own property, checked on every call.
- **Accessors.** A `get` or `set` accessor lives on the prototype. So compiling records each script class's accessor names, checked only after the own-property check fails.
- **A field named like a native property** is rejected by TypeScript (TS2610), and warned about once in plain JavaScript.
- **Property keys are cached** as internalized V8 strings per `StringName`, up to `PROPERTY_KEYS_KEPT`.
- **Whether a name is a field isn't cached.** A per-script cache would miss a field added after the constructor, and it saved only 0.3–0.7 ms a frame on the tablet.

### Defaults, groups and statics

- **Defaults live only in the declaration.** The innermost `script()` installs them per instance. Arrays, objects and maps are copied (`copyDefault`), and values and primitives are shared.
- **`inspect_range` is a `float`** unless its default is `int(…)`. Guessing from whole-number bounds left no way to ask for a `float`.
- **A resource default is a path.** `default_of` loads it the first time anything asks, and holds it for the script's lifetime, so every instance shares one resource. It touches no V8 and holds no lock across the load. So a loader thread may call it, and a re-entrant ask gets `null` instead of a deadlock.
- **No engine object as a default.** It would be made at module evaluation, in the editor too, and shared by every instance.
- **An initialiser that contradicts its declaration** (`speed = 5` beside `speed: inspect(120)`) is compared on the first instance of each script the engine constructs, and warned about once.
- **Groups** are spread entries with keys `"group#<n>: <name>"` and `"group end#<n>"`, numbered per call. Object spread keeps a repeated key in its first place, which would move a second group of the same name.
- **`static rpc` and `static buttons`** are statics checked with `satisfies` against the class's methods. Each class in the chain contributes its own, and the subclass wins. A button's `press` and an rpc name must be methods on the prototype, since Godot calls them through `instance_call`.
- **`abstract`** comes only from the class's own `script()`. `tool` and `icon` are inherited.
- **Onready fields** are set in `instance_call` before `_ready` is looked up, as `GDScriptInstance::callp` does. That happens also when the script has no `_ready`.

### Modules

- **No top-level `await` in a static import graph.** Godot asks for a script's class synchronously. After instantiating a module, the runtime asks V8 (`Module::IsGraphAsync()`), and refuses an async graph before any of its code runs, as Node's `require()` of an ES module does. `import()` is untouched.
- **A class imported before its script compiled.** The first `new` of such a class compiles the loaded script whose module exports it, then attaches it.
- **The `godot` module** is a synthetic module whose evaluation creates every class, so an import binds once. Its 2,000 lazy properties are set on object templates. Adding them one by one would copy a growing descriptor array each time.
- **Modules evaluated ahead.** The web can't evaluate a module at the moment Godot asks for a script, so every platform can evaluate a game's modules first. `evaluate_ahead(folders)` (`src/js/modules.js`) imports every module of the module list under those folders. A game's start scene calls it, and so does the runtime at start, with the folders `typescript/modules/evaluate_at_start` names (`Runtime::evaluate_at_start`). A native run that compiles a script no one evaluated still evaluates it, and warns once. When `typescript/modules/evaluate_at_start` names the module but the module list lacks it, the warning says the declarations file's list is out of date. That's the only list that can go out of date, since an export's list is the modules it shipped.
- **Where the module list comes from.** Natively, `module_manifest` (`src/shared/declarations.cpp`) gives it. In the editor, and in a run from the project's folder, it's the declarations file's `modules`, which the editor writes from its scan of the files. In a native export, it's the modules named by the fingerprint files the export added, one for each module it shipped ([Fingerprints](#fingerprints)). `module_manifest` lists those files on first use, outside the declarations table's lock, so loader threads, which take that lock, never wait on the listing. On Android the listing goes through the AssetManager. On the web, the page gives its own manifest (`src/page/js/page.js`), built from the modules the export added (`src/v8/web_export.cpp`). Everywhere, the modules of each pack `add_pack_modules` added join the list. Natively, the runtime (`src/v8/runtime.cpp`) then keeps only the paths `ResourceLoader::exists` finds, which in the editor drops a file deleted since the list was written.
- **A mounted pack's modules stay out until `add_pack_modules`.** A pack writes no fingerprint files, so its mount adds nothing to an export's list. A list that named every project module, as the editor's does, would let `evaluate_ahead` evaluate a mounted pack's modules before their declarations merged, since the `exists` filter finds them once the pack is mounted.
- **One function evaluates modules.** `evaluate_ahead` chooses the paths, and `G.$evaluate_modules(paths, specifier_of)` imports them and collects `{ evaluated, failed }`. It's a `$` name, so scripts can't import it. The page wraps it once, to put each failure into its registry, so every caller's failures reach `load_class`.
- **A pack extends the module list.** `add_pack_modules(pack)` calls the native `$add_pack_modules`, which merges the mounted pack's declarations and adds its modules to the module list that `evaluate_ahead` reads (`module_manifest`). Then it evaluates them through `$evaluate_modules`. It evaluates them on every platform, since the web must import a module to register it, and one timing everywhere keeps the platforms alike.

### The declarations file

No JavaScript runs off the main thread. So Godot's questions about a script there are answered from data, its entry in `res://.godot/typescript/declarations.json`.

- **One shape, two sources.** `declarations_from_entry` builds the tables whether the entry comes from the main thread's compile or the file, so they can't disagree.
- **The file** is `{ format, layer, settings, modules, scripts, failed }`, with keys sorted. An export's copy has no `modules`, and has `stripped_at_export: true`. `layer` is the JavaScript layer's hash, and `settings` hashes the `typescript/imports` and `typescript/prelude` settings. A reader whose `layer` or `settings` differs treats every entry as stale. Each entry hashes every file its module evaluated, so a changed import makes it stale.
- **Why an export's copy lists no modules.** The export writes the file in `_export_begin`, before it knows which modules it ships. Godot lets an export plugin add a file in `_export_begin` and `_export_file`, but not in `_export_end`. A list written in `_export_begin` would name the modules the preset's `exclude_filter` leaves out, those a selected-scenes export never reaches, and every pack's. So a native export's module list comes from its fingerprint files instead, and a web export's from its page. `scripts` and `failed` still cover the whole project, which is safe, since an entry for a script that never loads is never read.
- **The editor's module list holds only scripts.** `declarations_file_text` merges the file's old `modules` with this run's, so a module once listed would stay listed. It drops every path that isn't a script under the current module settings, from `modules`, `scripts` and `failed`.
- **The writers are the extension's own engine.** The editor writes the file after its compiles, the export completes and ships it, and `--write-declarations` does the same headless. No Node step writes it, or every exporting machine would need a matching Node.
- **A script with no usable entry is blind** off the main thread. Its objects keep every value Godot sets, with one warning, and the values are checked at set-up.
- **`typescript/modules/expected_to_fail`** lists modules that throw on purpose. Any other module that throws fails the export.
- **A pack never ships `declarations.json`.** Its copy would replace the main build's at the mount. A pack describes itself under `res://.godot/typescript/packs/` instead. Its header, `packs/<pack>.json`, is `declarations_file_text`'s output with no module, so it has the same format, hashes and stripped mark. Each module has its own entry file, `packs/<pack>/<path under res://>.json`, holding `relies_on` and its script's entry, or its failure.
- **Why one file per module.** The export adds each entry in `_export_file`, as it adds the module, so the files under `packs/<pack>/` are exactly the pack's modules, which `DirAccess` lists after the mount. A single file listing the modules the main build lacks would also claim a module another pack mounted earlier, and on the web would import it from the wrong folder. An export plugin can add a file in `_export_file`, but not in `_export_end`.
- **A pack's entries are kept apart.** `merge_pack_declarations` (`src/shared/declarations.cpp`) gathers the header and the entries, has the pure `plan_pack_merge` (`src/shared/extension_files.h`) check them, then merges the entries under the table's lock. A loader thread sees all of a pack or none of it. `look_up_declarations` answers from a pack's entries before the file, since the main build's file holds an entry for every project module, the pack's included, from the main build's checkout.

### Type stripping

`src/v8/type_stripper.cpp` runs amaro in strip-only mode. Each type becomes spaces, so every line and column of the `.ts` is kept. Stacks and the debugger name the `.ts`, with no source map.

- **It has its own context.** amaro runs in a second V8 context of the scripts' isolate, never announced to the inspector. So a debugger doesn't pause in it, and scripts can't reach its heap. A second isolate would need its own heap.
- **The glue's prelude.** amaro's glue asks `require` for `TextDecoder`, `TextEncoder` and `Buffer.from`. A small function answers those, backed by three native functions.
- **The wasm is split at build time,** and sits in `amaro/` beside the library (`amaro_folder()`), never inside it. Embedded, it would add 2.8 MB to every APK.
- **There's one error format,** `<path>:<line>:<column>: <message>`, from amaro or from V8 (`compile_error_text`).

### Stripping at export

`src/v8/export_plugin.cpp` is an `EditorExportPlugin`, so it exists in the editor only. Every export strips, so no export needs amaro.

- **The export adds imports itself.** For each script Godot hands over, `import_closure` (`src/v8/import_closure.h`) reads the files and returns every script it reaches through static imports. The export strips and adds each once. Godot's own walk reads the scan's cached dependencies and never asks the loader, and those are stale after an upgrade and for files changed outside the editor. A module the preset's `exclude_filter` names is left out, by Godot's own rule for its filters. A `.ts` that doesn't exist is skipped, since Godot would store it empty, and `_export_end` warns once per file, naming an importer.
- **In place.** Each `.ts` is added under its own path, holding its stripped JavaScript. So `res://x.ts`, its imports and its stacks are the same as in the editor. On the web, the pck holds an empty file there, and the page runs the module from `scripts/`.
- **One mark per export.** A main build's export writes the declarations file in `_export_begin`, before it strips any script, with `"stripped_at_export": true`. A runtime that reads the mark compiles each `res://` `.ts` as it is, though a type stripper is present. It skips the entries' source hashes, since an export's files never change. A pack writes its header there instead, and its modules compile as they are under its main build's mark.
- **A failed strip fails the export.** Godot 4.7.2 gives a plugin no way to fail one. So the plugin reports the file and removes what the export wrote. A command-line export also sets a flag that `TypeScriptEditorPlugin::_exit_tree` reads, to call `SceneTree::quit(1)` after the editor's own `quit(0)`.

### Packs

A pack is an export of part of the project, made to be mounted into one main build. It must hold no module the main build has. On the web, a pack's copy of a main module would run as a second instance, with its own state and a second class, and natively it would replace the main build's file at the mount.

- **One kind per export.** `_export_begin` decides the `ExportKind` (`src/v8/pack_export.h`) once, from the options `typescript/pack/main_preset` and `typescript/pack/main_fingerprints` and the export path. `_export_file`, `_export_end` and `web_export_applies` all switch on it, so no two steps can disagree about what the export is. A refused export has no kind, and adds nothing.
- **The main build records its own modules.** Godot can't tell a pack export which modules the main build has. The editor hides mounted packs from an export plugin, and the main build's declarations file lists no modules. So a main build's export records what it shipped, closure included, twice. It adds a fingerprint file to the pck for each module ([Fingerprints](#fingerprints)). It writes its fingerprints file at `_export_end`, once it knows the whole list. That's too late to add a file to the pck, so it goes into the project (`res://.godot/typescript/main-builds/<preset>.json`) and beside the export, to keep with a release. A pack writes neither.
- **One predicate decides what a pack needn't carry.** `import_closure`'s `provided_elsewhere(path)` is the preset's exclude filter in a main build, and the fingerprints file's list in a pack. A pack export fails on any other import it can't carry. Two predicates would let a module the pack's preset excludes and the main build lacks pass the export and fail at run time.
- **Godot hands a pack its scripts' main modules** as dependencies (`TypeScriptLoader::_get_dependencies`), so the plugin skips a root that is a main module before the closure runs.
- **What each pack module relies on.** `main_modules_relied_on` follows a pack module's imports into the main build, and checks each main module as it reaches it. Its fingerprint in the checkout must equal the main build's. Only a module that matches has its imports followed, since equal fingerprints mean equal imports, so the walk never follows an import the main build lacks. At the first module that differs, the export fails, naming it. The modules relied on, with their fingerprints, go into the module's entry ([The declarations file](#the-declarations-file)).
- **The mount checks the pairing.** `plan_pack_merge` compares each fingerprint an entry relies on with the running build's file for that module, and checks the header with `declarations_staleness`. On any problem, `add_pack_modules` throws and merges nothing.
- **Why not Godot's `--export-patch`.** It drops a main module only while its bytes are unchanged. On the web every `.ts` in the pck is empty, so it can't tell modules apart. A patch from a selective preset also deletes the main build's other files at the mount. Reading the main build's pck instead would need a reader for every pck format and container, and can't read an encrypted one.

### Fingerprints

A module's fingerprint is the SHA-256 of `fingerprint_text(amaro_version, output)` (`src/v8/pack_export.h`), where `output` is amaro's `transform` mode output. That mode regenerates the code with SWC's printer, so it drops comments, whitespace and types. amaro's version is part of the text, since another amaro may print the same code differently. Measured with amaro 1.1.9:

| Two versions of a module | Same fingerprint? |
| --- | --- |
| with and without comments | yes |
| different whitespace and line breaks | yes |
| a type edit (`x: number` to `x: Speed`) | yes |
| `"a"` and `'a'`; `1000` and `1_000` | no: SWC prints them as written, so a pack is exported again needlessly, never wrongly paired |
| `return\n1` and `return 1`; `x * 2` and `x * 3` | no, correctly |

- **Why amaro's `transform` mode.** The stripped text changes with every comment and type edit, since strip-only mode keeps each line and column. The import scanner's text without comments tells a regular expression from a division by a rule of thumb, and a slip would let two different modules match. A JavaScript parser such as acorn would be one more dependency in the editor. `transform` mode is SWC's own parser and printer, already in the editor.
- **The runtime keeps strip-only mode,** which keeps every line and column for stacks and the debugger. `TypeStripper::strip` takes a `StripMode`, with one options object per mode, so both share its call and its errors. A module that strips but fails `transform` fails the export, since no pack could be checked against a build without its fingerprint.
- **A file of its own.** A main build's export adds `res://.godot/typescript/fingerprints/<path under res://>` for each module it ships, holding the 64 hex digits. A fingerprint in `declarations.json` could vouch for a module the build doesn't ship, since that file holds an entry for every project script. A fingerprint file exists exactly when its module shipped, and a pack, which holds no main module, never replaces one at the mount.
- **The fingerprint files are the export's record of what it shipped.** A native export's module list is the main build's fingerprint files ([Modules](#modules)), and `checks/apk-typescript.mjs` expects an APK to hold exactly the modules they name. A pack writes none, so the folder holds the main build's modules whatever packs are mounted.
- **Two hashes per module.** A declarations entry's `sources` hash a file's bytes, so a loader thread can tell whether a script's declarations are stale with no V8. A fingerprint needs amaro, so V8, so the main thread, and only an export computes one. Neither can do the other's job, so don't merge them.
- **Checked against the pinned amaro.** `test/native/compare_fingerprints.mjs` compares each fingerprint an export writes with the pinned amaro package's `transform` mode output, run in Node and hashed the same way, and checks the table above ([contributing.md](contributing.md#the-host-tests)). Fingerprints cost an export about 0.2 ms a module ([performance.md](performance.md#fingerprints-at-export)).

## Memory

Each engine object has at most one JavaScript wrapper. A `RefCounted` object that only JavaScript holds is freed after V8 collects its wrapper, within `typescript/release_budget_ms` a frame. So a collection doesn't add one long frame. Engine objects then peak higher than with GDScript ([performance.md](performance.md#garbage-collection)).

- **The wrapper is the instance binding,** Godot's slot on an object for an extension's data. So it's found in O(1), and told when the object is freed. Using a freed object's wrapper throws a `TypeError`.
- **A `RefCounted` wrapper holds one reference.** It's weak while JavaScript holds the only reference, so the collector may free it. It's strong as soon as the engine holds another. Godot reports count changes through the binding's reference callback.
- **Two callbacks free a wrapper.** `weak_first_pass` empties the handle during the collection. `weak_second_pass` queues the object's release after it, when the wrapper holds a reference. If JavaScript wraps the object again in between, the new wrapper takes its own reference.
- **The release queue** (`src/shared/bindings.cpp`) is drained by `TypeScriptLanguage::_frame` until the budget runs out. A time budget costs every device the same each frame, where a count would cost a slower device more. Nothing caps the queue.
- **Bookkeeping is a few pointer writes.** Each binding sits in an intrusive list of live bindings, with a `holds_reference` flag. That's because a scavenge can collect tens of thousands of wrappers at once, and a release at exit must find them all.
- **Nodes.** Collecting a node's wrapper frees nothing in the engine. So it's weak unless the object has a script, which keeps its wrapper and so its state.

### Releasing references at exit

A reference a wrapper holds lasts until V8 collects the wrapper. No frame runs once the tree is freed, so nothing is collected after that, and every reference still held must be released by the bindings themselves.

- **One value says where the bindings are** (`BindingsPhase`, `src/shared/bindings.cpp`): `Stopped` before `start_bindings` and from `free_bindings` on, `Running`, `Detached` and `ShuttingDown`. `adopt_wrapper`, `update_strength` and the weak callbacks ask it.
- **One function releases every held reference.** `release_held_references` first drains the release queue, since collected wrappers' releases there wait for a frame that won't come. Then it clears each binding's `holds_reference` and releases the reference. `shut_down_bindings`, at the extension's SCENE level, calls it and also forgets each wrapper.
- **The editor releases them earlier.** `TypeScriptEditorPlugin`'s `NOTIFICATION_PREDELETE` calls `detach_bindings()`, which sets `Detached` and releases the references while keeping the wrappers. Godot's shutdown order makes that the place (`Main::cleanup` in `main/main.cpp`, `SceneTree::finalize`):
  1. Every node's `_exit_tree` runs.
  2. EditorNode's children are deleted, this plugin before `EditorExport`, which holds the export platforms.
  3. `~EditorNode` destroys EditorSettings.
  4. The script languages finish, then the extension's SCENE level runs `shut_down_bindings`.

  A reference released at step 4 destroys its object after EditorSettings is gone. Android's export platform reads an editor setting as it's destroyed, so a TypeScript export plugin, which holds the platform through its preset, would make every editor exit print `EditorSettings not instantiated` and leave adb running.
- **Why not sooner.** At the plugin's `_exit_tree`, the open scene's tool scripts haven't run their own `_exit_tree` yet, and would find what they kept freed. A garbage collection before the teardown frees nothing, since each wrapper is strong while `EditorExport` holds its object.
- **Only the instance in the tree detaches.** Godot also makes and deletes a `TypeScriptEditorPlugin` it never adds to the tree, so `_enter_tree` sets `entered_tree`.
- **A detached wrapper owns nothing.** It stays a handle, as a node's wrapper is, and works while the engine holds its object. An object only JavaScript held is destroyed at the detach, and using its wrapper throws "freed". `update_strength` makes such a wrapper weak unless its object has a script.
- **After the detach, a new wrapper takes no reference.** A reference taken then would last until `shut_down_bindings`, after the editor has gone. A wrapper keeps a reference only when it's the object's only one: an object JavaScript constructs, or a new one a method returns. Otherwise `new RefCounted()` in a late callback would be destroyed as it's made.
- **A game's quit is unchanged.** A game has no editor plugin to hook, so its references are released at `shut_down_bindings`.

## Frames

JavaScript runs only on the main thread. Its event loop turns once per Godot frame, and promise callbacks run once, after the frame.

- **Each frame,** `TypeScriptLanguage::_frame` destroys V8 handles other threads handed over, runs V8's platform tasks, runs the microtask checkpoint, and releases from the release queue. Godot calls it after drawing, near the end of `Main::iteration`.
- **The microtask policy is explicit,** so V8 runs promise callbacks only at that checkpoint. A browser runs them when its stack is empty, and Godot's whole web frame is one `requestAnimationFrame` callback. So this is the one timing every platform shares.
- **At quit,** one more checkpoint runs the callbacks queued while the tree was freed. In the editor, they run after the detach ([Releasing references at exit](#releasing-references-at-exit)). So a callback can use an object the engine still holds, and construct new ones, while one whose object only JavaScript held throws "freed".
- **Unhandled rejections** are reported after the checkpoint, unless a handler arrived in the meantime.

## Threads

JavaScript runs on one thread, the main thread (`jsb::on_main_thread`, `src/shared/threads.h`). No other thread runs script code or waits for it. A script on an object another thread makes starts as a placeholder, and is set up on the main thread.

- **What Godot calls off the main thread.** A background load calls the loader, the script's queries, `_instance_create` and the instance's `set`. Each answers without V8, from the compiled tables or the declarations file. `Runtime::get()` refuses off the main thread, and counts it.
- **A placeholder** (`src/shared/placeholders.h`) is C++ state that answers from the declarations, and records the values Godot sets. It isn't Godot's editor placeholder. It reports `instance_is_placeholder` false, since true changes how `Object::get` and `set` treat it.
- **Set-up** makes the JavaScript object around the owner on the main thread. Then it applies the recorded values in order, through the script's own `set`.
- **When set-up happens.** It's at the placeholder's first use on the main thread. For everything a background load returned, it's also when the binding of `ResourceLoader.load_threaded_get` or `ResourceLoader.load` returns. That walk gathers every reachable object first, then sets them up inner first. A frame end wouldn't do, because Godot tells an extension nothing when a load finishes.
- **One lock,** `placeholder_mutex`, guards placeholders. An object made on the main thread tests one `bool` and never takes it. Set-up never holds it across JavaScript.
- **V8 handles are released on the main thread.** Off it, the extension queues the handles' owner whole, and `Runtime::frame` destroys it.
- **The binding callbacks aren't covered yet.** Godot calls `binding_reference` and `binding_free` on the thread that changes an object's count or frees it, and they touch the wrapper there unsynchronised. Queuing them to the main thread would let a collection drop a wrapper a worker just made strong again. So the fix needs its own design.
- **ThreadSanitizer** (`test/threads/run_tsan.sh`, with Godot built `use_tsan=yes`) reports two races, both in the engine, and both suppressed.

## Startup

The JavaScript layer, about 1.9 MB of source, compiles at the first use of JavaScript in each run. V8's code cache of it is kept on disk, so later runs start faster ([performance.md](performance.md#startup)).

- **Where.** The cache goes in `OS.get_cache_dir()`, then the project's user-data folder name, then `v8`. On Android it's the app's own cache. Otherwise it's `user://v8_cache`.
- **When.** It's written `LAYER_CODE_CACHE_DELAY_FRAMES` (30) frames after the `godot` module evaluates. So the cache also holds the class installers that ran, and the cost lands after the first scene loads. It's written to a temporary file and renamed.
- **The name is the key.** V8 checks only its version, flags and the source's length. So the file is named by a hash of the layer's hash, Godot's version, V8's version and every flag. A cache for anything else is never read. The newest `LAYER_CODE_CACHES_KEPT` (3) files are kept.
- **The checksum flag.** Release V8 skips a code cache's checksum, and a damaged file would abort every launch. `--verify-snapshot-checksum` makes V8 reject it, for about 0.5 ms.
- **Turning it off.** `typescript/v8/code_cache=false` reads and writes no file. `--verbose` prints whether the cache was accepted, rejected or written.

## The web

The web build is the extension compiled to a wasm32 side module. Godot's stock `web_dlink_nothreads_release` template loads it when a preset has Extensions Support on. It's single-threaded. Scripts are ordinary ES modules of the page, so the browser's DevTools debug them.

- **The export's page.** The export plugin gathers each module, and plans the page in one pure function (`web_export_plan`, `src/v8/web_export.cpp`). It writes the page after Godot writes `index.html`. The page holds:
  - each module under `scripts/`, with one appended line that registers it with the page
  - an import map with an exact entry per module (`res:` isn't a special scheme, so a prefix key wouldn't match)
  - a `modulepreload` link per start module
  - the loader, and a hook that makes Godot's engine wait for the loader.
- **Calls cross as numbers.** Strings cross as UTF-32 in a byte area of wasm memory. `Variant`s cross as `[tag, payload…]` doubles in a values area (`src/page/areas.cpp`, `values.cpp`). Objects cross as handles. The generator writes one wasm export per call shape, and vararg methods go through `callBind`.
- **Binds are looked up on first call** (`methodBind`), since looking up every bind at start would take about 130 ms.
- **Checks come first.** An export checks every handle and throws through `typescriptPage.throwError` before any C++ object with a destructor exists. That's because a JavaScript exception unwinds wasm frames without running destructors.
- **Memory.** A handle is a slot of the page's table (`src/page/handles.cpp`). `page.js` keeps each wrapper in a `WeakRef`, and registers it with a `FinalizationRegistry` whose callback only queues the handle. `_frame` takes the queue, so the engine never frees an object from a browser task. A freed object's slot stays reserved until every wrapper of it is collected.
- **Startup and modules.** The page imports `page.js`, the `godot` module and the start modules before the engine starts, so a module's top level must not touch the engine. `load_class` reads only the page's registry of evaluated modules. Godot loads a script synchronously and the browser imports asynchronously. So a script no one evaluated fails to load, naming the fix.
- **A module has evaluated once it has registered itself,** not when its import resolves (`importUntilEvaluated`, `page.js`). `evaluate_ahead` and `add_pack_modules` try a rejected import again on the next frames, since Chrome aborts fetches begun in the engine's first frames. Safari 26.5 resolves a second import of a module that threw as it evaluated, with an empty namespace. So an import that resolves without the module's registration fails. Its error is the last rejected attempt's, or, with none, one saying the module never registered.
- **The `godot` module** (`generator/emit-godot-module.ts`) builds the namespace from `page.js`'s natives, and runs the same layer text as V8.
- **A pack's modules are files beside its `.pck`.** A web pack export plans them in one pure function (`web_pack_plan`, `src/v8/web_modules.h`) and writes them into `<pack>.scripts/`, with a `.gdignore`. It leaves `index.html` alone, and needs no `typescript.gdextension`. Each module's registration line imports `./<file name>`, and the registry key stays its `res://` path, so `load_class` finds it.
- **The import rule** (`plan_pack_import_edits`, `src/shared/import_rewrites.h`). An import of a module of the pack, by any specifier, becomes `relative_specifier(module, target)`. A relative or `res://` import of any other module becomes its `res://` path, which the main build's map names. `godot`, and a bare name of a main module, stay as written. `rewrite_import_specifiers` changes only the literals.
- **The page imports a pack's modules from `scripts_url`.** The page's `add_pack_modules` (`afterLayer` in `page.js`) merges the pack through the side module's `addPackModules` export, resolves `scripts_url` against `document.baseURI`, and remembers each module's URL under it. The page's `$evaluate_modules` imports a pack module from that URL whichever call asks, `evaluate_ahead` included. A pack module's relative import resolves to the same URL, so each module evaluates once.
- **Why not a second import map.** An import map added at run time would let `res://` paths name a pack's modules, but Firefox 161 ignores it, and the documented Content Security Policy blocks it as an inline script. Relative paths and the main build's own map need no new map, and ran in Chrome 158, Firefox 161 and Safari 26.5 under that policy.

## The debugger

V8's inspector serves Node's debugging protocol, so VS Code, Zed and Chrome attach unchanged. It listens on loopback only. A release build refuses it unless the project allows it, because whoever reaches the port can run any code in the game.

- **Loopback by construction.** `Inspector` takes a `LoopbackEndpoint`, which only `LoopbackEndpoint::from_address` builds, and only for `127.0.0.0/8`, `::1` or `localhost`. A device is reached through `adb forward`, which ends at its loopback.
- **DNS rebinding.** `is_host_header_without_dns_name` accepts a `Host` header only for `localhost` or an IP address, as Node does.
- **Off costs nothing.** Without `--inspect`, the runtime keeps one null pointer. `TYPESCRIPT_V8_INSPECTOR=OFF` replaces the inspector with an empty stub, and saves 0.77 MB.
- **One thread.** The endpoint is Godot's `TCPServer`, polled from the frame, and from `runMessageLoopOnPause` while paused.
- **Script URLs.** V8 knows a script by its `res://` path, which no client can open. So the inspector reports `file://<project>/…` (`resourceNameToUrl`). An export reports `file:///res/…`, which `.vscode/launch.json` maps with `remoteRoot`.
- **Uncaught exceptions.** Every call into JavaScript holds a verbose `v8::TryCatch` while the inspector runs, so "pause on uncaught" stops at the throw.
- **Break on start stays out of amaro.** A scheduled pause is suspended around every call into the stripper's context (`suspend_scheduled_pause`). Otherwise V8 would step through the glue and the wasm.
- **Godot's Debugger panel.** When the editor's debugger is attached, an error the runtime reports calls `EngineDebugger.script_debug`. It's answered from V8's stack trace for that error (`stack_levels_from_trace`). It's compiled into every build, and costs nothing until an error.
