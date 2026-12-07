import { add_pack_modules, evaluate_ahead, GodotObject, Node, OK, OS, type PackedScene, ProjectSettings, type Resource, ResourceLoader, type SceneTree } from 'godot';
import { captureLog, check, equal, summary } from '../check.ts';
import { token } from './shared.ts';

// The test project's pack (res://pack/) mounted into a main build, as test/export/check.py's exported run starts it:
//   godot --main-pack <main build> res://src/packs/mount-probe.tscn -- --pack=<pack> [--refused-by=<res:// path>]
// --refused-by names the main module the main build has another copy of than the pack was exported against. The pack
// is the one check.py exports with pieces renamed mounted_pieces (test/pack/thing-data.ts), so only its own
// declarations entry, not the main build's, declares the name its scene sets.

const PACK = 'pack';
const PACK_MODULES = ['res://pack/sibling.ts', 'res://pack/thing-data.ts', 'res://pack/thing.ts'];
const SCENE = 'res://pack/thing.tscn';
const BLIND_WARNING = 'Loaded off the main thread, its objects keep every value set on them';

function frame(tree: SceneTree): Promise<void> {
	return new Promise((resolve) => {
		tree.process_frame.connect(() => resolve(), GodotObject.CONNECT_ONE_SHOT);
	});
}

function rejection(promise: Promise<unknown>): Promise<string> {
	return promise.then(
		() => 'resolved',
		(error: unknown) => (error instanceof Error ? error.message : String(error)),
	);
}

// The scene's data resource, made on a loader thread and set up by the binding of load_threaded_get, with the warnings
// logged meanwhile.
async function dataLoadedInBackground(tree: SceneTree): Promise<[Resource, string[]]> {
	const log = captureLog();
	try {
		check('load_threaded_request of the pack\'s scene', ResourceLoader.load_threaded_request(SCENE) === OK);
		while (ResourceLoader.load_threaded_get_status(SCENE) === ResourceLoader.THREAD_LOAD_IN_PROGRESS) await frame(tree);
		const scene = ResourceLoader.load_threaded_get(SCENE) as PackedScene;
		const thing = scene.instantiate() as Node;
		const data = thing.get_meta('data') as Resource;
		thing.free();
		return [data, log.lines];
	} finally {
		log.stop();
	}
}

export async function checkMountedPack(tree: SceneTree, pack: string): Promise<void> {
	check('the pack mounts', ProjectSettings.load_resource_pack(pack));
	equal('add_pack_modules evaluates the pack\'s modules', await add_pack_modules(PACK), { evaluated: PACK_MODULES, failed: {} });
	equal('evaluate_ahead covers the pack\'s modules', (await evaluate_ahead(['res://pack/'])).evaluated, PACK_MODULES);
	equal('add_pack_modules of an unknown name rejects, naming the mounted packs', await rejection(add_pack_modules('no-such-pack')),
		'no pack named no-such-pack is mounted: res://.godot/typescript/packs/ holds pack');
	const [data, log] = await dataLoadedInBackground(tree);
	equal('a background load of the pack\'s scene keeps a value only the pack\'s declarations declare', data.get('mounted_pieces'), 3);
	equal('and applies its script\'s declared default', data.get('label'), 'declared');
	const blind = log.filter((line) => line.includes(BLIND_WARNING));
	check('no script of the pack is blind off the main thread', blind.length === 0, blind.join(' | '));
	const thing = (ResourceLoader.load(SCENE) as PackedScene).instantiate() as Node & { reached: { token: unknown } };
	check('the pack\'s scene loads on the main thread too, and the main module it imports is the main build\'s instance', thing.reached.token === token);
	thing.free();
}

export async function checkRefusedPack(tree: SceneTree, pack: string, changed: string): Promise<void> {
	check('the pack mounts', ProjectSettings.load_resource_pack(pack));
	equal('add_pack_modules of a pack built against another main module rejects, naming it', await rejection(add_pack_modules(PACK)),
		`the pack ${PACK} was built against another ${changed} than this game has: export the pack again against this build`);
	const [data] = await dataLoadedInBackground(tree);
	equal('it merges nothing: a background load doesn\'t know what only the pack\'s declarations declare', data.get('mounted_pieces'), 1);
}

export default class MountProbe extends Node {
	override _ready(): void {
		void this.run();
	}

	async run(): Promise<void> {
		const tree = this.get_tree();
		const options = new Map(OS.get_cmdline_user_args().map((argument) => [argument.slice(2, argument.indexOf('=')), argument.slice(argument.indexOf('=') + 1)]));
		try {
			const refusedBy = options.get('refused-by');
			if (refusedBy === undefined) await checkMountedPack(tree, options.get('pack') ?? '');
			else await checkRefusedPack(tree, options.get('pack') ?? '', refusedBy);
		} catch (error) {
			check('the probe ran without an uncaught exception', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
		}
		const result = summary();
		tree.quit(result.failures.length === 0 ? 0 : 1);
	}
}
