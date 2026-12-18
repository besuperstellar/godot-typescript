import {
	AABB,
	AStar2D,
	Basis,
	Button,
	type Callable,
	CanvasItem,
	CheckBox,
	ClassDB,
	Color,
	Control,
	edit,
	Engine,
	Environment,
	FileAccess,
	GDScript,
	GradientTexture2D,
	GodotObject,
	Input,
	Key,
	KEY_A,
	Label,
	Line2D,
	Marker2D,
	LineEdit,
	Logger,
	Marshalls,
	MultiMesh,
	MultiplayerAPI,
	Node,
	Node2D,
	Node3D,
	onready,
	OggPacketSequence,
	OK,
	OS,
	PackedScene,
	Performance,
	Plane,
	ProgressBar,
	Quaternion,
	RandomNumberGenerator,
	Rect2,
	Rect2i,
	RefCounted,
	Resource,
	ResourceLoader,
	ResourceSaver,
	ResourceUID,
	RichTextLabel,
	SceneTree,
	script,
	Sprite2D,
	Signal,
	SceneTreeTimer,
	type Script,
	Time,
	Timer,
	Transform2D,
	Transform3D,
	Texture2D,
	Tween,
	TypeScript,
	Vector2,
	Vector2i,
	Vector3,
	Vector3i,
	Vector4,
	Vector4i,
	VerticalAlignment,
	VERTICAL_ALIGNMENT_CENTER,
	Window,
	WorkerThreadPool,
	World2D,
	World3D,
	clampf,
	enumerated,
	float,
	inspect,
	inspect_enum,
	int,
	instance_from_id,
	is_instance_id_valid,
	is_instance_valid,
	lerp,
	sin,
	str,
	to_signal,
	typeof_,
	type Variant,
} from 'godot';
import Bunny from './bunny.ts';
import Counter from './counter.ts';
import ConcreteShape from './concrete-shape.ts';
import Declared from './declared.ts';
import EditHolder from './edit-holder.ts';
import EncodedDefaults from './encoded-defaults.ts';
import DeclaredChild from './declared-child.ts';
import FieldInitializers from './field-initializers.ts';
import FrameOrder, { events as frameOrderEvents } from './frame-order.ts';
import Grouped from './grouped.ts';
import GroupedChild from './grouped-child.ts';
import Guarded from './guarded.ts';
import LoudBunny from './loud-bunny.ts';
import MissingDefault from './missing-default.ts';
import ReadyFields from './ready-fields.ts';
import ReadyFieldsOnly from './ready-fields-only.ts';
import Shadowed from './shadowed.ts';
import Textured from './textured.ts';
import TexturedResource from './textured-resource.ts';
import { constructions as unconstructedConstructions } from './unconstructed.ts';
import { seamTests } from './seam-tests.ts';
import { announceExpectedError, check, inExport, onTarget, onWeb, equal, near, NO_FORCED_COLLECTION, skip, summary, throws, withLog, withLoggedErrors } from './check.ts';
import { moduleTests } from './module-tests.ts';
import { checkPackOnWeb } from './packs/mount-probe.ts';
import { typeStrippingTests } from './type-stripping-tests.ts';
import { workerTests } from './worker-tests.ts';
import { unicodeTests } from './unicode-tests.ts';
import { sameValue, valueTypeMethodTests } from './value-type-tests.ts';

function nextFrame(tree: SceneTree): Promise<void> {
	return new Promise((resolve) => {
		tree.connect('process_frame', () => resolve(), GodotObject.CONNECT_ONE_SHOT);
	});
}

const TYPE_PACKED_INT64_ARRAY = 31;
const BEYOND_DOUBLE = 2n ** 53n + 1n;

async function frames(tree: SceneTree, count: number): Promise<void> {
	for (let frame = 0; frame < count; frame++) await nextFrame(tree);
}

function thrownBy(action: () => unknown): unknown {
	try {
		action();
	} catch (error) {
		return error;
	}
	return null;
}

// A value of the same class with every stored field 1.75 more.
function changedValue(value: Variant): Variant {
	const fields = value as unknown as Record<string, number>;
	return Reflect.construct(Object.getPrototypeOf(value).constructor, Object.keys(fields).map((key) => (fields[key] ?? 0) + 1.75));
}

function isRecord(value: Variant): value is { [key: string]: Variant } {
	return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof GodotObject) && !ArrayBuffer.isView(value);
}

function describedExports(object: GodotObject): Map<string, unknown[]> {
	return new Map(object.get_property_list().filter(isRecord).map((property) => [String(property.name), [property.type, property.class_name, property.hint, property.hint_string, property.usage]]));
}

// GDScript's annotations for the declarations of test/src/declared.ts, one for one.
const GDSCRIPT_DECLARED = [
	'@tool',
	'extends Node2D',
	'@export var speed: float = 200',
	'@export var count: int = 3',
	'@export var icon: Texture2D',
	'@export var target: Node3D',
	'@export var waypoints: Array[Marker2D]',
	'@export var textures: Array[Texture2D]',
	'@export var label := "x"',
	'@export var awake := true',
	'@export_enum("a", "b") var mode: String = "a"',
	'@export_enum("Walk:0", "Run:1") var gait: int',
	'@export_enum("calm", "cross") var mood: String',
	'@export_range(1, 10, 1) var level: int = 5',
	'@export_range(0, 10, 1) var volume: float = 5',
	'@export_range(0, 1, 0.05) var ratio: float = 0.5',
	'@export_range(0, 100, 1, "or_greater", "suffix:px") var reach: float',
	'@export_file("*.json") var path: String',
	'@export_file_path("*.png", "*.jpg") var picture: String',
	'@export_dir var folder: String',
	'@export_global_file("*.txt") var log_file: String',
	'@export_global_dir var cache: String',
	'@export_multiline var notes: String',
	'@export_placeholder("Name, then surname") var full_name: String',
	'@export_exp_easing("attenuation") var falloff: float',
	'@export_color_no_alpha var tint: Color',
	'@export_node_path("Button", "TouchScreenButton") var trigger: NodePath',
	'@export_flags("Fire", "Water", "Earth") var elements: int',
	'@export_flags_2d_render var render_2d: int',
	'@export_flags_2d_physics var physics_2d: int',
	'@export_flags_2d_navigation var navigation_2d: int',
	'@export_flags_3d_render var render_3d: int',
	'@export_flags_3d_physics var physics_3d: int',
	'@export_flags_3d_navigation var navigation_3d: int',
	'@export_flags_avoidance var avoidance: int',
	'@export_storage var saved: int = 4',
	'@export_custom(PROPERTY_HINT_PASSWORD, "", PROPERTY_USAGE_DEFAULT | PROPERTY_USAGE_SECRET) var secret: String',
	'@export_tool_button("Shout", "Play") var shout = func(): pass',
	'@rpc func ping(): pass',
	'@rpc("any_peer", "call_local", "unreliable", 2) func move(): pass',
	'signal hit(damage: float, source: String, note)',
];
// GDScript's @export_tool_button entry in the editor. An export template's GDScript registers no tool buttons (they are
// editor-only), so in an export the declaration is checked against this instead; in the editor a check proves the
// constant is still GDScript's entry. [type, class name, hint, hint string, usage]: TYPE_CALLABLE,
// PROPERTY_HINT_TOOL_BUTTON, PROPERTY_USAGE_EDITOR | PROPERTY_USAGE_SCRIPT_VARIABLE, as numbers like the suite's other
// entries.
const TOOL_BUTTON_ENTRY = [25, '', 39, 'Shout,Play', 4100] as const;
const DECLARED_FIELDS = ['speed', 'count', 'icon', 'target', 'waypoints', 'textures', 'label', 'awake', 'mode', 'gait', 'mood', 'level', 'volume', 'ratio', 'reach', 'path', 'picture', 'folder', 'log_file', 'cache', 'notes', 'full_name', 'falloff', 'tint', 'trigger', 'elements', 'render_2d', 'physics_2d', 'navigation_2d', 'render_3d', 'physics_3d', 'navigation_3d', 'avoidance', 'saved', 'secret', 'shout'];

// test/src/grouped.ts in GDScript.
const GDSCRIPT_GROUPED = [
	'extends Node',
	'@export_category("Hero")',
	'@export var health: float = 10',
	'@export var armour: float = 1',
	'@export_group("Movement", "move_")',
	'@export var move_speed: float = 2.5',
	'@export_subgroup("Jump")',
	'@export var move_jumps: int = 2',
	'@export_subgroup("")',
	'@export_group("")',
	'@export_group("Combat", "combat_")',
	'@export_subgroup("Jump")',
	'@export var combat_jumps: int = 1',
	'@export_subgroup("")',
	'@export_group("")',
	'@export var title: String = ""',
];

function gdscriptObject<T extends GodotObject>(lines: string[], object: T): T {
	const reference = new GDScript();
	reference.source_code = lines.join('\n');
	reference.reload();
	object.set_script(reference);
	return object;
}

// The property list GDScript's annotations give, for comparing script()'s declarations with.
function gdscriptExports(): { expected: Map<string, unknown[]>; gdscript: Node2D } {
	const gdscript = gdscriptObject(GDSCRIPT_DECLARED, new Node2D());
	return { expected: describedExports(gdscript), gdscript };
}

type SignalDescription = { name: string; args: { name: string; type: number; class_name: string; usage: number }[] };

function scriptSignals(object: GodotObject): string[] {
	return ((object.get_script() as Script).get_script_signal_list() as SignalDescription[]).map((signal) => `${signal.name}: ${signal.args.map((argument) => argument.name).join(' ')}`);
}

// A script signal's arguments as name, type, class name and usage.
function signalArguments(script: Script, name: string): unknown[][] | undefined {
	return (script.get_script_signal_list() as SignalDescription[]).find((signal) => signal.name === name)?.args.map((argument) => [argument.name, argument.type, argument.class_name, argument.usage]);
}

// The ordered entries of a property list among the given names, group entries included.
function orderedProperties(object: GodotObject, names: readonly string[]): unknown[][] {
	return object.get_property_list().filter(isRecord).filter((property) => names.includes(String(property.name))).map((property) => [property.name, property.type, property.hint, property.hint_string, property.usage]);
}

// The checks that need a forced collection, each skipped by name where the engine can't force one.
// Each list names the checks of its method (collectedObjects, timerLifetimes): keep the two in step.
const COLLECTED_OBJECT_CHECKS = [
	'runtime_statistics counts the released RefCounted objects',
	'the release queue is empty a frame after collection',
	'a RefCounted only JS held is freed after collection',
	'a RefCounted the engine still holds survives collection',
	'a script object keeps its identity across collection',
	'a RefCounted script object only JS held is freed after collection',
	'a RefCounted script object the engine holds keeps its state',
	'a plain engine object stays usable across collection',
	'collect_garbage forces a collection',
	'a RefCounted waiting in the release queue can be wrapped again',
	'a RefCounted wrapped again outlives its queued release',
	'a RefCounted wrapped again is freed once its new wrapper is collected',
];
const TIMER_LIFETIME_CHECKS = [
	'awaiting SceneTreeTimers with to_signal in a loop frees every timer',
	'awaiting with to_signal leaves no Callable behind',
	'a closure connected to its own timer keeps the fired timer alive',
	'each kept timer holds its Callable',
	'disconnecting the closures frees the timers they kept',
	'a capturing closure connected one-shot or disconnected in its handler frees its timer',
	'a pending to_signal does not keep a source nothing else holds',
	'an abandoned await keeps its continuation while the source lives',
	'freeing the source drops an abandoned await without resuming it',
];

export default class Suite extends Node {
	override _ready(): void {
		void this.run();
	}

