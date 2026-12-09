# Writing scripts in TypeScript

This guide assumes you know TypeScript and are mostly familiar with Godot's GDScript.

A TypeScript script works much like a GDScript one: one class per file, the same callbacks such as `_ready` and `_process`, the same nodes and signals. Most of what changes is syntax, plus a few behaviours, such as value types like `Vector2`, whose fields you change through `edit()` rather than in place.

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
| `@export`, `signal`, `@onready` | `extends script(Node2D, { … })`, whose declarations become typed fields |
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
| `Object`, `Object.CONNECT_ONE_SHOT` | `GodotObject`, `GodotObject.CONNECT_ONE_SHOT` (JavaScript has its own `Object`) |
| `print("hp ", hp)` | ``console.log(`hp ${hp}`)``, or `print("hp ", hp)` |
| `load("res://level.tscn")` | `ResourceLoader.load("res://level.tscn")` |
| `Input.is_action_pressed("ui_left")` | `Input.is_action_pressed("ui_left")`, with `Input` imported from `"godot"` like a class |
| `texture.width = 32` | `texture.width = 32`, since an engine object's properties are fields |

Everything Godot has comes from the `godot` module. That's every class, singleton, enum, constant and utility function, typed from Godot's API. `new Label()` creates an engine object. `new Player()` creates a `Node2D` with the script attached, as a scene does.

Name your files in kebab-case, such as `player-ship.ts`, as Godot's attach-script dialog does. Godot writes a `.uid` file beside each script. Commit it.

## Declare what the inspector shows

A script declares its inspector properties, signals and onready nodes in `script(Base, declarations, flags?)`. TypeScript gives each declaration its field and type. Godot reads the declarations without making an instance.

```ts
import {
  Environment,
  inspect,
  inspect_enum,
  inspect_range,
  int,
  Marker2D,
  Node2D,
  PackedScene,
  script,
  array,
  enumerated,
} from "godot";

export default class Spawner extends script(Node2D, {
  speed: inspect(2.5), // @export var speed := 2.5
  count: inspect(int(3)), // @export var count: int = 3
  enemy: inspect(PackedScene), // a resource picker, PackedScene | null
  icon: inspect(PackedScene, { default: "res://enemies/bat.tscn" }), // loaded once, shared by every instance
  spawn_points: inspect(array(Marker2D)), // Array[Marker2D]
  sky: inspect(enumerated(Environment.BGMode)), // an engine enum's names
  ratio: inspect_range(0, 1, 0.05, { default: 0.5 }), // @export_range(0, 1, 0.05)
  gait: inspect_enum("walk", "run"), // typed 'walk' | 'run'
}) {
  override _ready(): void {
    if (this.enemy !== null) this.add_child(this.enemy.instantiate());
  }
}
```

- **The default gives the type.** A number is a `float`, a string a `String`, and a value such as `Vector2.ZERO` its own type. `int(3)` makes an `int`. `int` marks the value for the inspector, and isn't a cast.
- **Every `inspect_*` takes its GDScript annotation's arguments in order,** then an optional `{ default }`. Without one, the default is the type's zero.
- **Defaults are in place before your field initialisers run,** so `doubled = this.speed * 2` reads the declared value. A scene's saved values arrive after construction.
- **A resource default is a path,** `res://` or `uid://`. An engine object such as `new Curve()` is refused as a default. Make it in the constructor instead.

### Signals

```ts
import { float, Node2D, script, signal, string } from "godot";

export default class Target extends script(Node2D, {
  // each argument is [name, type], and a bare name is a Variant
  hit: signal(["damage", float], ["by", Node2D], ["note", string], "extra"),
}) {
  take(damage: number, by: Node2D): void {
    this.hit.emit(damage, by, "ouch", 3);
  }
}
```

An argument's type is `int`, `float`, `string` or `bool` (each imported from `"godot"`), a value type or a class. The field holds the signal, typed with its arguments. Assigning to the field throws.

### Nodes at `_ready`

```ts
import { Label, Node, onready, script } from "godot";

export default class Hud extends script(Node, {
  score: onready("Score", Label),
}) {
  override _ready(): void {
    this.score.text = "0";
  }
}
```

