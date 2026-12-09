# Glossary

Here are some of the definitions of the concepts we use in godot-typescript. Most are specific to writing an extension for V8, and some are related to Godot itself.

- **Binding.** The generated code that lets JavaScript call one engine method.
- **Marshaller.** A generated C++ function that converts the arguments of one signature and calls the engine. Methods with the same signature share one.
- **The layer.** The generated JavaScript that installs every class, constant and utility into the `godot` module.
- **Shim.** The layer's function for one method, which flattens value types into numbers before the native call.
- **Wrapper.** The JavaScript object that stands for an engine object. Each engine object has at most one.
- **Instance binding.** Godot's slot on an engine object for an extension's data, where the wrapper is kept.
- **`MethodBind`.** Godot's handle for one engine method.
- **`ptrcall`.** A call through a `MethodBind`, with each argument as a pointer to its native type.
- **Value types.** `Vector2`, `Color`, `Transform3D` and Godot's other built-in structs, which are copied rather than shared.
- **Isolate.** One V8 instance with its own heap. The extension has one, on the main thread.
- **Scavenge.** V8's quick collection of its young generation. A full collection (mark-sweep-compact) covers the whole heap.
- **The seam.** `src/shared/script_engine.h`, what the shared code asks of a JavaScript engine. V8 and the page implement it.
- **Placeholder.** A script instance made off the main thread, C++ only, that answers from the declarations and records what Godot sets until it's set up. It isn't Godot's editor placeholder.
- **Script.** A `.ts` Godot loads, one that `typescript/modules/include` names and `typescript/modules/exclude` doesn't. Its default export is a script class. A game developer calls every `.ts` a script, so `scripting.md` and `game-setup.md` say which `.ts` files Godot loads instead.
- **Module.** Any script, or a `.ts` a script imports.
- **Tool script.** A script whose `script()` flags say `tool: true`. It runs in the editor and in the game, and reaches the editor through `this.editor_interface`.
- **Stand-in.** The object the `godot` module holds for a singleton the run can't have, such as `EditorInterface` in a game. Using it throws, naming why.
- **Module list.** The modules a game can evaluate before Godot asks for their scripts. The function `evaluate_ahead` picks from it, and so does the project setting `typescript/modules/evaluate_at_start`. Outside an export, the list is every script in the project, the declarations file's `modules`. In an export, it's every module the export shipped, a script's imports included. A native export finds them by listing its fingerprint files, and a web export writes them into its `typescript/loader.js`. Each pack the game adds with `add_pack_modules` puts its modules on the list too.
- **Declarations file.** `res://.godot/typescript/declarations.json`. It holds each script's declarations, such as its properties, signals and methods, so Godot can ask about a script off the main thread. Outside an export, it also holds the module list.
- **Main build.** An export a game ships whole, which packs are mounted into.
- **Pack.** An export of part of the project, made to be mounted into one main build, holding only the modules that build lacks. Its preset names the main build with `typescript/pack/main_preset` or `typescript/pack/main_fingerprints`.
- **Fingerprint.** A hash of a module's code that ignores comments, whitespace and types. It's the SHA-256 of the version of amaro, the editor's type stripper, and of the module as amaro's `transform` mode prints it. A main build's export ships each module's fingerprint in a fingerprint file.
- **Fingerprint file.** The file a main build's export adds for each module it ships, at `res://.godot/typescript/fingerprints/<path under res://>`, holding the module's fingerprint. The fingerprint files are the export's record of the modules it shipped. Unlike the fingerprints file, there's one per module, and it's inside the export.
- **Fingerprints file.** The list of a main build's modules and their fingerprints, which its export writes into the project, at `res://.godot/typescript/main-builds/<preset>.json`, and beside the export. A pack export reads it.
- **Side module.** A wasm library that Emscripten's dynamic linker loads into a main module, as the extension loads into Godot's web build.
- **dlink.** Godot's web export templates built to load side modules, which a preset with Extensions Support uses.
- **libnode.** A build of Node as a static library. The extension links only V8 and ICU from it.
- **ICU.** International Components for Unicode, the library behind Unicode regular expressions, `normalize` and `Intl`.
