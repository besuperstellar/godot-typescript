# TypeScript for Godot

A GDExtension for Godot that lets you write video games in TypeScript. Well-typed, faster than GDScript in many benchmarks, and a minimal GC step suitable to most small games.

This extension reads your `.ts` files as a valid Godot script language, and gives you what you need for `tsc` to check each script against Godot's API.

## Code example

A simple "game" that moves a node, in a file named `ball.ts`:

```ts
import { Color, edit, inspect, Node2D, script, Vector2 } from "godot";

export default class Ball extends script(Node2D, {
  speed: inspect(60), // equivalent to GDScript's @export
}) {
  override _ready(): void {
    console.log(`ball ready at ${this.position.x}, speed ${this.speed}`);
  }

  override _draw(): void {
    this.draw_circle(Vector2.ZERO, 16, Color.WHITE);
  }

  override _process(delta: number): void {
    edit(this).position((p) => {
      p.x += this.speed * delta;
    });
  }
}
```

To make that work, you'll need a scene that attaches the `.ts` file, named `ball.tscn`:

```ini
[gd_scene format=3]

[ext_resource type="Script" path="res://ball.ts" id="1"]

[node name="Ball" type="Node2D"]
position = Vector2(100, 300)
script = ExtResource("1")
```

Note that there is no build step.

## Check that it runs where you need it

The extension works with one version of Godot, on the platforms below.

- **Godot 4.7.2** only. The extension is built against its API.
- **macOS arm64, Linux x86_64 (glibc 2.35 or later) and Android arm64** run your scripts on V8, the JavaScript engine of Chrome and Node.
- **The web** runs your scripts on the browser's own JavaScript engine, in a single-threaded export.
- **Not Windows, iOS or Intel Macs.** There is no library for them.
- **It's experimental.** The API may still change between releases.

## Weigh the cost

Calls into the engine are faster than GDScript's, and a game frame takes about as long. In return, your game gets bigger, uses more memory and starts a little later.

Measured on a Galaxy Tab S10 FE (Android) against typed GDScript:

|  | GDScript | TypeScript |
| --- | --- | --- |
| [A call into the engine](docs/performance.md#single-operations) | 57–144 ns | 35–103 ns |
| [10,000 nodes, each with a script](docs/performance.md#a-game-frame) | 32.0 ms a frame | 33.3 ms a frame |
| [APK size](docs/performance.md#size) |  | 50 MB more |
| [Memory](docs/performance.md#memory) |  | 127 MB more |
| [Startup](docs/performance.md#startup) |  | 159 ms more, at the first script |

GDScript frees each object as soon as its last reference goes. V8 frees memory in garbage collection pauses instead, so a frame with a collection takes about 5 ms more ([performance.md](docs/performance.md#garbage-collection)).

## Try it

You'll need Godot 4.7.2 on your `PATH` as `godot`, and Node 24 for `tsc`.

1. Make a project folder, `try-typescript/`, with this `project.godot`. The web needs its `[typescript]` setting ([scripting.md](docs/scripting.md#organize-code-in-modules)).

   ```ini
   config_version=5

   [application]

   config/name="try-typescript"
   run/main_scene="res://ball.tscn"
   config/features=PackedStringArray("4.7")

   [typescript]

   ; evaluates the project's modules at start
   modules/evaluate_at_start=PackedStringArray("res://")
   ```

2. In the project, download `godot-typescript.zip` from the latest release, unzip it, and delete the download. The zip holds `addons/typescript/`.

   ```sh
   cd try-typescript
   curl -fLO https://github.com/besuperstellar/godot-typescript/releases/latest/download/godot-typescript.zip
   unzip godot-typescript.zip && rm godot-typescript.zip
   ```

3. Save `ball.ts` and `ball.tscn` from the [code example](#code-example) in the project folder.
4. Save this `tsconfig.json` in the project. Its `include` names the files `tsc` checks: `*.ts` is every script in the project folder.

   ```json
   {
     "compilerOptions": {
       "target": "ES2022",
       "lib": ["ES2022"],
       "module": "preserve",
       "moduleResolution": "bundler",
       "allowImportingTsExtensions": true,
       "verbatimModuleSyntax": true,
       "erasableSyntaxOnly": true,
       "strict": true,
       "noEmit": true,
       "types": [],
       "noUncheckedIndexedAccess": true,
       "noImplicitOverride": true
     },
     "include": ["*.ts", "addons/typescript/types/godot.d.ts"]
   }
   ```

   Then check the script. `tsc` prints nothing when the script is right.

   ```sh
   npx --yes --package typescript@6 tsc
   ```

5. List the extension, then let the editor import the project and write its module list, `.godot/typescript/declarations.json`. Listing the extension first avoids a crash in Godot 4.7.2's first import ([contributing.md](docs/contributing.md#godot-472s-first-import-crash)).

   ```sh
   mkdir -p .godot && echo res://addons/typescript/typescript.gdextension > .godot/extension_list.cfg
   godot --headless --editor --path . -- --write-declarations
   ```

   It prints `TypeScript: declarations of 1 scripts (1 modules) written`. After the `mkdir` line, you can open the project in the editor instead of running the second command. The editor writes the list too.

   Step 1's `modules/evaluate_at_start` evaluates the modules this list names. Write the list again after you add or rename a script, with the second command or by opening the editor. Until then, a run warns that the new script `was evaluated when Godot first needed it` and that the module list is out of date. An export doesn't use the list. It keeps its own record of the modules it ships.

6. Run the scene with `godot --path .`, or press Run (F5) in the editor. A white circle drifts right, and the console prints `ball ready at 100, speed 60`.

For a whole small game set up the same way, with export presets for every platform, see [`examples/hello/`](examples/hello/). To export your game, see [game-setup.md](docs/game-setup.md).

## Avoid the first surprises

- **Vectors and colors are values, like numbers.** `this.position.x += 1` is a type error, because `position` gives you a copy. To change a field, use `edit()`: `edit(this).position((p) => { p.x += 1; })` reads `position`, lets you change the copy's fields, and writes it back.
- **There's no top-level `await`** in a script or anything it imports. Await inside a method, such as `override async _ready()`.
- **JavaScript runs on the main thread only.** A `WorkerThreadPool` task that calls a JavaScript function prints an error instead. Use GDScript for work on other threads.

The rest are in [scripting.md](docs/scripting.md#know-what-works-differently).

## Read next

- [docs/scripting.md](docs/scripting.md) shows you how to write scripts, coming from GDScript.
- [docs/game-setup.md](docs/game-setup.md) installs the extension in a game, type-checks it and exports it.
- [docs/performance.md](docs/performance.md) has the measurements, and how to tune and measure again.
- [docs/design.md](docs/design.md) explains how the extension works and why, before you change it.
- [docs/glossary.md](docs/glossary.md) defines the words the docs and the code use.
- [docs/contributing.md](docs/contributing.md) builds, tests and releases the extension.

To build it from source, you'll need cmake, ninja, Node 24 and Python 3. You don't need Godot installed. The build downloads the Godot 4.7.2 editor this repository pins, and runs it once to write out Godot's API. `make` builds this computer's library into `build/addon/`, and `make test` runs the type checks, the suite and the hello game, headless.

The extension is MIT licensed (`LICENSE`). A release's `licenses/` folder holds its licence and those of the libraries it links. Ship them with your game.