`onready(path, Class)` sets the field just before `_ready`. It reports an error when no `Class` is at the path.

`Class` may be an engine class or another script's default export. A script types the field as that script, with its signals and methods:

```ts
import { Node, onready, script } from "godot";
import Target from "./target.ts";

export default class Scoreboard extends script(Node, {
  target: onready("../Target", Target),
}) {
  override _ready(): void {
    this.target.hit.connect((damage, by, note) =>
      console.log(`${by.name} hit for ${damage}: ${note}`),
    );
  }
}
```

`this.get_node("../Target", Target)` takes a script's class the same way.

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

Each group holds exactly the declarations you give it, as GDScript's `@export_group` holds the fields after it.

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

`tool: true` runs the script in the editor, and `icon` is its icon there. `abstract: true` stops Godot attaching it.

`press` names a method written in the class body. Godot calls it by name, so an arrow-function field doesn't work.

#### Reach the editor from a tool script

A tool script runs in the editor and in the game, so it reaches the editor through `this.editor_interface`. That's the `EditorInterface` singleton in the editor, and `null` in a game, including one you run from the editor.

```ts
import { Node2D, script } from "godot";

export default class SpawnPoint extends script(Node2D, {}, { tool: true }) {
  override _ready(): void {
    // in the editor, select this node; in a game, do nothing
    this.editor_interface?.get_selection()?.add_node(this);
    // error: Object is possibly 'null'
    this.editor_interface.get_editor_scale();
  }
}
```

- **TypeScript checks the guard.** It types `editor_interface` as `EditorInterfaceClass | null`, so forgetting `?.` or a `null` check fails `tsc`.
- **A game file can't import `EditorInterface` as a value.** `tsc` rejects it, and `this.editor_interface` is the safe way in.
- **Write `tool: true` as a literal in `script()`'s flags.** That's how the types see it. A subclass of a tool script has `editor_interface` too, and a script without `tool: true` has none.

Each kind of file sees the editor differently:

