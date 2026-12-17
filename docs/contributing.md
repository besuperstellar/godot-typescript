# Contributing

If you just want to use godot-typescript, follow the README's [Try it](../README.md#try-it) section.

This guide is for those who want to build godot-typescript locally and/or modify it.

See the [design.md](design.md) doc if you're looking for the architecture and trade-offs made during the design of godot-typescript.

## Get set up

You can build on macOS (Apple Silicon) or Linux (x86_64). Windows isn't supported.

You'll need cmake 3.24 or later, ninja, Node 24 or later, and Python 3. The first build downloads 344 MB for V8, and takes about 15 minutes.

You don't need to install Godot. The first build downloads the 4.7.2 editor that `pinned-files.json` pins for your computer, and runs it once to write out Godot's API, which the generator and godot-cpp bind. To run another copy of Godot 4.7.2 in the tests, name it in `GODOT=`. Either way, a Godot that doesn't report 4.7.2 stops the run. `make -s godot-path` prints the Godot the targets run.

Python 3 runs godot-cpp's binding generator, which uses only Python's standard library. godot-cpp's build runs it in godot-cpp's source folder, which every repository on your computer shares ([below](#where-builds-go)). The `Makefile` sets `PYTHONDONTWRITEBYTECODE=1`, so Python writes no `__pycache__/` there. To run `cmake` yourself, install `node_modules` first, and set that variable too:

```sh
make node_modules
export PYTHONDONTWRITEBYTECODE=1
cmake --preset macos && cmake --build --preset macos
```

Repository tools and the export checks in `tools/checks/` are TypeScript that Node 24 runs directly (CMake bundles `tools/checks/` into standalone `.mjs` files for the addon's `checks/`). Only godot-cpp's generator and a handful of test and release helpers still use Python 3's standard library.

## Building and testing

| Command | What it does |
| --- | --- |
| `make` | builds this computer's library into `build/addon/` |
| `make test` | the type checks, the tools' tests, the host tests, the suite, the editor and export checks, the hello game |
| `make test-debugger` | the debugger, through the adapter VS Code and Zed use |
| `make test-export PLATFORMS="macos web android"` | exports the test project and the hello game, and runs them |
| `make help` | lists every target |

- **A change ends with `make test` and `make test-debugger` passing.** A change that reaches exports also runs `make test-export PLATFORMS="<this computer's> web android"`.
- **`PLATFORMS`** lists any of `macos`, `linux`, `android` and `web`. It's this computer's by default, and means the same in every target. This computer's library is always built, because Godot's editor loads it to export anything.

## Making a change

### Where the code lives

| Folder | What it holds |
| --- | --- |
| `src/` | the runtime, in C++, with the JavaScript layer in `src/js/` ([design.md](design.md#where-each-part-lives)) |
| `generator/` | the TypeScript generator that writes the bindings and `godot.d.ts` from Godot's `extension_api.json` |
| `CMakeLists.txt`, `cmake/`, `CMakePresets.json` | the build, whose install rules declare every file of the addon |
| `addon/` | `typescript.gdextension`, the addon's one hand-written file |
| `test/` | the test project, a Godot project of its own ([below](#the-tests)) |
| `examples/hello/` | the hello game, set up as a game is |
| `tools/` | build, export, and release tools, plus the export checks bundled into the addon (`checks/`) |

### The bindings

The generator (`generator/`) is TypeScript that Node 24 runs as written. It reads Godot 4.7.2's API from the folder `stellar-build godot api` prints, where the pinned editor dumps it. stellar-build's `readGodotApi` parses the API and checks every field against strict schemas. The generator writes these into `build/intermediate/generated/`:

- **`marshallers.gen.cpp`** and **`classes.gen.cpp`** hold a C++ function per call signature, and the tables of classes, methods and singletons.
- **`layer.gen.cpp`** holds the JavaScript layer that builds the `godot` module.
- **`page/`** holds the web build's tables, typed exports and `godot` module.
- **`godot.d.ts`** and **`godot-editor.d.ts`** hold the declarations, installed in the addon's `types/`. The second adds the editor's classes and singletons as values, for an editor plugin's own `tsconfig.json`.

The generated files are build output. Change the generator, never its output.

#### Read the exceptions file

The generator also writes `generator/extension_api.exceptions.txt`, the one committed file. It lists everything that doesn't map straight from Godot's API. Read its diff in review after any change to the generator or to Godot's version.

Its first line counts what was bound. Each line after it is one exception, whose first word is the kind:

```text
skipped GDExtensionManager.load_extension_from_function: argument type const GDExtensionInitializationFunction*
bigint AnimationNode.get_processing_animation_tree_instance_id: return
engine AnimationNode.filters: get and set
non-null CallbackTweener.set_delay: error
value Vector2.slerp: engine
```

In order, these say that a method isn't bound and why, a return crosses as a `bigint`, a property goes through `Object.get` and `Object.set`, a result is typed non-null, and a value-type method calls the engine. [design.md](design.md#calls) explains each kind.

The generator itself runs only as erasable TypeScript, with imports that name their `.ts` file. `generator/tsconfig.json` holds it to that, and `make test` type-checks it.

### Adding a file to the addon

The install rules are the list of the addon's files. Each rule in `CMakeLists.txt` and `cmake/engine_*.cmake` names one file and its component, `common` or a platform's own. A new file is a new rule.

### What games rely on

Some things can't change without breaking every game: the checks' command lines and exit codes, `make install`'s variables and output (one installed path per line), the zip's name `godot-typescript.zip` and its `addons/typescript/` root, and `SHA256SUMS`'s format. If your change touches one, say so in its description, so the release's notes can warn games.

## Submitting a change

Fork the repository, make your change on a branch, and open a pull request against `main`.

### Describing a change

Describe each commit with an active verb phrase of 50 characters or fewer. Then write one short paragraph saying what the change does and why:

```text
Release a collected wrapper's object over frames

A scavenge can collect tens of thousands of Tween wrappers at once, and releasing them in the collection's frame
stalls it. Queue each release and release within typescript/release_budget_ms a frame.
```

### What CI runs

CI (`.github/workflows/ci.yml`) runs on every pull request and push to `main`. It builds the Linux library and runs `make test` and `make test-debugger` on it. It also runs the Linux, macOS and web exports, and compares the hello game's screenshots. It exports the hello game's and the test project's APKs and checks them, with no device. The web's suite runs in headless Chrome, Firefox and WebKit, as on a Mac. A cold build takes 8 to 18 minutes. With its caches warm, the job takes under 2 minutes.

## The tests

`make test` runs these, in order:

1. `tsc` over the generator, the tools, the test project and its TypeScript editor plugin (`test/addons/ts_plugin/`), the hello game, and the programs in `test/types/`. They check that a game file can't use an editor class or singleton as a value and a plugin file can, and `test/types/check.mjs` checks that game code importing plugin code fails.
2. Biome over the tools in `tools/`, `test/export/` and `test/android/`, then Vitest over the tests beside them. Then the Python unit test of the release's notes in `tools/tests/`.
3. The host tests ([below](#the-host-tests)).
4. `test/web/check_import_until_evaluated.mjs`, which checks with Node when the web page counts a module as evaluated. It plays each browser's sequence of import results, Safari's included, which no headless browser shows. It ends with `[import-until-evaluated] end passed=… failed=0`.
5. The test project (`test/run.sh`), and the hello game headless.

### The host tests

The module rules that need neither Godot nor V8 are plain C++, so they're tested on their own, against the tools they copy. They're the patterns of `typescript/modules/include` and `exclude`, the import scanner, the file-system pass, the export's import closure and the rewrites of a move. They're also the decisions about packs: the export's kind, the main modules a pack relies on, whether a mounted pack fits, and a web pack's files and imports.

- **`typescript-native-tests`** is built from `test/native/native_tests.cpp` beside this computer's library, in `build/intermediate/cmake/macos/` or `linux/`. It isn't built when cross-compiling. Run with no arguments, it runs its own cases and ends with `[native-test] end passed=… failed=0`.
- **`test/native/compare_patterns.mjs`** compares the patterns with TypeScript's reading of `tsconfig.json`'s `exclude`, each as an include and as an exclude, over a package-shaped tree of files.
- **`test/native/compare_imports.mjs`** compares the import scanner with V8's module requests for Node's type-stripped text, and its type-only imports with TypeScript's parser. It reads every `.ts` in `test/`, `examples/` and `generator/`, and the hard cases in `test/native/scanner/`. `test/native/.gdignore` keeps the test project from taking those as scripts.

Both scripts take the executable's path, run its subcommands, and exit 1 on a difference. The scanner's known gap, which `test/native/scanner/known-gap.ts` shows, is the one difference allowed.

A module's fingerprint needs amaro, which the extension runs in V8. So its comparison runs Godot. `test/native/compare_fingerprints.mjs` exports a scratch project holding a copy of every `.ts` in `test/`, `examples/` and `generator/`. Each fingerprint the export wrote must equal the pinned amaro package's `transform` mode output, run in Node and hashed the same way. It also checks that comments, whitespace and types leave a fingerprint alone, and that a changed expression changes it.

### The test project

- **The suite** (`test/suite.tscn`, with its checks in `test/src/`) passes only when it ends with `[typescript-test] end passed=… failed=0`. An `ERROR` line after an `[expected error]` line comes from a check that causes an error, to show that the extension reports it.
- **`test/run.sh`** deletes `test/.godot` and imports again on each run. Then it runs the suite, the code cache's check (`test/code_cache/check.py`), the threads runner (`test/threads/run.sh`), the editor check (`[editor-check] end passed=… failed=0`) and the export check (`test/export/check-command.ts`).
- **The editor check** ends by opening `test/addons/ts_plugin/exit-late-user.tscn` and quitting. The `[ts-plugin]` lines the plugin and that scene's tool script print must all be there (`test/export/run-logs-command.ts check-ts-plugin`).
- **Every editor process** that `test/import.sh`, the editor check and the export check start must exit without `EditorSettings not instantiated`. The test project's Android preset is runnable, which makes that error appear whenever JavaScript still holds an editor object at exit.
- **The scripts run as written.** Scenes attach the `.ts` files, and `make test` only type-checks them.
- **A check that differs by design on the web** asserts each platform's own behaviour (`onTarget` in `test/src/check.ts`). On the web, a check tests what every browser guarantees, not one browser's error message or stack column.
- **A check the web can't run is skipped.** It prints `[typescript-test] skipped: <name>: <reason>`, and `test/web/expected-skips.txt` lists it. `test/web/run.sh` fails when a run skips a different set.
- **A check that needs a forced garbage collection** is tagged `[needs gc] ` in that list. Only Chrome's runs give the page a collector, through V8's `--expose-gc`, so Chrome runs those checks, and Firefox and WebKit skip them.

### The hello game

The hello game (`examples/hello/`) is a yellow square that moves one cell per arrow key until it reaches the goal. `make test` and `make test-export` install this build into its `addons/typescript/` with `make install`, as a game installs.

Its scripted play presses keys and prints `[hello]` lines. They must equal `examples/hello/expected-events.txt`, with no error line and no module evaluated on demand.

| Command | What it does |
| --- | --- |
| `"$(make -s godot-path)" --path examples/hello` | plays it with the arrow keys |
| `"$(make -s godot-path)" --path examples/hello -- --scripted` | the scripted play, in a window |
| `make test-export PLATFORMS=web` | exports it and the suite for the web, runs the suite in headless Chrome, Firefox and WebKit, and runs the hello game in Chrome |
| `node_modules/.bin/stellar-build serve-web build/hello/web --port 8060` | serves the web export; then open `http://127.0.0.1:8060/` |

### Exports

`make test-export` exports the test project and the hello game for each platform (`test/export/run-export-command.ts`), and runs them. It runs the suite, and the hello game, whose screenshots it compares across platforms, no channel more than 2 of 255 apart.

On the web, `test/web/run_browser.mjs` opens each page in a headless browser through Playwright. The suite runs in Chrome, Firefox and WebKit, which is Safari's engine. The hello game runs in Chrome only, so its screenshots are Chrome's. To run the suite in fewer browsers, name them in `BROWSERS=`, as in `BROWSERS=chromium`.

Logs and screenshots go to `build/test-results/<platform>/`. A run fails when a check fails, or when it stops before its end line (180 s each). For Android, it exports the hello game's APK and the test project's, and checks each with the addon's `checks/apk-typescript.mjs`, with no device. The test project's APK leaves out `.ts` files with `typescript/modules/exclude` and an editor plugin with `exclude_filter`, as a game does.

An export template refuses a scene on its command line. So exports of the test project all start in `test/launch.tscn`, which changes to the scene named after `--` as `--scene=res://…`, or by `?scene=` on the web.

The test project's presets are in `test/export_presets.cfg`, which is committed and generated from `test/export/export-presets.ts`. After you change a preset there, run `node test/export/export-presets-command.ts write`. `make test` fails while the two differ.

### On an Android device

You can run on an Android device attached by USB with USB debugging on, or on an emulator:

| Command | What it does |
| --- | --- |
| `make test-device` | the suite |
| `make test-device RUN=bench` | the benchmarks |
| `make test-device RUN=debugger` | the debugger's protocol checks |
| `make debug-device` | the debugger demo, waiting for a debugger on port 9229 |

`DEVICE=emulator` or `DEVICE=<serial>` picks another device. An Android app has no command line. So the runner (`node test/android/run-on-android-command.ts --help`) exports the test project once, and gives each run a copy of the APK with its own arguments.

To export the test project's APK and check it without a device, run:

```sh
GODOT="$(make -s godot-path)" node test/android/run-on-android-command.ts --export-only
```

It exports again only when the project or a library changed since the last export. `make test-export PLATFORMS=android` runs it for the test project.

### The debugger

To try the debugger:

1. Run `make` and `make test` once.
2. Start "Godot TypeScript: run the demo" from `.vscode/launch.json` (F4 in Zed, Run and Debug in VS Code).
3. Set a breakpoint in `count()` in `test/src/debugger/demo.ts`.
4. Click **Count** in the demo's window.

## Platforms

Most changes need only this computer's build. Building for Android or the web needs a toolchain of its own.

Exporting needs Godot's export templates for each platform. `make test-export` installs the ones its `PLATFORMS` need, and `make export-templates PLATFORMS=…` installs them on their own. They're pinned in `pinned-files.json`, and the `Makefile`'s `TEMPLATES_<platform>` lists each platform's.

- **Android needs three variables,** and nothing here searches for them. They're `ANDROID_NDK_ROOT` (NDK 27.1 or later), `ANDROID_HOME` (the SDK) and `JAVA_HOME` (JDK 17).
- **The web needs Emscripten 4.0.20.** `make PLATFORMS=web` installs it once per machine (`tools/install-emscripten.sh`). Its tests need Google Chrome, Playwright's Firefox and WebKit, and three of Godot's export templates. `make test-export` installs Firefox and WebKit into the shared downloads ([below](#where-builds-go)). The templates are `web_dlink_nothreads_release`, which the web export uses, and `web_dlink_release` and `web_nothreads_release`, for the exports the extension must refuse (Thread Support on, Extensions Support off).
- **Without make,** `CMakePresets.json` names each build, as in `cmake --preset macos && cmake --build --preset macos`, run as [Get set up](#get-set-up) shows. clangd finds each build's `compile_commands.json` in `build/intermediate/cmake/<preset>/`.

Here's what each platform's build does:

- **macOS arm64.** The library loads on macOS 12 or later (`CMAKE_OSX_DEPLOYMENT_TARGET`). CI and the release job fail a library whose minimum is higher.
- **Linux x86_64.** CI builds it on Ubuntu 22.04 with g++ 12, so it needs glibc 2.35 or later. CI and the release job fail a library that needs newer. Ubuntu 22.04's default g++ 11.4 fails to compile `src/v8/runtime.cpp`.
- **Android arm64.** The `android` preset builds for API 29 with a static C++ library, and aligns every segment to 16 KB (`readelf -lW` shows `0x4000`). It links V8 from the same `libnode.zip`.
- **The web.** The `web` preset builds a single-threaded wasm32 side module with Emscripten 4.0.20. That's the version Godot 4.7.2's web templates were built with, and a side module must match it. `typescript.gdextension` names only `web.nothreads.wasm32`.
- **Windows and iOS** aren't built. iOS allows no JIT, so V8 would run as an interpreter.

`make check-libraries DIR=<folder>` checks the native libraries in `<folder>/bin/` in CI and in the release jobs. It checks the macOS and glibc floors (`MACOS_FLOOR` from `CMakeLists.txt`, `GLIBC_FLOOR` `2.35` in the `Makefile`) with `stellar-build native-library floor`. It also checks with `stellar-build godot library-exports --max-other-exports 0` that each library exports only `typescript_library_init` (apart from weak C++ standard-library names), so internal symbols can't collide with another GDExtension in the same process.

## Where builds go

Everything a build writes goes in `build/`, which git ignores and `make clean` deletes:

| Folder | What it holds |
| --- | --- |
| `build/addon/` | the extension, installed. A game copies it into `addons/typescript/`, and the test project links to it as `test/addons/typescript`. |
| `build/hello/` | the hello game's exports, `macos/hello.app`, `linux/hello.x86_64`, `web/` and `android/hello.apk` |
| `build/test-results/` | what the test runs saw, as logs and screenshots per platform, and BunnyMark's reports |
| `build/intermediate/` | CMake's builds (`cmake/<preset>/`), the generated files (`generated/`), the test exports, Godot's settings for Android exports |

Downloads (V8, amaro, Emscripten, the debugger test's adapter, Playwright's Firefox and WebKit) go once per machine to `~/.cache/godot-typescript/`, or `$XDG_CACHE_HOME/godot-typescript/`. Every checkout shares them.

The files `pinned-files.json` pins go once per machine to stellar-build's cache, `~/.cache/stellar-build/`. They're the Godot editor, the export templates and godot-cpp's source. Godot's API goes there too, in `godot-api/`, written out by the pinned editor the first time a build needs it. `STELLAR_BUILD_CACHE` or `XDG_CACHE_HOME` moves the cache. Every repository that uses stellar-build shares it, so a build here never writes into godot-cpp's folder. `make export-templates` copies the templates from there into Godot's own folder, `~/Library/Application Support/Godot/export_templates/` on a Mac and `~/.local/share/godot/export_templates/` on Linux.

## Upgrading a pin

Every version this repository depends on is pinned:

| Pin | Where |
| --- | --- |
| Godot 4.7.2, the editor every test runs and the build dumps Godot's API with, and its export templates | `GODOT_VERSION` in the `Makefile`, and the `godot-4.7.2-*` entries in `pinned-files.json` |
| godot-cpp, a master commit for API 4.7, newer than 10.0.0-stable, which lacks a fix for memory corruption when a generated Variant type is assigned to itself (godot-cpp #2073) | the `godot-cpp-*` entry in `pinned-files.json`, named in `GODOT_CPP_ENTRY` in `CMakeLists.txt` |
| V8 13.6 with ICU, from libnode 24.21.0 | `V8_LIBNODE_VERSION`, `V8_LIBNODE_SHA256` and `V8_LIBNODE_LICENSE_SHA256` in `CMakeLists.txt` |
| amaro 1.1.9, the type stripper | `AMARO_VERSION` and `AMARO_SHA512` in `cmake/engine_v8.cmake` |
| Emscripten 4.0.20 | `tools/install-emscripten.sh` |
| Node toolchain packages (Playwright's version also pins its Firefox and WebKit browser builds) | `package.json` and `package-lock.json` |
| vscode-js-debug 1.140.1 | the top of `test/debugger/editor-adapter-test.mjs` |

### Godot

1. Change `GODOT_VERSION` in the `Makefile`. Pin the new editors with `node_modules/.bin/stellar-build lock`, with the options `pinned-files.json`'s `godot-4.7.2-*` editor entries show. Pin the new templates with `node_modules/.bin/stellar-build godot export-templates lock --version <version>-stable --only <name>…`, naming every template in the `Makefile`'s `TEMPLATES_<platform>`. Then remove the old entries.
2. If godot-cpp needs a newer commit for that API, pin GitHub's archive of it with `node_modules/.bin/stellar-build lock`, with the options the `godot-cpp-*` entry shows. Change `GODOT_CPP_ENTRY` in `CMakeLists.txt` to the new entry's name, then remove the old entry.
3. Run `make`, which dumps the new editor's API. stellar-build's schemas refuse a field they don't know, so a new field in the API stops the build until a stellar-build that reads it is installed. Then read the diff of `generator/extension_api.exceptions.txt`. A new skipped method, or a new id that doesn't cross as a `bigint`, shows there.
4. Change Emscripten's version to the one the new web templates print (`Build configuration: Emscripten …`).
5. Run every test, and `make test-device` on a device.

### V8 and ICU

1. Put the new libnode release's `libnode.zip`, and Node's `LICENSE` for that version, in a new folder named by the archive's SHA-256, where `V8_LIBNODE_URL` points. Never replace a file already there.
2. Change the three `V8_LIBNODE_*` values in `CMakeLists.txt`.
3. If ICU's version moved, rename `icusmdt78_dat` and `udata_setCommonData_78` in `src/v8/runtime.cpp`. Until then, the build fails to link.
4. Run every test.

### amaro

amaro is pinned on its own, and you upgrade it on purpose. It doesn't move with Node, so the Node you or CI run can bundle another amaro. The tests compare the extension's output with the pinned package's, which they run in Node.

To upgrade it, change `AMARO_VERSION` and `AMARO_SHA512` (npm's `integrity` for the version, as hex), then run `make test`. Every module's fingerprint includes amaro's version, so an upgrade changes them all.

## Releases

To release, tag the commit and push the tag:

```sh
git tag v2 <commit>
git push origin v2
```

`.github/workflows/release.yml` builds the macOS, Linux and Android libraries and the web side module, and tests the Linux one. Then it publishes `v2` with two assets:

- `godot-typescript.zip`, the addon under `addons/typescript/`, which a person unzips into a project
- `SHA256SUMS`, the zip's SHA-256.

Running the workflow by hand builds the same files as an artifact, and publishes nothing.

`stellar-build release zip` merges the jobs' folders and puts every file into the zip once. It refuses a file whose bytes differ between jobs, and a library `typescript.gdextension` names that no job built.

`tools/release_notes.py` writes the release's notes: the install commands for that tag, the titles of the commits since the previous tag, and `SHA256SUMS`. Each commit's title is a line in them ([Describing a change](#describing-a-change)).

## Known issues

### Godot 4.7.2's first-import crash

Godot 4.7.2 crashes with exit code 134 as it exits from the first `--import` (or export) that finds an extension. Listing the extension in `.godot/extension_list.cfg` first avoids the crash. stellar-build's [docs/godot.md, "Extension list and Godot 4.7.2's exit crash"](https://github.com/besuperstellar/stellar-build/blob/main/docs/godot.md#extension-list-and-godot-472s-exit-crash) explains it.

`test/import.sh` and `test/export/run-export.ts` write that list through stellar-build before each import. `test/run.sh` deletes `test/.godot` first, so every suite run checks a first import.

Godot 4.8 doesn't crash here (4.8-rc1, checked 2 December 2026). When the extension moves to 4.8, the workaround can go from these scripts, the README and [game-setup.md](game-setup.md).