	async run(): Promise<void> {
		const tree = this.get_tree();
		try {
			this.objectsAndProperties();
			this.controlProperties();
			this.methods();
			this.valueTypes();
			valueTypeMethodTests();
			this.edits();
			this.editAllocations();
			this.editSameShape();
			this.containers();
			this.packedArrays();
			this.callablesAndSignals();
			this.signalProperties();
			this.lifetime();
			this.scriptClasses();
			this.staticsSingletonsEnumsUtilities();
			this.runtimeStatistics();
			this.errors();
			this.treeAccessors(tree);
			this.requiredResults(tree);
			this.typedNodeLookups();
			this.exportHints();
			this.declarations();
			this.declarationsWithoutAnInstance();
			this.resourceDefaults();
			this.encodedDefaults();
			this.declarationChecks();
			this.refusedDeclarations();
			await this.shadowedFields();
			this.missingScriptFile();
			this.scriptAccessors();
			await this.controls(tree);
			await this.frameOrder(tree);
			await this.asynchronous(tree);
			await this.collectedObjects(tree);
			await this.signalLifetimes();
			await this.timerLifetimes(tree);
			await moduleTests();
			await workerTests(tree);
			await typeStrippingTests();
			unicodeTests();
			await seamTests(tree);
			// Last, since the pack stays mounted. Natively the export check's exported run mounts a pack
			// (test/export/check.ts, checkMountedPack).
			if (onWeb()) await checkPackOnWeb(tree, this);
		} catch (error) {
			check('the suite ran without an uncaught exception', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
		}
		const result = summary();
		tree.quit(result.failures.length === 0 ? 0 : 1);
	}

	objectsAndProperties(): void {
		const node = new Node2D();
		check('new Node2D() is a Node2D', node instanceof Node2D && node instanceof Node && node instanceof GodotObject);
		equal('get_class', node.get_class(), 'Node2D');
		check('is_class walks the engine hierarchy', node.is_class('CanvasItem'));
		node.position = new Vector2(3, 4);
		equal('position property round-trips', [node.position.x, node.position.y], [3, 4]);
		node.rotation = 0.5;
		near('float property round-trips', node.rotation, 0.5);
		node.name = 'Hero';
		equal('StringName property round-trips', node.name, 'Hero');
		node.visible = false;
		equal('bool property round-trips', node.visible, false);
		node.z_index = 7;
		equal('int property round-trips', node.z_index, 7);
		node.modulate = new Color(1, 0.5, 0.25, 1);
		near('Color property round-trips', node.modulate.g, 0.5);
		node.set_position(new Vector2(5, 6));
		equal('setter method and property agree', node.position.y, 6);
		this.add_child(node);
		check('the same object comes back with the same wrapper', this.get_node_or_null('Hero') === node);
		node.free();
	}

	controlProperties(): void {
		const frame = new Control();
		const placed = new Control();
		frame.add_child(placed);
		placed.layout_mode = 1;
		equal('Control.layout_mode reads and writes through the engine', placed.layout_mode, 1);
		placed.position = new Vector2(30, 40);
		equal('Control.position writes through the engine', [placed.position.x, placed.position.y], [30, 40]);
		placed.size = new Vector2(200, 100);
		equal('Control.size writes through the engine', [placed.size.x, placed.size.y], [200, 100]);
		placed.anchor_right = 1;
		equal('Control.anchor_right writes a whole number through the engine', placed.anchor_right, 1);
		frame.free();
	}

	methods(): void {
		const parent = new Node();
		const child = new Node();
		child.name = 'Child';
		parent.add_child(child);
		equal('method with default arguments omitted', parent.get_child_count(), 1);
		equal('method with default arguments given', parent.get_child_count(true), 1);
		check('NodePath argument', parent.get_node_or_null('Child') === child);
		check('null object return', parent.get_node_or_null('Missing') === null);
		equal('vararg call()', parent.call('get_child_count'), 1);
		parent.call('set_name', 'Called');
		equal('vararg call() passes a string after the method name', parent.name, 'Called');
		const grouped = new Node();
		this.add_child(grouped);
		grouped.add_to_group('suite_called');
		this.get_tree().call_group('suite_called', 'set_name', 'Grouped');
		equal('vararg call_group() takes two names', grouped.name, 'Grouped');
		grouped.free();
		equal('callv()', parent.callv('get_child_count', []), 1);
		throws('call() of a missing method names it and the base class, as GDScript does', () => parent.call('missing'), /^Invalid call\. Nonexistent function 'missing' in base 'Node'\.$/);
		check('find_child with a pattern', parent.find_child('Chi*', true, false) === child);
		const named = (text: string): string => ({ toString: () => text }) as unknown as string;
		equal('two non-string name arguments in one call stay apart', ClassDB.is_parent_class(named('Node'), named('Node2D')), false);
		parent.free();
		check('freeing a parent frees its children', !is_instance_valid(child));
	}

	valueTypes(): void {
		const a = new Vector2(1, 2);
		const b = a.add(new Vector2(3, 4)).multiply(2);
		equal('Vector2 math', [b.x, b.y], [8, 12]);
		near('Vector2 length', new Vector2(3, 4).length(), 5);
		const vectors = [new Vector2(7.5, -3.25), new Vector2i(7.5, -3.25), new Vector3(7.5, -3.25, 9.5), new Vector3i(7.5, -3.25, 9.5), new Vector4(7.5, -3.25, 9.5, 2.75), new Vector4i(7.5, -3.25, 9.5, 2.75)];
		const lowered = a.with({ y: 5 });
		equal('Vector2.with() changes only the named field', [lowered.x, lowered.y], [1, 5]);
		equal('Vector2.with() leaves the original as it was', [a.x, a.y], [1, 2]);
		check('with({}) returns the same value', a.with({}) === a);
		equal('with() skips a key whose value is undefined', a.with({ x: undefined }), a);
		const unknown = thrownBy(() => Reflect.apply(a.with, a, [{ a: 0 }]));
		check("with() of a key that isn't a field throws a TypeError naming it", unknown instanceof TypeError && /'a'/.test(unknown.message), String(unknown));
		// Not symmetric, so a setter that wrote a row in place of a column would fail. Color.from_rgba8 because r8 to a8
		// round each channel to a multiple of 1/255, in GDScript too.
		const skewedBasis = Basis.from_euler(new Vector3(0.3, -0.7, 1.1)).scaled(new Vector3(1.5, 0.8, 2));
		const fielded = [
			...vectors,
			Color.from_rgba8(230, 102, 25, 204),
			Quaternion.from_euler(new Vector3(0.2, 0.9, -0.4)),
			new Rect2(1.5, -2, 4, 3),
			new Rect2i(1, 2, 5, 3),
			new Plane(0.6, 0, 0.8, 2),
			new AABB(1, -2, 3, 4, 5, 6),
			new Transform2D(1.5, 0.3, -0.4, 2, 5, -3),
			skewedBasis,
			new Transform3D(skewedBasis, new Vector3(4, -1, 2)),
		];
		for (const value of fielded) {
			const getters = Object.entries(Object.getOwnPropertyDescriptors(Object.getPrototypeOf(value))).filter(([, descriptor]) => descriptor.get !== undefined);
			for (const field of [...Object.keys(value), ...getters.map(([name]) => name)]) {
				const copy: Variant = Reflect.apply(value.with, value, [{ [field]: Reflect.get(value, field) }]);
				check(`${value.constructor.name}.with() of its own ${field} gives the same value`, sameValue(copy, value), `${JSON.stringify(copy)} from ${JSON.stringify(value)}`);
			}
		}
		const node = new Node2D();
		node.transform = new Transform2D(1, 0, 0, 1, 10, 20);
		equal('Transform2D round-trips through the engine', [node.transform.ox, node.transform.oy], [10, 20]);
		node.rotation = Math.PI / 2;
		const rotated = node.get_global_transform();
		near('struct return through the scratch buffer', rotated.xy, 1);
		node.free();
		const spatial = new Node3D();
		spatial.position = new Vector3(1, 2, 3);
		equal('Vector3 property', [spatial.position.x, spatial.position.y, spatial.position.z], [1, 2, 3]);
		spatial.quaternion = new Quaternion(0, 0, 0, 1);
		near('Quaternion property', spatial.quaternion.w, 1);
		spatial.basis = new Basis(2, 0, 0, 0, 2, 0, 0, 0, 2);
		near('Basis property', spatial.basis.xx, 2);
		spatial.transform = new Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 7, 8, 9);
		equal('Transform3D property', [spatial.transform.ox, spatial.transform.oy, spatial.transform.oz], [7, 8, 9]);
		spatial.free();
		const meta = new Node();
		meta.set_meta('rect', new Rect2(1, 2, 3, 4));
		const rect = meta.get_meta('rect');
		check('Rect2 through a Variant comes back as a Rect2', rect instanceof Rect2 && rect.width === 3);
		meta.set_meta('box', new AABB(0, 0, 0, 1, 2, 3));
		const box = meta.get_meta('box');
		check('AABB through a Variant comes back as an AABB', box instanceof AABB && box.depth === 3);
		meta.free();
	}

