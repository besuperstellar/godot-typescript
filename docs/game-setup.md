# Setting up a game

A game that uses godot-typescript needs a little more than a GDScript-only one: the extension's files, a `tsconfig.json` so `tsc` can check your scripts, and export settings for each platform.

Watch for one trap--if Godot's editor can't load the extension when it exports, it still reports success, but it leaves out all of the game's `.ts` scripts. Godot-typescript ships with a script that catches this: ([Check every export](#check-every-export)).

[`examples/hello/`](../examples/hello/) is a complete game set up this way.

## Install it

Install the release as in the README's [Try it](../README.md#try-it), step 2: from your game's folder, download `godot-typescript.zip` from the latest release and unzip it there. The zip holds the addon under `addons/typescript/`. `curl -f` fails on an HTTP error instead of saving GitHub's error page as the zip, and `unzip` checks each file's CRC, so a damaged download stops there.

### Pin a release

To pin a release instead of taking the latest, download it from its tag, `https://github.com/besuperstellar/godot-typescript/releases/download/<tag>/godot-typescript.zip`.

When you choose a release, record the zip's SHA-256 from that release's `SHA256SUMS` (or its notes) in your game's repository. Check each later download against it with `shasum -a 256 -c`. A hash you recorded earlier catches a changed file. One downloaded beside the zip can't.

`SHA256SUMS` has one line, `<SHA-256>  godot-typescript.zip`, in the format `shasum -a 256 -c` reads.

### What the addon holds

