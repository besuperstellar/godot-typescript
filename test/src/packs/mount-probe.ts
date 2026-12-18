import { add_pack_modules, evaluate_ahead, FileAccess, GodotObject, HTTPRequest, Node, OK, OS, type PackedScene, ProjectSettings, type Resource, ResourceLoader, type SceneTree, Time, to_signal, Worker } from 'godot';
import { captureLog, check, equal, summary } from '../check.ts';
import { token } from './shared.ts';

// The test project's pack (res://pack/) mounted into a main build, as test/export/check.ts's exported run starts it:
//   godot --main-pack <main build> res://src/packs/mount-probe.tscn -- --pack=<pack> [--refused-by=<res:// path>]
// --refused-by names the main module the main build has another copy of than the pack was exported against.
// check.ts exports this pack with pieces renamed to mounted_pieces (test/pack/thing-data.ts), so only the pack's
// declarations entry, not the main build's, declares the name its scene sets.
// On the web the suite runs checkPackOnWeb, with the pack test/web/run.sh exports beside index.html.

const PACK = 'pack';
// The pack's modules add_pack_modules evaluates: its worker module, res://pack/pack.worker.ts, runs only in a Worker.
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

// The pack's file, the URL of its web export's modules (the web's only), and the property its scene's data sets.
interface MountedPack {
	readonly file: string;
	readonly scripts_url?: string;
	readonly pieces: 'pieces' | 'mounted_pieces';
}

export async function checkMountedPack(tree: SceneTree, pack: MountedPack): Promise<void> {
	check('the pack mounts', ProjectSettings.load_resource_pack(pack.file));
	equal('before add_pack_modules, evaluate_ahead finds none of the mounted pack\'s modules', await evaluate_ahead(['res://pack/']), { evaluated: [], failed: {} });
	const options = pack.scripts_url === undefined ? undefined : { scripts_url: pack.scripts_url };
	equal('add_pack_modules evaluates the pack\'s modules', await add_pack_modules(PACK, options), { evaluated: PACK_MODULES, failed: {} });
	equal('evaluate_ahead covers the pack\'s modules', (await evaluate_ahead(['res://pack/'])).evaluated, PACK_MODULES);
	equal('add_pack_modules of an unknown name rejects, naming the mounted packs', await rejection(add_pack_modules('no-such-pack', options)),
		'no pack named no-such-pack is mounted: res://.godot/typescript/packs/ holds pack');
	const [data, log] = await dataLoadedInBackground(tree);
	equal(`a background load of the pack's scene keeps the ${pack.pieces} its scene sets`, data.get(pack.pieces), 3);
	equal('and applies its script\'s declared default', data.get('label'), 'declared');
	const blind = log.filter((line) => line.includes(BLIND_WARNING));
	check('no script of the pack is blind off the main thread', blind.length === 0, blind.join(' | '));
	const thing = (ResourceLoader.load(SCENE) as PackedScene).instantiate() as Node & { reached: { token: unknown }; worker_url: string };
	check('the pack\'s scene loads on the main thread too, and the main module it imports is the main build\'s instance', thing.reached.token === token);
	const worker = new Worker(thing.worker_url);
	thing.free();
	const replies: unknown[] = [];
	const errors: string[] = [];
	worker.onmessage = (event) => replies.push(event.data);
	worker.onerror = (event) => {
		event.preventDefault();
		errors.push(`${event.message}\n${event.stack}`);
	};
	worker.postMessage('start');
	const deadline = Time.get_ticks_msec() + 20_000;
	while (replies.length === 0 && errors.length === 0 && Time.get_ticks_msec() < deadline) await frame(tree);
	worker.terminate();
	equal('the pack\'s worker module runs in a Worker, importing a main module of the main build', { replies, errors }, { replies: [{ base: 'main build' }], errors: [] });
}

type Page = { readonly location: { readonly href: string } };

// The web's: the suite's page downloads the pack test/web/run.sh exported beside index.html into user://, as a game
// would, and mounts it.
export async function checkPackOnWeb(tree: SceneTree, parent: Node): Promise<void> {
	const page = globalThis as unknown as Page;
	// The page's folder: its URL without the query (?scene=…) and the file name.
	const folder = page.location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
	const file = 'user://pack.pck';
	const request = new HTTPRequest();
	parent.add_child(request);
	check('the pack\'s download starts', request.request(`${folder}${PACK}.pck`) === OK);
	const [result, code, , body] = await to_signal(request.request_completed);
	request.queue_free();
	check('the pack downloads from the page\'s origin', result === HTTPRequest.RESULT_SUCCESS && code === 200, `result ${result}, code ${code}`);
	const written = FileAccess.open(file, FileAccess.WRITE);
	check('the pack is written to user://', written !== null && written.store_buffer(body));
	written?.close();
	equal('add_pack_modules on the web rejects without scripts_url, naming it', await rejection(add_pack_modules(PACK)),
		`add_pack_modules(${PACK}): on the web it needs { scripts_url }, the URL of the ${PACK}.scripts/ folder the pack's web export wrote`);
	await checkMountedPack(tree, { file, scripts_url: `${folder}${PACK}.scripts/`, pieces: 'pieces' });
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
			if (refusedBy === undefined) await checkMountedPack(tree, { file: options.get('pack') ?? '', pieces: 'mounted_pieces' });
			else await checkRefusedPack(tree, options.get('pack') ?? '', refusedBy);
		} catch (error) {
			check('the probe ran without an uncaught exception', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
		}
		const result = summary();
		tree.quit(result.failures.length === 0 ? 0 : 1);
	}
}
