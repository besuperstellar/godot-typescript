# Contributing

To use a release in a game instead of building from source, follow the README's [Try it](../README.md#try-it) and [game-setup.md](game-setup.md). Before changing the runtime, the generator or the layer, read the matching section of [design.md](design.md) and [glossary.md](glossary.md).

## Get set up

You can build on macOS (Apple Silicon) or Linux (x86_64). Windows isn't supported.

You'll need cmake 3.24 or later, ninja, Node 24 or later, and Python 3. The first build downloads 344 MB for V8 and takes about 15 minutes.

You don't need to install Godot. The first build downloads the 4.7.2 editor pinned in `pinned-files.json` and runs it once to write out Godot's API for the generator and godot-cpp. Set `GODOT=` to run another copy of Godot 4.7.2 in the tests. Any binary that doesn't report 4.7.2 stops the run, and `make -s godot-path` prints the editor binary the targets use.

Python 3 runs godot-cpp's binding generator inside the shared godot-cpp folder ([Where builds go](#where-builds-go)). The `Makefile` sets `PYTHONDONTWRITEBYTECODE=1` so Python writes no `__pycache__/` there. Install `node_modules` and set that variable before running `cmake` directly:

```sh
make node_modules
export PYTHONDONTWRITEBYTECODE=1
cmake --preset macos && cmake --build --preset macos
```

Repository tools and the export checks in `tools/checks/` are TypeScript that Node 24 runs directly, and CMake bundles `tools/checks/` into standalone `.mjs` files for the addon's `checks/`. Only godot-cpp's generator and a few existing test and release helpers still use Python 3's standard library.

## Building and testing

| Command | What it does |
| --- | --- |
| `make` | builds this computer's library into `build/addon/` |
| `make test` | runs type checks, tool tests, host tests, the suite, editor and export checks, and the hello game |
| `make test-debugger` | tests the debugger through the adapter VS Code and Zed use |
| `make test-export PLATFORMS="macos web android"` | exports the test project and the hello game, and runs them |
| `make help` | lists every target |

- **A change ends with `make test` and `make test-debugger` passing.** If a change reaches exports, also run `make test-export PLATFORMS="<this computer's> web android"`.
- **`PLATFORMS`** lists any of `macos`, `linux`, `android` and `web`, defaulting to this computer's platform across every target. Every target always builds this computer's library because Godot's editor loads it to export anything.

### Where builds go

Everything a build writes goes under `build/`, which git ignores and `make clean` deletes:

| Folder | What it holds |
| --- | --- |
| `build/addon/` | the assembled addon, linked into the test project at `test/addons/typescript` |
| `build/hello/` | the hello game's exports: `macos/hello.app`, `linux/hello.x86_64`, `web/` and `android/hello.apk` |
| `build/test-results/` | per-platform test logs and screenshots, plus BunnyMark's reports |
| `build/intermediate/` | CMake build trees (`cmake/<preset>/`), generated bindings (`generated/`), test exports, and Android editor settings |