| Path | What it is |
| --- | --- |
| `typescript.gdextension` | the file Godot reads to load the extension |
| `bin/libtypescript.macos.arm64.dylib`, `bin/libtypescript.linux.x64.so`, `bin/libtypescript.android.arm64.so` | the library for each native platform |
| `bin/libtypescript.web.wasm32.wasm`, `bin/web/` | the web's side module and the page's JavaScript |
| `amaro/` | the type stripper the editor runs on `.ts` files, which no export holds |
| `checks/` | the two export checks ([below](#check-every-export)), and the licences of the npm packages they hold |
| `types/godot.d.ts` | Godot's API and the extension's, for `tsc` |
| `types/godot-editor.d.ts` | the editor's classes and singletons as values, for an editor plugin's `tsconfig.json` ([below](#type-check-an-editor-plugin)) |
| `licenses/` | the licences to ship with the game |

- **Keep `addons/typescript/` out of version control.** Record the release's tag in your game's repository instead. A script that installs that tag makes every checkout the same.

### Install from a checkout

To develop the extension and a game together, install from a checkout of this repository instead. `make install` builds and installs this computer's files and the named platforms'. It prints each installed path, relative to the folder.

```sh
make install ADDON_DIR=../my-game/addons/typescript PLATFORMS="macos web android"
```

### Import the project the first time

From your game's folder, list the extension in Godot's extension list, then import the project and write its module list:

```sh
mkdir -p .godot && echo res://addons/typescript/typescript.gdextension > .godot/extension_list.cfg
godot --headless --editor --path . -- --write-declarations
```

Listing the extension first avoids a crash in Godot 4.7.2's first import ([contributing.md](contributing.md#godot-472s-first-import-crash)). The module list, in `.godot/typescript/declarations.json`, names the modules that `typescript/modules/evaluate_at_start` and `evaluate_ahead` can evaluate before a scene needs them ([scripting.md](scripting.md#keep-the-module-list-up-to-date)).

Write the list again after you add or rename a script, with the second command or by opening the editor. An export doesn't use the list. It keeps its own record of the modules it ships.

Note that `godot --headless --path . --import` imports too, but doesn't write a new script into the list.

## Type-check the game's scripts

Save a `tsconfig.json` like the README's ([Try it](../README.md#try-it), step 4) at your project's root. It includes the release's `types/godot.d.ts`, so one release pins the libraries and the types together.

List the game's folders in `include`, and leave your editor plugins' folders out, since each has its own `tsconfig.json` ([below](#type-check-an-editor-plugin)). The hello game's is `["*.ts", "game/**/*.ts", "addons/typescript/types/godot.d.ts"]`. `tsc` skips a script outside `include` and still prints nothing, so check what it reads:

```sh
npx --yes --package typescript@6 tsc --listFilesOnly
```

Run `tsc` with TypeScript 6 (`npx --yes --package typescript@6 tsc`), in CI too. `erasableSyntaxOnly`, `verbatimModuleSyntax` and `allowImportingTsExtensions` refuse what the extension can't run ([scripting.md](scripting.md#check-types)). Godot ignores `tsconfig.json` and `.d.ts` files.

If `typescript/modules/exclude` leaves files out, put the same patterns in `tsconfig.json`'s `exclude`, so `tsc` skips what Godot skips. Note that `tsc` still checks an excluded file that an included one imports.

```jsonc
{
  // compilerOptions as in the README
  "include": ["*.ts", "game/**/*.ts", "addons/typescript/types/godot.d.ts"],
  // the same lines as typescript/modules/exclude
  "exclude": ["**/*.test.ts", "**/*.config.ts", "**/__fixtures__/", "**/node_modules/"]
}
```

### Type-check an editor plugin

An editor plugin runs only in the editor, and uses classes a game doesn't have. `godot.d.ts` declares those classes as types only, so a game file that uses one as a value fails `tsc`. Give each plugin's folder its own `tsconfig.json`, which adds `godot-editor.d.ts`:

```jsonc
// addons/my_plugin/tsconfig.json
{
  // compilerOptions as in the README
  "include": ["*.ts", "../typescript/types/godot.d.ts", "../typescript/types/godot-editor.d.ts"]
}
```

Check it on its own, beside the game:

```sh
npx --yes --package typescript@6 tsc -p addons/my_plugin
```

- **Your editor picks the program by folder.** VS Code checks each file with the nearest `tsconfig.json`, so a plugin file sees the editor's classes and a game file doesn't.
- **A game file can name an editor type,** with `import type { EditorExportPreset } from "godot"`, but not use its class or singleton.
- **A game file can't import a plugin's module.** The game's `tsc` follows the import, and fails on each editor value the plugin's file uses.

## Leave files out of Godot

`typescript/modules/include` and `typescript/modules/exclude` decide which `.ts` files Godot loads, such as leaving out a package's tests and configs. [scripting.md](scripting.md#leave-tests-and-configs-out-of-godot) says how to write them.

### List your editor plugins' folders

If you narrow `typescript/modules/include`, list each TypeScript editor plugin's folder in it. Otherwise Godot doesn't load the `.ts` its `plugin.cfg` names, and says only "Unable to load addon script". The editor warns after its first scan, and again when you change `include` or `exclude` or turn a plugin on:

```text
TypeScript: Godot can't load an editor plugin whose script the module settings leave out. res://addons/my_plugin/plugin.ts: typescript/modules/include leaves it out; add "res://addons/my_plugin/" to it.
```

This `include` fixes it:

```ini
[typescript]

modules/include=PackedStringArray("res://game/", "res://addons/my_plugin/")
```

For a plugin that `exclude` leaves out, the warning names the pattern to take out instead, since `include` can't override `exclude`.

### Delete leftover `.uid` files

A `.uid` that Godot wrote before you excluded its `.ts` stays beside it. Godot keeps its uid registered, and ships it in every export's uid cache. The editor warns once each time it starts, naming how many there are and up to five of them:

```text
TypeScript: 3 .uid files belong to a .ts typescript/modules/include or exclude leaves out: res://lib/math.test.ts.uid, res://lib/vite.config.ts.uid, res://lib/__fixtures__/data.ts.uid. Godot keeps their uids registered and ships them in exports' uid caches. Delete these .uid files.
```

The editor never deletes them itself, since one mistaken pattern would delete every script's `.uid`. Delete them, and remove them from version control.

## Export

An export ships each script as stripped JavaScript under its own path, so `res://<name>.ts` loads it. Its declarations file says the scripts are stripped. A `.ts` that can't be stripped fails the export, and nothing is left at its path. Godot loads only `.ts` files, so an export leaves out every `.js` file, and every `.ts` the module settings leave out ([Leave files out of Godot](#leave-files-out-of-godot)).

### Set up the presets

Each preset leaves out the other platforms' libraries with its `exclude_filter`. This `export_presets.cfg`, at the project's root, holds a macOS preset and a web preset. Number a file's presets from 0. Godot fills in every option a preset leaves out.

You can also make the presets in the editor's Project, Export dialog, which writes every option. Then set these lines.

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

A macOS export for `universal` or `arm64` also needs this in `project.godot`, or Godot refuses it:

```ini
[rendering]

textures/vram_compression/import_etc2_astc=true
```

[`examples/hello/export_presets.cfg`](../examples/hello/export_presets.cfg) has a preset for every platform. Note that a preset without `include_filter` makes Godot print `Couldn't find the given section "preset.0" and key "include_filter"` on every run.

### Leave editor plugins out

An export ships your editor plugins' modules, as Godot ships a GDScript plugin's script. A game never loads them. To leave a plugin out, add its folder to the preset's `exclude_filter`, such as `addons/typescript/bin/*.so, addons/typescript/bin/*.wasm, addons/my_plugin/*`. Note that an import of a left-out module from game code then fails when the game runs.

### Each platform's filter

| Preset | `exclude_filter` |
| --- | --- |
| macOS | `addons/typescript/bin/*.so, addons/typescript/bin/*.wasm` |
| Linux | `addons/typescript/bin/*.dylib, addons/typescript/bin/*.android.*, addons/typescript/bin/*.wasm` |
| Android | `addons/typescript/bin/*.dylib, addons/typescript/bin/*.linux.*, addons/typescript/bin/*.wasm` |
| Web | `addons/typescript/bin/*.dylib, addons/typescript/bin/*.so` |
| Windows, iOS | `addons/typescript/*`, since there is no library, and Godot then leaves the extension out |

### What each platform needs

- **Export every resource** (`export_filter="all_resources"`). A preset that exports selected scenes holds the modules their scripts import, but misses one that only `import()` or `evaluate_ahead` loads ([Export selected scenes and packs](#export-selected-scenes-and-packs)).
- **macOS needs a bundle identifier,** `application/bundle_identifier`, or Godot refuses the export. `codesign/codesign=3` with `codesign/identity="-"` signs the app ad hoc with Xcode's `codesign`.
- **macOS needs the JIT entitlement,** `codesign/entitlements/allow_jit_code_execution`. Without it, a signed game with a hardened runtime aborts as its first script loads, with `Fatal process out of memory: Failed to reserve virtual memory for CodeRange`. The library loads on macOS 12 or later.
- **Android needs Android 10 (API 29) or later,** and `arm64-v8a` only. The library uses thread-local storage, which Android's loader supports from Android 10, so on Android 7 to 9 the game installs but its scripts don't load. A Gradle build can keep the game off those devices with `gradle_build/min_sdk` 29. A plain export (`gradle_build/use_gradle_build=false`, as in the hello game) keeps Godot's minimum, Android 7. The library's segments are aligned to 16 KB, so it loads on devices with 16 KB pages.
- **Linux needs glibc 2.35 or later** (Ubuntu 22.04, Debian 12, Fedora 36).
- **Your game gets bigger.** An APK grows by 50 MB, stored uncompressed so Android maps the library in place. A macOS zip grows by about 18 MB, and a Linux tarball by about 22 MB.
- **Export from macOS arm64 or Linux x86_64.** The exporting editor loads the extension to strip the scripts. On Windows, an Intel Mac or a Linux older than glibc 2.35, it can't, and the export leaves every script out.

### Export selected scenes and packs

An export holds each script Godot gives it, and every module that script imports statically, through any number of imports. So an export of selected scenes holds the modules its scenes' scripts need.

Here, a preset exports only `res://levels/forest.tscn`, which attaches this script:

```ts
// levels/forest.ts
import { Node2D, script } from "godot";
import { plant_trees } from "./trees.ts";

export default class Forest extends script(Node2D, {}) {
  override async _ready(): Promise<void> {
    plant_trees(this);
    const { start_rain } = await import("./weather.ts");
    start_rain(this);
  }
}
```

The export holds `forest.ts`, `trees.ts` and every module `trees.ts` imports. It leaves out `weather.ts`, which only `import()` loads.

- **The preset's `exclude_filter` still wins.** A module it names is left out. An import of it then fails when the game runs.
- **`import()` and `evaluate_ahead` aren't followed.** Export every resource for a module only they load.
- **An import of a missing file** is left out with a warning, and the export stores nothing at its path:

  ```text
  TypeScript: res://game/missing.ts doesn't exist, and res://game/level.ts imports it: the export leaves it out
  ```

A resource pack works differently, since it runs inside a game that's already built ([Export a pack](#export-a-pack)).

### Export a pack

A pack lets you ship part of your game later, such as a level the game downloads and mounts with `ProjectSettings.load_resource_pack`. Its scripts can import the game's own modules, and they get the game's instances of them, with the same state and the same classes.

We call the export a game ships whole its **main build**. A pack is made for one main build, and holds only the modules that build lacks.

To export one:

1. Leave the pack's folders out of the main build, with the main preset's `exclude_filter`, such as `addons/typescript/bin/*.so, addons/typescript/bin/*.wasm, levels/level-2/*`. A module the main build has is never in a pack.
2. Export the main preset. Its export records which modules it holds ([Keep each release's fingerprints file](#keep-each-releases-fingerprints-file)).
3. Add a pack preset for the same platform, with the main preset's options. It exports the pack's scenes, and names the main preset in `typescript/pack/main_preset`.
4. Export it as a `.pck` or a `.zip` (Export PCK/ZIP… in the editor, or `--export-pack`). The file's name without its extension is the pack's name, which the game passes to `add_pack_modules` ([scripting.md](scripting.md#add-a-packs-modules)).

Here's a pack preset for the macOS preset in [Set up the presets](#set-up-the-presets):

```ini
[preset.2]

name="Level 2"
platform="macOS"
export_filter="resources"
export_files=PackedStringArray("res://levels/level-2/level.tscn")
include_filter=""
exclude_filter=""

[preset.2.options]

; the macOS preset's options, as above, then
; the main build's preset, which must have been exported first
typescript/pack/main_preset="macOS"
```

Export it with the check, as every export ([Check every export](#check-every-export)):

```sh
node addons/typescript/checks/godot-export.mjs godot --headless --path . --export-pack "Level 2" build/packs/level-2.pck
```

- **A pack holds** its scenes' scripts, and every module they import that the main build lacks. A pack module may import a main module by a relative path, a `res://` path or a `typescript/imports` name.
- **It records each main module it imports,** through any number of imports, with that module's fingerprint. A **fingerprint** is a hash of a module's code that ignores comments, whitespace and types.
- **A pack's name is fixed when it's exported.** A `.pck` renamed afterwards still needs its old name in `add_pack_modules`, whose error lists the mounted packs' names.

#### Keep each release's fingerprints file

Every successful export of a main build writes its **fingerprints file**, which lists its modules and their fingerprints. It writes two copies:

- `res://.godot/typescript/main-builds/<preset>.json`, in the project, which `typescript/pack/main_preset` reads
- `<export base name>.typescript-fingerprints.json`, beside the export, such as `build/web/index.typescript-fingerprints.json`. The game doesn't need it.

Keep the copy beside the export with each release. To make a pack for a released game from a later checkout, point the pack preset at that release's file with `typescript/pack/main_fingerprints`, in place of `typescript/pack/main_preset`:

```ini
[preset.2.options]

; set this one or typescript/pack/main_preset, never both
typescript/pack/main_fingerprints="/home/me/my-game-releases/v3/my-game.typescript-fingerprints.json"
```

The pack then fits that release as long as the main modules it imports haven't changed since. Edits to comments, whitespace and types don't count as changes. Any other edit does, even `'a'` to `"a"`. That may make you export a pack again when it didn't need it, but a pack never fits a main module whose code differs. A newer godot-typescript may refuse packs exported with an older one. After you upgrade, export your packs again against the new main build.

#### Why a pack export fails

A pack export fails rather than make a pack that can't run. It prints `TypeScript: the export failed`, then one line for each problem, and removes what it wrote, as a failed strip does.

| The export says | What to do |
| --- | --- |
| `no fingerprints file at res://.godot/typescript/main-builds/macOS.json: export the preset macOS first` | export the main preset, then the pack |
| `… was written by another build of the extension: export the main build again`, or `… for other typescript/imports or another prelude` | export with the release of godot-typescript and the settings the main build was exported with, or export the main build again |
| `res://src/shared.ts, which res://levels/level-2/level.ts imports, has changed since the main build: …` | export the main build again, or export the pack from the main build's sources |
| `res://levels/missing.ts doesn't exist, and … imports it: the pack can't carry it, and the main build doesn't have it` | fix the import |
| `… imports res://levels/level-2/data.ts, which the pack's preset excludes and the main build doesn't have: …` | take it out of the pack preset's `exclude_filter`, or export the main build with it |
| `typescript/pack/main_preset and typescript/pack/main_fingerprints are both set: …` | clear one |
| `a pack preset exports a .pck or a .zip (Export PCK/ZIP..., or --export-pack), not …` | export it as a `.pck` or a `.zip` |

#### When the game refuses a pack

`add_pack_modules` compares each fingerprint the pack recorded with the running game's own. On any difference it rejects, adds none of the pack's modules, and names each module that differs:

```text
the pack level-2 was built against another res://src/shared.ts than this game has: export the pack again against this build
```

It means the game and the pack came from different sources, such as a pack exported against another release. Export the pack again against the fingerprints file of the build the game runs, and it fits. A pack exported by another build of godot-typescript is refused too, with the same fix.

#### Why not `--export-patch`

Godot's patch export carries its own copy of a main module after any edit to it, even to a comment, and on the web it can't tell modules apart at all. Use a pack preset instead.

## Export for the web

The web export runs your scripts as the page's own ES modules, on the browser's JavaScript engine. The web preset in [Export](#export) turns Extensions Support on and Thread Support off (`variant/extensions_support=true`, `variant/thread_support=false`). So Godot uses its `web_dlink_nothreads_release` template.

The export plugin refuses a web export with threads on, extensions off, or the web files missing from `addons/typescript/bin/`. Each refusal is a line starting `typescript web export:` that names the fix.

### What the export holds

A successful export holds these, beside `index.html`:

| Path | What it is |
| --- | --- |
| `libtypescript.web.wasm32.wasm` | the extension's side module |
| `scripts/` | every module, stripped, at its `res://` path, so `res://scripts/ball.ts` is `scripts/scripts/ball.ts`. A `.gdignore` keeps Godot from taking them for the project's scripts. |
| `typescript/loader.js`, `typescript/page.js`, `typescript/godot.js` | the code that loads the modules and the `godot` module before the engine starts |
| `typescript/csp-hashes.txt` | the hashes of the page's inline scripts and style, for a Content Security Policy |
| `index.typescript-fingerprints.json` | the main build's fingerprints file, to keep with the release ([Keep each release's fingerprints file](#keep-each-releases-fingerprints-file)). The page doesn't load it. |

### Serve it

- **Serve `.ts` files as `text/javascript`.** A browser refuses a module script of another type, and many servers send `.ts` as `video/mp2t`. For local testing, serve the export at `http://127.0.0.1:8060/` with stellar-build, which needs Node 24:

  ```sh
  npx @besuperstellar/stellar-build@0.2.1 serve-web build/web --port 8060
  ```

  It serves `.ts`, `.js` and `.mjs` as `text/javascript`, and `.wasm` as `application/wasm`. It also sends the COOP and COEP headers, which only a threaded web export needs.

- **A Content Security Policy needs `"unsafe-eval"`,** since Emscripten's dynamic linker evaluates the side module's glue. It also needs `"wasm-unsafe-eval"`, with the hashes from `csp-hashes.txt`:

  ```text
  Content-Type: text/javascript                      (for every .ts and .js file)
  Content-Security-Policy: script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' 'sha256-…'; style-src 'self' 'sha256-…'
  ```

### Export a pack for the web

A web export of a pack preset writes the `.pck` and, beside it, a `<pack>.scripts/` folder holding the pack's modules. Its preset's platform is Web, and its `typescript/pack/main_preset` names the Web preset ([Export a pack](#export-a-pack)). A browser can't run a module from inside a `.pck`, so the game imports them from that folder. The export leaves `index.html` alone, and the pack needs no `typescript.gdextension`.

```sh
node addons/typescript/checks/godot-export.mjs godot --headless --path . --export-pack "Level 2 web" build/web/level-2.pck
```

- **Serve `<pack>.scripts/` with the `.pck`, from the page's origin.** The policy above allows its modules through `'self'`, so they need no new hash. Serve its `.ts` files as `text/javascript`, as the main build's.
- **Pass the folder's URL to `add_pack_modules`** as `scripts_url` ([scripting.md](scripting.md#add-a-packs-modules)).

### Before you ship it

- **Evaluate a game's modules before its scenes need them.** List their folders in `typescript/modules/evaluate_at_start`, or call `evaluate_ahead` from a start scene ([scripting.md](scripting.md#organize-code-in-modules)). On the web, a script whose module wasn't evaluated fails to load.
- **The download grows** by about 0.82 MB gzipped for the extension. Godot's dlink template adds about 1.25 MB more over its threaded one ([performance.md](performance.md#the-webs-download)).
- **It's tested in headless Chrome, Firefox and WebKit (Safari's engine),** on a Mac and in CI on Linux, and once in Safari. It isn't tested on a phone.

## Check every export

An editor that can't load the extension still exports. It exits 0 and leaves every script out. To catch that, run each export through `checks/godot-export.mjs`. It runs the command, echoes its output, and fails such an export.

Godot doesn't make the export folder, so make it first. Also put an empty `.gdignore` in the folder that holds your exports. Otherwise the editor imports the last export's images and packs them into the next.

```sh
mkdir -p build/web build/macos && touch build/.gdignore
node addons/typescript/checks/godot-export.mjs godot --headless --path . --export-release "Web" build/web/index.html
node addons/typescript/checks/godot-export.mjs godot --headless --path . --export-release "macOS" build/macos/my-game.zip
```

On a failure, it prints why after Godot's own output, and exits 1:

```text
godot-export.mjs: the editor exporting this could not load the TypeScript script language (addons/typescript): Godot leaves every script out of such an export. …
  Godot said: ERROR: Error loading extension: 'res://addons/typescript/typescript.gdextension'.
```

It exits 2 when given no command, and otherwise with Godot's own exit code. It exits 126 or 127 when Godot can't start, and 128 plus the signal's number when a signal stops Godot. It also fails a web export that left the extension out.

### Check an Android export

After an Android export, check the APK with `checks/apk-typescript.mjs`. Give it the APK's path and nothing else:

```sh
node addons/typescript/checks/apk-typescript.mjs build/android/game.apk
```

It prints `TypeScript: library present, extension listed, 5/5 modules, declarations present` and exits 0. Otherwise it prints a `FAIL:` line per problem and exits 1. It exits 2 when it can't read the APK, or when given an argument it doesn't take, such as `--preset`. `--help` prints its usage and exits 0.

The export adds one small file for each module it ships, under `assets/.godot/typescript/fingerprints/` in the APK, holding that module's fingerprint. The check reads these fingerprint files to learn which modules the APK should hold. So it needs no preset, and it doesn't count a module your preset's `exclude_filter` or `typescript/modules/exclude` leaves out as missing. These per-module files aren't the fingerprints file a pack export reads ([Keep each release's fingerprints file](#keep-each-releases-fingerprints-file)), which lists every module and stays outside the APK.

It checks that:

- the library is in `lib/arm64-v8a/`, with 16 KB aligned segments
- the extension is in the APK's extension list
- the declarations file is there, and says the scripts are stripped
- each module with a fingerprint file is there under its own path
- the APK holds no other `.ts`, and no `.ts.remap` or `amaro/` file

A missing declarations file means the exporting editor didn't load the extension, and left every module out.

Note that the check can't see a module the export never received. A preset that exports selected scenes leaves out a module only `import()` loads ([Export selected scenes and packs](#export-selected-scenes-and-packs)), and its APK passes the check without that module.

Each check is one JavaScript file that needs only Node 24, so you install no npm package to run it. `checks/LICENSES.md` holds the licences of the npm packages bundled into them. Godot's export leaves `checks/` out, so the checks don't ship with your game.

## Ship and upgrade

- **Ship the licences.** `addons/typescript/licenses/` holds the extension's MIT licence, Node's (which covers V8 and ICU) and godot-cpp's. Godot's export leaves out a folder holding `.gdignore`, so copy them into your game's own credits or notices.
- **To upgrade,** download the new release as in [Install it](#install-it), delete `addons/typescript/`, and unzip the release in its place. Then run `tsc`, and every export with its check. Don't unzip over an existing addon. `unzip` asks before it replaces each file, and keeps the files the new release dropped.

  ```sh
  rm -rf addons/typescript && unzip godot-typescript.zip
  ```

- **The first editor start after an upgrade may take a little longer,** while Godot rereads your scripts' imports.
- **Some changes break your game's scripts.** A release says so in its notes when it changes any of these: a check's command line or exit codes, `make install`'s variables or output, the zip's name or its `addons/typescript/` root, or `SHA256SUMS`'s format. Update your game's scripts that use them in the same change that takes the release.
