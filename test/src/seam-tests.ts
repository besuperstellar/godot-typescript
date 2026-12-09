import * as godot from 'godot';
import {
	AABB,
	Basis,
	classes,
	Color,
	Engine,
	GDScript,
	GodotObject,
	Input,
	instance_from_id,
	is_instance_id_valid,
	LightmapperRD,
	Node,
	Plane,
	Quaternion,
	Rect2,
	RefCounted,
	ResourceLoader,
	type Script,
	SceneTree,
	Transform2D,
	Transform3D,
	TypeScript,
	Vector2,
	Vector2i,
	Vector3,
	Vector4,
} from 'godot';
import { check, equal, inExport, NO_FORCED_COLLECTION, skip, throws, withLoggedErrors } from './check.ts';
import SeamShape from './seam/seam-shape.ts';

// The seam's checks, written once for both engines (V8 natively, the browser's own on the web): handles and
// lifetimes, values both ways, and a script class seen through Godot's Script API. The checks that need a collection
// call TypeScript.collect_garbage() and wait a frame (a WeakRef keeps its target to the end of the job that read it,
// and the page's FinalizationRegistry reports after it).

const SEAM_SHAPE = 'res://src/seam/seam-shape.ts';
const COLLECTION_CHECKS = [
	'a RefCounted the engine holds keeps its wrapper and expando across a collection',
	'a RefCounted nobody holds is freed a frame after its wrapper is collected',
	'1,000 dropped RefCounteds are released',
];

function frame(tree: SceneTree): Promise<void> {
	return new Promise((resolve) => {
		tree.process_frame.connect(() => resolve(), GodotObject.CONNECT_ONE_SHOT);
	});
}

function released(): number {
	const statistics = TypeScript.runtime_statistics(false) as { release: { released: number } };
	return statistics.release.released;
}

function handleChecks(): void {
	const parent = new Node();
	const child = new Node();
	parent.add_child(child);
	check('one wrapper per engine object', parent.get_child(0) === child);
	check('a singleton is one object', Engine.get_singleton('Input') === Input);
	check('a static call reaches the engine', (TypeScript.runtime_statistics(false) as { release?: unknown }).release !== undefined);
	const freed = new Node();
	freed.free();
	throws('a call through a freed object throws', () => freed.get_name(), /freed/);
	throws('a wrong-class argument throws', () => parent.add_child(new RefCounted() as unknown as Node), /wrong|type/);
	const others = Array.from({ length: 4 }, () => new Node());
	throws('a freed object\'s handle never reaches a new object', () => freed.get_instance_id(), /freed/);
	for (const other of others) other.free();
	const plain = new Node();
	parent.add_child(plain);
	plain.set_script(ResourceLoader.load(SEAM_SHAPE));
	const scripted = parent.get_child(1);
	check('a script attached to a wrapped object makes the script\'s object its wrapper', scripted instanceof SeamShape && scripted !== plain);
	scripted?.free();
	throws('the replaced wrapper of a freed object throws', () => plain.get_name(), /freed/);
	parent.free();
	// Godot builds LightmapperRD's module only into the editor, so no export template has the class.
	if (inExport()) {
		withLoggedErrors('constructing LightmapperRD, which an export template lacks', () => {
			throws('a class this build of Godot lacks throws as it is constructed', () => new LightmapperRD(), /LightmapperRD could not be constructed/);
		});
	} else {
		check('the editor binary constructs LightmapperRD', new LightmapperRD() instanceof LightmapperRD);
	}
}

