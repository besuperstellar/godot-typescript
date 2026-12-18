# Writing scripts in TypeScript

This guide assumes you know TypeScript and are mostly familiar with Godot's GDScript.

A TypeScript script works much like a GDScript one: one class per file, the same callbacks such as `_ready` and `_process`, and the same nodes and signals. Most of what changes is syntax, plus a few runtime rules such as immutable value types like `Vector2`, where you update fields through `edit()` rather than mutating in place.

If you haven't installed the extension yet, start with the README's [Try it](../README.md#try-it).

## Write a script

Here's the same script in both languages.

```gdscript
extends Node2D

signal scored(points: int)

@export var speed := 120.0
@onready var label: Label = $Label

func _ready() -> void:
	$Button.pressed.connect(score)

func _process(delta: float) -> void:
	position.x += speed * delta

func score() -> void:
	label.text = "Scored!"
	scored.emit(10)
	await get_tree().create_timer(1.0).timeout
	label.text = ""
```

```ts
import {
  Button,
  edit,
  inspect,
  int,
  Label,
  Node2D,
  onready,
  script,
  signal,
  to_signal,
} from "godot";

export default class Player extends script(Node2D, {
  scored: signal(["points", int]),
  speed: inspect(120),
  label: onready("Label", Label),
}) {
  override _ready(): void {
    this.get_node("Button", Button).pressed.connect(() => void this.score());
  }

  override _process(delta: number): void {
    edit(this).position((p) => {
      p.x += this.speed * delta;
    });
  }

  async score(): Promise<void> {
    this.label.text = "Scored!";
    this.scored.emit(10);
    await to_signal(this.get_tree().create_timer(1.0).timeout);
    this.label.text = "";
  }
}
```

### What each part becomes

| GDScript | TypeScript |
| --- | --- |
| `extends Node2D` | `export default class Player extends Node2D`, since the file's default export is the script |
| `@export`, `signal`, `@onready` | `extends script(Node2D, { … })`, turning declarations into typed fields |
| `class_name Player` | nothing, and another script writes `import Player from "./player.ts"` |
| `func _ready() -> void:` | `override _ready(): void` |
| `var hp := 3` | `hp = 3`, a class field |
| `hp` inside the script | `this.hp` |
| `$Label as Label` | `this.get_node("Label", Label)` |
| `button.pressed.connect(_on_pressed)` | `button.pressed.connect(() => this.on_pressed())` |
| `await button.pressed` | `await to_signal(button.pressed)` |
| `position.x += 10` | `edit(this).position((p) => { p.x += 10; })` |
| `modulate.a = 0.5` | `edit(this).modulate((m) => { m.a = 0.5; })` |
| `position += velocity * delta` | `this.position = this.position.add(this.velocity.multiply(delta))` |
| `a + b`, `v * 2` | `a.add(b)`, `v.multiply(2)` |
| `if node is Label:` | `if (node instanceof Label)` |
| `Object`, `Object.CONNECT_ONE_SHOT` | `GodotObject`, `GodotObject.CONNECT_ONE_SHOT` (JavaScript already defines `Object`) |
| `print("hp ", hp)` | ``console.log(`hp ${hp}`)``, or `print("hp ", hp)` |
| `load("res://level.tscn")` | `ResourceLoader.load("res://level.tscn")` |
| `Input.is_action_pressed("ui_left")` | `Input.is_action_pressed("ui_left")`, with `Input` imported from `"godot"` |
| `texture.width = 32` | `texture.width = 32`, since an engine object's properties are fields |

Everything Godot exposes comes from `"godot"`: every class, singleton, enum, constant and utility function. `new Label()` creates an engine object, and `new Player()` creates a `Node2D` with `Player` attached.

Name files in kebab-case (`player-ship.ts`), matching Godot's attach-script dialog, and commit the `.uid` file Godot writes beside each script.

## Declare what the inspector shows

Declare inspector properties, signals and onready nodes in `script(Base, declarations, flags?)`. TypeScript infers each field's type, and Godot reads the declarations without constructing an instance.

```ts
import {
  array,
  enumerated,
  Environment,
  inspect,
  inspect_enum,
  inspect_range,
  int,
  Marker2D,
  Node2D,
  PackedScene,
  script,
} from "godot";

export default class Spawner extends script(Node2D, {
  speed: inspect(2.5), // @export var speed := 2.5
  count: inspect(int(3)), // @export var count: int = 3
  enemy: inspect(PackedScene), // resource picker, typed PackedScene | null
  icon: inspect(PackedScene, { default: "res://enemies/bat.tscn" }), // loaded once and shared
  spawn_points: inspect(array(Marker2D)), // Array[Marker2D]
  sky: inspect(enumerated(Environment.BGMode)), // engine enum dropdown
  ratio: inspect_range(0, 1, 0.05, { default: 0.5 }), // @export_range(0, 1, 0.05)
  gait: inspect_enum("walk", "run"), // typed 'walk' | 'run'
}) {
  override _ready(): void {
    if (this.enemy !== null) this.add_child(this.enemy.instantiate());
  }
}
```

- **`int(3)` marks an integer default for the inspector.** Bare numbers default to `float`, and `int` isn't a runtime cast.
- **Every `inspect_*` helper** takes its GDScript annotation arguments in order, followed by an optional `{ default }` (defaulting to the type's zero value).
- **Declared defaults apply before your class field initializers run,** so `doubled = this.speed * 2` sees `2.5`, and a scene's saved values overwrite them after construction.
- **Resource defaults take a `res://` or `uid://` path.** Passing a live object such as `new Curve()` throws. Construct per-instance objects in `constructor()` instead.

### Signals

```ts
import { float, Node2D, script, signal, string } from "godot";

export default class Target extends script(Node2D, {
  // [name, type] types an argument; a bare string name types it as Variant
  hit: signal(["damage", float], ["by", Node2D], ["note", string], "extra"),
}) {
  take(damage: number, by: Node2D): void {
    this.hit.emit(damage, by, "ouch", 3);
  }
}
```

Signal argument types use `int`, `float`, `string` or `bool` from `"godot"`, a value type, or a class. Assigning to a declared signal field throws.

### Nodes at `_ready`

```ts
import { Label, Node, onready, script } from "godot";
import Target from "./target.ts";

export default class Scoreboard extends script(Node, {
  score: onready("Score", Label),
  target: onready("../Target", Target), // script classes keep their typed signals and methods
}) {
  override _ready(): void {
    this.score.text = "0";
    this.target.hit.connect((damage, by, note) =>
      console.log(`${by.name} hit for ${damage}: ${note}`),
    );
  }
}
```

`onready(path, Class)` populates the field right before `_ready`, reporting an error if the node is missing or has another class. `this.get_node("../Target", Target)` accepts a script class the same way.

### Groups

```ts
import { category, group, inspect, Node2D, script, subgroup } from "godot";

export default class Hero extends script(Node2D, {
  ...category("Hero", {
    ...group("Movement", "move_", {
      move_speed: inspect(200),
      ...subgroup("Jump", { move_jump_height: inspect(64) }),
    }),
  }),
}) {}
```

Spread `category`, `group` and `subgroup` around the declarations they enclose.

### Tool scripts and buttons

```ts
import { Node2D, script, type ToolButtons } from "godot";

export default class Level extends script(
  Node2D,
  {},
  { tool: true, icon: "res://icons/level.svg" },
) {
  static buttons = {
    rebuild: { text: "Rebuild", icon: "Reload", press: "rebuild" },
  } satisfies ToolButtons<Level>;

  rebuild(): void {
    console.log("rebuilding");
  }
}
```

`tool: true` runs the script in the editor, `icon` sets its scene-tree icon, and `abstract: true` prevents attaching it directly. `press` must name a prototype method, not an arrow-function field.

#### Reach the editor from a tool script

Because a tool script runs both in the editor and in the game, access `EditorInterface` through `this.editor_interface` (`EditorInterfaceClass | null`), which returns `null` during game runs:

```ts
import { Node2D, script } from "godot";

export default class SpawnPoint extends script(Node2D, {}, { tool: true }) {
  override _ready(): void {
    this.editor_interface?.get_selection()?.add_node(this);
    // @ts-expect-error Object is possibly 'null'
    this.editor_interface.get_editor_scale();
  }
}
```

Write `tool: true` as a literal in `script()`'s flags so TypeScript adds `editor_interface` to the class and its subclasses:

| File | Runs in | Editor access |
| --- | --- | --- |
| editor plugin (`addons/<name>/`, separate `tsconfig.json`) | editor only | all editor classes and singletons as values ([Write an editor plugin](#write-an-editor-plugin)) |
| tool script (`tool: true`) | editor and game | `this.editor_interface` (`null` in a game) |
| game script | game | editor classes as types only (`import type`) |

### Remote calls

```ts
import { Node2D, script, type Rpcs } from "godot";

export default class Gunner extends script(Node2D, {}) {
  static rpc = {
    shoot: {
      mode: "any_peer",
      sync: "call_local",
      transfer: "unreliable",
      channel: 1,
    },
  } satisfies Rpcs<Gunner>;

  shoot(): void {}
}
```

`static rpc` configures GDScript's `@rpc` per method. Subclass `static rpc` and `static buttons` merge over base-class entries.

### Every GDScript annotation

GDScript's `@export` becomes `inspect` because JavaScript reserves `export`:

| GDScript | TypeScript |
| --- | --- |
| `@export var speed := 2.5` | `speed: inspect(2.5)` |
| `@export var count: int = 3` | `count: inspect(int(3))` |
| `@export var icon: Texture2D` | `icon: inspect(Texture2D)` |
| `@export var points: Array[Marker2D]` | `points: inspect(array(Marker2D))` |
| `@export var mode: Environment.BGMode` | `mode: inspect(enumerated(Environment.BGMode))` |
| `@export_enum("Walk:0", "Run:1") var gait: int` | `gait: inspect_enum("Walk:0", "Run:1")` |
| `@export_enum("walk", "run") var gait: String` | `gait: inspect_enum("walk", "run")` |
| `@export_range(0, 100, 1, "or_greater", "suffix:px") var reach: int = 5` | `reach: inspect_range(0, 100, 1, "or_greater", "suffix:px", { default: int(5) })` |
| `@export_file("*.json")`, `@export_dir` | `inspect_file("*.json")`, `inspect_dir()` |
| `@export_file_path`, `@export_global_file`, `@export_global_dir` | `inspect_file_path()`, `inspect_global_file()`, `inspect_global_dir()` |
| `@export_multiline`, `@export_placeholder("Name")` | `inspect_multiline()`, `inspect_placeholder("Name")` |
| `@export_exp_easing("attenuation")` | `inspect_exp_easing("attenuation")` |
| `@export_color_no_alpha` | `inspect_color_no_alpha()` |
| `@export_node_path("Button")` | `inspect_node_path(Button)` |
| `@export_flags("Fire", "Water")` | `inspect_flags("Fire", "Water")` |
| `@export_flags_2d_render` and other layer flags | `inspect_flags_2d_render()` and matching names |
| `@export_storage var saved: int = 4` | `saved: inspect_storage({ default: int(4) })` |
| `@export_custom(PROPERTY_HINT_PASSWORD, "")` | `inspect_custom(PROPERTY_HINT_PASSWORD, "", { default: "" })` |
| `@export_tool_button("Shout", "Play")` | `static buttons = { … } satisfies ToolButtons<…>` |
| `@export_category`, `@export_group`, `@export_subgroup` | `...category()`, `...group()`, `...subgroup()` |
| `signal hit(damage: float, note)` | `hit: signal(["damage", float], "note")` |
| `@onready var label: Label = $Label` | `label: onready("Label", Label)` |
| `@tool`, `@icon("res://icon.svg")` | `script(Base, { … }, { tool: true, icon: "res://icon.svg" })` |
| `@abstract class_name Shape` | `script(Base, { … }, { abstract: true })` |
| `@rpc("any_peer", "call_local")` | `static rpc = { … } satisfies Rpcs<…>` |
| `@static_unload` | none (module statics live with the module) |
| `@warning_ignore("unused_variable")` | `// @ts-expect-error` |

## Use Godot's values

```ts
import {
  Color,
  edit,
  GodotObject,
  Gradient,
  Node,
  Node2D,
  ResourceUID,
  Vector2,
} from "godot";

export function examples(node: Node2D): void {
  // Value types are immutable: each method returns a new value.
  node.position = node.position.add(new Vector2(10, 0)).rotated(Math.PI / 2);
  node.modulate = Color.from_string("#ff8800", Color.WHITE);
  // edit() reads position once, mutates a draft copy, and writes back once if changed.
  edit(node).position((p) => {
    p.x += 10;
    p.y = 0;
  });
  // with() returns a copy with named fields replaced.
  const moved = node.position.with({ x: 0 });

  // Arrays, dictionaries and packed byte/float arrays map to native JS types.
  node.set_meta("path", [moved, Vector2.ZERO]);
  node.set_meta("stats", { hp: 3, name: "bat" });
  node.set_meta("bytes", new Uint8Array([1, 2, 3]));

  const gradient = new Gradient();
  gradient.colors = [Color.ORANGE, Color.RED]; // PackedColorArray is Color[]

  const done = () => console.log("gone"); // Callable is a function
  node.tree_exited.connect(done, GodotObject.CONNECT_ONE_SHOT);

  const id: bigint = node.get_instance_id(); // object IDs and UIDs are exact bigints
  const uid: bigint = ResourceUID.text_to_id("uid://4q2r3kxk2tnn");

  const tree = node.get_tree(); // non-null: throws outside a scene tree
  const maybe: Node | null = node.get_node_or_null("Missing");
  console.log(id, uid, tree.current_scene, maybe);
}
```

- **Pick the right form for value updates.** Assign method results when replacing a whole value (`this.position = this.position.add(...)`), use `edit()` to change individual fields in place, use `with()` for an inline modified copy (`target.with({ y: 0 })`), or call engine helpers like `translate()` and `rotate()`.
- **`edit()` validates and batches writes.** It throws a `TypeError` before running the block if the property has no setter, writes nothing if no field changed or if the block throws, and leaves `node.position` at its old value until the block returns (so nesting `edit(this).position` inside itself overwrites the inner edit, whereas nesting two distinct properties works cleanly).
- **Mutate the draft parameter directly.** Destructuring (`({ x }) => { x += 1; }`) mutates a local variable and writes nothing. `edit()` and `with()` also accept derived fields (`Rect2.end`, `Color.h`, `Color.r8`) and nested fields (`Transform2D.origin.x`) in write order, truncating integer types like GDScript.
- **Hot-loop tips for `edit()`.** Editing stored fields (`p.x`) inlines to match manual assignment within 1–2 ns on an Apple M5 Max. Derived or nested fields (`Color.h`, `t.origin.x`) cost ~210–320 ns (prefer editing `position` over `transform.origin`), and capturing outer local variables inside the callback allocates ~96 bytes per call (read `this`, fields or parameters instead).

### What each type becomes

| Godot | TypeScript |
| --- | --- |
| `int`, `float` | `number` (an `int` outside ±2^53 returns as `bigint`) |
| object ids, resource UIDs | `bigint` |
| `String`, `StringName`, `NodePath` | `string` |
| `Vector2`, `Color`, `Transform3D` and other value types | immutable objects with Godot's methods and constants |
| `Array` | `Array` |
| `Dictionary` | plain object, or `Map` when a key isn't a string |
| `PackedFloat32Array`, `PackedByteArray` and numeric packed arrays | typed arrays (`Float32Array`, `Uint8Array`, and `BigInt64Array` for `PackedInt64Array`) |
| `PackedStringArray`, `PackedVector2Array`, `PackedColorArray` and struct arrays | `string[]`, `Vector2[]`, `Color[]` |
| `Callable` | function |
| freed object | wrapper that throws a `TypeError` when used |
| Godot enum | TypeScript enum (`Environment.BGMode.BG_SKY`) and class constant (`Environment.BG_SKY`) |

- **Mistakes throw instead of returning `null`.** `create_tween()`, `get_tree()` and `get_node(path)` throw when called invalidly. Use `get_node_or_null(path)` when a node is optional.
- **Enums don't mix.** Passing `HORIZONTAL_ALIGNMENT_CENTER` where `VerticalAlignment` is expected fails `tsc`.
- **`RefCounted` objects free automatically** once neither JavaScript nor the engine holds a reference. Calling `free()` on one throws.

## Use signals and await

```ts
import { Area2D, GodotObject, Node2D, script, Timer, to_signal } from "godot";

export default class Trap extends script(Area2D, {}) {
  override async _ready(): Promise<void> {
    this.body_entered.connect((body) => this.spring(body)); // body is typed Node2D
    const [body] = await to_signal(this.body_entered); // waits once, resolves with argument tuple
    console.log(`first in: ${body.name}`);
    await to_signal(this.get_tree().create_timer(0.5).timeout);
    const timer = new Timer();
    this.add_child(timer);
    timer.timeout.connect(() => this.reset(), GodotObject.CONNECT_ONE_SHOT);
    timer.start(2);
  }

  spring(body: Node2D): void {
    body.queue_free();
  }

  reset(): void {}
}
```

- **Signals are typed properties.** `connect`, `disconnect`, `is_connected`, `emit` and `get_connections` check handler argument types.
- **Code after `await` resumes at the end of the frame,** after every node's `_process`, on both native and web builds.
- **Watch closures connected to `RefCounted` emitters.** The engine holds connected callbacks where the garbage collector can't trace cycles, so a handler that captures a `SceneTreeTimer`, `Tween` or `Resource` keeps both alive until disconnected. Use `GodotObject.CONNECT_ONE_SHOT` (which `to_signal` uses automatically) or call `disconnect` when finished.

## Know what works differently

- **Vectors and colors are immutable values.** `node.position.x += 1` fails `tsc` because `position` returns a copy. Use `edit(node).position((p) => { p.x += 1; })` ([Use Godot's values](#use-godots-values)).
- **Value methods return new values without mutating.** `node.position.add(v);` alone has no effect. Assign the result: `node.position = node.position.add(v)`.
- **`===` checks object identity, not value equality.** Use `a.equals(b)`, or `a.is_equal_approx(b)` after floating-point math.
- **JavaScript has one `number` type.** Wrap integer inspector defaults in `inspect(int(3))`.
- **Static module graphs forbid top-level `await`.** Godot instantiates scripts synchronously on load. Await inside methods, or load async modules dynamically with `import()`.
- **Scene scripts and Godot calls run on the main thread.** Calling a JavaScript callback from a `WorkerThreadPool` thread logs an error and skips the call (on the single-threaded web build, `WorkerThreadPool` runs on the main thread). To run TypeScript on a background thread, start a `Worker` ([Run code in a worker](#run-code-in-a-worker)).
- **Background-loaded resources construct their JS instances on the main thread** when `ResourceLoader.load_threaded_get` returns in TypeScript, or on first main-thread access. Until then, property queries return scene values or declared defaults.
- **Script fields can't shadow native base properties** such as `velocity` on `CharacterBody2D` (`tsc` reports TS2610).
- **Don't duplicate an `inspect()` default with a class field initializer.** Writing `speed = 5` beside `speed: inspect(120)` overrides the value on every instance while the inspector still displays `120` (Godot warns once).
- **Getters and setters intercept engine access.** `node.set("hp", 3)` and `Tween` tracks invoke JavaScript `get`/`set` accessors.
- **Missing script files** log `TypeScript: cannot open res://…` and load the node without a script, matching GDScript.
- **Full Unicode support** (`\p{L}` regexes, `normalize`, `Intl`, and locale-aware case) works on every platform.
- **Edit `.ts` files in VS Code or Zed,** since Godot's built-in script editor has no TypeScript completion.
- **Hot reload** recompiles modified scripts, while already-instantiated objects keep their previous class.
- **GDScript calling into TypeScript** is slower than GDScript calling GDScript ([performance.md](performance.md#single-operations)).

### On the web

- **Don't call Godot APIs at module top level.** The web page evaluates the prelude ([Set up a prelude and an import map](#set-up-a-prelude-and-an-import-map)) and preloaded start modules before the Godot engine starts.
- **Pre-evaluate scene scripts before loading scenes.** Because browser ES module imports are asynchronous while Godot loads scene scripts synchronously, an unevaluated script fails to load with an error naming the fix ([Evaluate modules before the scenes need them](#evaluate-modules-before-the-scenes-need-them)).
- **Runtime GC metrics differ.** `TypeScript.runtime_statistics()` tracks garbage collection pauses and queued object releases ([performance.md](performance.md#runtime-statistics)). On the web it reports `engine: "browser"`, omits `collections`, and populates `heap` only in browsers with `performance.memory`. `TypeScript.collect_garbage()` returns `false` unless the browser exposes a collector.

## Debug a script

Attach VS Code or Zed directly to V8's inspector for `.ts` breakpoints, stepping, variable inspection, console evaluation and profiling without source maps:

1. Launch the game with `--inspect` after `--` (or `--inspect-brk` to pause before the first script runs). It prints `Debugger listening on ws://127.0.0.1:9229/…`:

   ```sh
   godot --path . -- --inspect
   ```

2. Add this configuration to `.vscode/launch.json` (read by both VS Code and Zed). Keep `enableContentValidation: false` so the debugger matches V8's whitespace-stripped text to your `.ts` file on disk:

   ```json
   {
     "version": "0.2.0",
     "configurations": [
       {
         "name": "Godot TypeScript: attach",
         "type": "node",
         "request": "attach",
         "address": "127.0.0.1",
         "port": 9229,
         "continueOnAttach": true,
         "restart": true,
         "enableContentValidation": false,
         "skipFiles": ["<node_internals>/**", "**/godot-inspector-console.js"]
       }
     ]
   }
   ```

3. Set a breakpoint in your `.ts` file and trigger that code path in the game.

### More ways to debug

- **From the Godot editor,** add `-- --inspect` under Project Settings > Editor > Run > Main Run Args.
- **Chrome DevTools** discovers running games at `chrome://inspect`.
- **Godot's Debugger panel** catches uncaught JavaScript exceptions with full `.ts` stack traces in every build without `--inspect`.
- **`console.log`, `info` and `debug`** print to standard output, while `console.warn` and `console.error` route to Godot warnings and errors.
- **Security.** `--inspect` binds only to loopback addresses, and release builds ignore it unless `typescript/v8/debugger/allow_in_release` is `true`.
- **Godot's built-in script editor breakpoints** don't apply to TypeScript, and web exports use the browser's DevTools instead of `--inspect`.

## Check types

`tsc` checks your scripts against `addons/typescript/types/godot.d.ts` using the `tsconfig.json` in [game-setup.md](game-setup.md#type-check-the-games-scripts). Godot loads only `.ts` files allowed by your module settings ([game-setup.md](game-setup.md#leave-files-out-of-godot)) and ignores `.js` files.

During development, the runtime blanks type annotations with spaces so line and column numbers stay intact. Only erasable TypeScript syntax can be stripped this way, and `erasableSyntaxOnly` makes `tsc` reject non-erasable constructs:

```ts
// Each declaration below fails under erasableSyntaxOnly:

// Use a const object or string-literal union instead of enum:
enum Mood {
  Calm,
  Angry,
}
// Use a separate .ts module instead of namespace:
namespace Util {
  export const x = 1;
}
// Declare and assign fields explicitly instead of parameter properties:
class Walker {
  constructor(private speed: number) {}
}
```

- **Mark type-only imports with `type`** (`import { type ToolButtons } from "godot"`), or the import survives type stripping and fails at runtime.
- **`noImplicitOverride` catches callback typos** such as `override _proces()` by requiring `override` on every engine virtual method.
- **The runtime rejects non-erasable syntax too,** printing `TypeScript: res://enemies/walker.ts:2:1: TypeScript enum is not supported in strip-only mode`.
- **Exports ship pre-stripped JavaScript under each `.ts` path,** keeping `res://` paths, imports and stack traces identical between the editor and exported builds.

## Organize code in modules

Scripts are standard ES modules. Every relative or `res://` import must include its `.ts` extension (omitting the extension or importing `.js` fails with `an import names its .ts file`):

```ts
// game/enemy.ts, beside game/grid.ts
import { Node2D, script } from "godot";
import { cellOrigin } from "./grid.ts";
import Player from "res://game/player.ts";
import settings from "#game/settings"; // mapped in typescript/imports
```

- **`import()`** loads modules lazily and permits top-level `await` inside the dynamically loaded module.
- **`import.meta.url`** is the module's `res://` path natively and its HTTP URL on the web. **`import.meta.resolve(specifier)`** returns the `res://` path or URL that `specifier` resolves to from the current module, such as `import.meta.resolve("./workers/listener.worker.ts")` for `new Worker(...)`.
- **Bundle npm packages into a `.ts` file** your script imports, since the runtime does not resolve `node_modules/`.
- **Godot tracks static imports as resource dependencies** in `ResourceLoader.get_dependencies` and in the editor's deletion and dependency dialogs.

Godot loads every `.ts` file under `res://` unless `typescript/modules/include` or `typescript/modules/exclude` filters it out. To exclude tests, configs or Node-only files and mirror those patterns in `tsconfig.json`, see [game-setup.md](game-setup.md#leave-files-out-of-godot).

### Move files in the editor

Moving, renaming or duplicating `.ts` files or folders in Godot's FileSystem dock automatically rewrites static imports across the project:

- **All `.ts` and `.d.ts` files** (including excluded `.ts` files and moved files' relative imports, plus `import type`) update while preserving relative vs `res://` form and quote style.
- **`typescript/imports` entries** update their target paths in `project.godot` while callers keep their `#alias` specifiers, and duplicating a folder points the copies at each other.
- **`import.meta.resolve("…")` string literals** pointing to moved `.ts` or `.worker.ts` files update too.
- **Open script tabs** reload (prompting if unsaved). Dynamic `import()` calls and moves outside the editor (`git mv`) aren't rewritten.

### Evaluate modules before the scenes need them

Web exports cannot evaluate ES modules synchronously mid-scene-load. Pre-evaluate your script folders via `typescript/modules/evaluate_at_start`, or call `evaluate_ahead` from a boot scene as `examples/hello/main.ts` does:

```ts
import { evaluate_ahead, Node, script } from "godot";

export default class Main extends script(Node, {}) {
  override async _ready(): Promise<void> {
    const { failed } = await evaluate_ahead(["res://game/"]);
    for (const [path, message] of Object.entries(failed))
      console.error(`${path}: ${message}`);
    this.get_tree().change_scene_to_file("res://game/level.tscn");
  }
}
```

Native builds fall back to on-demand evaluation with a one-time warning. Outside an export, `evaluate_ahead` and `typescript/modules/evaluate_at_start` read the module list in `.godot/typescript/declarations.json`, so open the project in the editor or run `--write-declarations` after adding or renaming a script ([game-setup.md](game-setup.md#import-the-project-the-first-time)).

### Set up a prelude and an import map

Configure a startup prelude (for polyfills or globals) and bare-specifier aliases under `[typescript]` in `project.godot`:

```ini
[typescript]

prelude="res://scripts/prelude.ts"
imports={
"#game/settings": "res://scripts/settings.ts"
}
modules/evaluate_at_start=PackedStringArray("res://scripts/", "res://game/")
```

### Add a pack's modules

After mounting a downloadable `.pck` or `.zip` ([game-setup.md](game-setup.md#export-a-pack)), register and evaluate its scripts with `add_pack_modules`, passing the pack's export filename without extension:

```ts
import { add_pack_modules, Node, ProjectSettings, script } from "godot";

export default class LevelLoader extends script(Node, {}) {
  async open_level_2(): Promise<void> {
    if (!ProjectSettings.load_resource_pack("user://level-2.pck"))
      throw new Error("level-2.pck didn't mount");
    const { failed } = await add_pack_modules("level-2", {
      // URL of level-2.scripts/ from the web pack export (ignored on native platforms)
      scripts_url: "packs/level-2.scripts/",
    });
    for (const [path, message] of Object.entries(failed))
      console.error(`${path}: ${message}`);
    this.get_tree().change_scene_to_file("res://levels/level-2/level.tscn");
  }
}
```

`add_pack_modules` merges the pack's declarations, evaluates its modules, and returns `{ evaluated, failed }`. Pack modules share live state with main-build modules they import.

- **Validation.** The call rejects without adding anything if the pack isn't mounted or if its main-module fingerprints don't match the running game ([game-setup.md](game-setup.md#when-the-game-refuses-a-pack)).
- **Web requirements.** Web builds require `scripts_url` (relative to the page or absolute), and dynamic `import()` of a pack module on the web must use a relative path rather than `res://`.
- **Worker modules in a pack** aren't evaluated when the pack mounts. Each one runs when you start it with `new Worker(...)`, loading on the web from `<pack>.workers/` beside `scripts_url` (or from `workers_url` if you pass it).

## Run code in a worker

Heavy math, procedural generation, parsing, or network streaming in a scene script blocks the main thread and drops frames. Put background work in a `*.worker.ts` file instead, and run it on another thread with `new Worker(...)`.

First, write the worker in `game/workers/listener.worker.ts`:

```ts
// game/workers/listener.worker.ts
import { loudness } from "./audio-math.ts"; // pure TypeScript helper (no "godot" import)

self.onmessage = (event: MessageEvent<{ samples: ArrayBuffer }>) => {
  postMessage(loudness(new Float32Array(event.data.samples)));
};
```

Then start it from your scene script and exchange messages:

```ts
// game/listener.ts
import { Node, script, Worker } from "godot";

export default class Listener extends script(Node, {}) {
  worker: Worker | null = null;

  override _ready(): void {
    const worker = new Worker(import.meta.resolve("./workers/listener.worker.ts"));
    worker.onmessage = (event) => console.log(`loudness ${event.data}`);
    worker.onerror = (event) => {
      event.preventDefault(); // handled here, so Godot doesn't also log an engine error
      console.warn(`${event.filename}:${event.lineno}: ${event.message}`);
    };
    const samples = new Float32Array(16_000);
    // Transferring samples.buffer moves its bytes without copying and empties samples here.
    worker.postMessage({ samples: samples.buffer }, [samples.buffer]);
    this.worker = worker;
  }

  override _exit_tree(): void {
    this.worker?.terminate(); // stops the worker immediately, even inside a loop
  }
}
```

To type-check worker files, exclude `**/*.worker.ts` from your root `tsconfig.json` and give `game/workers/` a separate `tsconfig.json` that includes `addons/typescript/types/godot-worker.d.ts` ([game-setup.md](game-setup.md#type-check-worker-modules)).

- **Name worker entry files `*.worker.ts`.** Godot won't attach them to nodes or evaluate them at startup, and other modules can't `import` them. Pass `import.meta.resolve("./workers/listener.worker.ts")` to `new Worker(...)` so it resolves to a `res://` path natively and a URL on the web.
- **Workers can't import `"godot"`.** Engine objects live only on the main thread, so send plain data in messages instead. If a worker or anything it imports reaches `"godot"` (or another `.worker.ts` file), `new Worker(...)` throws a `TypeError` naming the import chain, and exports fail.
- **Use static `import` inside workers.** Workers can import `.ts` helpers by relative path, `res://` path, or `typescript/imports` alias, and get an isolated copy of each module. Native workers reject dynamic `import()`. Browser workers support `import()`, but web exports copy only static imports into `workers/`. To use an npm package, bundle it into your `.worker.ts` file.
- **`postMessage` copies values unless you transfer them.** Messages use structured clone, throwing `DataCloneError` for functions or (natively) Godot objects. Pass `[buffer]` or `{ transfer: [buffer] }` to move `ArrayBuffer`s without copying. Web builds can also transfer a `MessagePort` ([game-setup.md](game-setup.md#share-memory-from-another-extension)), while native builds throw `DataCloneError` for ports.
- **Native worker messages arrive at the end of each frame,** like code after `await`. On the web, messages arrive whenever the browser dispatches them.
- **Uncaught errors and unhandled rejections reach `worker.onerror`** with `.ts` filename, line, and stack trace. Call `event.preventDefault()` if you handle the error yourself, or Godot also logs an engine error and breaks in the editor's Debugger panel. Inside the worker, returning `true` from `self.onerror` (or calling `preventDefault()` in an `"error"` listener) keeps an uncaught exception local to the worker.
- **`self.close()` stops the worker after the current task.** `worker.terminate()` interrupts JavaScript immediately and discards undelivered messages.
- **`--inspect` debugs the main thread only.** Breakpoints don't pause native workers, though uncaught worker errors still appear in Godot's Debugger panel.

### What a worker has

Workers include standard JavaScript built-ins (including `Intl`) plus these globals:

| Global | What it provides |
| --- | --- |
| `self`, `postMessage`, `onmessage`, `onerror`, `addEventListener`, `removeEventListener`, `close` | messaging, error handling, and lifecycle inside the worker |
| `setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`, `queueMicrotask`, `performance` | timers, microtasks, `performance.now()`, and `performance.timeOrigin` |
| `console` | `log`, `info`, and `debug` print to Godot output (`adb logcat` on Android), while `warn` and `error` push Godot warnings and errors |
| `atob`, `btoa`, `Blob`, `TextEncoder`, `TextDecoder` | base64, binary blobs, and UTF-8 encoding and decoding |
| `WebSocket` | browser-compatible WebSocket client ([Open a WebSocket in a worker](#open-a-websocket-in-a-worker)) |
| `self.openSharedMemory` | zero-copy `SharedArrayBuffer` shared with a native GDExtension ([Share memory with another extension](#share-memory-with-another-extension)) |

### Open a WebSocket in a worker

Workers provide a browser-compatible `WebSocket` global so you can stream audio or game traffic off the main thread with the same code on native platforms and the web:

```ts
// game/workers/speech.worker.ts
self.onmessage = (event: MessageEvent<{ token: string }>) => {
  const socket = new WebSocket("wss://speech.example.com/listen", ["json.v1"]);
  socket.binaryType = "arraybuffer"; // receive binary frames as ArrayBuffers instead of Blobs
  socket.onopen = () => socket.send(JSON.stringify({ token: event.data.token }));
  socket.onmessage = (message) => {
    if (message.data instanceof ArrayBuffer) postMessage(message.data, [message.data]);
  };
  socket.onclose = (closed) => postMessage({ code: closed.code, clean: closed.wasClean });
};
```

- **Messages have no fixed size cap.** `send` accepts strings, `ArrayBuffer`s, typed arrays, and `Blob`s of any size, and `bufferedAmount` tracks bytes not yet written to the connection. Natively, an incoming message too large to allocate or hold in a V8 string or `ArrayBuffer` closes the socket with code `1009`.
- **Final server messages arrive before `onclose`.** Messages sent right before a server's close frame reach `onmessage` first, followed by a clean `onclose` (`wasClean: true`) with the server's code and reason. If a connection fails or drops without a close frame (or a close handshake times out after 5 s, or `close()` runs while still connecting), `onerror` fires before an unclean `onclose` with code `1006`.
- **Idle workers stop polling once sockets close.** Native workers poll every 5 ms while any socket is connecting, open, or closing, and sleep without polling otherwise ([performance.md](performance.md#workers)).
- **Call `self.close()` to close sockets cleanly on exit.** `self.close()` sends close code `1001` and waits up to 250 ms for open sockets to finish their close handshakes, whereas `worker.terminate()` drops connections immediately.
- **Trust a local `wss:` test server in debug builds** by setting `TYPESCRIPT_WORKER_TEST_CA_PEM` to its PEM certificate authority. Release builds ignore that variable and trust only Godot's default CA bundle.

### Share memory with another extension

If your game includes a native C or C++ GDExtension (such as real-time audio capture or DSP), it can publish a named memory region that a worker maps directly as a `SharedArrayBuffer`, with no copy and no main-thread hop ([game-setup.md](game-setup.md#share-memory-from-another-extension)):

```ts
// game/workers/audio.worker.ts
const region = self.openSharedMemory?.("speech-audio"); // undefined on the web
if (region !== undefined) {
  const counters = new Int32Array(region.buffer, 0, 16);
  region.onnotify = () => {
    const written = Atomics.load(counters, 0); // frames the C++ extension wrote
    Atomics.store(counters, 1, written); // frames this worker consumed
    region.notify(); // calls the extension's on_worker_notify on this thread
  };
}
```

- **Access it as `self.openSharedMemory`.** Shared regions exist only in native builds (`undefined` on the web), so `godot-worker.d.ts` declares `openSharedMemory` as an optional property on `self`, and a bare `openSharedMemory` call fails `tsc`. Calling `self.openSharedMemory(name)` throws a `TypeError` when no open region has that name.
- **Coordinate reads and writes on `region.buffer` with `Atomics`,** since the worker and the C++ extension access the same memory concurrently.
- **`region.onnotify` coalesces native notifications.** One or more `notify_shared_region` calls wake the worker and run `onnotify` once as a task (after any `postMessage` deliveries in the same turn). Do not wait on C++ writes with `Atomics.waitAsync`: native stores and `notify_shared_region` do not wake V8's internal `Atomics` waiter list, though `Atomics.notify` from another worker isolate does.
- **`region.notify()` invokes the extension's `on_worker_notify` synchronously** on the worker thread, and does nothing after the extension closes the region.
- **`region.close()` stops `onnotify` and frees the mapping slot.** Calling `close()` twice is safe, and `region.buffer` stays valid memory while the worker holds references to it.
- **A region allows up to 16 concurrent mappings** across all workers. A 17th `openSharedMemory` call throws a `TypeError` naming the limit until a mapping calls `close()` or its worker exits.

### Trace a worker

Pass `--verbose` to Godot to log worker startups, WebSocket transitions, and shared-region mappings:

```text
TypeScript: shared region 64 'speech-audio' created, 330240 bytes
TypeScript: worker 1 started res://game/workers/speech.worker.ts (1 module read in 0.21 ms)
TypeScript: worker 1 WebSocket 1 connecting to wss://speech.example.com/listen
TypeScript: worker 1 WebSocket 1 connecting to 203.0.113.7 port 443
TypeScript: worker 1 WebSocket 1 securing the connection to speech.example.com
TypeScript: worker 1 WebSocket 1 asking speech.example.com to upgrade /listen
TypeScript: worker 1 WebSocket 1 open, with protocol json.v1
TypeScript: worker 1 mapped shared region 64 'speech-audio', 330240 bytes
TypeScript: shared region 64 'speech-audio' closed, its memory kept while 1 worker maps it
TypeScript: worker 1 WebSocket 1 closing with 1001, with its worker
TypeScript: worker 1 WebSocket 1 closed with its worker
TypeScript: worker 1 unmapped shared region 64 'speech-audio', with its worker
TypeScript: worker 1 (res://game/workers/speech.worker.ts) closed itself
```

- **Keep tokens out of WebSocket URLs and subprotocol names** if you collect `--verbose` logs, because `--verbose` prints both verbatim (send credentials in a message after `onopen`, as in the example above).
- **Socket close lines show the close code and failure reason,** such as `closed with 1000` or `closed with 1006, failed: the connection ended with no close frame`.
- **Lines ending `, with its worker` trace worker-exit cleanup.** `self.close()` logs `closing with 1001, with its worker` and `closed with its worker`, whereas `worker.terminate()` logs `terminated` and `dropped unclosed with its worker`.
- **Shared-region IDs start at 64 and never repeat,** so a recreated region always logs a new ID.
- **`TypeScript.runtime_statistics().workers`** exposes live counts of workers, sockets, shared regions, and queued main-thread events ([performance.md](performance.md#runtime-statistics)).

## Write an editor plugin

Point `addons/<name>/plugin.cfg` at a `tool: true` script extending `EditorPlugin`:

```ini
; addons/my_plugin/plugin.cfg
[plugin]

name="My plugin"
description="Prints the open scene's path."
author="me"
version="1.0"
script="plugin.ts"
```

```ts
// addons/my_plugin/plugin.ts
import { EditorInterface, EditorPlugin, script } from "godot";

const ITEM = "Print the open scene's path";

export default class MyPlugin extends script(EditorPlugin, {}, { tool: true }) {
  override _enter_tree(): void {
    this.add_tool_menu_item(ITEM, () => {
      const scene = EditorInterface.get_edited_scene_root()?.get_scene_file_path();
      console.log(scene ?? "no scene is open");
    });
  }

  override _exit_tree(): void {
    this.remove_tool_menu_item(ITEM);
  }
}
```

Give the plugin folder a dedicated `tsconfig.json` with `godot-editor.d.ts` ([game-setup.md](game-setup.md#type-check-an-editor-plugin)), and include its folder if you narrow `typescript/modules/include` ([game-setup.md](game-setup.md#list-your-editor-plugins-folders)).

### Write an export plugin

To customize exports, put an `EditorExportPlugin` subclass (`tool: true`) in a separate `.ts` file and register it from your `EditorPlugin`:

```ts
// addons/my_plugin/export-plugin.ts
import { EditorExportPlugin, script } from "godot";

export default class MyExportPlugin extends script(EditorExportPlugin, {}, { tool: true }) {
  override _get_name(): string {
    return "MyExportPlugin";
  }

  override _export_begin(
    _features: string[],
    _is_debug: boolean,
    path: string,
    _flags: number,
  ): void {
    console.log(`exporting "${this.get_export_preset()?.get_preset_name()}" to ${path}`);
  }
}
```

```ts
// addons/my_plugin/plugin.ts
import { EditorPlugin, script } from "godot";
import MyExportPlugin from "./export-plugin.ts";

export default class MyPlugin extends script(EditorPlugin, {}, { tool: true }) {
  exportPlugin: MyExportPlugin | null = null;

  override _enter_tree(): void {
    this.exportPlugin = new MyExportPlugin();
    this.add_export_plugin(this.exportPlugin);
  }

  override _exit_tree(): void {
    if (this.exportPlugin !== null) this.remove_export_plugin(this.exportPlugin);
    this.exportPlugin = null;
  }
}
```

Every class extending a Godot class must be a file's default export, `tool: true` is required for Godot to instantiate it in the editor, and `override` is required on `_get_name()` and export hooks under `noImplicitOverride`.

### Editor values in a game

Exported games omit editor classes, so runtime accesses fail with explicit errors instead of null dereferences:

- **`new` on an editor class** throws `TypeError: EditorPlugin could not be constructed`, and **`instanceof`** returns `false`.
- **`EditorInterface` and `GDScriptLanguageProtocol` are stand-ins.** Any property access throws `TypeError: EditorInterface exists only in the editor`, while `===` comparisons and `console.log` remain safe.

## Project settings

All settings live under `[typescript]` in `project.godot` (in Godot's Project Settings UI, enable Advanced Settings and add the full key name such as `typescript/modules/exclude` first):

| Setting | Default | What it does |
| --- | --- | --- |
| `prelude` | none | script evaluated before any other script |
| `imports` | none | bare-specifier import map (`{ "#alias": "res://..." }`) |
| `modules/include` | `res://` | glob patterns selecting `.ts` files Godot loads ([game-setup.md](game-setup.md#leave-files-out-of-godot)) |
| `modules/exclude` | none | glob patterns excluding `.ts` files even when matched by `include` |
| `modules/evaluate_at_start` | none | folders (ending in `/`) or files pre-evaluated when JavaScript starts |
| `modules/expected_to_fail` | none | modules expected to throw during evaluation so exports don't fail on them |
| `release_budget_ms` | `2` | per-frame time budget (ms) for releasing collected wrappers' engine objects |
| `v8/young_generation_mb` | `8` | V8 semi-space size (smaller gives shorter, more frequent scavenges) |
| `v8/flags` | none | startup flags passed to V8, such as `--trace-gc-nvp` |
| `v8/code_cache` | `true` | caches V8's compiled `godot` module on disk for faster subsequent starts |
| `v8/debugger/allow_in_release` | `false` | permits `--inspect` in release builds |

See [performance.md](performance.md#tuning) before adjusting GC settings, and [performance.md](performance.md#runtime-statistics) for `TypeScript.runtime_statistics()` and `TypeScript.collect_garbage()`.