| File | Runs in | What it sees of the editor |
| --- | --- | --- |
| an editor plugin, in `addons/<name>/` with its own `tsconfig.json` | the editor | every editor class and singleton, as values ([Write an editor plugin](#write-an-editor-plugin)) |
| a tool script, `tool: true` | the editor and the game | `this.editor_interface`, which may be `null` |
| any other script | the game | editor classes as types only, through `import type` |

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

`static rpc` is GDScript's `@rpc`, per method. A subclass's `static rpc` and `static buttons` add to its base class's.

### Every GDScript annotation

Each `name:` below goes in `script()`'s declarations. GDScript's `@export` is `inspect` here, because JavaScript reserves `export`.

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
| `@export_flags_2d_render` and the other layer flags | `inspect_flags_2d_render()` and the rest, the same names |
| `@export_storage var saved: int = 4` | `saved: inspect_storage({ default: int(4) })` |
| `@export_custom(PROPERTY_HINT_PASSWORD, "")` | `inspect_custom(PROPERTY_HINT_PASSWORD, "", { default: "" })` |
| `@export_tool_button("Shout", "Play")` | `static buttons = { … } satisfies ToolButtons<…>` |
| `@export_category`, `@export_group`, `@export_subgroup` | `...category()`, `...group()`, `...subgroup()` around the fields |
| `signal hit(damage: float, note)` | `hit: signal(["damage", float], "note")` |
| `@onready var label: Label = $Label` | `label: onready("Label", Label)` |
| `@tool`, `@icon("res://icon.svg")` | `script(Base, { … }, { tool: true, icon: "res://icon.svg" })` |
| `@abstract class_name Shape` | `script(Base, { … }, { abstract: true })` |
| `@rpc("any_peer", "call_local")` | `static rpc = { … } satisfies Rpcs<…>` |
| `@static_unload` | nothing, since a module's statics live as long as the module |
| `@warning_ignore("unused_variable")` | `// @ts-expect-error` above the line |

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
  // edit() changes a property's fields: it reads position once and writes it once.
  edit(node).position((p) => {
    p.x += 10;
    p.y = 0;
  });
  // with() returns a copy with the fields you name changed.
  const moved = node.position.with({ x: 0 });

  // Arrays, dictionaries and packed arrays are JavaScript's own.
  node.set_meta("path", [moved, Vector2.ZERO]);
  node.set_meta("stats", { hp: 3, name: "bat" });
  node.set_meta("bytes", new Uint8Array([1, 2, 3]));

  // An engine object's properties are fields; a PackedColorArray is a Color[].
  const gradient = new Gradient();
  gradient.colors = [Color.ORANGE, Color.RED];

  // A Callable is a function.
  const done = () => console.log("gone");
  node.tree_exited.connect(done, GodotObject.CONNECT_ONE_SHOT);

  // Object ids and resource UIDs are exact bigints.
  const id: bigint = node.get_instance_id();
  const uid: bigint = ResourceUID.text_to_id("uid://4q2r3kxk2tnn");

  // A result that is null only on a mistake is non-null, and throws instead.
  const tree = node.get_tree(); // throws outside a scene tree
  const maybe: Node | null = node.get_node_or_null("Missing");
  console.log(id, uid, tree.current_scene, maybe);
}
```

- **`edit()` reads the property once and writes it once,** however many fields the block changes. It writes nothing when no field changed, or when the block throws.
- **`edit()` refuses a property it can't write back,** such as a getter with no setter, before the block runs. It throws a `TypeError` that names the class and the property, with the same text on every platform.
- **`edit()` and `with()` take any field you can read,** such as a `Rect2`'s `end`, a `Color`'s `h` and `r8`, or a `Transform2D`'s `origin.x`. They set them in the order you write them, as GDScript's assignments would. An integer type truncates each number you assign, as GDScript does.
- **Inside the block, the property still has its old value.** The block changes a copy, which `edit()` writes back when the block returns.
- **Change the parameter's fields, don't destructure them.** `({ x }) => { x += 1; }` changes a local copy of the number, and nothing is written.
- **A stored field costs what the line by hand costs.** On an Apple M5 Max, `edit(node).position(…)` took within 1 ns of `node.position = node.position.add(…)`, and four edits in one function within 2 ns of the four lines by hand.
- **A derived or nested field costs more.** A `Color`'s `h` costs what `with({ h })` costs, about 210 ns there. A nested field such as `t.origin.x` took 320 ns against 210 ns by hand. Edit `position` rather than `transform.origin`.
- **Use the function's parameters, `this` and fields in the block.** A block that uses a local variable costs about 3 ns and 96 bytes more an edit, which the garbage collector collects later. In a hot loop, compute the value inside the block instead.
- **A block inside a block edits two properties that need each other,** such as `velocity` inside `position`. It took what the same math in local variables took (56 ns on the M5 Max).
- **A property edited inside its own block loses the inner change,** since the outer block writes last.
- **Pick the form by what changes.**
  - **A whole value:** assign the result of its methods. `this.position = this.position.add(this.velocity.multiply(delta))` costs what the same line by hand costs, and allocates nothing.
  - **Some of its fields:** `edit()`.
  - **A changed copy inside an expression:** `with()`, such as `target.with({ y: 0 })`.
- **Godot's node helpers move a node** without writing its property twice. Use `translate()`, `rotate()` and `global_translate()`.

### What each type becomes

| Godot | TypeScript |
| --- | --- |
| `int`, `float` | `number`, though an `int` past 2^53 comes back as a `bigint` |
| object ids, resource UIDs | `bigint`, exact |
| `String`, `StringName`, `NodePath` | `string` |
| `Vector2`, `Color`, `Transform3D` and the other value types | immutable objects with Godot's methods and constants |
| `Array` | an array |
| `Dictionary` | an object, or a `Map` when a key isn't a string |
| `PackedFloat32Array`, `PackedByteArray` and the other number arrays | typed arrays (`Float32Array`, `Uint8Array`), and `PackedInt64Array` is a `BigInt64Array` |
| `PackedStringArray`, `PackedVector2Array`, `PackedColorArray` and the other value arrays | an array of the value type, such as `string[]`, `Vector2[]` or `Color[]` |
| `Callable` | a function |
| a freed object | an object whose use throws a `TypeError` |
| a Godot enum | a TypeScript enum, `Environment.BGMode.BG_SKY`, or GDScript's name, `Environment.BG_SKY` |

- **Mistakes throw instead of returning `null`.** `create_tween()`, `get_tree()` in a scene tree and `get_node(path)` throw where GDScript would print an error and go on with `null`. Use `get_node_or_null(path)` for a node that may be missing.
- **Mixing enums is a type error.** Passing `HORIZONTAL_ALIGNMENT_CENTER` where a `VerticalAlignment` belongs fails to type-check.
- **A `RefCounted` object is freed** once neither JavaScript nor the engine holds it. Calling `free()` on one throws.

## Use signals and await

```ts
import { Area2D, GodotObject, Node2D, script, Timer, to_signal } from "godot";

export default class Trap extends script(Area2D, {}) {
  override async _ready(): Promise<void> {
    this.body_entered.connect((body) => this.spring(body)); // body is typed Node2D
    const [body] = await to_signal(this.body_entered); // waits once, resolves with the arguments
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

- **Signals are typed properties.** `connect`, `disconnect`, `is_connected`, `emit` and `get_connections` check the handler's arguments.
- **`to_signal(signal)` waits once.** It resolves with the signal's arguments as an array.
- **Code after an `await` runs at the end of the frame,** after every node's `_process`, on every platform. What it changes is drawn in the next frame.
- **A handler can keep a timer or Tween alive.** The engine holds a connected function where the garbage collector can't see it. Say the emitter is `RefCounted` (a `SceneTreeTimer`, a `Tween`, a `Resource`) and the function reaches it. Then neither is freed while the function stays connected. Connect it with `GodotObject.CONNECT_ONE_SHOT`, or `disconnect` it when you're done. `to_signal` does this for you. Nodes are unaffected.

## Organize code in modules

Scripts are ES modules. An import names its `.ts` file, as Node and the browser require. An import without an extension, or of a `.js`, fails with `an import names its .ts file`.

```ts
// fragment: game/enemy.ts, beside game/grid.ts
import { Node2D, script } from "godot";
import { cellOrigin } from "./grid.ts";
import Player from "res://game/player.ts";
import settings from "#game/settings";
```

- **Bare names** such as `#game/settings` go through the project's import map, `typescript/imports`.
- **`import()`** loads a module later, and that module may use top-level `await`.
- **`import.meta.url`** is the script's `res://` path natively, and its page URL on the web.
- **npm packages** are bundled into the script that uses them, since the extension has no `node_modules` resolution.
- **Godot sees a script's static imports as its dependencies.** `ResourceLoader.get_dependencies` lists them, and so do the editor's dependency views, such as the warning when you delete a file another script imports.

### Leave tests and configs out of Godot

A package often keeps its tests, configs and Node-only code beside its source. Godot loads every `.ts` by default, and a web export fails on any of them that throws as it's evaluated. Leave them out with `typescript/modules/exclude`:

```ini
[typescript]

; read like tsconfig.json's exclude
modules/exclude=PackedStringArray("**/*.test.ts", "**/*.config.ts", "**/__fixtures__/", "**/node_modules/")
```

Godot loads a `.ts` when a pattern in `typescript/modules/include` names it and none in `typescript/modules/exclude` does. `include` is `res://` by default, which names every file.

The patterns read as `tsconfig.json`'s `exclude` reads them, so you can copy the same lines into both ([game-setup.md](game-setup.md#type-check-the-games-scripts)):

| Pattern | Names | Doesn't name |
| --- | --- | --- |
| `*.test.ts` | `res://cast.test.ts` | `res://lib/cast.test.ts` |
| `**/*.test.ts` | `res://cast.test.ts`, `res://lib/deep/cast.test.ts` | `res://lib/cast.ts` |
| `lib/*/src/*.ts` | `res://lib/pkg/src/cast.ts` | `res://lib/pkg/src/deep/cast.ts` |
| `lib/c?st.ts` | `res://lib/cast.ts` | `res://lib/coast.ts` |
| `**/__fixtures__/` | `res://lib/__fixtures__/nested/data.ts` | `res://lib/fixtures.ts` |
| `res://lib/pkg/scripts` | `res://lib/pkg/scripts/tool.ts` | `res://lib/pkg/scripts.ts` |

- `res://` at the start is optional, and `res://` alone names every file.
- A pattern ending in `/` names only folders.
- Case matters, as it does in an export's pack and on Linux and Android.

Godot ignores a file the settings leave out. You can't attach it, import it or export it. Importing it fails, naming the setting and the pattern:

```text
import './math.test.ts': res://lib/math.test.ts is not a script: typescript/modules/exclude leaves it out ("**/*.test.ts")
```

- **On the web,** the page's import map has no entry for the file. So the import fails with the browser's own message, which names the file but not the setting.
- **Godot's new-script dialog** refuses an excluded name, with the same reason.
- **The editor follows a change at once,** with no restart. That holds for every `typescript/modules/` setting and for `typescript/imports`. A file you exclude loses its type, and one you include again gets it back. A module the editor already evaluated keeps its old imports until the editor restarts.
- **A `.uid` written before you excluded its file** stays, and the editor warns about it ([game-setup.md](game-setup.md#leave-files-out-of-godot)).
- **An editor plugin's folder must be in `include`.** Otherwise Godot can't load the `.ts` its `plugin.cfg` names, and the editor warns, naming the folder to add ([game-setup.md](game-setup.md#list-your-editor-plugins-folders)).

### Move files in the editor

When you move or rename a `.ts`, or a folder holding some, in Godot's FileSystem dock, the editor rewrites the imports that named it. So they keep working.

- **Every `.ts` that imported a moved file is rewritten.** That includes excluded `.ts` files, `.d.ts` files, and the moved files' own relative imports.
- **Each import keeps its form.** A `res://` path stays a `res://` path, a relative one stays relative, and its quotes stay. `import type` is rewritten too.
- **A `typescript/imports` name stays as written.** Its value moves with the file instead, and the editor saves `project.godot`.
- **Duplicating a folder** gives you copies that import each other, not the originals.
- **An open script tab reloads** with the rewritten text. A tab with unsaved edits gets Godot's dialog asking whether to reload.
- **`import()` isn't rewritten.** Fix a dynamic import of a moved file by hand.
- **A move outside the editor,** such as `git mv`, rewrites nothing.

### Evaluate modules before the scenes need them

A web export can't evaluate a module at the moment Godot asks for a script. So evaluate your game's modules before its scenes need them. List their folders in `typescript/modules/evaluate_at_start`, or evaluate them from a start scene, as `examples/hello/main.ts` does:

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

A native run evaluates a module on demand instead, and warns once.

### Add a pack's modules

A pack's scripts run once your game has added its modules ([game-setup.md](game-setup.md#export-a-pack) says how to export one). Mount the pack, then call `add_pack_modules` with the pack's name, the `.pck`'s name without its extension:

```ts
import { add_pack_modules, Node, ProjectSettings, script } from "godot";

export default class LevelLoader extends script(Node, {}) {
  async open_level_2(): Promise<void> {
    // the game downloaded level-2.pck into user:// first
    if (!ProjectSettings.load_resource_pack("user://level-2.pck"))
      throw new Error("level-2.pck didn't mount");
    const { failed } = await add_pack_modules("level-2", {
      // where the pack's web export put level-2.scripts/, relative to the page; unused natively
      scripts_url: "packs/level-2.scripts/",
    });
    for (const [path, message] of Object.entries(failed))
      console.error(`${path}: ${message}`);
    this.get_tree().change_scene_to_file("res://levels/level-2/level.tscn");
  }
}
```

`add_pack_modules` makes the pack's scripts loadable, then evaluates its modules as `evaluate_ahead` does, and resolves with the same `{ evaluated, failed }`. After it, the pack's scenes load, in the background too, and a later `evaluate_ahead` covers the pack's modules.

- **A pack module that imports a game module gets the game's instance,** with its state.
- **It rejects, adding nothing,** when the pack was exported against other game modules than the running game's, naming each one ([game-setup.md](game-setup.md#when-the-game-refuses-a-pack)). It also rejects when no pack of that name is mounted, naming the packs that are.
- **On the web it needs `scripts_url`,** the URL of the `<pack>.scripts/` folder the pack's web export wrote. It may be absolute or relative to the page. Without it, the call rejects before it adds anything.
- **On the web, `import()` of a pack module by a `res://` path fails,** since the main build's import map doesn't name it. A pack module's static imports, and its `import()` of a relative path, work on every platform.

### Keep the module list up to date

`evaluate_ahead` and `typescript/modules/evaluate_at_start` pick modules from the module list, in `res://.godot/typescript/declarations.json`. After you add or rename a script, open the project in the editor, or write the list from the project's folder:

```sh
godot --headless --editor --path . -- --write-declarations
```

Until then, the list lacks the new script, and a run warns that it `was evaluated when Godot first needed it`. When the script's folder is in `typescript/modules/evaluate_at_start`, the warning also says why:

```text
The module list in res://.godot/typescript/declarations.json is out of date: open the project in the editor, or run godot --headless --editor --path <project> -- --write-declarations
```

An export doesn't use this list. It keeps its own record of the modules it ships, so its list can't go out of date.

### Set up a prelude and an import map

A prelude runs before any other script. Use it for globals every script expects. Here are the settings, in `project.godot`:

```ini
[typescript]

; runs before any other script
prelude="res://scripts/prelude.ts"
; the import map for bare names
imports={
"#game/settings": "res://scripts/settings.ts"
}
modules/evaluate_at_start=PackedStringArray("res://scripts/", "res://game/")
```

## Check types

`tsc` checks every script against `addons/typescript/types/godot.d.ts`, with the `tsconfig.json` in [game-setup.md](game-setup.md#type-check-the-games-scripts).

Godot loads only `.ts` files, and only those the module settings keep ([Leave tests and configs out of Godot](#leave-tests-and-configs-out-of-godot)). It ignores a `.js` file, such as one under `node_modules/` or a tool's.

The extension runs each `.ts` as written. As it loads a script, it replaces each type with spaces and runs the rest, so lines and columns stay the same. This works only for erasable TypeScript, the syntax that stays valid once the types are removed. With `erasableSyntaxOnly` on, `tsc` refuses the rest:

```ts
// error: each declaration below fails under erasableSyntaxOnly
// Instead of an enum, use a const object or a union of strings.
enum Mood {
  Calm,
  Angry,
}
// Instead of a namespace, use a module.
namespace Util {
  export const x = 1;
}
// Instead of a parameter property, declare the field and assign it.
class Walker {
  constructor(private speed: number) {}
}
```

- **A type-only import says `type`,** as in `import { type ToolButtons } from "godot"`. Without it, the import survives stripping and fails as a missing export.
- **With `noImplicitOverride`,** every engine callback needs `override`, and `override _proces()` is an error.
- **Godot refuses what `tsc` would have.** It prints `TypeScript: res://enemies/walker.ts:2:1: TypeScript enum is not supported in strip-only mode`, and the script doesn't load.
- **An export holds no TypeScript.** Each `.ts` ships under its own path, already stripped. So a script's `res://` path, its imports and its stack traces are the same in the editor and in every export.

## Write an editor plugin

An editor plugin can be TypeScript. Here's one that adds an item to Godot's Project > Tools menu. `plugin.cfg` names its script:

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
      console.log(EditorInterface.get_edited_scene_root()?.get_scene_file_path() ?? "no scene is open");
    });
  }

  override _exit_tree(): void {
    this.remove_tool_menu_item(ITEM);
  }
}
```

- **Every plugin and export plugin file says `tool: true`.** Godot runs only tool scripts in the editor.
- **The plugin's folder has its own `tsconfig.json`,** which adds the editor's classes ([game-setup.md](game-setup.md#type-check-an-editor-plugin)).
- **A project that narrows `typescript/modules/include` lists the plugin's folder** ([Leave tests and configs out of Godot](#leave-tests-and-configs-out-of-godot)).

### Add an Android library to the APK

An export plugin changes what an export holds. Here's one that adds an Android library to the APK, with the plugin script that adds it:

```ts
// addons/my_plugin/plugin.ts
import { EditorPlugin, script } from "godot";
import MyExport from "./my-export.ts";

export default class MyPlugin extends script(EditorPlugin, {}, { tool: true }) {
  exporter: MyExport | null = null;

  override _enter_tree(): void {
    this.exporter = new MyExport();
    this.add_export_plugin(this.exporter);
  }

  override _exit_tree(): void {
    if (this.exporter !== null) this.remove_export_plugin(this.exporter);
    this.exporter = null;
  }
}
```

```ts
// addons/my_plugin/my-export.ts
import {
  type EditorExportPlatform,
  EditorExportPlatformAndroid,
  EditorExportPlugin,
  script,
} from "godot";

export default class MyExport extends script(EditorExportPlugin, {}, { tool: true }) {
  override _get_name(): string {
    return "MyExport";
  }

  override _supports_platform(platform: EditorExportPlatform | null): boolean {
    return platform instanceof EditorExportPlatformAndroid;
  }

  // only a Gradle build calls these two
  override _get_android_libraries(_platform: EditorExportPlatform | null, _debug: boolean): string[] {
    return this.wanted() ? ["my_plugin/bin/my-plugin-release.aar"] : [];
  }

  override _get_android_dependencies(_platform: EditorExportPlatform | null, _debug: boolean): string[] {
    return this.wanted() ? ["org.example:my-library:1.0.0"] : [];
  }

  // a preset asks for the library with a custom feature
  wanted(): boolean {
    const features = this.get_export_preset()?.get_custom_features() ?? "";
    return features.split(",").some((feature) => feature.trim() === "my_library");
  }
}
```

- **Each export plugin is its own file.** A class that extends a Godot class must load as a script resource, and only a file's default export does.
- **`_get_android_libraries` and `_get_android_dependencies` run only in a Gradle build** (`gradle_build/use_gradle_build`).

### Editor values in a game

A game has no editor classes, so game code that reaches one anyway gets something that fails with a clear message:

- **`new` of an editor class** throws `TypeError: EditorPlugin could not be constructed`, after Godot's own error.
- **`instanceof` an editor class** is `false`.
- **`EditorInterface` and `GDScriptLanguageProtocol` are stand-ins.** Reading or setting any property throws `TypeError: EditorInterface exists only in the editor`. Comparing one with `===` and logging it don't throw. A stand-in isn't `null`, since `null` would give only "Cannot read properties of null", which doesn't say why.

## Debug a script

You debug scripts in VS Code or Zed as you would a Node program. You get breakpoints in the `.ts`, stepping, variables, the console and the profiler, with no source maps.

1. Run the game with `--inspect` after `--`, so Godot passes it on to the scripts. Use `--inspect-brk` instead to wait for the debugger before the first script runs. It prints `Debugger listening on ws://127.0.0.1:9229/…`.

   ```sh
   godot --path . -- --inspect
   ```

2. Attach with this configuration in `.vscode/launch.json`. Zed reads it too.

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

   `enableContentValidation` must be `false`. The running text is the `.ts` with its types blanked, and the debugger would otherwise refuse to match it to the file.

3. Set a breakpoint in a `.ts`, and do what reaches it in the game.

### More ways to debug

- **From the Godot editor,** put `-- --inspect` in Project Settings, Editor, Run, Main Run Args.
- **Chrome** lists the game at `chrome://inspect`.
- **Godot's Debugger panel** stops on an uncaught JavaScript error with its stack, as it does for GDScript. That works in every build, with no port open.
- **`console.log`, `info` and `debug` print.** `warn` and `error` go to Godot's warnings and errors.
- **The debugger listens on loopback addresses only.** A release build ignores `--inspect` unless `typescript/v8/debugger/allow_in_release` is on.
- **Breakpoints in Godot's script editor** do nothing for TypeScript.
- **On the web,** the browser's DevTools debug scripts. There is no `--inspect`.

## Know what works differently

- **Vectors and colors are values, like numbers.** `node.position.x += 1` is a type error, because `position` gives you a copy. Change a field with `edit()` instead: `edit(node).position((p) => { p.x += 1; })` ([Use Godot's values](#use-godots-values)).
- **A value's methods return a new value and change nothing.** `node.position.add(v);` on a line of its own does nothing, and neither TypeScript nor the runtime warns. Assign the result: `node.position = node.position.add(v)`.
- **`===` compares two values' identity, not their fields.** `a === b` is false for two equal vectors. Use `a.equals(b)`, or `a.is_equal_approx(b)` for floats that went through arithmetic.
- **There's one number type.** An inspector property that must be an `int` says `inspect(int(3))`.
- **There's no top-level `await`** in a script or anything it imports statically. Godot needs the script's class as soon as it loads it. Await inside a method, or load the module with `import()`.
- **JavaScript runs on the main thread only.** A JavaScript function called from another thread, such as a `WorkerThreadPool` task, doesn't run, and the runtime prints an error. On the web, a `WorkerThreadPool` task runs on the main thread.
- **A resource loaded in the background** runs its script's constructor on the main thread. That happens when `ResourceLoader.load_threaded_get` returns it in TypeScript, or otherwise at its first use. Until then, its properties read as the scene's values or the declared defaults.
- **A field can't take a native property's name,** such as `velocity` on a `CharacterBody2D`. TypeScript reports it (TS2610).
- **A field initialiser for a declared name** (`speed = 5` beside `speed: inspect(120)`) replaces the default in every instance, while the inspector shows 120. Godot warns once. Give the value in `inspect()` instead.
- **Accessors work as GDScript's `set:` and `get:` do.** `node.set("hp", 3)` and a Tween of `hp` run a JavaScript setter.
- **A missing script file** reports `TypeScript: cannot open res://…`, and the node loads without a script, as with a missing `.gd`.
- **Unicode works as in a browser.** You get `\p{L}` in a regex, `normalize`, `Intl` and locale-aware case.
- **Godot's script editor** gives no completion for `.ts` files. Write them in VS Code or Zed.
- **Hot reload** recompiles a script, but live instances keep the old class.
- **GDScript calling a TypeScript method** is slower than GDScript calling GDScript ([performance.md](performance.md#single-operations)).

### On the web

- **A module's top level must not call the engine.** The page evaluates the prelude and the start modules before the engine starts.
- **A script whose module wasn't evaluated ahead fails to load,** and the error names the fix.
- **`TypeScript.runtime_statistics()`** reports `engine: "browser"` and no `collections`. It reports `heap` only where the browser has `performance.memory`.
- **`TypeScript.collect_garbage()`** returns `false` unless the page exposes the browser's collector.

## Project settings

Every setting goes under `[typescript]` in `project.godot`.

Godot's Project Settings dialog lists a `typescript/` setting only once `project.godot` has it. So add one by its full name, such as `typescript/modules/exclude`, with Advanced Settings on, or write it in the file.

| Setting | Default | What it does |
| --- | --- | --- |
| `prelude` | none | a script that runs before any other |
| `imports` | none | maps bare module names to scripts, as a web import map does |
| `modules/include` | `res://` | patterns naming the `.ts` files Godot loads ([Leave tests and configs out of Godot](#leave-tests-and-configs-out-of-godot)) |
| `modules/exclude` | none | patterns naming the `.ts` files Godot doesn't load, though `include` names them |
| `modules/evaluate_at_start` | none | folders (ending in `/`) or files whose modules are evaluated when JavaScript starts |
| `modules/expected_to_fail` | none | modules whose evaluation fails on purpose, which never fail an export |
| `release_budget_ms` | `2` | how long each frame may spend freeing objects after a garbage collection |
| `v8/young_generation_mb` | `8` | the size of V8's young generation, where smaller makes more, shorter collection pauses |
| `v8/flags` | none | options for V8 as it starts, such as `--trace-gc` |
| `v8/code_cache` | `true` | keeps V8's compiled form of the `godot` module on disk, so later runs start faster |
| `v8/debugger/allow_in_release` | `false` | lets a release build accept `--inspect` |

To know when to change the garbage collection settings, see [performance.md](performance.md#tuning).

`TypeScript`, from `"godot"`, is the runtime's own API. `TypeScript.runtime_statistics()` reports the collector's pauses and the engine objects waiting to be freed. `TypeScript.collect_garbage()` forces a full collection, for tests ([performance.md](performance.md#runtime-statistics)).