// Game code, so it reaches editor values only as a game's code can: a class through the classes record, a singleton
// through the module's namespace by name. An export template lacks the editor classes, and the editor binary running a
// game refuses to construct them, so every run here sees the same.
function editorChecks(): void {
	for (const name of ['EditorPlugin', 'EditorExportPlugin']) {
		const editorClass = classes[name];
		withLoggedErrors(`constructing ${name}, which only the editor constructs`, () => {
			try {
				if (typeof editorClass === 'function') Reflect.construct(editorClass, []);
				check(`new ${name} throws in a game`, false, `classes.${name} is ${typeof editorClass}, and constructing it didn't throw`);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				check(`new ${name} throws a TypeError naming it in a game`, error instanceof TypeError && message === `${name} could not be constructed`, message);
			}
		});
	}
	const node = new Node();
	const editorPlugin = classes['EditorPlugin'];
	check('a node is no EditorPlugin in a game', typeof editorPlugin === 'function' && !(node instanceof editorPlugin));
	node.free();
	const editorInterface: unknown = Reflect.get(godot, 'EditorInterface');
	throws('EditorInterface throws as it is used in a game', () => (editorInterface as { get_editor_scale(): number }).get_editor_scale(), /^EditorInterface exists only in the editor$/);
	check('EditorInterface compares without throwing in a game', editorInterface === Reflect.get(godot, 'EditorInterface') && editorInterface !== null);
	try {
		console.log('EditorInterface in a game logs as', editorInterface);
		check('EditorInterface logs without throwing in a game', true);
	} catch (error) {
		check('EditorInterface logs without throwing in a game', false, String(error));
	}
}

function valueChecks(): void {
	const holder = new Node();
	const roundTrip = (value: unknown): unknown => {
		holder.set_meta('value', value as never);
		return holder.get_meta('value');
	};
	equal('an int crosses', roundTrip(42), 42);
	equal('a float crosses', roundTrip(0.25), 0.25);
	equal('a bool crosses', roundTrip(true), true);
	equal('null crosses', roundTrip([null]), [null]);
	const long = 'a'.repeat(35000) + '\u{1F600}'.repeat(1) + 'é'.repeat(35000);
	check('a string of 70,002 code units crosses both ways', roundTrip(long) === long);
	const values: [string, unknown][] = [
		['Vector2', new Vector2(1.5, -2)],
		['Vector2i', new Vector2i(3, 4)],
		['Vector3', new Vector3(1, 2, 3)],
		['Vector4', new Vector4(1, 2, 3, 4)],
		['Rect2', new Rect2(1, 2, 3, 4)],
		['Color', new Color(0.5, 0.25, 1, 1)],
		['Plane', new Plane(0, 1, 0, 2)],
		['Quaternion', new Quaternion(0, 0, 0, 1)],
		['AABB', new AABB(1, 2, 3, 4, 5, 6)],
		['Basis', new Basis(1, 0, 0, 0, 1, 0, 0, 0, 1)],
		['Transform2D', new Transform2D(1, 0, 0, 1, 5, 6)],
		['Transform3D', new Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 7, 8, 9)],
	];
	// Every struct type conversions.cpp takes back from JavaScript (Projection only goes to it).
	for (const [name, value] of values) {
		const back = roundTrip(value) as object;
		check(`a ${name} crosses both ways`, back?.constructor === (value as object).constructor && JSON.stringify(back) === JSON.stringify(value), JSON.stringify(back));
	}
	equal('an array crosses', roundTrip([1, 'two', [3]]), [1, 'two', [3]]);
	equal('a dictionary with string keys crosses as an object', roundTrip({ a: 1, b: 'c' }), { a: 1, b: 'c' });
	const keyed = roundTrip(new Map([[1, 'one']])) as Map<number, string>;
	check('a dictionary with other keys crosses as a Map', keyed instanceof Map && keyed.get(1) === 'one');
	const floats = roundTrip(new Float32Array([1, 2.5])) as Float32Array;
	check('a packed array crosses as its typed array', floats instanceof Float32Array && floats.length === 2 && floats[1] === 2.5);
	const bytes = roundTrip(new Uint8Array([7, 8, 9])) as Uint8Array;
	check('a byte array crosses', bytes instanceof Uint8Array && bytes[2] === 9);
	check('an object crosses as its wrapper', roundTrip(holder) === holder);
	const fn = (): number => 7;
	check('a function crosses as a Callable and comes back as itself', roundTrip(fn) === fn);
	const id = holder.get_instance_id();
	check('an object id is exact', typeof id === 'bigint' && instance_from_id(id) === holder, typeof id);
	check('an object id names a live object', is_instance_id_valid(id));
	holder.free();
}

