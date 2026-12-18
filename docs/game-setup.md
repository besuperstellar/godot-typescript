# Setting up a game

A game that uses godot-typescript needs three things beyond a GDScript project: the addon under `addons/typescript/`, a `tsconfig.json` so `tsc` checks your scripts, and export presets for each platform.

Watch for one trap. If Godot's editor can't load the extension when it exports, it still exits 0 and leaves out all of your `.ts` scripts. Run every export through the check in [Check every export](#check-every-export) to catch this.

[`examples/hello/`](../examples/hello/) is a complete small game set up this way.

## Install it

From your game's folder, download `godot-typescript.zip` from the latest release and unzip it there, as in the README's [Try it](../README.md#try-it), step 2. The zip unpacks into `addons/typescript/`. `curl -f` stops on an HTTP error instead of saving an error page, and `unzip` verifies each file's CRC.

To test a local checkout of this repository in your game instead, see [contributing.md](contributing.md#test-in-a-game).

### Pin a release

To pin a specific release, download from its tag URL: `https://github.com/besuperstellar/godot-typescript/releases/download/<tag>/godot-typescript.zip`.

Record the zip's SHA-256 from that release's `SHA256SUMS` (one line, `<SHA-256>  godot-typescript.zip`) in your game's repository, and verify each download with `shasum -a 256 -c`. Checking against a committed hash catches a changed asset, whereas downloading `SHA256SUMS` alongside the zip cannot.

### What the addon holds

| Path | What it is |
| --- | --- |
| `typescript.gdextension` | the manifest Godot reads to load the extension |
| `bin/libtypescript.macos.arm64.dylib`, `bin/libtypescript.linux.x64.so`, `bin/libtypescript.android.arm64.so` | the native library for each platform |
| `bin/libtypescript.web.wasm32.wasm`, `bin/web/` | the web side module and page runtime (including `bin/web/worker.js` for workers) |
| `amaro/` | the type stripper the editor runs on `.ts` files (left out of exports) |
| `checks/` | the two export checks ([Check every export](#check-every-export)) and `LICENSES.md` for their bundled packages |
| `types/godot.d.ts` | Godot's API and the extension's types for `tsc` |
| `types/godot-editor.d.ts` | editor classes and singletons as values for an editor plugin ([Type-check an editor plugin](#type-check-an-editor-plugin)) |
| `types/godot-worker.d.ts` | ambient globals for `*.worker.ts` modules ([Type-check worker modules](#type-check-worker-modules)) |
| `include/typescript_native_bridge.h` | C header for sharing memory between another GDExtension and workers ([Share memory from another extension](#share-memory-from-another-extension)) |
| `licenses/` | the licences to ship with your game |

- **Keep `addons/typescript/` out of version control.** Commit the pinned release tag and SHA-256 instead, and install from a script so every checkout matches.

### Import the project the first time

From your game's folder, register the extension in `.godot/extension_list.cfg`, then import the project and write its module list:

```sh
mkdir -p .godot && echo res://addons/typescript/typescript.gdextension > .godot/extension_list.cfg
godot --headless --editor --path . -- --write-declarations
```

Listing the extension first avoids Godot 4.7.2's first-import crash ([contributing.md](contributing.md#godot-472s-first-import-crash)). The second command writes `.godot/typescript/declarations.json`, including the module list that `typescript/modules/evaluate_at_start` and `evaluate_ahead` read ([scripting.md](scripting.md#evaluate-modules-before-the-scenes-need-them)).

Re-run `--write-declarations`, or open the project in the editor, whenever you add or rename a script (`godot --headless --path . --import` imports resources without updating the module list). Until you refresh it, a native run warns that the new script `was evaluated when Godot first needed it`. If `typescript/modules/evaluate_at_start` covers that script's folder, the warning also prints `The module list in res://.godot/typescript/declarations.json is out of date`.

Exports don't use this list. Each export records the exact modules it ships.

## Type-check the game's scripts

Save a `tsconfig.json` like the README's ([Try it](../README.md#try-it), step 4) at your project root. Including `addons/typescript/types/godot.d.ts` pins your types and native libraries to the same release.

List your game's script folders in `include` (for example, `["*.ts", "game/**/*.ts", "addons/typescript/types/godot.d.ts"]`), leaving out any TypeScript editor plugin folders ([Type-check an editor plugin](#type-check-an-editor-plugin)). Because `tsc` silently skips files outside `include`, verify what it checks:

```sh
npx --yes --package typescript@6 tsc --listFilesOnly
```

Run `npx --yes --package typescript@6 tsc` locally and in CI. `erasableSyntaxOnly`, `verbatimModuleSyntax` and `allowImportingTsExtensions` reject syntax the runtime can't strip ([scripting.md](scripting.md#check-types)). Godot ignores `tsconfig.json` and `.d.ts` files.

If you leave test or config `.ts` files out of Godot with `typescript/modules/exclude`, copy the same patterns into `tsconfig.json`'s `exclude` ([Leave files out of Godot](#leave-files-out-of-godot)). If your game has workers, exclude `**/*.worker.ts` too ([Type-check worker modules](#type-check-worker-modules)).

## Export

An export strips types from each script and stores the JavaScript under its `.ts` path, marking `.godot/typescript/declarations.json` as stripped. Any `.ts` file that fails stripping fails the export and leaves nothing at its path. Godot ignores `.js` files and any `.ts` excluded by module settings ([Leave files out of Godot](#leave-files-out-of-godot)).

### Set up the presets

Each preset uses `exclude_filter` to omit other platforms' libraries. Number presets from `0` in `export_presets.cfg` at your project root (or create them in Project > Export and set these keys):

```ini
[preset.0]

name="macOS"
platform="macOS"
export_filter="all_resources"
include_filter=""
exclude_filter="addons/typescript/bin/*.so, addons/typescript/bin/*.wasm"

[preset.0.options]

binary_format/architecture="universal"
application/bundle_identifier="com.example.mygame"
application/min_macos_version_arm64="12.00"
codesign/codesign=3
codesign/identity="-"
codesign/entitlements/disable_library_validation=true
codesign/entitlements/allow_jit_code_execution=true

[preset.1]

name="Web"
platform="Web"
export_filter="all_resources"
include_filter=""
exclude_filter="addons/typescript/bin/*.dylib, addons/typescript/bin/*.so"

[preset.1.options]

variant/extensions_support=true
variant/thread_support=false
```

A macOS export targeting `universal` or `arm64` also needs this in `project.godot`, or Godot refuses the export:

```ini
[rendering]

textures/vram_compression/import_etc2_astc=true
```

[`examples/hello/export_presets.cfg`](../examples/hello/export_presets.cfg) shows presets for all four platforms. Keep `include_filter=""` in every preset, or Godot prints `Couldn't find the given section "preset.0" and key "include_filter"` on every run.

### Each platform's filter

| Preset | `exclude_filter` |
| --- | --- |
| macOS | `addons/typescript/bin/*.so, addons/typescript/bin/*.wasm` |
| Linux | `addons/typescript/bin/*.dylib, addons/typescript/bin/*.android.*, addons/typescript/bin/*.wasm` |
| Android | `addons/typescript/bin/*.dylib, addons/typescript/bin/*.linux.*, addons/typescript/bin/*.wasm` |
| Web | `addons/typescript/bin/*.dylib, addons/typescript/bin/*.so` |
| Windows, iOS | `addons/typescript/*` (no library exists, so Godot omits the extension) |

### What each platform needs

- **Export every resource** (`export_filter="all_resources"`). Exporting selected scenes includes static imports, but omits modules reached only through `import()` or `evaluate_ahead` ([Export selected scenes](#export-selected-scenes)).
- **macOS requires a bundle identifier and the JIT entitlement.** Set `application/bundle_identifier` (ad-hoc sign with `codesign/codesign=3` and `codesign/identity="-"`) and `codesign/entitlements/allow_jit_code_execution=true`. Without the JIT entitlement, a hardened-runtime build aborts at the first script with `Failed to reserve virtual memory for CodeRange`. The library requires macOS 12 or later.
- **Android requires Android 10 (API 29) or later on `arm64-v8a`.** Android's dynamic linker added the library's thread-local storage support in Android 10, so on Android 7 to 9 the APK installs and then fails to load scripts. Set `gradle_build/min_sdk` to `29` in a Gradle build to block older devices (plain exports keep Godot's API 24 floor). Segments are 16 KB aligned for 16 KB-page devices.
- **Linux requires glibc 2.35 or later** (Ubuntu 22.04, Debian 12, Fedora 36).
- **Archive sizes grow.** An APK grows by about 51 MB (stored uncompressed so Android maps the library in place), a macOS zip by about 17 MB, and a Linux tarball by about 22 MB.
- **Export from macOS arm64 or Linux x86_64.** The exporting editor must load the native extension to strip scripts. Exporting on Windows, Intel macOS, or Linux older than glibc 2.35 silently omits every script.

## Export for the web

A web export runs your scripts as browser ES modules. As shown in [Set up the presets](#set-up-the-presets), enable Extensions Support and disable Thread Support (`variant/extensions_support=true`, `variant/thread_support=false`) so Godot selects `web_dlink_nothreads_release`.

The export plugin refuses a web export if threads are enabled, extensions are disabled, or `addons/typescript/bin/` lacks the web files, printing a `typescript web export:` error with the fix.

### What the export holds

Beside `index.html`, a web export writes:

| Path | What it is |
| --- | --- |
| `libtypescript.web.wasm32.wasm` | the extension's WebAssembly side module |
| `scripts/` | every stripped module at its `res://` path (`res://scripts/ball.ts` becomes `scripts/scripts/ball.ts`), plus `.gdignore` |
| `typescript/loader.js`, `typescript/page.js`, `typescript/godot.js` | startup scripts that preload modules and the `godot` module before the engine starts |
| `workers/` | each worker module and its static imports, rewritten to relative paths, plus `.gdignore` |
| `typescript/worker.js` | error-forwarding hook imported by each worker entry in `workers/` |
| `typescript/csp-hashes.txt` | SHA-256 hashes of inline scripts and styles for a Content Security Policy |
| `index.typescript-fingerprints.json` | lists the export's modules if you later [ship downloadable packs](#keep-each-releases-fingerprints-file). The page doesn't load it. |

### Serve it

- **Serve `.ts` files as `text/javascript`.** Browsers reject ES modules served with `video/mp2t`, which many static servers use for `.ts`. For local testing on Node 24, serve `build/web` at `http://127.0.0.1:8060/` with stellar-build:

  ```sh
  npx @besuperstellar/stellar-build@0.2.1 serve-web build/web --port 8060
  ```

- **Include `"unsafe-eval"` and `"wasm-unsafe-eval"` in your Content Security Policy,** alongside the hashes from `typescript/csp-hashes.txt` (Emscripten's dynamic linker evaluates generated side-module glue):

  ```text
  Content-Type: text/javascript
  Content-Security-Policy: script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' 'sha256-…';
                           style-src 'self' 'sha256-…'
  ```

- **Permit workers in `worker-src` and `connect-src` if you set them.** When `worker-src` is omitted, `script-src 'self'` already lets the page start workers from `workers/`. If you add `worker-src`, include `'self'`. If you set `connect-src`, include every `ws:` or `wss:` origin your workers connect to.

### Before you ship it

- **Evaluate modules ahead of scene loads.** List your script folders in `typescript/modules/evaluate_at_start`, or call `evaluate_ahead` from a boot scene ([scripting.md](scripting.md#evaluate-modules-before-the-scenes-need-them)). On the web, loading a scene script that hasn't evaluated yet fails.
- **Expect about 2.1 MB more gzipped download.** The extension adds 0.88 MB, and Godot's `dlink` template adds 1.25 MB over its threaded template ([performance.md](performance.md#the-webs-download)).
- **Browser support** is tested in headless Chrome, Firefox and WebKit on macOS and Linux CI, and manually in desktop Safari, not on mobile browsers.

## Check every export

Wrap every export command in `checks/godot-export.mjs` so an editor that failed to load the extension (or a web export missing the extension) exits non-zero instead of shipping a game with no scripts.

Create the output folder first, and place an empty `.gdignore` in your top-level `build/` folder so Godot doesn't re-import exported assets on the next run:

```sh
mkdir -p build/web build/macos && touch build/.gdignore
node addons/typescript/checks/godot-export.mjs \
  godot --headless --path . --export-release "Web" build/web/index.html
node addons/typescript/checks/godot-export.mjs \
  godot --headless --path . --export-release "macOS" build/macos/my-game.zip
```

When the extension failed to load, `godot-export.mjs` prints the cause after Godot's output and exits `1`:

```text
godot-export.mjs: the editor exporting this could not load the TypeScript script language
  Godot said: ERROR: Error loading extension: 'res://addons/typescript/typescript.gdextension'.
```

It exits `2` when given no command, `126` or `127` when Godot cannot start, `128 + signal` if killed by a signal, and otherwise passes through Godot's exit code.

### Check an Android export

After exporting an APK, pass its path to `checks/apk-typescript.mjs`:

```sh
node addons/typescript/checks/apk-typescript.mjs build/android/game.apk
```

It exits `0` when valid, `1` with a `FAIL:` line per problem, and `2` on bad arguments or an unreadable APK (`--help` prints usage). It reads the per-module fingerprint files under `assets/.godot/typescript/fingerprints/` inside the APK, distinct from the whole-build fingerprints file outside the APK ([Keep each release's fingerprints file](#keep-each-releases-fingerprints-file)), and verifies that:

- `lib/arm64-v8a/` holds `libtypescript.android.arm64.so` with 16 KB aligned segments
- the APK's extension list includes `typescript.gdextension`
- `declarations.json` is present and marked stripped
- every fingerprinted module is packaged at its `res://` path
- no unexpected `.ts`, `.ts.remap` or `amaro/` files remain in the APK

Because the check compares against what the export received, a selected-scenes preset that omits a dynamic `import()` target still passes ([Export selected scenes](#export-selected-scenes)).

Both checks are standalone Node 24 `.mjs` bundles (`checks/LICENSES.md` covers bundled packages), and Godot omits `checks/` from game exports.

## Ship and upgrade

- **Ship the licences.** Copy `addons/typescript/licenses/` (MIT for the extension, Node's licence for V8 and ICU, and godot-cpp's) into your game's credits or legal notices, since Godot leaves `.gdignore`-marked addon folders out of exports.
- **Upgrade cleanly by deleting `addons/typescript/` before unzipping,** then re-run `tsc` and your checked exports (unzipping over an old folder prompts on overwrites and leaves removed files behind):

  ```sh
  rm -rf addons/typescript && unzip godot-typescript.zip
  ```

- **Expect a slightly slower first editor open** after an upgrade while Godot refreshes script dependencies.
- **Check release notes for breaking tooling changes** to the export checks' command lines or exit codes, the zip's layout, or `SHA256SUMS`.

## Leave files out of Godot

By default, Godot loads every `.ts` file under `res://`, and a web export fails if a co-located test, config, or Node-only `.ts` file throws during evaluation. Exclude non-game `.ts` files in `project.godot` and mirror the same patterns in `tsconfig.json`:

```ini
; project.godot
[typescript]

modules/exclude=PackedStringArray("**/*.test.ts", "**/__fixtures__/", "**/node_modules/")
```

```jsonc
// tsconfig.json
{
  // compilerOptions as in the README
  "include": ["*.ts", "game/**/*.ts", "addons/typescript/types/godot.d.ts"],
  "exclude": ["**/*.test.ts", "**/__fixtures__/", "**/node_modules/"]
}
```

Note that `tsc` still checks an excluded file if an included file imports it. Patterns match the same way as `tsconfig.json`'s `exclude`:

| Pattern | Matches | Doesn't match |
| --- | --- | --- |
| `*.test.ts` | `res://cast.test.ts` | `res://lib/cast.test.ts` |
| `**/*.test.ts` | `res://cast.test.ts`, `res://lib/deep/cast.test.ts` | `res://lib/cast.ts` |
| `lib/*/src/*.ts` | `res://lib/pkg/src/cast.ts` | `res://lib/pkg/src/deep/cast.ts` |
| `lib/c?st.ts` | `res://lib/cast.ts` | `res://lib/coast.ts` |
| `**/__fixtures__/` | `res://lib/__fixtures__/nested/data.ts` | `res://lib/fixtures.ts` |
| `res://lib/pkg/scripts` | `res://lib/pkg/scripts/tool.ts` | `res://lib/pkg/scripts.ts` |

- **`include` defaults to `res://`, and `exclude` wins.** Godot loads a `.ts` file only when `typescript/modules/include` matches it and `typescript/modules/exclude` does not.
- **Prefix, trailing slash and case.** Leading `res://` is optional (`res://` alone matches every file), a trailing `/` matches folders only, and matching is case-sensitive on every platform.
- **Excluded files can't be attached, imported or exported.** Natively, importing one fails naming the setting and pattern (`res://lib/math.test.ts is not a script: typescript/modules/exclude leaves it out ("**/*.test.ts")`). On the web, the page's import map omits the file, so the browser reports an unmapped specifier.
- **Godot's new-script dialog** refuses excluded paths with the same message.
- **Edits apply live in the editor.** Changing `typescript/modules/*` or `typescript/imports` updates file types immediately without restarting the editor, though modules already evaluated in that editor session keep their old imports until restart.

### Delete leftover `.uid` files

If Godot generated a `.ts.uid` file before you excluded its `.ts` file or renamed it to `.worker.ts`, Godot keeps that UID registered and ships it in exported UID caches. On startup, the editor warns once (`TypeScript: 3 .uid files belong to a .ts that is no script, a worker's .worker.ts or one typescript/modules/include or exclude leaves out: …`) without deleting them automatically, since a typo in a pattern could otherwise wipe every script's `.uid`. Delete the listed `.uid` files and remove them from version control.

## Set up an editor plugin

To write an `EditorPlugin` or `EditorExportPlugin` in TypeScript, see [scripting.md](scripting.md#write-an-editor-plugin). Set up its folder in your project with three steps.

### Type-check an editor plugin

Editor classes exist only as types in `godot.d.ts`, so using them as values in game code fails `tsc`. Give each plugin folder a separate `tsconfig.json` that adds `godot-editor.d.ts`:

```jsonc
// addons/my_plugin/tsconfig.json
{
  // compilerOptions as in the README
  "include": ["*.ts", "../typescript/types/godot.d.ts", "../typescript/types/godot-editor.d.ts"]
}
```

Type-check it alongside the game in CI:

```sh
npx --yes --package typescript@6 tsc -p addons/my_plugin
```

- **VS Code picks the nearest `tsconfig.json`,** so plugin files see editor values while game files don't.
- **Game files can still reference editor types** via `import type { EditorExportPreset } from "godot"`, and cannot import plugin modules (following the import into editor values fails the game's `tsc`).

### List your editor plugins' folders

If you narrow `typescript/modules/include`, include each TypeScript editor plugin's folder too. Otherwise Godot can't load the script named in `plugin.cfg`, and the editor warns with the folder to add (or the `exclude` pattern to remove, since `exclude` overrides `include`):

```ini
[typescript]

modules/include=PackedStringArray("res://game/", "res://addons/my_plugin/")
```

### Leave editor plugins out

Like GDScript plugins, TypeScript editor plugins ship in exports unless excluded. Add `addons/<plugin>/*` to each preset's `exclude_filter`, such as `addons/typescript/bin/*.so, addons/typescript/bin/*.wasm, addons/my_plugin/*`. Make sure no game script imports from that folder.

## Set up workers

Workers run `*.worker.ts` modules on background threads ([scripting.md](scripting.md#run-code-in-a-worker)). Because a worker sees worker globals rather than `"godot"` or the browser DOM, give your worker folder a separate `tsconfig.json`.

### Type-check worker modules

Put your worker entry files in a folder such as `game/workers/`, and exclude `**/*.worker.ts` from your root `tsconfig.json`:

```jsonc
// tsconfig.json
{
  // compilerOptions as in the README
  "include": ["*.ts", "game/**/*.ts", "addons/typescript/types/godot.d.ts"],
  "exclude": ["**/*.worker.ts"]
}
```

Then add `game/workers/tsconfig.json` with `godot-worker.d.ts` instead of `godot.d.ts`:

```jsonc
// game/workers/tsconfig.json
{
  "extends": "../../tsconfig.json", // inherits the README's compilerOptions ("types": [])
  "compilerOptions": { "lib": ["ES2024"] }, // omit "DOM" so godot-worker.d.ts defines the exact globals
  "include": ["*.worker.ts", "../../addons/typescript/types/godot-worker.d.ts"],
  "exclude": [] // clears the root config's "**/*.worker.ts" exclusion
}
```

Run both type checks locally and in CI:

```sh
npx --yes --package typescript@6 tsc
npx --yes --package typescript@6 tsc -p game/workers
```

- **`godot-worker.d.ts` matches what workers provide** on both native platforms and the web, whereas `godot.d.ts` and `"DOM"` would allow APIs workers lack.
- **VS Code and Zed pick the nearest `tsconfig.json`,** so files in `game/workers/` complete worker globals while scene scripts complete Godot's API.
- **Shared vs worker-only `.ts` helpers.** Pure TypeScript modules imported by both scene scripts and workers get checked by both programs (and therefore can't import `"godot"` or use worker-only globals). If `game/workers/` also contains non-`.worker.ts` helpers that call `WebSocket` or `postMessage`, exclude `"game/workers/**"` in your root `tsconfig.json` and include `"**/*.ts"` in `game/workers/tsconfig.json`.

### Share memory from another extension

A companion C or C++ GDExtension (such as real-time audio capture and playback) can share memory regions directly with native workers as `SharedArrayBuffer`s, with no copy and no main-thread hop ([scripting.md](scripting.md#share-memory-with-another-extension)). Add `addons/typescript/include/` to your extension's include path:

```cpp
#include "typescript_native_bridge.h"

// Call on the main thread when starting audio, never inside your SCENE initializer.
const TypeScriptNativeBridge* find_bridge() {
  godot::Engine* engine = godot::Engine::get_singleton();
  if (!engine->has_meta(TYPESCRIPT_NATIVE_BRIDGE_META)) return nullptr;
  int64_t address = engine->get_meta(TYPESCRIPT_NATIVE_BRIDGE_META);
  auto* bridge = reinterpret_cast<const TypeScriptNativeBridge*>(static_cast<intptr_t>(address));
  bool fits = bridge->version == TYPESCRIPT_NATIVE_BRIDGE_VERSION &&
              bridge->struct_size >= sizeof(TypeScriptNativeBridge);
  return fits ? bridge : nullptr;
}

// Runs synchronously on the worker thread whenever JS calls region.notify().
void on_worker_notify(void* user_data) {}

void start_audio(const TypeScriptNativeBridge* bridge, void* user_data) {
  void* data = nullptr;
  int32_t region = bridge->create_shared_region("speech-audio", 330240, on_worker_notify,
                                                user_data, &data);
  if (region == 0) return; // Godot's log explains why
  // On the audio thread, after writing frames into data:
  bridge->notify_shared_region(region);
  // On teardown, when audio stops:
  bridge->close_shared_region(region);
}
```

- **Look up the table on the main thread when streaming starts.** Godot initializes GDExtensions in `.godot/extension_list.cfg` order, so TypeScript may not have published its metadata yet during your extension's `SCENE` initializer. Never read `Engine` metadata off the main thread, because `Object` metadata has no lock.
- **Verify `version` and `struct_size`** before calling into the table. `libtypescript` exports no extra dynamic symbols and publishes only this pointer on `Engine`.
- **`create_shared_region` returns `0` on failure** (such as a duplicate open name or capacity limit) and logs the reason to Godot's error output.
- **`libtypescript` allocates and frees the memory.** `data` is 64-byte aligned, zeroed, and valid for native reads and writes until `close_shared_region` returns. Never free `data` yourself; `libtypescript` keeps the backing memory alive until the region is closed and every worker `SharedArrayBuffer` referencing it is collected.
- **`close_shared_region` waits for any running `on_worker_notify` call to finish,** so you can free `user_data` as soon as `close_shared_region` returns. `on_worker_notify` must return promptly and must never call `close_shared_region` (which would deadlock).
- **`notify_shared_region` is lock-free and allocation-free,** making it safe to call from real-time audio threads. Once `close_shared_region` returns, further `notify_shared_region` calls wake no workers.
- **Capacity is 64 regions and 16 mappings per region.** A region occupies one of the 64 slots while open, and continues holding its slot if closed while mapped until every worker calls `region.close()` or exits. A 65th region causes `create_shared_region` to log an error and return `0`, and a 17th concurrent mapping of one region causes `self.openSharedMemory` to throw a `TypeError`.
- **Region IDs never repeat** within a process (up to 16,777,215 created regions), so a stale ID from a closed region never notifies a newly created one.
- **Bridge audio on the web with `AudioWorkletNode` and `MessagePort`.** Web exports use Godot's single-threaded template without cross-origin isolation headers, so `SharedArrayBuffer` and `self.openSharedMemory` (`undefined`) aren't used there. Instead, create an `AudioWorkletNode` in page JavaScript and transfer its port to your worker with `worker.postMessage({ audio: node.port }, [node.port])`.

## Export selected scenes and downloadable packs

### Export selected scenes

When a preset exports selected scenes (`export_filter="resources"`), the export includes every attached script plus all modules reachable through static `import` statements:

```ts
// levels/forest.ts
import { Node2D, script } from "godot";
import { plant_trees } from "./trees.ts"; // included, along with trees.ts's static imports

export default class Forest extends script(Node2D, {}) {
  override async _ready(): Promise<void> {
    plant_trees(this);
    // dynamic import: NOT included automatically
    const { start_rain } = await import("./weather.ts");
    start_rain(this);
  }
}
```

- **`exclude_filter` still wins** and omits any matching module.
- **`import()` and `evaluate_ahead` aren't traced.** Use `export_filter="all_resources"` (or list the files explicitly) if modules load only dynamically.
- **Workers are traced.** `new Worker(import.meta.resolve("./workers/listener.worker.ts"))` pulls in the `.worker.ts` file and its static imports whenever `import.meta.resolve` receives a single string literal.
- **Missing static imports** are omitted with a warning (`TypeScript: res://game/missing.ts doesn't exist, and res://game/level.ts imports it: the export leaves it out`).

### Export a pack

A downloadable pack (`.pck` or `.zip`) ships extra scenes later for `ProjectSettings.load_resource_pack`. Pack scripts can import modules from the game's **main build** (the full game export) and share the same module instances, state and classes. A pack targets one main build and contains only modules that main build lacks.

1. Exclude the pack's folders in the main preset's `exclude_filter` (for example, `..., levels/level-2/*`).
2. Export the main preset so it writes its fingerprints file ([Keep each release's fingerprints file](#keep-each-releases-fingerprints-file)).
3. Add a pack preset on the same platform with the main preset's options, selecting the pack's scenes and setting `typescript/pack/main_preset`.
4. Export with `--export-pack` (or Export PCK/ZIP… in the editor). The output filename without `.pck`/`.zip` becomes the pack name passed to `add_pack_modules` ([scripting.md](scripting.md#add-a-packs-modules)), even if you rename the file later.

```ini
[preset.2]

name="Level 2"
platform="macOS"
export_filter="resources"
export_files=PackedStringArray("res://levels/level-2/level.tscn")
include_filter=""
exclude_filter=""

[preset.2.options]

; copy the macOS options from Set up the presets, then link the main preset:
typescript/pack/main_preset="macOS"
```

```sh
node addons/typescript/checks/godot-export.mjs \
  godot --headless --path . --export-pack "Level 2" build/packs/level-2.pck
```

A pack ships its scenes' scripts plus any statically imported modules missing from the main build, and records the **fingerprint** (a code hash ignoring comments, whitespace and types) of every main-build module it transitively imports.

### Export a pack for the web

A web pack preset (`platform="Web"`, pointing `typescript/pack/main_preset` at your Web preset) writes `level-2.pck` plus a sibling `level-2.scripts/` folder, leaving `index.html` untouched:

```sh
node addons/typescript/checks/godot-export.mjs \
  godot --headless --path . --export-pack "Level 2 web" build/web/level-2.pck
```

- **Serve `<pack>.scripts/` from the page's origin** alongside the `.pck`, with `.ts` served as `text/javascript`. The Content Security Policy in [Serve it](#serve-it) already permits same-origin modules via `'self'`.
- **Pass `<pack>.scripts/`'s URL as `scripts_url`** to `add_pack_modules` ([scripting.md](scripting.md#add-a-packs-modules)).
- **A pack with worker modules also writes `<pack>.workers/`.** Serve it beside `<pack>.scripts/`, where `add_pack_modules` looks by default, or pass its URL as `workers_url`.

#### Keep each release's fingerprints file

Exporting a main build writes two identical copies of its **fingerprints file**:

- `res://.godot/typescript/main-builds/<preset>.json` inside the project (read by `typescript/pack/main_preset`)
- `<export base name>.typescript-fingerprints.json` beside the exported binary (for example, `build/web/index.typescript-fingerprints.json`).

Archive the copy beside the binary with each game release. To build a pack for an older shipped release from a newer repository checkout, set `typescript/pack/main_fingerprints` instead of `typescript/pack/main_preset`:

```ini
[preset.2.options]

; set either main_fingerprints or main_preset, never both
typescript/pack/main_fingerprints="/home/me/releases/v3/my-game.typescript-fingerprints.json"
```

Comments, whitespace and type changes leave a main module's fingerprint unchanged. Any code token change (even `'a'` to `"a"`) changes it and requires re-exporting the main build or building the pack from the release's sources. Upgrading godot-typescript also requires re-exporting packs against a new main build.

#### Why a pack export fails

A failed pack export prints `TypeScript: the export failed`, lists every problem, and deletes its partial output:

| The export says | What to do |
| --- | --- |
| `no fingerprints file at res://.godot/typescript/main-builds/macOS.json: export the preset macOS first` | export the main preset before the pack |
| `… was written by another build of the extension: …`, or `… for other typescript/imports or another prelude` | match the main build's godot-typescript release and settings, or re-export the main build |
| `res://src/shared.ts, which res://levels/level-2/level.ts imports, has changed since the main build: …` | re-export the main build, or build the pack from the main build's commit |
| `res://levels/missing.ts doesn't exist, and … imports it: the pack can't carry it, and the main build doesn't have it` | fix the broken import |
| `… imports res://levels/level-2/data.ts, which the pack's preset excludes and the main build doesn't have: …` | remove it from the pack's `exclude_filter`, or include it in the main build |
| `typescript/pack/main_preset and typescript/pack/main_fingerprints are both set: …` | clear one of the two options |
| `a pack preset exports a .pck or a .zip (Export PCK/ZIP..., or --export-pack), not …` | export with `--export-pack` (`.pck` or `.zip`) |

#### When the game refuses a pack

At runtime, `add_pack_modules` compares each recorded main-module fingerprint against the running game. On any mismatch (or an incompatible godot-typescript version), it rejects without loading any module from the pack and names each differing module (`the pack level-2 was built against another res://src/shared.ts than this game has`). Re-export the pack against that release's fingerprints file.

#### Why not `--export-patch`

Godot's `--export-patch` ships a duplicate copy of a main module after any byte edit, even to a comment, and on the web it can't tell modules apart at all. Use a pack preset instead.