Tool downloads (V8, amaro, Emscripten, the debugger adapter, and Playwright's Firefox and WebKit) go once per machine to `~/.cache/godot-typescript/`, or `$XDG_CACHE_HOME/godot-typescript/`. Every checkout shares them.

Files pinned in `pinned-files.json` (the Godot editor, export templates, godot-cpp's source, and the dumped `godot-api/`) go once per machine to `~/.cache/stellar-build/`. `STELLAR_BUILD_CACHE` or `XDG_CACHE_HOME` moves that cache, and builds never write into godot-cpp's source folder. `make export-templates` copies templates from that cache into Godot's template folder (`~/Library/Application Support/Godot/export_templates/` on macOS and `~/.local/share/godot/export_templates/` on Linux).

### Test in a game

To develop the extension alongside a game project, install directly from your checkout with `make install`. It builds and copies this computer's files and any named `PLATFORMS`, printing each installed path relative to `ADDON_DIR`:

```sh
make install ADDON_DIR=../my-game/addons/typescript PLATFORMS="macos web android"
```

## Making a change

### Where the code lives

| Folder | What it holds |
| --- | --- |
| `src/` | the C++ runtime, with the JavaScript layer in `src/js/` ([design.md](design.md#where-each-part-lives)) |
| `generator/` | the TypeScript generator that writes the bindings and `godot.d.ts` from `extension_api.json` |
| `CMakeLists.txt`, `cmake/`, `CMakePresets.json` | the build and the install rules that declare every file of the addon |
| `addon/` | `typescript.gdextension` and `include/typescript_native_bridge.h` (the C shared-memory bridge header for companion GDExtensions) |
| `test/` | the Godot test project and its native, web and Android harnesses ([The tests](#the-tests)) |
| `examples/hello/` | the hello game, set up like an external game |
| `tools/` | build, export and release tools, plus the export checks bundled into the addon (`checks/`) |

### The bindings

Node 24 runs the generator (`generator/`) directly as erasable TypeScript (`generator/tsconfig.json`). It reads Godot 4.7.2's API from `stellar-build godot api`, checks every field with `readGodotApi`, and writes into `build/intermediate/generated/`:

- **`marshallers.gen.cpp`** and **`classes.gen.cpp`** hold a C++ function per call signature, plus the tables of classes, methods and singletons.
- **`layer.gen.cpp`** holds the JavaScript layer that builds the `godot` module.
- **`page/`** holds the web build's tables, typed exports and `godot` module.
- **`godot.d.ts`** and **`godot-editor.d.ts`** hold the type declarations installed in the addon's `types/`, with the second adding editor classes and singletons as values for an editor plugin's `tsconfig.json`.
- **`godot-worker.d.ts`** holds ambient worker globals for `*.worker.ts` modules (`generator/emit-worker-declarations.ts`).

Never edit files in `build/intermediate/generated/`. Change `generator/` instead.

#### Read the exceptions file

The generator also writes the committed `generator/extension_api.exceptions.txt`, listing everything that doesn't map straight from Godot's API. Read its diff after any change to the generator or to Godot's version. Its first line counts what was bound, and each line after it starts with the exception kind:

```text
skipped OpenXRAPIExtension.transform_from_pose: argument type const void*
bigint AnimationNode.get_processing_animation_tree_instance_id: return
engine AnimationNode.filters: get and set
non-null CallbackTweener.set_delay: error
value Vector2.slerp: engine
```

In order, these say that a method isn't bound and why, a return crosses as a `bigint`, a property goes through `Object.get` and `Object.set`, a result is typed non-null, and a value-type method calls the engine ([design.md](design.md#calls)).

### Adding a file to the addon

CMake's install rules in `CMakeLists.txt` and `cmake/engine_*.cmake` define the addon's file list. Each rule names one file and its component (`common` or a platform), so adding a file to the addon means adding an install rule.

### What games rely on

Changing an external contract breaks every game: the export checks' command lines and exit codes, `make install`'s variables and line-per-path output, the `godot-typescript.zip` filename and `addons/typescript/` root, or `SHA256SUMS`'s format. Call out any change to these in your commit description so the release notes warn games.

## The tests

`make test` runs five stages in order:

1. `tsc` over the generator, the tools, the test project (`test/tsconfig.json` and `test/src/workers/tsconfig.json`), its TypeScript editor plugin (`test/addons/ts_plugin/`), the hello game, and `test/types/` (`game`, `plugin`, `worker`, and `dom`). `test/types/check.mjs` verifies that game code can't use editor values or import plugin code, and that worker modules can't import `"godot"` or call bare `openSharedMemory`.
2. Biome and Vitest over `tools/`, `test/export/`, `test/android/`, `test/websocket/` and `test/native_bridge_peer/`, followed by the Python release-notes unit test in `tools/tests/`.
3. The C++ host tests ([The host tests](#the-host-tests)).
4. `test/web/check_import_until_evaluated.mjs`, replaying browser module-evaluation sequences (including Safari's) in Node and ending with `[import-until-evaluated] end passed=… failed=0`.
5. The test project (`test/run.sh`) and the headless hello game.

### The host tests

The module rules that need neither Godot nor V8 (include and exclude patterns, static import scanning, file-system passes, import closures, move rewrites, and pack decisions) are plain C++ tested against the tools they match.

- **`typescript-native-tests`** builds from `test/native/native_tests.cpp` beside the host library (skipped when cross-compiling) and ends with `[native-test] end passed=… failed=0`. Beyond module and pack planners, it tests `WorkerWakeSlot` (`src/v8/worker_wake.h`), WebSocket URL/handshake/close logic (`src/v8/websocket_handshake.h`), and shared-region ID packing (`src/v8/shared_region_ids.h`).
- **`test/native/compare_patterns.mjs`** compares the pattern matcher against TypeScript's `tsconfig.json` `exclude` matcher over a package-shaped tree.
- **`test/native/compare_imports.mjs`** compares the import scanner with V8's module requests on Node-stripped text and TypeScript's `import type` parser across `test/`, `examples/`, `generator/` and `test/native/scanner/` (`test/native/.gdignore` hides those fixtures from Godot, and `known-gap.ts` is the only allowed difference).
- **`test/native/compare_fingerprints.mjs`** runs Godot to export a scratch copy of those `.ts` files, checking that every written fingerprint matches the pinned amaro package's `transform` output in Node, ignores comments, whitespace and types, and changes when an expression changes.

### The test project

- **The suite** (`test/suite.tscn`, `test/src/`) passes only when it ends with `[typescript-test] end passed=… failed=0`. An `ERROR` line after `[expected error]` comes from an intentional negative check.
- **`test/run.sh`** deletes `test/.godot`, re-imports, and runs the suite, `test/code_cache/check.py`, `test/threads/run.sh`, the two worker runners below, the editor check (`[editor-check] end passed=… failed=0`) and `test/export/check-command.ts`.
- **`test/websocket/run-websocket-command.ts`** runs `test/src/workers/websocket-suite.tscn` against two local `wss:` servers (`test/websocket/wss-server.ts`), generating self-signed certificates with `openssl` and passing the trusted CA to debug Godot builds via `TYPESCRIPT_WORKER_TEST_CA_PEM` (~2.3 s normally, ~1 minute under TSan). `test/websocket/wss-server.test.ts` runs Node 24's built-in `WebSocket` against the same server endpoints as the parity reference.
- **`test/native_bridge_peer/run-native-bridge-command.ts [--build <preset>]`** runs the shared-memory suite in a temporary project loading `libnative_bridge_peer` ahead of `typescript.gdextension` (~1 s normally, ~5 s under TSan). CMake builds `libnative_bridge_peer` only for host builds and never installs it.
- **Both worker runners fail fast,** killing Godot immediately if the suite logs `did not evaluate`, emits an `ERROR:` line before the first test result, or prints no result line within 60 s, and always cleaning up child processes and scratch directories on `SIGINT`, `SIGTERM` or failure.
- **The editor check** finishes by opening `test/addons/ts_plugin/exit-late-user.tscn` and quitting, verifying every `[ts-plugin]` line (`test/export/run-logs-command.ts check-ts-plugin`).
- **Every editor process** started by `test/import.sh`, the editor check or the export check must exit without `EditorSettings not instantiated`. The test project's runnable Android preset triggers that error whenever JavaScript still holds an editor object at exit.
- **Scripts run as written.** Scenes attach `.ts` files directly, and `make test` only type-checks them.
- **Web differences** use `onTarget` (`test/src/check.ts`) where platforms differ by design, testing what every browser guarantees rather than one browser's error wording. Skipped web checks must match `test/web/expected-skips.txt` (`[needs gc] ` checks run in Chrome via `--expose-gc` and skip in Firefox and WebKit).

### ThreadSanitizer

`test/threads/run_tsan.sh` runs the threads runner, 10 stress rounds, `worker-suite.tscn`, and both worker runners under ThreadSanitizer. It first deletes `test/.godot` and re-imports `test/` with `make -s godot-path` because `make test`'s editor check leaves deleted scratch paths in `declarations.json` and `TSAN_GODOT` is a template build that cannot run `--import`. Because it requires Godot 4.7.2 compiled from source with `use_tsan=yes`, CI does not run it:

```sh
TSAN_GODOT=<Godot built with use_tsan=yes> test/threads/run_tsan.sh
```

- **Zero extension races.** `test/threads/tsan_reports.py` fails the run if any TSan report contains a stack frame in `libtypescript` or `libnative_bridge_peer`.
- **`--positive-control`** builds the `tsan-control` preset (`TYPESCRIPT_TSAN_POSITIVE_CONTROL`), which intentionally omits `placeholder_mutex` on recorded property writes and adds unlocked counters across both sides of the shared-memory bridge. It passes only when `tsan_reports.py --positive-control` observes races in `language.cpp` or `placeholders.cpp` plus top-frame races in both `shared_memory_bridge.cpp` and `native_bridge_peer.cpp` (exit-time `SIGABRT`s in control runs after TSan reporting are ignored).

### The hello game

`examples/hello/` is a small grid game where a yellow square moves with the arrow keys to a goal. `make test` and `make test-export` install the build into its `addons/typescript/` with `make install`, and its scripted run must match `examples/hello/expected-events.txt` with no error line and no on-demand module evaluation.

| Command | What it does |
| --- | --- |
| `"$(make -s godot-path)" --path examples/hello` | plays interactively with the arrow keys |
| `"$(make -s godot-path)" --path examples/hello -- --scripted` | runs the scripted play in a window |
| `make test-export PLATFORMS=web` | exports and runs the suite (Chrome, Firefox, WebKit) and hello game (Chrome) |
| `node_modules/.bin/stellar-build serve-web build/hello/web --port 8060` | serves the web export at `http://127.0.0.1:8060/` |

### Exports

`make test-export` (`test/export/run-export-command.ts`) exports and runs the test project and hello game for each platform, writing logs and screenshots to `build/test-results/<platform>/` (180 s timeout per run). Hello-game screenshots must match across platforms within 2 of 255 per channel.

- **Web runs** (`test/web/run_browser.mjs`) open headless Chrome, Firefox and WebKit through Playwright (filter with `BROWSERS=chromium`). Because export templates refuse a scene argument on the command line, test-project exports boot `test/launch.tscn` and switch to `--scene=res://…` or `?scene=`.
- **Android runs** export both APKs and check each with `checks/apk-typescript.mjs` without a device, verifying `typescript/modules/exclude` and `exclude_filter` exclusions.
- **Test presets** in `test/export_presets.cfg` are generated from `test/export/export-presets.ts`. Run `node test/export/export-presets-command.ts write` after editing a preset, or `make test` fails.

### On an Android device

Attach a USB-debugging Android device or start an emulator (`DEVICE=emulator` or `DEVICE=<serial>`):

| Command | What it does |
| --- | --- |
| `make test-device` | runs the suite |
| `make test-device RUN=bench` | runs the benchmarks |
| `make test-device RUN=debugger` | runs the debugger protocol checks |
| `make debug-device` | runs the debugger demo waiting on port 9229 |

Because an Android app has no command line, `test/android/run-on-android-command.ts` exports the test project once and gives each run an APK copy carrying that run's arguments. To export and check the test project's APK without a device:

```sh
GODOT="$(make -s godot-path)" node test/android/run-on-android-command.ts --export-only
```

### The debugger

1. Run `make` and `make test` once.
2. Start "Godot TypeScript: run the demo" from `.vscode/launch.json` (F4 in Zed, Run and Debug in VS Code).
3. Set a breakpoint in `count()` in `test/src/debugger/demo.ts` and click **Count** in the demo's window.

### Benchmarks

`make bench` runs BunnyMark (`test/bunnymark/run.sh`) and the single-operation microbenchmarks on this computer. `make test-device RUN=bench` runs them on an Android device, and `COUNT=500 DURATION=10 make test-device RUN=bench DEVICE=emulator` smoke-tests the path on an emulator. [performance.md](performance.md#measuring-again) records the baseline numbers and the frame-600 GDScript parity rule.

`test/bunnymark/run.sh` reads these environment variables:

- `DURATION`, `WARMUP`, `COUNT`, `MODES` (`per-node`, `manager`) and `LANGUAGES` (`gd`, `ts`).
- `ANIMATIONS` (`tween`, `player`, `timer`, `signal`, `shader`, `all` or `none`), `HUD`, `SCREENSHOT` (frame number to capture, `-1` for none) and `OUT`.
- `HEADLESS=1` (desktop only, skipping rendering so `process_ms` reads `0`) and `V8_FLAGS=` (extra V8 startup flags).

## Platforms

Most changes need only this computer's build. Exporting requires Godot's export templates, pinned in `pinned-files.json` (`TEMPLATES_<platform>` in the `Makefile`) and installed by `make test-export` or standalone via `make export-templates PLATFORMS=…`.

- **Android needs three environment variables,** and nothing searches for them: `ANDROID_NDK_ROOT` (NDK 27.1 or later), `ANDROID_HOME` (the SDK) and `JAVA_HOME` (JDK 17).
- **The web needs Emscripten 4.0.20,** installed once per machine by `make PLATFORMS=web` (`tools/install-emscripten.sh`). Its tests use Google Chrome, Playwright's Firefox and WebKit ([Where builds go](#where-builds-go)), `web_dlink_nothreads_release`, and the two negative-test templates `web_dlink_release` and `web_nothreads_release`.
- **Without make,** `CMakePresets.json` names each build (`cmake --preset macos && cmake --build --preset macos`, as in [Get set up](#get-set-up)), writing clangd's `compile_commands.json` into `build/intermediate/cmake/<preset>/`.

Each platform's build targets a fixed floor:

- **macOS arm64** loads on macOS 12 or later (`CMAKE_OSX_DEPLOYMENT_TARGET`). CI and release jobs fail any library with a higher minimum.
- **Linux x86_64** builds in CI on Ubuntu 22.04 with g++ 12 (Ubuntu 22.04's default g++ 11.4 fails on `src/v8/runtime.cpp`), requiring glibc 2.35 or later. CI and release jobs fail any library that requires newer.
- **Android arm64** builds for API 29 with static `libc++`, links V8 from `libnode.zip`, and aligns every ELF segment to 16 KB (`0x4000` in `readelf -lW`).
- **The web** builds a single-threaded wasm32 side module (`web.nothreads.wasm32` in `typescript.gdextension`) with Emscripten 4.0.20, matching Godot 4.7.2's web templates.
- **Windows and iOS** aren't built. iOS forbids JIT, leaving V8 in interpreter mode.

`make check-libraries DIR=<folder>` checks the native libraries in `<folder>/bin/` in CI and release jobs. `stellar-build native-library floor` verifies the macOS (`MACOS_FLOOR` in `CMakeLists.txt`) and glibc (`GLIBC_FLOOR`, `2.35` in `Makefile`) minimums. `stellar-build godot library-exports --max-other-exports 0` verifies that each library exports only `typescript_library_init` (apart from weak C++ standard-library names), preventing symbol collisions with other GDExtensions.

## Submitting a change

Fork the repository, make your change on a branch, and open a pull request against `main`.

### Describing a change

Describe each commit with an active verb phrase of 50 characters or fewer, followed by one short paragraph saying what the change does and why:

```text
Release a collected wrapper's object over frames

A scavenge can collect tens of thousands of Tween wrappers at once, and
releasing them in the collection's frame stalls it. Queue each release and
release within typescript/release_budget_ms a frame.
```

### What CI runs

CI (`.github/workflows/ci.yml`) runs on every pull request and push to `main`. It builds Linux, runs `make test` and `make test-debugger`, runs Linux, macOS and web exports (Chrome, Firefox and WebKit) with screenshot comparison, and exports and checks both Android APKs without a device. A cold build takes 8 to 18 minutes, and a warm-cache run takes under 2 minutes.

## Upgrading a pin

| Pin | Where |
| --- | --- |
| Godot 4.7.2 editor and export templates | `GODOT_VERSION` in `Makefile`, and `godot-4.7.2-*` in `pinned-files.json` |
| godot-cpp, a master commit for API 4.7 after 10.0.0-stable, adding fixes for Variant self-assignment memory corruption (#2073) and hidden `libstdc++` symbols on Linux (#2066) | `godot-cpp-*` in `pinned-files.json`, named in `GODOT_CPP_ENTRY` in `CMakeLists.txt` |
| V8 13.6 with ICU, from libnode 24.21.0 | `V8_LIBNODE_VERSION`, `V8_LIBNODE_SHA256` and `V8_LIBNODE_LICENSE_SHA256` in `CMakeLists.txt` |
| amaro 1.1.9, the type stripper | `AMARO_VERSION` and `AMARO_SHA512` in `cmake/engine_v8.cmake` |
| wslay, the RFC 6455 framing library for worker `WebSocket`s, pinned to the commit Godot 4.7.2 vendors (`thirdparty/README.md`) | `wslay-*` in `pinned-files.json`, named in `WSLAY_ENTRY` in `cmake/engine_v8.cmake` |
| Emscripten 4.0.20 | `tools/install-emscripten.sh` |
| Node toolchain packages (Playwright's version also pins its Firefox and WebKit browser builds) | `package.json` and `package-lock.json` |
| vscode-js-debug 1.140.1 | `test/debugger/editor-adapter-test.mjs` |

### Godot

1. Update `GODOT_VERSION` in `Makefile`. Lock the new editors with `node_modules/.bin/stellar-build lock` (matching the existing `godot-4.7.2-*` options) and the templates with `node_modules/.bin/stellar-build godot export-templates lock --version <version>-stable --only <name>…` (every template in `TEMPLATES_<platform>`), then remove the old entries.
2. If godot-cpp needs a newer commit for that API, lock its GitHub archive with `node_modules/.bin/stellar-build lock`, update `GODOT_CPP_ENTRY` in `CMakeLists.txt`, and remove the old entry.
3. Run `make` to dump the new editor's API (upgrade `stellar-build` first if its strict schemas reject a new API field), then review the diff of `generator/extension_api.exceptions.txt` for newly skipped methods or missing `bigint` IDs.
4. Update `tools/install-emscripten.sh` to the Emscripten version the new web templates print (`Build configuration: Emscripten …`).
5. Lock the wslay commit vendored by the new Godot (`thirdparty/README.md`, "wslay") and update `WSLAY_ENTRY` in `cmake/engine_v8.cmake`. If upstream `WSLPeer` preserves incoming messages received alongside a close frame and `StreamPeerTLS` preserves decrypted bytes read ahead of `close_notify`, evaluate switching worker `WebSocket`s to `WebSocketPeer` ([design.md](design.md#websockets-off-the-main-thread)).
6. Run every test target, plus `make test-device` on a device.

### V8 and ICU

1. Upload the new `libnode.zip` and Node's `LICENSE` for that version into a new SHA-256-named folder at `V8_LIBNODE_URL`. Never replace an existing folder.
2. Update the three `V8_LIBNODE_*` values in `CMakeLists.txt`.
3. If ICU's major version moved, update `icusmdt78_dat` and `udata_setCommonData_78` in `src/v8/runtime.cpp` so the build links.
4. Run every test target.

### amaro

amaro is pinned separately from Node so a host Node upgrade cannot shift type-stripping or fingerprint output. Update `AMARO_VERSION` and `AMARO_SHA512` (hex form of npm's `integrity`) in `cmake/engine_v8.cmake`, then run `make test`. Every module's fingerprint includes amaro's version, so upgrading amaro changes them all.

## Releases

Tag the commit and push the tag to trigger `.github/workflows/release.yml`:

```sh
git tag v2 <commit>
git push origin v2
```

The workflow builds all four platforms, runs the Linux tests, merges the artifacts once with `stellar-build release zip` (refusing any file that differs between jobs or any missing library from `typescript.gdextension`), and publishes two assets:

- `godot-typescript.zip`, holding the addon under `addons/typescript/`
- `SHA256SUMS`, holding the zip's SHA-256.

`tools/release_notes.py` writes the release notes from the tag's install commands, commit titles since the previous tag ([Describing a change](#describing-a-change)), and `SHA256SUMS`. Manual workflow dispatches build the zip artifact without publishing a release.

## Known issues

### Godot 4.7.2's first-import crash

Godot 4.7.2 crashes with exit code 134 as it exits from the first `--import` or export that discovers an extension unless `.godot/extension_list.cfg` already lists it. stellar-build's [docs/godot.md, "Extension list and Godot 4.7.2's exit crash"](https://github.com/besuperstellar/stellar-build/blob/main/docs/godot.md#extension-list-and-godot-472s-exit-crash) explains the cause.

`test/import.sh` and `test/export/run-export.ts` write that list through stellar-build before each import, and `test/run.sh` deletes `test/.godot` first so every run tests a first import.

Godot 4.8-stable fixes that crash only when an extension fails to load; an unlisted extension that loads cleanly still crashes the first `--import` with exit code 134 (checked 11 December 2026), so keep `.godot/extension_list.cfg` pre-registration in these scripts, the README and [game-setup.md](game-setup.md) when upgrading to 4.8.