function scriptChecks(tree: SceneTree): void {
	const script = ResourceLoader.load(SEAM_SHAPE) as Script;
	const properties = script.get_script_property_list().map((property) => (property as { name: string }).name);
	check('a script() class declares its property to Godot', properties.includes('sides'), properties.join(', '));
	check('a script() class declares its signal to Godot', script.has_script_signal('touched'));
	equal('a declared default reaches Godot', script.get_property_default_value('sides'), 3);
	const shape = new SeamShape();
	tree.root.add_child(shape);
	equal('the engine calls a script method', shape.call('twice', 4), 8);
	// Godot asks the script first for a name it does not declare (a metadata/ key): the value it does not take must not
	// keep a reference of its own, as a wrapper made for it would.
	const setter = new GDScript();
	setter.source_code = ['extends RefCounted', 'func held_count(target: Object) -> int:', '\ttarget.set("metadata/held", Resource.new())', '\treturn target.get_meta("held").get_reference_count()'].join('\n');
	setter.reload();
	equal('a value set on a scripted object under a name the script does not take holds no extra reference', (setter.new() as RefCounted).call('held_count', shape), 2);
	const listener = new SeamShape();
	tree.root.add_child(listener);
	shape.touched.connect((by: Node) => listener.hear(by));
	const gdscript = new GDScript();
	gdscript.source_code = ['extends Node', 'var heard := []', 'func hear(by: Node) -> void:', '\theard.append(by)', 'func listen(to: Node) -> void:', '\tto.connect("touched", hear)'].join('\n');
	gdscript.reload();
	const gdListener = gdscript.new() as Node;
	tree.root.add_child(gdListener);
	gdListener.call('listen', shape);
	shape.touched.emit(listener);
	check('a signal emitted from TypeScript reaches a TypeScript connection', listener.heard[0] === listener);
	check('a signal emitted from TypeScript reaches a GDScript connection with its object argument', (gdListener.get('heard') as unknown[])[0] === listener);
	shape.free();
	listener.free();
	gdListener.free();
}

async function collectionChecks(tree: SceneTree): Promise<void> {
	if (!TypeScript.collect_garbage()) {
		for (const name of COLLECTION_CHECKS) skip(name, NO_FORCED_COLLECTION);
		return;
	}
	const holder = new Node();
	(() => {
		const held = new RefCounted() as RefCounted & { expando?: number };
		held.expando = 42;
		holder.set_meta('held', held);
	})();
	TypeScript.collect_garbage();
	await frame(tree);
	await frame(tree);
	// Read in a function of its own, so no local of this one keeps the wrapper alive.
	const id = (() => {
		const back = holder.get_meta('held') as RefCounted & { expando?: number };
		check(COLLECTION_CHECKS[0]!, back?.expando === 42, String(back?.expando));
		return back.get_instance_id();
	})();
	holder.remove_meta('held');
	await frame(tree);
	TypeScript.collect_garbage();
	await frame(tree);
	TypeScript.collect_garbage();
	await frame(tree);
	await frame(tree);
	check(COLLECTION_CHECKS[1]!, !is_instance_id_valid(id));
	const before = released();
	(() => {
		for (let at = 0; at < 1000; at++) new RefCounted();
	})();
	TypeScript.collect_garbage();
	await frame(tree);
	TypeScript.collect_garbage();
	for (let at = 0; at < 4 && released() - before < 1000; at++) await frame(tree);
	check(COLLECTION_CHECKS[2]!, released() - before >= 1000, `${released() - before} released`);
	holder.free();
}

function statisticsChecks(): void {
	const statistics = TypeScript.runtime_statistics(false) as { engine: string; collections?: unknown; release?: unknown; function_callables?: unknown };
	check('runtime_statistics names its engine', statistics.engine === 'v8' || statistics.engine === 'browser', statistics.engine);
	check('runtime_statistics has collections on V8 only', (statistics.engine === 'v8') === (statistics.collections !== undefined));
	check('runtime_statistics has release and function_callables', statistics.release !== undefined && typeof statistics.function_callables === 'number');
}

export async function seamTests(tree: SceneTree): Promise<void> {
	handleChecks();
	editorChecks();
	valueChecks();
	scriptChecks(tree);
	statisticsChecks();
	await collectionChecks(tree);
}