	edits(): void {
		const holder = new EditHolder();
		const fields = ['vector2', 'vector2i', 'vector3', 'vector3i', 'vector4', 'vector4i', 'color', 'quaternion', 'rect2', 'rect2i', 'plane', 'aabb', 'transform2d', 'basis', 'transform3d'] as const;
		const editable = edit(holder) as unknown as Record<string, (block: (fields: Record<string, unknown>) => unknown) => void>;
		const editField = (name: string, block: (fields: Record<string, unknown>) => unknown): void => editable[name]?.(block);
		for (const name of fields) {
			const original = holder[name];
			const getters = Object.entries(Object.getOwnPropertyDescriptors(Object.getPrototypeOf(original))).filter(([, descriptor]) => descriptor.get !== undefined);
			for (const field of [...Object.keys(original), ...getters.map(([getter]) => getter)]) {
				const own: unknown = Reflect.get(original, field);
				const sameWith: object = Reflect.apply(original.with, original, [{ [field]: own }]);
				holder[name] = original as never;
				editField(name, (fields) => {
					fields[field] = own;
				});
				const unchanged = Object.keys(original).every((key) => Reflect.get(sameWith, key) === Reflect.get(original, key));
				check(`edit() of ${original.constructor.name}'s ${field}, given its own value, ${unchanged ? 'writes nothing' : 'gives what with() gives'}`, unchanged ? holder[name] === original : sameValue(holder[name], sameWith as Variant), JSON.stringify(holder[name]));
				const different = typeof own === 'number' ? own + 1.75 : changedValue(own as Variant);
				const expected: Variant = Reflect.apply(original.with, original, [{ [field]: different }]);
				holder[name] = original as never;
				editField(name, (fields) => {
					fields[field] = different;
				});
				check(`edit() of ${original.constructor.name}'s ${field} gives what with() gives`, sameValue(holder[name], expected), `${JSON.stringify(holder[name])}, with() ${JSON.stringify(expected)}`);
			}
			holder[name] = original as never;
		}

		holder.countedValue = new Vector2(1, 2);
		holder.reads = 0;
		holder.writes = 0;
		edit(holder).counted((c) => {
			c.x += 1;
			c.y += 1;
		});
		equal("edit() reads a property once on its first edit, and writes it once for two fields", [holder.reads, holder.writes, holder.countedValue.x, holder.countedValue.y], [1, 1, 2, 3]);
		edit(holder).counted((c) => {
			c.x += 1;
		});
		equal('edit() reads and writes a property once on a later edit', [holder.reads, holder.writes], [2, 2]);
		edit(holder).counted((c) => {
			c.x = c.x + 0;
		});
		equal("edit() doesn't write a property when no field changed", [holder.reads, holder.writes], [3, 2]);
		thrownBy(() =>
			edit(holder).counted((c) => {
				c.x = 50;
				throw new Error('the block failed');
			}),
		);
		equal('edit() writes nothing after a block that throws', [holder.reads, holder.writes, holder.countedValue.x], [4, 2, 3]);
		const inside: number[] = [];
		edit(holder).counted((c) => {
			c.x = 70;
			inside.push(holder.countedValue.x);
		});
		equal('a property read inside its own block still has its old value', inside, [3]);
		holder.countedValue = new Vector3(1, 2, 3);
		holder.reads = 0;
		edit(holder).counted((c) => {
			c.x += 1;
		});
		holder.countedValue = new Vector2(5, 6);
		edit(holder).counted((c) => {
			c.x += 1;
		});
		holder.countedValue = new Vector3(7, 8, 9);
		edit(holder).counted((c) => {
			c.x += 1;
		});
		check('edit() follows a field from a Vector3 to a Vector2 and back, reading it once each time', holder.reads === 3 && holder.countedValue instanceof Vector3 && holder.countedValue.x === 8, `${holder.reads} reads, ${JSON.stringify(holder.countedValue)}`);
		const nullField = thrownBy(() => edit(holder).maybe((m) => void (m.x = 1)));
		holder.maybe = new Vector2(1, 1);
		edit(holder).maybe((m) => void (m.x = 4));
		check('edit() of a field that is null throws, and edits it once it holds a value', nullField instanceof TypeError && /maybe holds null/.test(nullField.message) && holder.maybe.x === 4, String(nullField));

		const node = new Node2D();
		edit(node).position((p) => {
			p.x = 3;
			p.y = 4;
		});
		edit(node).modulate((m) => {
			m.a = 0.5;
		});
		edit(node).transform((t) => {
			t.origin.x += 10;
		});
		equal("edit() of a Node2D's position, modulate and transform.origin", [node.position.x, node.position.y, node.modulate.a, node.transform.ox], [13, 4, 0.5, 13]);
		const spatial = new Node3D();
		edit(spatial).position((p) => {
			p.z = 5;
		});
		equal("edit() of a Node3D's position", spatial.position.z, 5);
		const sprite = new Sprite2D();
		sprite.hframes = 8;
		sprite.vframes = 8;
		edit(sprite).frame_coords((c) => {
			c.x = 3;
			c.y += 2.5;
		});
		edit(sprite).offset((o) => {
			o.y = -2;
		});
		equal("edit() of a Sprite2D's own frame_coords and offset", [sprite.frame_coords.x, sprite.frame_coords.y, sprite.offset.y], [3, 2, -2]);
		holder.position = new Vector2(1, 1);
		edit(holder).position((p) => {
			p.x += 1;
		});
		edit(node).position((p) => {
			p.x += 1;
		});
		equal('edit() of the same property on a script class and on its engine base', [holder.position.x, node.position.x], [2, 14]);
		edit(holder).declared((d) => {
			d.y = 9;
		});
		edit(holder).vector3((v) => {
			v.z = 9;
		});
		edit(holder).counted((c) => {
			c.y = 9;
		});
		equal("edit() of a script's declared property, plain field and accessor property", [holder.declared.y, holder.vector3.z, holder.countedValue.y], [9, 9, 9]);

		const editableOf = edit(holder) as unknown as Record<string, (block: unknown) => void>;
		const pinned = new EditHolder();
		Object.defineProperty(pinned, 'pinned', { value: new Vector2(1, 1), writable: false });
		const pinnedEditable = edit(pinned) as unknown as Record<string, (block: unknown) => void>;
		let refusedBlockRan = false;
		const refusals: [string, () => void, RegExp][] = [
			['a property that holds no value', () => editableOf.name?.(() => undefined), /EditHolder\.name holds a string, not a value with fields/],
			["a property the object doesn't have", () => editableOf.missing?.(() => undefined), /EditHolder\.missing holds undefined/],
			['a block that returns a value', () => editableOf.vector2?.(() => new Vector2(0, 0)), /the block returned a value or a promise/],
			['an async block', () => editableOf.vector2?.(async (v: { x: number }) => void (v.x = 99)), /the block returned a value or a promise/],
			// edit() words these two itself, so the text is the same in every engine: the assignment's own TypeError
			// is worded by each engine, and Safari's doesn't name the property.
			['a getter with no setter', () => edit(holder).fixed((f) => {
				refusedBlockRan = true;
				f.x = 2;
			}), /^edit\(\): EditHolder\.fixed has no setter, so edit\(\) can't write it back$/],
			['a property that is not writable', () => pinnedEditable.pinned?.(() => {
				refusedBlockRan = true;
			}), /^edit\(\): EditHolder\.pinned is read-only, so edit\(\) can't write it back$/],
		];
		for (const [what, action, message] of refusals) {
			const error = thrownBy(action);
			check(`edit() of ${what} throws a TypeError saying so`, error instanceof TypeError && message.test(error.message), String(error));
		}
		check('a refused block assigned nothing', holder.vector2.x !== 99);
		check('edit() refuses a property it can\'t assign before running the block', !refusedBlockRan);
		pinned.free();

		const saved = holder.vector2;
		const savedEditable = edit(holder);
		edit(node).position((p) => {
			p.x = 0;
		});
		savedEditable.vector2((v) => {
			v.x = 42;
		});
		check('a copy saved before an edit is unchanged after it', saved.x === 1.5 && holder.vector2.x === 42);
		check('a saved editable edits its own object after another object\'s was used', node.position.x === 0);

		const other = new EditHolder();
		holder.vector2 = new Vector2(1, 2);
		other.vector2 = new Vector2(10, 20);
		edit(holder).vector2((p) => {
			edit(other).vector2((q) => {
				q.x = p.x;
				p.y = q.y;
			});
		});
		equal("a block inside a block, on another object, changes each object's own field", [holder.vector2.x, holder.vector2.y, other.vector2.x, other.vector2.y], [1, 20, 1, 20]);
		holder.vector3 = new Vector3(1, 2, 3);
		edit(holder).vector2((p) => {
			edit(holder).vector3((q) => {
				q.x = p.x + 1;
				p.y = q.z;
			});
		});
		equal("a block inside a block, on the same object's other property", [holder.vector2.y, holder.vector3.x], [3, 2]);
		edit(holder).vector2((p) => {
			edit(holder).vector2((q) => {
				q.x = 100;
			});
			p.y = 5;
		});
		equal('a property edited inside its own block ends with the outer block\'s value', [holder.vector2.x, holder.vector2.y], [1, 5]);

		const unedited = new Node2D();
		check('an edited object shows no new key', JSON.stringify(Object.keys(node)) === JSON.stringify(Object.keys(unedited)) && Object.keys(holder).every((key) => key !== 'editable'));
		const forIn: string[] = [];
		for (const key in node) forIn.push(key);
		const forInUnedited: string[] = [];
		for (const key in unedited) forInUnedited.push(key);
		equal('an edited object shows no new key in for…in', forIn, forInUnedited);
		equal('an object never edited has the same own keys as one that was', Reflect.ownKeys(unedited).map(String), Reflect.ownKeys(node).map(String));
		check("console.log of an editable doesn't throw", thrownBy(() => console.log(edit(node))) === null);

		const hasSlot = (object: GodotObject): boolean => Object.getOwnPropertySymbols(object).some((key) => key.description === 'editable');
		const made = new Node2D();
		made.name = 'Made';
		this.add_child(made);
		const handed = this.get_node_or_null('Made');
		const fresh = new EditHolder();
		check('every object has its editable slot before its first edit: made with new, handed over by the engine, a singleton, a script instance', hasSlot(made) && handed !== null && hasSlot(handed) && hasSlot(this.get_tree().root) && hasSlot(Engine) && hasSlot(fresh));
		for (const each of [made, fresh, unedited, node, spatial, sprite, holder, other]) each.free();
	}

	// Editing an object leaves its hidden class as it was, since every object has the editable's slot from the start. If
	// edited and unedited objects of a class had two shapes, the layer's accessors, which they share, would turn
	// polymorphic and slow every property access on the class (docs/design.md, "Values"). V8's own map comparison says so
	// exactly, where a timing could not.
	editSameShape(): void {
		return onTarget("edit() leaves an object's hidden class as it was", {
			native: () => {
				const haveSameMap = new Function('a', 'b', 'return %HaveSameMap(a, b);') as (a: object, b: object) => boolean;
				const pairs: [string, GodotObject, GodotObject][] = [
					['a Node2D', new Node2D(), new Node2D()],
					['a Sprite2D', new Sprite2D(), new Sprite2D()],
					['a script instance', new EditHolder(), new EditHolder()],
				];
				for (const [what, edited, untouched] of pairs) {
					edit(edited as Node2D).position((p) => {
						p.x += 1;
					});
					check(`an edited and an unedited ${what} have the same hidden class`, haveSameMap(edited, untouched));
				}
				const marked = new Node2D();
				const plain = new Node2D();
				Object.defineProperty(marked, Symbol('mark'), { value: 1 });
				check('the hidden-class check tells an object with an added property from one without', !haveSameMap(marked, plain));
				for (const [, edited, untouched] of pairs) {
					edited.free();
					untouched.free();
				}
				marked.free();
				plain.free();
			},
			web: { skip: "the browser's engine has no %HaveSameMap" },
		}) as void;
	}

	// An edit block that uses its function's parameters, `this` and fields allocates nothing once V8 has optimized it:
	// the heap's used bytes around 100 edits equal those around 100 of the same change by hand. Compile synchronously
	// with %OptimizeFunctionOnNextCall so background TurboFan thread scheduling cannot race the warmup loop.
	editAllocations(): void {
		return onTarget('edit() allocates no more than the same change by hand', {
			native: () => {
				const prepareForOptimization = new Function('f', '%PrepareFunctionForOptimization(f);') as (f: unknown) => void;
				const optimizeOnNextCall = new Function('f', '%OptimizeFunctionOnNextCall(f);') as (f: unknown) => void;
				const optimizationStatus = new Function('f', 'return %GetOptimizationStatus(f);') as (f: unknown) => number;
				const TURBOFAN = 1 << 6;
				const holder = new EditHolder();
				const editPosition = (edit(holder) as unknown as { position: unknown }).position;
				const inlined = [edit, editPosition, holder.moveByParameter, holder.moveByParameterByHand, holder.moveBySpeed, holder.moveBySpeedByHand];
				const loops = {
					editByParameter: (count: number): void => {
						for (let at = 0; at < count; at++) holder.moveByParameter(at & 1 ? 1 : -1);
					},
					byHandByParameter: (count: number): void => {
						for (let at = 0; at < count; at++) holder.moveByParameterByHand(at & 1 ? 1 : -1);
					},
					editBySpeed: (count: number): void => {
						for (let at = 0; at < count; at++) holder.moveBySpeed(at & 1 ? 1 : -1);
					},
					byHandBySpeed: (count: number): void => {
						for (let at = 0; at < count; at++) holder.moveBySpeedByHand(at & 1 ? 1 : -1);
					},
				};
				const heap = (): [used: number, collections: number] => {
					const statistics = TypeScript.runtime_statistics(false);
					return [statistics.heap?.used ?? 0, statistics.collections?.count ?? 0];
				};
				const optimized = (name: string, loop: (count: number) => void): boolean => {
					if ((optimizationStatus(loop) & TURBOFAN) !== 0) return true;
					for (const target of inlined) prepareForOptimization(target);
					prepareForOptimization(loop);
					loop(32);
					optimizeOnNextCall(loop);
					loop(1);
					if ((optimizationStatus(loop) & TURBOFAN) !== 0) return true;
					check(`V8 optimizes ${name} for the allocation check`, false, `status 0x${optimizationStatus(loop).toString(16)}`);
					return false;
				};
				// Each count starts after a full collection, so no sweep of earlier garbage frees memory inside it, and with
				// the statistics' list of collections drained, so the two reads build the same object. The smallest of five
				// counts that no collection ran in: now and then something else in the process allocates during one.
				const bytes: Record<string, number> = {};
				for (const [name, loop] of Object.entries(loops)) {
					for (let attempt = 0; attempt < 5; attempt++) {
						TypeScript.collect_garbage();
						if (!optimized(name, loop)) break;
						TypeScript.runtime_statistics(true);
						const [usedBefore, collectionsBefore] = heap();
						loop(100);
						const [usedAfter, collectionsAfter] = heap();
						if (collectionsAfter === collectionsBefore) bytes[name] = Math.min(bytes[name] ?? Infinity, usedAfter - usedBefore);
					}
				}
				// An unoptimized edit block allocates 70 bytes or more per call, so 100 calls are plenty.
				const noMore = (what: string, edited = Infinity, byHand = 0): void => check(`100 edits whose block ${what} allocate no more than 100 changes by hand`, edited <= byHand, `${edited} bytes, by hand ${byHand}`);
				noMore('uses a parameter', bytes.editByParameter, bytes.byHandByParameter);
				noMore('reads this', bytes.editBySpeed, bytes.byHandBySpeed);
				holder.free();
			},
			web: { skip: 'the browser reports no heap' },
		}) as void;
	}

	containers(): void {
		const holder = new Node();
		holder.set_meta('data', { count: 3, ratio: 1.5, label: 'x', list: [1, 'two', new Vector2(3, 4)], nested: { deep: true } });
		const data = holder.get_meta('data');
		if (!isRecord(data)) {
			check('Dictionary comes back as an object', false, typeof data);
		} else {
			equal('int in a Dictionary', data.count, 3);
			equal('float in a Dictionary', data.ratio, 1.5);
			equal('string in a Dictionary', data.label, 'x');
			const list = data.list;
			check('Array in a Dictionary', Array.isArray(list) && list.length === 3 && list[1] === 'two');
			check('Vector2 in an Array', Array.isArray(list) && list[2] instanceof Vector2 && list[2].y === 4);
			const nested = data.nested ?? null;
			check('nested Dictionary', isRecord(nested) && nested.deep === true);
		}
		holder.set_meta('ids', new Map<Variant, Variant>([[1, 'one'], [2, 'two']]));
		const ids = holder.get_meta('ids');
		check('a Dictionary with non-string keys comes back as a Map', ids instanceof Map && ids.get(2) === 'two');
		holder.set_meta('nothing', null);
		equal('a null meta value removes it', holder.has_meta('nothing'), false);
		holder.free();
	}

	packedArrays(): void {
		const mesh = new MultiMesh();
		mesh.transform_format = MultiMesh.TRANSFORM_2D;
		mesh.instance_count = 2;
		const buffer = new Float32Array([1, 0, 0, 5, 0, 1, 0, 6, 1, 0, 0, 7, 0, 1, 0, 8]);
		mesh.set_buffer(buffer);
		const back = mesh.get_buffer();
		check('PackedFloat32Array round-trips as a Float32Array', back instanceof Float32Array && back.length === 16 && back[3] === 5 && back[15] === 8);
		const raw = Marshalls.base64_to_raw('aGk=');
		check('PackedByteArray comes back as a Uint8Array', raw instanceof Uint8Array && raw[0] === 104 && raw[1] === 105);
		equal('Uint8Array goes in as a PackedByteArray', Marshalls.raw_to_base64(new Uint8Array([104, 105])), 'aGk=');
		check('PackedStringArray comes back as string[]', Array.isArray(OS.get_cmdline_args()));
		const line = new Line2D();
		line.points = [new Vector2(1, 2), new Vector2(3, 4)];
		const points = line.points;
		check('PackedVector2Array round-trips', points.length === 2 && points[1] instanceof Vector2 && points[1].x === 3);
		line.free();
		const sequence = new OggPacketSequence();
		sequence.set_packet_granule_positions(new BigInt64Array([BEYOND_DOUBLE, -1n]));
		const positions = sequence.get_packet_granule_positions();
		check('PackedInt64Array round-trips as a BigInt64Array, exact past 2^53', positions instanceof BigInt64Array && positions[0] === BEYOND_DOUBLE && positions[1] === -1n);
		Reflect.apply(sequence.set_packet_granule_positions, sequence, [[3, 4n]]);
		equal('an array of numbers and bigints goes in as a PackedInt64Array', [...sequence.get_packet_granule_positions()].map(String), ['3', '4']);
		throws('a Float64Array is refused for a PackedInt64Array', () => Reflect.apply(sequence.set_packet_granule_positions, sequence, [new Float64Array([1])]), /BigInt64Array/);
		const holder = new Node();
		holder.set_meta('positions', new BigInt64Array([BEYOND_DOUBLE]));
		const stored = holder.get_meta('positions');
		check('a BigInt64Array in a Variant is a PackedInt64Array', typeof_(stored) === TYPE_PACKED_INT64_ARRAY && stored instanceof BigInt64Array && stored[0] === BEYOND_DOUBLE);
		holder.free();
		const astar = new AStar2D();
		astar.add_point(5n, Vector2.ZERO);
		check('an int64 argument takes a bigint', astar.has_point(5) && astar.get_point_ids()[0] === 5n);
		const random = new RandomNumberGenerator();
		random.seed = 12345n;
		check('a 64-bit property takes a bigint', random.seed === 12345);
	}

	callablesAndSignals(): void {
		const node = new Node();
		this.add_child(node);
		let renamed = 0;
		node.connect('renamed', () => {
			renamed += 1;
		});
		node.name = 'Renamed';
		equal('a JS function connected to an engine signal runs', renamed, 1);
		const received: Variant[] = [];
		node.add_user_signal('ping');
		node.connect('ping', (first: Variant, second: Variant) => {
			received.push(first, second);
		});
		node.emit_signal('ping', 1, 'two');
		equal('signal arguments reach the JS function', received, [1, 'two']);
		const many: Variant[] = [];
		node.add_user_signal('many');
		node.connect('many', (...values: Variant[]) => {
			many.push(...values);
		});
		node.emit_signal('many', 1, 2.5, 'three', true, null, node, 7, 8, 9, 'ten');
		equal('emit_signal with more arguments than fit on the stack', many.slice(0, 5), [1, 2.5, 'three', true, null]);
		check('an object argument after them arrives as the same object', many[5] === node);
		equal('the arguments past the eighth arrive in order', many.slice(6), [7, 8, 9, 'ten']);
		const handler = (): number => 42;
		node.set_meta('handler', handler);
		check('a JS function stored in the engine comes back as the same function', node.get_meta('handler') === handler);
		const connections = node.get_signal_connection_list('ping');
		check('connections are visible to the engine', connections.length === 1);
		node.free();
	}

	signalProperties(): void {
		const parent = new Node();
		const child = new Node();
		const entered: Node[] = [];
		const onEntered = (node: Node): void => {
			entered.push(node);
		};
		check('a signal property is a Signal for its object and name', parent.child_entered_tree instanceof Signal && parent.child_entered_tree.object === parent && parent.child_entered_tree.name === 'child_entered_tree');
		equal('connect through a signal property', parent.child_entered_tree.connect(onEntered), OK);
		check('is_connected through a signal property', parent.child_entered_tree.is_connected(onEntered));
		this.add_child(parent);
		parent.add_child(child);
		check('an engine signal reaches a handler connected through its property, with its argument', entered.length === 1 && entered[0] === child);
		parent.child_entered_tree.disconnect(onEntered);
		check('disconnect through a signal property', !parent.child_entered_tree.is_connected(onEntered) && !parent.child_entered_tree.has_connections());
		const button = new Button();
		let pressed = 0;
		button.pressed.connect(() => {
			pressed += 1;
		});
		button.pressed.emit();
		equal('emit through a signal property', pressed, 1);
		button.free();
		parent.free();
		const bunny = new Bunny();
		let height = 0;
		bunny.hopped.connect((value) => {
			height = value;
		});
		bunny.hopped.emit(6);
		equal('a declared signal field is a signal property', height, 6);
		check('a script signal property names its signal', bunny.hopped.name === 'hopped' && bunny.hopped.get_connections().length === 1);
		bunny.free();
		const loud = new LoudBunny();
		equal('LoudBunny\'s signal adds to Bunny\'s', scriptSignals(loud), ['hopped: height', 'landed: distance']);
		let landed = 0;
		loud.landed.connect((distance) => {
			landed = distance;
		});
		loud.hopped.emit(2);
		loud.landed.emit(4);
		check('a subclass emits its base class\'s signals and its own', loud.has_signal('hopped') && landed === 4, `landed ${landed}`);
		loud.free();
	}

	lifetime(): void {
		const node = new Node();
		node.free();
		throws('calling a method on a freed object throws', () => node.get_name(), /freed/);
		throws('reading a property of a freed object throws', () => node.name, /freed/);
		check('is_instance_valid sees a freed object', !is_instance_valid(node));
		const counted = new RefCounted();
		equal('a new RefCounted is held once, by JS', counted.get_reference_count(), 1);
		throws('a RefCounted cannot be freed', () => counted.free(), /RefCounted/);
		const resource = new Resource();
		const holder = new Node();
		holder.set_meta('resource', resource);
		equal('the engine adds its own reference', resource.get_reference_count(), 2);
		check('the engine hands back the same wrapper', holder.get_meta('resource') === resource);
		holder.remove_meta('resource');
		equal('the engine drops its reference', resource.get_reference_count(), 1);
		holder.free();
		const kept = new Node();
		check('object ids are exact bigints', typeof kept.get_instance_id() === 'bigint');
		check('instance_from_id finds the same object', instance_from_id(kept.get_instance_id()) === kept);
		check('is_instance_id_valid with a live id', is_instance_id_valid(kept.get_instance_id()));
		kept.free();
		const plain = new Node();
		const plainId = plain.get_instance_id();
		plain.free();
		check('is_instance_id_valid with a freed id', !is_instance_id_valid(plainId));
		const counter = new RefCounted();
		check('a RefCounted id is exact past 2^53', instance_from_id(counter.get_instance_id()) === counter);
		const uid = ResourceUID.create_id();
		check('resource UIDs are exact bigints', typeof uid === 'bigint' && ResourceUID.text_to_id(ResourceUID.id_to_text(uid)) === uid);
	}

	scriptClasses(): void {
		const stored = this.get_node_or_null('Stored');
		check('a scene node with a script is the script class', stored instanceof Bunny);
		if (stored instanceof Bunny) {
			equal('the scene file overrides an export', stored.speed, 7.5);
			equal('an export not in the scene keeps its default', stored.label, 'bunny');
			equal('_ready ran once', stored.readyCalls, 1);
			equal('the engine reads an export', stored.get('speed'), 7.5);
		}
		const bunny = new Bunny();
		check('new Bunny() is a Bunny and a Node2D', bunny instanceof Bunny && bunny instanceof Node2D);
		check('new Bunny() has its script attached', bunny.get_script() !== null);
		equal('export default on a JS-constructed object', bunny.speed, 2.5);
		equal('class fields initialise', bunny.frames, 0);
		bunny.set('speed', 4);
		equal('the engine writes an export', bunny.speed, 4);
		bunny.set('frames', 9);
		equal('the engine writes a plain field', bunny.frames, 9);
		equal('the engine reads a plain field', bunny.get('frames'), 9);
		bunny.set('rotation', 0.25);
		near('the engine writes a native property past the script', bunny.rotation, 0.25);
		near('the engine reads a native property past the script', bunny.get('rotation') as number, 0.25);
		equal('the engine reads a missing property as null', bunny.get('late_field'), null);
		(bunny as unknown as Record<string, number>).late_field = 5;
		equal('the engine reads a field added after construction', bunny.get('late_field'), 5);
		bunny.set('late_field', 6);
		equal('the engine writes a field added after construction', (bunny as unknown as Record<string, number>).late_field, 6);
		Object.defineProperty(bunny, 'skew', { value: 1, writable: true, enumerable: true, configurable: true });
		bunny.set('skew', 0.5);
		near('the engine writes a native property past a JS field of its name', bunny.get('skew') as number, 0.5);
		equal('a JS field named like a native property keeps its value', (bunny as unknown as Record<string, number>).skew, 1);
		delete (bunny as unknown as Record<string, number>).skew;
		check('has_signal sees a declared signal', bunny.has_signal('hopped'));
		let heard: Variant = null;
		bunny.connect('hopped', (height: Variant) => {
			heard = height;
		});
		equal('engine calls a script method and gets its result', bunny.call('hop', 3), 12);
		equal('a script signal reaches a JS listener', heard, 3);
		equal('script method changed engine state', bunny.position.y, -3);
		check('has_method sees a script method', bunny.has_method('hop'));
		this.add_child(bunny);
		equal('_ready runs on a JS-constructed script object', bunny.readyCalls, 1);
		bunny.name = 'Spawned';
		equal('a loaded script is a TypeScript', ResourceLoader.load('res://src/counter.ts')?.get_class(), 'TypeScript');
		const counter = new Counter();
		equal('a RefCounted script object is held once, by JS', counter.get_reference_count(), 1);
		equal('a RefCounted script method', counter.bump(), 1);
		equal('the engine calls a RefCounted script method', counter.call('bump'), 2);
		throws('call() of a missing method names the base class and its script', () => counter.call('missing'), /^Invalid call\. Nonexistent function 'missing' in base 'RefCounted \(counter\.ts\)'\.$/);
		const hoppers = new Node();
		const first = new Bunny();
		const second = new Bunny();
		hoppers.add_child(first);
		hoppers.add_child(second);
		let unseen = 0;
		first.connect('hopped', () => {
			for (let i = 0; i < 40000; i++) if (first.has_method(`suite_unseen_${i}`)) unseen++;
		});
		hoppers.propagate_call('hop', [2]);
		equal('a name argument outlives 40,000 new names made by JS during the call', [first.position.y, second.position.y, unseen], [-2, -2, 0]);
		hoppers.free();
	}

	staticsSingletonsEnumsUtilities(): void {
		check('static method', FileAccess.file_exists('res://addons/typescript/typescript.gdextension'));
		check('static method returning a string', FileAccess.get_file_as_string('res://addons/typescript/typescript.gdextension').includes('typescript_library_init'));
		const file = FileAccess.open('res://addons/typescript/typescript.gdextension', FileAccess.READ);
		check('static method returning a RefCounted', file instanceof FileAccess);
		if (file) {
			equal('a returned RefCounted is held once, by JS', file.get_reference_count(), 1);
			equal('a returned RefCounted works', file.get_line(), '[configuration]');
			file.close();
		}
		const version = Engine.get_version_info();
		equal('singleton method returning a Dictionary', version.major, 4);
		check('singleton method returning an int', Time.get_ticks_usec() > 0);
		check('ClassDB singleton', ClassDB.class_exists('Node2D'));
		equal('class enum', Node.ProcessMode.PROCESS_MODE_DISABLED, 4);
		equal('class constant', Node.PROCESS_MODE_DISABLED, 4);
		equal('an inherited class constant', Node2D.PROCESS_MODE_DISABLED, 4);
		check('class constructors inherit like ES classes', Object.getPrototypeOf(Node2D) === CanvasItem);
		equal('global enum', Key.KEY_A, 65);
		equal('global enum value', KEY_A, 65);
		equal('global constant', OK, 0);
		equal('a global enum is an object of its members', VerticalAlignment.VERTICAL_ALIGNMENT_CENTER, 1);
		equal('a global enum member under its GDScript name', VERTICAL_ALIGNMENT_CENTER, VerticalAlignment.VERTICAL_ALIGNMENT_CENTER);
		equal('a class enum member under its GDScript name', Environment.BG_SKY, Environment.BGMode.BG_SKY);
		let background = Environment.BG_COLOR;
		background = Environment.BG_SKY;
		equal('a GDScript-named constant widens to its enum in a let', background, Environment.BGMode.BG_SKY);
		const mouseMode: Input.MouseMode = Input.MouseMode.MOUSE_MODE_HIDDEN;
		equal('a singleton\'s enum', mouseMode, Input.MOUSE_MODE_HIDDEN);
		const centred = new Label();
		centred.vertical_alignment = VerticalAlignment.VERTICAL_ALIGNMENT_CENTER;
		equal('an enum property round-trips', centred.vertical_alignment, VERTICAL_ALIGNMENT_CENTER);
		centred.free();
		const environment = new Environment();
		environment.background_mode = Environment.BGMode.BG_SKY;
		equal('a class enum property round-trips', environment.background_mode, Environment.BG_SKY);
		equal('an engine enum exports by its member names', enumerated(Environment.BGMode, Environment.BG_SKY).hint_string, 'BG_CLEAR_COLOR:0,BG_COLOR:1,BG_SKY:2,BG_CANVAS:3,BG_KEEP:4,BG_CAMERA_FEED:5,BG_MAX:6');
		equal('utility function', sin(0), 0);
		equal('vararg utility function', str(1, 'a', true), '1atrue');
		equal('Variant utility function', lerp(0, 10, 0.5), 5);
		equal('typed utility function', clampf(5, 0, 1), 1);
		onTarget('console is routed to Godot, not V8\'s silent built-in', {
			native: () => check('console is routed to Godot, not V8\'s silent built-in', !String(console.log).includes('[native code]')),
			web: { skip: "scripts share the browser's console, where Godot's web build prints" },
		});
	}

	runtimeStatistics(): void {
		const statistics = TypeScript.runtime_statistics(false);
		equal('runtime_statistics names the engine', statistics.engine, onWeb() ? 'browser' : 'v8');
		check('runtime_statistics reports the release queue', typeof statistics.release.released === 'number' && typeof statistics.release.release_usec === 'number' && typeof statistics.release.queue === 'number' && typeof statistics.release.queue_max === 'number');
		check('runtime_statistics counts the Callables held', typeof statistics.function_callables === 'number' && statistics.function_callables >= 0);
		const heapReported = statistics.heap !== undefined && statistics.heap.used > 0 && statistics.heap.total >= statistics.heap.used && statistics.heap.limit > 0;
		onTarget('runtime_statistics reports V8\'s heap', {
			native: () => check('runtime_statistics reports V8\'s heap', heapReported),
			// Only Chromium's browsers give a page performance.memory; Firefox and Safari give it no size of their heap.
			web: () => {
				const pageHasHeap = (globalThis as { performance?: { memory?: unknown } }).performance?.memory !== undefined;
				check('runtime_statistics reports the heap exactly where the page has performance.memory', pageHasHeap ? heapReported : statistics.heap === undefined, JSON.stringify(statistics.heap));
			},
		});
		onTarget('runtime_statistics reports V8\'s collections by type', {
			native: () => equal('runtime_statistics reports V8\'s collections by type', Object.keys(statistics.collections?.by_type ?? {}).sort(), ['incremental_marking', 'mark_sweep_compact', 'minor_mark_sweep', 'process_weak_callbacks', 'scavenge']),
			web: () => check('runtime_statistics reports no collections in the browser, which reports none to a page', statistics.collections === undefined),
		});
		const fromClassDB = ClassDB.class_call_static('TypeScript', 'runtime_statistics', false);
		check('runtime_statistics answers through ClassDB, as GDScript calls it', isRecord(fromClassDB) && fromClassDB.engine === statistics.engine && isRecord(fromClassDB.release ?? null));
		onTarget('scripts see no gc global', {
			native: () => equal('scripts see no gc global', typeof (globalThis as { gc?: unknown }).gc, 'undefined'),
			web: { skip: "scripts share the page's globals, and the test harness gives the page the browser's gc" },
		});
		const threads = TypeScript.thread_statistics();
		check('thread_statistics counts no runtime asked for off the main thread', threads.runtime_refused_off_main_thread === 0 && threads.constructed_off_main_thread === 0);
		const counter = new Counter();
		const bunny = new Bunny();
		const scripted = new Resource();
		scripted.set_script(ResourceLoader.load('res://src/textured-resource.ts'));
		check('an object made on the main thread is never waiting for set-up', [counter, bunny, scripted, this].every((object) => !TypeScript.is_waiting_for_set_up(object)));
		bunny.free();
	}

	errors(): void {
		const node = new Node();
		throws('a non-object where an object is expected', () => node.add_child(5 as unknown as Node), /Godot object/);
		throws('an object of the wrong class', () => node.add_child(new RefCounted() as unknown as Node), /wrong class/);
		throws('a native method called on the wrong receiver', () => Node2D.prototype.get_rotation.call(node), /Illegal invocation/);
		const bunny = new Bunny();
		announceExpectedError('Bunny.explode throws "bunny exploded"');
		equal('a JS exception inside an engine-invoked method is reported, not fatal', bunny.call('explode'), null);
		bunny.free();
		node.free();
		let ranOnWorker = false;
		announceExpectedError('a worker thread calls a JS function');
		const task = WorkerThreadPool.add_task(() => {
			ranOnWorker = true;
		});
		WorkerThreadPool.wait_for_task_completion(task);
		onTarget('a JS function called from a worker thread is refused, not run', {
			native: () => check('a JS function called from a worker thread is refused, not run', !ranOnWorker),
			web: () => check('a WorkerThreadPool task runs a JS function on the caller, the main thread, with no threads on the web', ranOnWorker),
		});
	}

	treeAccessors(tree: SceneTree): void {
		check('get_tree inside the tree returns the tree', this.get_tree() === tree);
		check('get_viewport and get_window inside the tree return the root', this.get_viewport() === tree.root && this.get_window() === tree.root);
		const flat = new Node2D();
		const spatial = new Node3D();
		this.add_child(flat);
		this.add_child(spatial);
		check('get_world_2d and get_world_3d inside the tree return worlds', flat.get_world_2d() instanceof World2D && spatial.get_world_3d() instanceof World3D);
		check('multiplayer inside the tree is the MultiplayerAPI', flat.multiplayer instanceof MultiplayerAPI);
		flat.free();
		spatial.free();
		const outsideFlat = new Node2D();
		const outsideSpatial = new Node3D();
		announceExpectedError('get_tree outside a tree');
		throws('get_tree outside a tree throws', () => outsideFlat.get_tree(), /^Node2D\.get_tree\(\): the node is not in a scene tree$/);
		throws('get_viewport outside a tree throws', () => outsideFlat.get_viewport(), /^Node2D\.get_viewport\(\): the node is not in a scene tree$/);
		throws('get_window outside a tree throws', () => outsideFlat.get_window(), /^Node2D\.get_window\(\): the node is not in a scene tree$/);
		announceExpectedError('get_world_2d outside a tree');
		throws('get_world_2d outside a tree throws', () => outsideFlat.get_world_2d(), /^Node2D\.get_world_2d\(\): the node is not in a scene tree$/);
		announceExpectedError('get_world_3d outside a tree');
		throws('get_world_3d outside a tree throws', () => outsideSpatial.get_world_3d(), /^Node3D\.get_world_3d\(\): the node is not in a scene tree$/);
		throws('multiplayer outside a tree throws', () => outsideFlat.multiplayer, /^Node2D\.get_multiplayer\(\): the node is not in a scene tree$/);
		outsideFlat.free();
		outsideSpatial.free();
	}

	requiredResults(tree: SceneTree): void {
		const moved = new Node2D();
		moved.name = 'Moved';
		this.add_child(moved);
		const tween: Tween = this.create_tween();
		const tweener = tween.tween_property(moved, 'position', new Vector2(5, 0), 0.1).set_trans(Tween.TRANS_BACK).set_ease(Tween.EASE_OUT).set_delay(0);
		check('a Tween\'s builder methods chain without null checks', tween.set_parallel(true).set_loops(1).chain().parallel() === tween && tweener.as_relative() === tweener);
		announceExpectedError('tween_property on a missing property');
		throws('tween_property on a missing property throws', () => tween.tween_property(moved, 'missing', 1, 0.1), /^Tween\.tween_property\(\) returned null: Godot's error above says why$/);
		tween.kill();
		const unused = tree.create_tween();
		check('SceneTree.create_tween and create_timer return their objects', unused instanceof Tween && tree.create_timer(0) instanceof SceneTreeTimer);
		unused.kill();
		const root: Window = tree.root;
		check('SceneTree.root is the root Window', root === this.get_window());
		const found: Node = this.get_node('Moved');
		check('get_node returns the node at its path', found === moved);
		announceExpectedError('get_node on a missing path');
		throws('get_node on a missing path throws, naming the path', () => this.get_node('Missing/Child'), /^Node\.get_node\("Missing\/Child"\): node not found$/);
		check('get_node_or_null on a missing path returns null', this.get_node_or_null('Missing/Child') === null);
		moved.free();
	}

	typedNodeLookups(): void {
		const moved = new Node2D();
		moved.name = 'Moved';
		this.add_child(moved);
		const found: Node2D = this.get_node('Moved', Node2D);
		check('get_node with a class returns the node as that class', found === moved);
		throws('get_node with another class throws, naming both', () => this.get_node('Moved', Label), /^Node\.get_node\("Moved"\): expected Label, found Node2D$/);
		announceExpectedError('get_node with a class on a missing path');
		throws('get_node with a class on a missing path throws, naming the path', () => this.get_node('Missing', Label), /^Node\.get_node\("Missing"\): node not found$/);
		const stored: Bunny = this.get_node('Stored', Bunny);
		check('get_node with a script class returns the script instance', stored instanceof Bunny && stored.speed === 7.5);
		check('get_node with the engine base of a script class returns the script instance', this.get_node('Stored', Node2D) === stored);
		throws('get_node with a script class on a plain node throws', () => this.get_node('Moved', Bunny), /^Node\.get_node\("Moved"\): expected Bunny, found Node2D$/);
		throws('get_node with another script class throws, naming the script classes', () => this.get_node('Stored', Shadowed), /^Node\.get_node\("Stored"\): expected Shadowed, found Bunny$/);
		const optional: Bunny | null = this.get_node_or_null('Stored', Bunny);
		check('get_node_or_null with a class returns the node as that class', optional === stored);
		check('get_node_or_null with a class on a missing path returns null', this.get_node_or_null('Missing', Label) === null);
		throws('get_node_or_null with another class throws', () => this.get_node_or_null('Moved', Label), /^Node\.get_node_or_null\("Moved"\): expected Label, found Node2D$/);
		moved.free();
	}

	declarations(): void {
		const declared = new Declared();
		const defaults = (object: Declared): unknown[] => [object.speed, object.count, object.icon, object.target, object.waypoints, object.mode, object.gait, object.mood, object.level, object.ratio, object.reach, object.path, object.label, object.awake, object.buddy, object.tint.equals(new Color()), object.trigger, object.saved, object.plain];
		const expectedDefaults = [200, 3, null, null, [], 'a', 0, 'calm', 5, 0.5, 0, '', 'x', true, null, true, '', 4, 1];
		equal('declared properties have their defaults in an object made with new', defaults(declared), expectedDefaults);
		equal('an int property from inspect(int()) reaches the engine as an int', typeof_(declared.get('count')), 2);
		const defaultKind = gdscriptObject(['extends RefCounted', 'func kind(script: Script, name: String) -> int:', '\treturn typeof(script.get_property_default_value(name))'], new RefCounted());
		equal('inspect_range\'s default is a float unless it is int()', ['level', 'volume', 'reach'].map((name) => defaultKind.call('kind', declared.get_script(), name)), [2, 3, 3]);
		const attached = new Node2D();
		attached.set_script(declared.get_script());
		const engineMade = instance_from_id(attached.get_instance_id());
		if (engineMade instanceof Declared) equal('declared properties have their defaults in an object the engine constructs', defaults(engineMade), expectedDefaults);
		else check('the engine constructs the declared class around a node', false, String(engineMade));
		attached.free();
		check('{ tool: true } makes a tool script', (declared.get_script() as Script).is_tool());
		check('a tool script\'s editor_interface is null in a game', declared.editor_interface === null);
		const gdscript = gdscriptObject(GDSCRIPT_DECLARED, new Node2D());
		const rpcConfig = (declared.get_script() as Script).get_rpc_config();
		equal('static rpc gives the rpc config GDScript\'s @rpc gives', rpcConfig, (gdscript.get_script() as Script).get_rpc_config());
		equal('static rpc configures each method it names', Object.keys(rpcConfig as object), ['ping', 'move']);
		equal('signal() gives its arguments\' names and types as GDScript\'s signal does', signalArguments(declared.get_script() as Script, 'hit'), signalArguments(gdscript.get_script() as Script, 'hit'));
		gdscript.free();
		const gdscriptLanded = gdscriptObject(['extends Node2D', 'signal landed(bunny: Sprite2D)'], new Node2D());
		equal('a signal argument of a class carries its engine class, as in GDScript', signalArguments(ResourceLoader.load('res://src/bunnymark/bunny.ts') as Script, 'landed'), signalArguments(gdscriptLanded.get_script() as Script, 'landed'));
		gdscriptLanded.free();

		equal('signal() declares a script signal with its argument names', scriptSignals(declared), ['hit: damage source note']);
		const hits: unknown[] = [];
		declared.hit.connect((damage, source, note) => hits.push(damage, source, note));
		declared.hit.emit(3, 'spike', 'sharp');
		equal('a signal field emits its signal', hits, [3, 'spike', 'sharp']);
		check('a signal field is a Signal of the object', declared.hit instanceof Signal && declared.hit.name === 'hit' && declared.hit.object === declared);
		// Every engine throws a TypeError for an assignment to a read-only property in strict mode, each worded its own
		// way, so the check reads only the class.
		const assignedSignal = thrownBy(() => {
			(declared as { hit: unknown }).hit = null;
		});
		check('a signal field can\'t be assigned', assignedSignal instanceof TypeError, String(assignedSignal));
		const reader = gdscriptObject(['extends RefCounted', 'func kind(node: Object, name: String) -> int:', '\treturn typeof(node.get(name))', 'func press(node: Object) -> void:', '\tnode.get("shout").call()'], new RefCounted());
		const TYPE_SIGNAL = 26;
		const TYPE_CALLABLE = 25;
		equal('the engine\'s get of a signal field gives Godot\'s Signal, as for a GDScript signal', reader.call('kind', declared, 'hit'), TYPE_SIGNAL);
		equal('the engine\'s get of a tool button gives a Callable', reader.call('kind', declared, 'shout'), TYPE_CALLABLE);
		reader.call('press', declared);
		equal('a tool button\'s Callable calls the method it presses', declared.shouts, 1);

		const child = new DeclaredChild();
		const childProperties = [...describedExports(child).keys()];
		check('a subclass\'s declarations add to its base class\'s', ['count', 'icon', 'level', 'extra'].every((name) => childProperties.includes(name)), childProperties.join(' '));
		equal('a subclass\'s speed: inspect(50) changes the default and keeps its place', [child.speed, (child.get_script() as Script).get_property_default_value('speed'), child.count, child.extra, childProperties.indexOf('speed') < childProperties.indexOf('extra')], [50, 50, 3, 7, true]);
		equal('a subclass\'s signals add to its base class\'s', scriptSignals(child), ['hit: damage source note', 'healed: ']);
		equal('a subclass\'s static rpc adds to its base class\'s', Object.keys((child.get_script() as Script).get_rpc_config() as object), ['ping', 'move', 'heal']);
		check('a subclass inherits { tool: true }', (child.get_script() as Script).is_tool());
		check('a subclass of a tool script declared without flags has editor_interface, null in a game', child.editor_interface === null);
		let healed = 0;
		child.healed.connect(() => (healed += 1));
		child.healed.emit();
		equal('a subclass\'s signal field emits', healed, 1);
		child.free();
		declared.free();

		const initialized = new FieldInitializers();
		equal('a field initialiser reads a declared default in an object made with new', initialized.doubled, 6);
		equal('a field initialiser reads a declared signal', initialized.hitName, 'hit');
		check('a script without { tool: true } has no editor_interface', !('editor_interface' in initialized));
		const constructed = new Node();
		constructed.set_script(initialized.get_script());
		const engineInitialized = instance_from_id(constructed.get_instance_id());
		check('a field initialiser reads a declared default in an object the engine constructs', engineInitialized instanceof FieldInitializers && engineInitialized.doubled === 6, String(engineInitialized));
		constructed.free();
		initialized.count = 5;
		const initializedScene = new PackedScene();
		initializedScene.pack(initialized);
		const fromScene = initializedScene.instantiate();
		check('a scene\'s saved value arrives after the field initialisers ran', fromScene instanceof FieldInitializers && fromScene.count === 5 && fromScene.doubled === 6, fromScene instanceof FieldInitializers ? `count ${fromScene.count}, doubled ${fromScene.doubled}` : String(fromScene));
		fromScene?.free();
		initialized.free();

		const grouped = new Grouped();
		const groupedGdscript = gdscriptObject(GDSCRIPT_GROUPED, new Node());
		const groupNames = ['Hero', 'health', 'armour', 'Movement', 'move_speed', 'Jump', 'move_jumps', '', 'Combat', 'combat_jumps', 'title'];
		const groupedProperties = orderedProperties(grouped, groupNames);
		equal('group(), subgroup() and category() give GDScript\'s group entries, in place', groupedProperties, orderedProperties(groupedGdscript, groupNames));
		equal('every group entry and field is listed, a subgroup name under two groups in each', groupedProperties.map((property) => property[0]), ['Hero', 'health', 'armour', 'Movement', 'move_speed', 'Jump', 'move_jumps', '', '', 'Combat', 'Jump', 'combat_jumps', '', '', 'title']);
		grouped.free();
		groupedGdscript.free();
		const groupedChild = new GroupedChild();
		equal('a subclass calling group() again keeps its field under its own header, after the base\'s entries', orderedProperties(groupedChild, [...groupNames, 'move_dash']).map((property) => property[0]), ['Hero', 'health', 'armour', 'Movement', 'move_speed', 'Jump', 'move_jumps', '', '', 'Combat', 'Jump', 'combat_jumps', '', '', 'title', 'Movement', 'move_dash', '']);
		groupedChild.free();

		const readyFields = new ReadyFields();
		const readyChild = new Node();
		readyChild.name = 'Child';
		const readyLabel = new Label();
		readyLabel.name = 'Label';
		readyChild.add_child(readyLabel);
		readyFields.add_child(readyChild);
		this.add_child(readyFields);
		equal('onready fields are set before _ready runs', readyFields.seenInReady, ['Child', true]);
		check('onready with a class gives that node', readyFields.label === readyLabel && readyFields.child === readyChild);
		readyFields.free();
		const readyOnly = new ReadyFieldsOnly();
		const onlyChild = new Node2D();
		onlyChild.name = 'Child';
		readyOnly.add_child(onlyChild);
		this.add_child(readyOnly);
		check('onready fields are set in a script without _ready', readyOnly.child === onlyChild);
		readyOnly.free();

		const abstractScript = ResourceLoader.load('res://src/abstract-shape.ts') as Script;
		check('{ abstract: true } makes an abstract script', abstractScript.is_abstract());
		const refused = new Node2D();
		announceExpectedError('set_script with an abstract script');
		refused.set_script(abstractScript);
		check('the engine won\'t attach an abstract script', refused.get_script() === null);
		refused.free();
		const concrete = new ConcreteShape();
		check('a subclass of an abstract script is not abstract', !(concrete.get_script() as Script).is_abstract());
		concrete.free();

		const untooledNode = new Node();
		const [, toolErrors] = withLoggedErrors('static buttons in a script without { tool: true }', () => untooledNode.set_script(ResourceLoader.load('res://src/untooled-button.ts')));
		check('a tool button without { tool: true } reports GDScript\'s error', toolErrors.some((error) => error.includes('TypeScript: res://src/untooled-button.ts: shout: Tool buttons can only be used in tool scripts (pass { tool: true } to script()).')), toolErrors.join(' | '));
		check('a tool button without { tool: true } gives no button', !describedExports(untooledNode).has('shout'));
		untooledNode.free();
	}

	// Godot asks about a script no instance was made of: everything comes from evaluating its module.
	declarationsWithoutAnInstance(): void {
		const unconstructed = ResourceLoader.load('res://src/unconstructed.ts') as Script;
		check('the property list of a script without an instance', (unconstructed.get_script_property_list() as { name: string }[]).some((property) => property.name === 'power'));
		equal('a default of a script without an instance', unconstructed.get_property_default_value('power'), 3.5);
		equal('the signals of a script without an instance, with their types', signalArguments(unconstructed, 'fired'), [['strength', 3, '', 0]]);
		check('is_tool of a script without an instance', unconstructed.is_tool());
		equal('the rpc config of a script without an instance', Object.keys(unconstructed.get_rpc_config() as object), ['fire']);
		equal('answering those constructs no instance', unconstructedConstructions, 0);
	}

	resourceDefaults(): void {
		const gem = ResourceLoader.load('res://defaults/gem.tres');
		const texturedScript = ResourceLoader.load('res://src/textured.ts') as Script;
		check('a resource default is the loaded resource', gem !== null && texturedScript.get_property_default_value('icon') === gem);
		const textured = new Textured();
		check('an instance holds the resource default itself', textured.icon === gem, String(textured.icon));
		check('a resource property without a default is null', textured.plain === null);
		const sceneText = (): string => {
			const packed = new PackedScene();
			packed.pack(textured);
			ResourceSaver.save(packed, 'user://textured.tscn');
			return FileAccess.get_file_as_string('user://textured.tscn');
		};
		const unchanged = sceneText();
		check('a packed scene leaves out a property equal to its resource default', !unchanged.includes('icon ='), unchanged);
		textured.icon = new GradientTexture2D();
		check('a packed scene saves another resource', sceneText().includes('icon = SubResource('));
		textured.icon = null;
		check('a packed scene saves null in place of the default', sceneText().includes('icon = null'));
		textured.free();
		const resource = new TexturedResource();
		ResourceSaver.save(resource, 'user://textured.tres');
		const resourceText = FileAccess.get_file_as_string('user://textured.tres');
		check('a .tres leaves out a property equal to its resource default', resourceText.includes('script = ') && !resourceText.includes('icon'), resourceText);

		const [missing, errors] = withLoggedErrors('a resource default whose path does not exist', () => [new MissingDefault(), new MissingDefault()]);
		equal('a resource default that does not load is reported once, with its path', errors.filter((error) => error.includes('icon: its default res://defaults/missing.tres did not load')).length, 1);
		check('a resource default that does not load is null', missing.every((node) => node.icon === null));
		for (const node of missing) node.free();

		const [looped, loopErrors] = withLog(() => ResourceLoader.load('res://defaults/looped.tres'));
		const loopedDefault = ResourceLoader.load('res://defaults/looped-default.tres');
		check('a default whose own script asks for it loads, with no error', looped !== null && loopErrors.length === 0, loopErrors.join(' | '));
		check('the outer resource holds the loaded default', looped?.get('next') === loopedDefault && loopedDefault !== null);
		check('the script\'s default is the same resource', (ResourceLoader.load('res://src/looped.ts') as Script).get_property_default_value('next') === loopedDefault);
		// The script holds its default, which holds the script: a reference cycle, as a GDScript preload of a resource
		// of its own script makes. Taking the script off the default frees both at exit.
		loopedDefault?.set_script(null);

		// Loading the default first, Godot refuses each nested load of the same path as a cycle and logs that it failed
		// (the install and the initialiser check each ask); those asks get null, and the default is not marked failed.
		const [reversedDefault, reversedErrors] = withLoggedErrors('a default loaded before the resource that leaves it out (Godot\'s cyclic load)', () => ResourceLoader.load('res://defaults/looped-reversed-default.tres'));
		const reversed = ResourceLoader.load('res://defaults/looped-reversed.tres');
		check('a default loaded first gives no TypeScript error', reversedDefault !== null && !reversedErrors.some((error) => error.includes('TypeScript')), reversedErrors.join(' | '));
		check('a resource loaded after its default holds that default', reversed?.get('next') === reversedDefault && reversedDefault !== null, String(reversed?.get('next')));
		check('a default loaded first is the script\'s default', (ResourceLoader.load('res://src/looped-reversed.ts') as Script).get_property_default_value('next') === reversedDefault);
		reversedDefault?.set_script(null);
	}

	declarationChecks(): void {
		const contradictingScript = ResourceLoader.load('res://src/contradicting-initializer.ts');
		const first = new Node();
		const second = new Node();
		const [, warnings] = withLoggedErrors('a field initialiser that contradicts its declared default', () => {
			first.set_script(contradictingScript);
			second.set_script(contradictingScript);
		});
		const contradictions = warnings.filter((warning) => warning.includes('contradicting-initializer.ts'));
		onTarget('a field initialiser that contradicts its declared default is reported once per script', {
			native: () => {
				equal('a field initialiser that contradicts its declared default is reported once per script', contradictions.length, 1);
				check('the report names the field, its value and its declared default', contradictions[0]?.includes("the field 'speed' is initialised to 5, but its declared default is 120") ?? false, String(contradictions[0]));
			},
			web: { skip: 'the page does not compare an instance\'s fields with their declared defaults' },
		});
		first.free();
		second.free();

		const arrowNode = new Node();
		const [, arrowErrors] = withLoggedErrors('a tool button pressing an arrow-function field', () => arrowNode.set_script(ResourceLoader.load('res://src/arrow-button.ts')));
		check('a button pressing an arrow-function field is reported', arrowErrors.some((error) => error.includes('res://src/arrow-button.ts: go names no method of the class')), arrowErrors.join(' | '));
		check('a button pressing an arrow-function field gives no button', !describedExports(arrowNode).has('go'));
		arrowNode.free();
	}

	refusedDeclarations(): void {
		throws('a live engine object as a resource default is refused', () => inspect(Texture2D, { default: new GradientTexture2D() } as never), /a default can't be an engine object/);
		throws('a live engine object as a default is refused', () => inspect(new GradientTexture2D() as never), /a default can't be an engine object/);
		throws('a live engine object inside a default is refused', () => inspect([new GradientTexture2D()] as never), /a default can't be an engine object/);
		throws('a path default on a node picker is refused', () => inspect(Node2D as never, { default: 'res://x.tscn' }), /a node's default is null/);
		throws('a resource default that is not a res:// or uid:// path is refused', () => inspect(Texture2D, { default: 'gem.tres' } as never), /'res:\/\/…' or 'uid:\/\/…'/);
		throws('a value that is not a declaration is refused', () => script(Node2D, { speed: 120 } as never), /'speed' is not a declaration/);
		throws('an integer-like key is refused', () => script(Node2D, { 1: inspect(1) }), /'1' can't be declared/);
		throws('a type token as a default is refused', () => inspect(float as never), /not the type token/);
		throws('a type token as a class is refused', () => inspect(int as never), /not the type token/);
		throws('a name as the default of names with values is refused', () => inspect_enum('Walk:0', 'Run:1', { default: 'Run:1' } as never), /the names have values/);
		throws('onready() outside a Node is refused', () => script(RefCounted, { child: onready('Child') }), /is not a Node/);
	}

	exportHints(): void {
		const { expected, gdscript } = gdscriptExports();
		const exported = new Declared();
		const actual = describedExports(exported);
		for (const name of DECLARED_FIELDS) {
			if (name === 'shout') continue;
			equal(`the declaration of ${name} registers it as GDScript's annotation does`, actual.get(name), expected.get(name) ?? 'missing in GDScript');
		}
		// An export template's GDScript makes @export_tool_button a plain variable (tool buttons are the editor's), so
		// in an export the extension's tool button is compared with the editor's entry, which the editor proves.
		const shout = inExport() ? TOOL_BUTTON_ENTRY : expected.get('shout') ?? 'missing in GDScript';
		equal('the declaration of shout registers what GDScript\'s annotation does in the editor', actual.get('shout'), shout);
		if (!inExport()) equal('TOOL_BUTTON_ENTRY is GDScript\'s entry for @export_tool_button', expected.get('shout'), TOOL_BUTTON_ENTRY);
		equal('a script class given to inspect() is hinted with its engine base', actual.get('buddy'), [24, 'Node2D', 34, 'Node2D', 4102]);
		check('a field without a declaration is not exported', !actual.has('plain') && !actual.has('hit'));
		gdscript.free();

		const markerA = new Marker2D();
		markerA.name = 'A';
		const markerB = new Marker2D();
		markerB.name = 'B';
		const target = new Node3D();
		target.name = 'Target';
		for (const child of [markerA, markerB, target]) {
			exported.add_child(child);
			child.owner = exported;
		}
		exported.target = target;
		exported.waypoints = [markerA, markerB];
		exported.icon = new GradientTexture2D();
		const packed = new PackedScene();
		equal('a scene with node exports packs', packed.pack(exported), OK);
		const path = 'user://exported_hints.tscn';
		equal('a scene with node exports saves', ResourceSaver.save(packed, path), OK);
		const text = FileAccess.get_file_as_string(path);
		check('node exports are saved as node paths, as the editor saves them', text.includes('node_paths=PackedStringArray("target", "waypoints")'), text);
		const loaded = ResourceLoader.load(path, '', ResourceLoader.CACHE_MODE_IGNORE);
		const copy = loaded instanceof PackedScene ? loaded.instantiate() : null;
		if (!(copy instanceof Declared)) {
			check('the saved scene instantiates with its script', false, String(copy));
		} else {
			check('a node export is resolved when the scene loads', copy.target === copy.get_node('Target'));
			check('an array of nodes is resolved when the scene loads', copy.waypoints.length === 2 && copy.waypoints[0] === copy.get_node('A') && copy.waypoints[1] === copy.get_node('B'));
			check('a resource export is saved and loaded', copy.icon instanceof GradientTexture2D);
			copy.free();
		}
		exported.free();

		const child = new DeclaredChild();
		equal('a subclass keeps its base class\'s export hints', describedExports(child).get('level'), expected.get('level'));
		child.free();
	}

	missingScriptFile(): void {
		const path = 'user://missing_script.tscn';
		const file = FileAccess.open(path, FileAccess.WRITE);
		file?.store_string(['[gd_scene format=3]', '', '[ext_resource type="Script" path="res://src/missing.ts" id="1"]', '', '[node name="MissingScript" type="Node"]', 'script = ExtResource("1")', ''].join('\n'));
		file?.close();
		const [scene, errors] = withLoggedErrors('a scene names a .ts script file that does not exist', () => ResourceLoader.load(path, '', ResourceLoader.CACHE_MODE_IGNORE));
		// The loader's own words and the path; the reason after them is Godot's file access's, which differs by target
		// ("File not found" in the editor and a macOS export, "Can't open" in an APK).
		check('a missing script file is an error naming the file when the scene loads', errors.some((error) => error.includes('TypeScript: cannot open res://src/missing.ts: ')), errors.join(' | '));
		const node = scene instanceof PackedScene ? scene.instantiate() : null;
		check('the scene still loads, as with a missing GDScript file', node !== null && node.get_script() === null);
		node?.free();
	}

	scriptAccessors(): void {
		const guarded = new Guarded();
		guarded.set('health', -5);
		equal('the engine\'s set reaches a script setter', [guarded.health, guarded.setterCalls], [0, 1]);
		guarded.health = 4;
		equal('the engine\'s get reaches a script getter', guarded.get('health'), 4);
		equal('the engine\'s get_indexed reaches a script getter', guarded.get_indexed('health'), 4);
		equal('the engine\'s get reaches a getter with no setter', guarded.get('doubled'), 8);
		guarded.set('doubled', 1);
		equal('the engine\'s set leaves a getter with no setter alone', [guarded.get('doubled'), guarded.health], [8, 4]);
		guarded.set('name', 'Guard');
		equal('the engine still writes native properties past script accessors', guarded.name, 'Guard');
		guarded.free();
	}

	// Each default goes through the declarations entry's JSON (src/js/declarations.js, then declarations_from_entry): read
	// back in GDScript, it keeps its value and its type, nested ints and non-finite numbers included.
	encodedDefaults(): void {
		const checker = new GDScript();
		const expected: [string, string][] = [
			['vector2', 'typeof(v) == TYPE_VECTOR2 and v == Vector2(1.5, -2)'],
			['vector2i', 'typeof(v) == TYPE_VECTOR2I and v == Vector2i(3, -4)'],
			['rect2', 'typeof(v) == TYPE_RECT2 and v == Rect2(1, 2, 3, 4.5)'],
			['rect2i', 'typeof(v) == TYPE_RECT2I and v == Rect2i(1, 2, 3, 4)'],
			['vector3', 'typeof(v) == TYPE_VECTOR3 and v == Vector3(1, 2.25, 3)'],
			['vector3i', 'typeof(v) == TYPE_VECTOR3I and v == Vector3i(1, 2, 3)'],
			['transform2d', 'typeof(v) == TYPE_TRANSFORM2D and v == Transform2D(Vector2(1, 2), Vector2(3, 4), Vector2(5, 6))'],
			['vector4', 'typeof(v) == TYPE_VECTOR4 and v == Vector4(1, 2, 3, 4.5)'],
			['vector4i', 'typeof(v) == TYPE_VECTOR4I and v == Vector4i(1, 2, 3, 4)'],
			['plane', 'typeof(v) == TYPE_PLANE and v == Plane(0, 1, 0, 2.5)'],
			['quaternion', 'typeof(v) == TYPE_QUATERNION and v == Quaternion(0, 0, 0.5, 0.5)'],
			['aabb', 'typeof(v) == TYPE_AABB and v == AABB(Vector3(1, 2, 3), Vector3(4, 5, 6))'],
			['basis', 'typeof(v) == TYPE_BASIS and v == Basis(Vector3(1, 4, 7), Vector3(2, 5, 8), Vector3(3, 6, 9))'],
			['transform3d', 'typeof(v) == TYPE_TRANSFORM3D and v == Transform3D(Basis(Vector3(1, 4, 7), Vector3(2, 5, 8), Vector3(3, 6, 9)), Vector3(10, 11, 12))'],
			['projection', 'typeof(v) == TYPE_PROJECTION and v == Projection(Vector4(1, 2, 3, 4), Vector4(5, 6, 7, 8), Vector4(9, 10, 11, 12), Vector4(13, 14, 15, 16))'],
			['color', 'typeof(v) == TYPE_COLOR and v == Color(0.25, 0.5, 0.75, 1)'],
			['bytes', 'typeof(v) == TYPE_PACKED_BYTE_ARRAY and v == PackedByteArray([1, 2, 255])'],
			['ints32', 'typeof(v) == TYPE_PACKED_INT32_ARRAY and v == PackedInt32Array([-1, 2])'],
			['ints64', 'typeof(v) == TYPE_PACKED_INT64_ARRAY and v == PackedInt64Array([1, 1152921504606846976])'],
			['floats32', 'typeof(v) == TYPE_PACKED_FLOAT32_ARRAY and v == PackedFloat32Array([0.5, -1])'],
			['floats64', 'typeof(v) == TYPE_PACKED_FLOAT64_ARRAY and v == PackedFloat64Array([0.1, 2])'],
			['count', 'typeof(v) == TYPE_INT and v == 7'],
			['big', 'typeof(v) == TYPE_INT and v == 1152921504606846976'],
			['ratio', 'typeof(v) == TYPE_FLOAT and v == 0.1'],
			['nested_ints', 'typeof(v) == TYPE_ARRAY and typeof(v[0]) == TYPE_INT and typeof(v[1][0]) == TYPE_INT and typeof(v[1][1]) == TYPE_FLOAT and v == [1, [2, 3.5]]'],
			['keyed', 'typeof(v) == TYPE_DICTIONARY and v.has(1) and typeof(v.keys()[0]) == TYPE_INT and v[1] == 2 and v["a"] == 3'],
			['plain', 'typeof(v) == TYPE_DICTIONARY and v == {"a": 1, "b": [2]} and typeof(v["a"]) == TYPE_INT'],
			['infinite', 'typeof(v) == TYPE_FLOAT and is_inf(v) and v > 0'],
			['negative_infinite', 'typeof(v) == TYPE_FLOAT and is_inf(v) and v < 0'],
			['not_a_number', 'typeof(v) == TYPE_FLOAT and is_nan(v)'],
			['infinite_vector', 'typeof(v) == TYPE_VECTOR2 and is_inf(v.x) and v.x > 0 and is_inf(v.y) and v.y < 0'],
			['nan_vector', 'typeof(v) == TYPE_VECTOR2 and is_nan(v.x) and v.y == 1'],
		];
		checker.source_code = [
			'extends RefCounted',
			'func check(s: Script, name: String) -> bool:',
			'	var v = s.get_property_default_value(name)',
			'	match name:',
			...expected.map(([name, condition]) => `		"${name}": return ${condition}`),
			'	return false',
		].join('\n');
		checker.reload();
		const checking = checker.new() as RefCounted;
		const encoded = new EncodedDefaults().get_script() as Script;
		for (const [name] of expected) check(`a ${name} default keeps its value and type through the declarations entry`, checking.call('check', encoded, name) === true);
	}

	async shadowedFields(): Promise<void> {
		const logger = new GDScript();
		logger.source_code = [
			'extends Logger',
			'var warnings: PackedStringArray',
			'func _log_error(_function, _file, _line, code, rationale, _editor_notify, error_type, _backtraces):',
			'\tif error_type == ERROR_TYPE_WARNING:',
			'\t\twarnings.append(code + rationale)',
		].join('\n');
		logger.reload();
		const log = logger.new() as Logger;
		OS.add_logger(log);
		const first = new Shadowed();
		const second = new Shadowed();
		await Promise.resolve();
		OS.remove_logger(log);
		const warnings = Array.from(log.get('warnings') as string[]).filter((warning) => warning.includes('shadowed.ts'));
		onTarget('a field named like a native property warns once per script', {
			native: () => {
				equal('a field named like a native property warns once per script', warnings.length, 1);
				check(
					'the warning names the field and the native property',
					warnings[0]?.includes("the field 'skew' hides Node2D.skew. The engine reads and writes the native property. Rename the field.") ?? false,
					String(warnings[0]),
				);
			},
			web: { skip: 'the page does not compare an instance\'s fields with its native properties' },
		});
		first.free();
		second.free();
	}

	async controls(tree: SceneTree): Promise<void> {
		const label = new Label();
		label.text = 'Cosmo';
		const button = new Button();
		button.text = 'Go';
		const richText = new RichTextLabel();
		richText.text = 'Hello';
		const madeWithNew: Control[] = [label, button, richText, new LineEdit(), new CheckBox(), new ProgressBar()];
		for (const control of madeWithNew) this.add_child(control);
		await frames(tree, 2);
		check('Control subclasses made with new live in the tree', madeWithNew.every((control) => control.is_inside_tree()));
		check('a Label made with new measures its text with the theme font', label.get_minimum_size().y > 0);
		check('a Button made with new measures its text with the theme font', button.get_minimum_size().x > 0);
		for (const control of madeWithNew) control.free();
	}

	async signalLifetimes(): Promise<void> {
		const pinged = new Node();
		pinged.add_user_signal('pinged');
		const waiting = to_signal(pinged, 'pinged');
		check('to_signal connects once', pinged.get_signal_connection_list('pinged').length === 1);
		pinged.emit_signal('pinged', 1, 'two');
		equal('to_signal resolves with the signal arguments', await waiting, [1, 'two']);
		check('to_signal disconnects when the signal comes', pinged.get_signal_connection_list('pinged').length === 0);
		const pingedSignal = new Signal(pinged, 'pinged');
		const pingedAgain = to_signal(pingedSignal);
		pingedSignal.emit(3);
		equal('to_signal takes a Signal', await pingedAgain, [3]);
		announceExpectedError('to_signal on a missing signal');
		const missing = await to_signal(pinged, 'missing').then(
			() => 'resolved',
			(error: unknown) => (error instanceof Error ? error.message : String(error)),
		);
		check('to_signal on a missing signal rejects', /could not connect to 'missing'/.test(missing), missing);
		pinged.free();
	}

	async timerLifetimes(tree: SceneTree): Promise<void> {
		if (!TypeScript.collect_garbage()) {
			for (const name of TIMER_LIFETIME_CHECKS) skip(name, NO_FORCED_COLLECTION);
			return;
		}
		const settled = async (): Promise<{ objects: number; callables: number }> => {
			for (let pass = 0; pass < 3; pass++) {
				TypeScript.collect_garbage();
				await nextFrame(tree);
			}
			return { objects: Performance.get_monitor(Performance.OBJECT_COUNT), callables: TypeScript.runtime_statistics(false).function_callables };
		};
		const TIMERS = 200;
		const start = await settled();
		for (let at = 0; at < TIMERS; at++) {
			const timer = tree.create_timer(0);
			await to_signal(timer, 'timeout');
		}
		const awaited = await settled();
		check('awaiting SceneTreeTimers with to_signal in a loop frees every timer', awaited.objects - start.objects < TIMERS / 10, `objects ${start.objects} -> ${awaited.objects}`);
		equal('awaiting with to_signal leaves no Callable behind', awaited.callables, start.callables);

		const leakedIds: bigint[] = [];
		let leakedFired = 0;
		for (let at = 0; at < TIMERS; at++) {
			const timer = tree.create_timer(0);
			timer.connect('timeout', () => {
				if (timer.time_left <= 0) leakedFired += 1;
			});
			leakedIds.push(timer.get_instance_id());
		}
		await frames(tree, 2);
		const leaked = await settled();
		check('a closure connected to its own timer keeps the fired timer alive', leakedFired === TIMERS && leaked.objects - awaited.objects >= TIMERS && leakedIds.every((id) => is_instance_id_valid(id)), `fired ${leakedFired}, objects ${awaited.objects} -> ${leaked.objects}`);
		equal('each kept timer holds its Callable', leaked.callables - awaited.callables, TIMERS);
		(() => {
			for (const id of leakedIds) {
				const timer = instance_from_id(id);
				if (!(timer instanceof SceneTreeTimer)) continue;
				for (const connection of timer.get_signal_connection_list('timeout')) {
					const callable = isRecord(connection) ? connection.callable : null;
					if (typeof callable === 'function') timer.disconnect('timeout', callable as Callable);
				}
			}
		})();
		const disconnected = await settled();
		check('disconnecting the closures frees the timers they kept', leakedIds.every((id) => !is_instance_id_valid(id)) && disconnected.callables === awaited.callables, `objects ${leaked.objects} -> ${disconnected.objects}`);

		let avoidedFired = 0;
		for (let at = 0; at < TIMERS; at++) {
			const timer = tree.create_timer(0);
			if (at % 2 === 0) {
				timer.connect('timeout', () => {
					if (timer.time_left <= 0) avoidedFired += 1;
				}, GodotObject.CONNECT_ONE_SHOT);
			} else {
				const onTimeout = (): void => {
					timer.disconnect('timeout', onTimeout);
					avoidedFired += 1;
				};
				timer.connect('timeout', onTimeout);
			}
		}
		await frames(tree, 2);
		const avoided = await settled();
		check('a capturing closure connected one-shot or disconnected in its handler frees its timer', avoidedFired === TIMERS && avoided.objects - disconnected.objects < TIMERS / 10 && avoided.callables === disconnected.callables, `fired ${avoidedFired}, objects ${disconnected.objects} -> ${avoided.objects}`);

		let unheldId: bigint = 0n;
		(() => {
			const unheld = new Resource();
			unheldId = unheld.get_instance_id();
			void to_signal(unheld, 'changed');
		})();
		const unheld = await settled();
		check('a pending to_signal does not keep a source nothing else holds', !is_instance_id_valid(unheldId) && unheld.callables === avoided.callables);

		const abandonedSource = new Node();
		let resumed = false;
		const watched = (() => {
			const marker = { resumed: false };
			void (async () => {
				await to_signal(abandonedSource, 'renamed');
				marker.resumed = true;
				resumed = true;
			})();
			return new WeakRef(marker);
		})();
		const waitingCallables = await settled();
		check('an abandoned await keeps its continuation while the source lives', watched.deref() !== undefined && waitingCallables.callables === avoided.callables + 1);
		abandonedSource.free();
		const abandoned = await settled();
		check('freeing the source drops an abandoned await without resuming it', !resumed && watched.deref() === undefined && abandoned.callables === avoided.callables);
	}

	// Promise callbacks run once per frame, after every node's _process, as a browser runs them after its frame.
	async frameOrder(tree: SceneTree): Promise<void> {
		const first = new FrameOrder();
		first.name = 'First';
		first.queuesInProcess = true;
		const second = new FrameOrder();
		second.name = 'Second';
		const onProcessFrame = (): void => {
			frameOrderEvents.push(`process_frame ${Engine.get_process_frames()}`);
		};
		tree.connect('process_frame', onProcessFrame);
		this.add_child(first);
		this.add_child(second);
		first.recording = true;
		second.recording = true;
		await frames(tree, 3);
		first.recording = false;
		second.recording = false;
		tree.disconnect('process_frame', onProcessFrame);
		const recorded = frameOrderEvents.slice();
		const readyCallback = recorded.findIndex((event) => event.startsWith('First ready callback '));
		const firstProcessFrame = recorded.findIndex((event) => event.startsWith('process_frame '));
		check('a callback queued in _ready runs before the next frame\'s process_frame', readyCallback >= 0 && firstProcessFrame > readyCallback, recorded.join(' | '));
		const frame = recorded.find((event) => event.startsWith('First process '))?.split(' ').pop() ?? '';
		const order = recorded.filter((event) => event.endsWith(` ${frame}`) && !event.startsWith('process_frame') && !event.includes('ready'));
		equal('a callback queued in one node\'s _process runs after every node\'s _process of that frame', order, [`First process ${frame}`, `Second process ${frame}`, `First callback ${frame}`]);
		first.free();
		second.free();
	}

	async asynchronous(tree: SceneTree): Promise<void> {
		const queued = new Node();
		this.add_child(queued);
		queued.queue_free();
		check('queue_free leaves the object alive this frame', is_instance_valid(queued));
		await nextFrame(tree);
		await nextFrame(tree);
		check('queue_free frees the object at the end of the frame', !is_instance_valid(queued));
		throws('a queue_freed wrapper throws', () => queued.get_name(), /freed/);

		const spawned = this.get_node_or_null('Spawned');
		const framesBefore = spawned instanceof Bunny ? spawned.frames : -1;
		await frames(tree, 3);
		check('_process runs on script objects', spawned instanceof Bunny && spawned.frames >= framesBefore + 3, `before ${framesBefore}`);

		const timer = new Timer();
		timer.wait_time = 0.05;
		timer.one_shot = true;
		this.add_child(timer);
		timer.start();
		await new Promise<void>((resolve) => {
			timer.connect('timeout', () => resolve());
		});
		check('awaiting an engine signal through a Promise', timer.is_stopped());
		timer.queue_free();
	}

	async collectedObjects(tree: SceneTree): Promise<void> {
		if (!TypeScript.collect_garbage()) {
			for (const name of COLLECTED_OBJECT_CHECKS) skip(name, NO_FORCED_COLLECTION);
			return;
		}
		let collectedId: bigint = 0n;
		(() => {
			const temporary = new Resource();
			collectedId = temporary.get_instance_id();
		})();
		const holder = new Node();
		(() => {
			holder.set_meta('kept', new Resource());
		})();
		let collectedCounterId: bigint = 0n;
		(() => {
			const temporary = new Counter();
			temporary.bump();
			collectedCounterId = temporary.get_instance_id();
		})();
		(() => {
			const engineHeld = new Counter();
			engineHeld.bump();
			holder.set_meta('counter', engineHeld);
		})();
		const spatialIdentity = new Node2D();
		spatialIdentity.name = 'Weak';
		this.add_child(spatialIdentity);
		const spawnedBefore = this.get_node_or_null('Spawned');
		const releasedBefore = TypeScript.runtime_statistics(false);
		for (let pass = 0; pass < 3; pass++) {
			TypeScript.collect_garbage();
			await nextFrame(tree);
		}
		const releasedAfter = TypeScript.runtime_statistics(false);
		check('runtime_statistics counts the released RefCounted objects', releasedAfter.release.released >= releasedBefore.release.released + 2);
		check('the release queue is empty a frame after collection', releasedAfter.release.queue === 0);
		check('a RefCounted only JS held is freed after collection', !is_instance_id_valid(collectedId));
		const kept = holder.get_meta('kept');
		check('a RefCounted the engine still holds survives collection', kept instanceof Resource && is_instance_valid(kept));
		check('a script object keeps its identity across collection', this.get_node_or_null('Spawned') === spawnedBefore);
		check('a RefCounted script object only JS held is freed after collection', !is_instance_id_valid(collectedCounterId));
		const engineHeld = holder.get_meta('counter');
		check('a RefCounted script object the engine holds keeps its state', engineHeld instanceof Counter && engineHeld.count === 1);
		const weak = this.get_node_or_null('Weak');
		check('a plain engine object stays usable across collection', weak instanceof Node2D && weak.name === 'Weak');
		holder.free();

		let requeuedId: bigint = 0n;
		(() => {
			requeuedId = new Resource().get_instance_id();
		})();
		check('collect_garbage forces a collection', TypeScript.collect_garbage());
		const queuedStatistics = TypeScript.runtime_statistics(false);
		let requeued: Variant = instance_from_id(requeuedId);
		onTarget('a RefCounted waiting in the release queue can be wrapped again', {
			native: () => check('a RefCounted waiting in the release queue can be wrapped again', queuedStatistics.release.queue > 0 && requeued instanceof Resource),
			// The page hears of a collected wrapper after the frame: until then its handle waits, and is wrapped again.
			web: () => check('a RefCounted whose wrapper was collected, its handle not yet taken, can be wrapped again', requeued instanceof Resource),
		});
		await nextFrame(tree);
		check('a RefCounted wrapped again outlives its queued release', is_instance_id_valid(requeuedId) && requeued instanceof Resource);
		requeued = null;
		for (let pass = 0; pass < 3; pass++) {
			TypeScript.collect_garbage();
			await nextFrame(tree);
		}
		check('a RefCounted wrapped again is freed once its new wrapper is collected', !is_instance_id_valid(requeuedId));
	}
}
