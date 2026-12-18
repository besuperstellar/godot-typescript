// The shared-memory bridge (addons/typescript/include/typescript_native_bridge.h) between the native_bridge_peer
// extension (../native_bridge_peer.cpp) and a worker, run by ../run-native-bridge-command.ts with --verbose.
import { ClassDB, GodotObject, Node, print, printerr, RefCounted, type SceneTree, Time, TypeScript, Worker } from 'godot';

const WORKER = 'res://native-bridge.worker.ts';
const SECONDS = 120;
const STREAM_FRAMES = 400;
// The int32 the extension writes at index 1 of the region it closes while the worker maps it.
const MARKER = 0x7e57;
const CHURN_ROUNDS = 200;
const BULK_BYTES = 64 * 1024;
// The limits of src/v8/shared_region_ids.h.
const REGION_SLOTS = 64;
const REGION_SUBSCRIBERS = 16;

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail = ''): void {
	if (condition) {
		passed += 1;
		return;
	}
	failed += 1;
	printerr(`FAIL ${name}${detail ? ` (${detail})` : ''}`);
}

function equal(name: string, actual: unknown, expected: unknown): void {
	const same = JSON.stringify(actual) === JSON.stringify(expected);
	check(name, same, same ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function announceExpectedError(cause: string): void {
	printerr(`[expected error] ${cause}: the ERROR that follows is intended`);
}

type Statistics = { readonly shared_regions: number; readonly open_region_mappings: number };

function statistics(): Statistics {
	const workers = TypeScript.runtime_statistics(false).workers;
	return { shared_regions: workers?.shared_regions ?? -1, open_region_mappings: workers?.open_region_mappings ?? -1 };
}

function nextFrame(tree: SceneTree): Promise<void> {
	return new Promise((resolve) => {
		tree.connect('process_frame', () => resolve(), GodotObject.CONNECT_ONE_SHOT);
	});
}

async function within(tree: SceneTree, condition: () => boolean, seconds = SECONDS): Promise<boolean> {
	const deadline = Time.get_ticks_msec() + seconds * 1000;
	while (!condition()) {
		if (Time.get_ticks_msec() > deadline) return false;
		await nextFrame(tree);
	}
	return true;
}

async function milliseconds(tree: SceneTree, count: number): Promise<void> {
	const end = Time.get_ticks_msec() + count;
	await within(tree, () => Time.get_ticks_msec() >= end);
}

function record(value: unknown): Record<string, unknown> {
	return typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {};
}

// The extension's NativeBridgePeer, which godot.d.ts doesn't declare.
class Peer {
	readonly object: RefCounted;

	constructor() {
		const made = ClassDB.instantiate('NativeBridgePeer');
		if (!(made instanceof RefCounted)) throw new Error('the native_bridge_peer extension registered no NativeBridgePeer');
		this.object = made;
	}

	value(method: string, ...args: (string | number)[]): unknown {
		return this.object.call(method, ...args);
	}

	counts(): Record<string, unknown> {
		return record(this.value('counts'));
	}
}

type Reply = { readonly kind: string; readonly value: unknown };

function isReply(data: unknown): data is Reply {
	return typeof data === 'object' && data !== null && 'kind' in data && typeof data.kind === 'string';
}

class Inbox {
	readonly worker = new Worker(WORKER);
	readonly replies: Reply[] = [];
	readonly errors: string[] = [];
	// The 64 KB 'bulk' messages the worker sent, which are not replies.
	bulk = 0;

	constructor() {
		this.worker.onmessage = (event) => {
			if (!isReply(event.data)) return;
			if (event.data.kind !== 'bulk') this.replies.push(event.data);
			else if (event.data.value instanceof Uint8Array && event.data.value.byteLength === BULK_BYTES) this.bulk += 1;
		};
		this.worker.addEventListener('error', (event) => {
			event.preventDefault();
			this.errors.push(`${event.message}\n${event.stack}`);
		});
	}

	send(kind: string, name: string, label = ''): number {
		this.worker.postMessage({ kind, name, label });
		return this.replies.length;
	}

	sendBulk(): void {
		this.worker.postMessage({ kind: 'bulk', name: '', label: '', bytes: new Uint8Array(BULK_BYTES) });
	}

	async answer(tree: SceneTree, from: number): Promise<unknown> {
		await within(tree, () => this.replies.length > from || this.errors.length > 0);
		return this.errors.length > 0 ? this.errors.join(' | ') : this.replies[from]?.value;
	}

	ask(tree: SceneTree, kind: string, name: string, label = ''): Promise<unknown> {
		return this.answer(tree, this.send(kind, name, label));
	}
}

export default class NativeBridgeSuite extends Node {
	override _ready(): void {
		void this.run();
	}

	async run(): Promise<void> {
		const tree = this.get_tree();
		// runGodot (../../websocket/run-websocket.ts) aborts runs that emit no start/result line within 60 s.
		print('[typescript-test] start');
		try {
			await bridgeTests(tree);
		} catch (error) {
			check('the bridge tests ran without an uncaught exception', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
		}
		print(`[typescript-test] end passed=${passed} failed=${failed}`);
		tree.quit(failed === 0 ? 0 : 1);
	}
}

async function bridgeTests(tree: SceneTree): Promise<void> {
	const peer = new Peer();
	equal('TypeScript has not published the bridge when an extension listed before it initializes', peer.value('saw_bridge_at_scene_init'), false);
	equal('the extension finds the bridge on the main thread once every extension initialized', peer.value('find_bridge'), true);
	equal('no shared region is open to begin with', statistics(), { shared_regions: 0, open_region_mappings: 0 });
	const inbox = new Inbox();
	equal('a worker\'s openSharedMemory refuses a name no open region has, and a call with no name', await inbox.ask(tree, 'open-missing', 'bridge-missing'), {
		type: 'function',
		missing: "TypeError: openSharedMemory('bridge-missing'): no shared region of that name is open; another extension creates one with create_shared_region (addons/typescript/include/typescript_native_bridge.h)",
		'no name': "TypeError: openSharedMemory needs a region's name",
	});
	await streaming(tree, peer, inbox);
	inbox.worker.terminate();
	await closingWhileMapped(tree);
	await terminatingDuringNotifications(tree);
	await contention(tree);
	await waitingAcrossWorkers(tree);
	await limits(tree);
	equal('no shared region is open, nor mapped, at the end', statistics(), { shared_regions: 0, open_region_mappings: 0 });
}

// 400 frames of 160 float32 samples go to the worker and back through the region, each way with a notification.
async function streaming(tree: SceneTree, peer: Peer, inbox: Inbox): Promise<void> {
	const id = peer.value('create_stream_region', 'bridge-stream');
	check('create_shared_region returns the region\'s id', typeof id === 'number' && id > 0, String(id));
	const refused = new Peer();
	refused.value('find_bridge');
	announceExpectedError('create_shared_region with the name of an open region');
	equal('create_shared_region refuses the name of an open region', refused.value('create_region', 'bridge-stream', 64, 0), 0);
	announceExpectedError('create_shared_region with an empty name');
	equal('create_shared_region refuses an empty name', refused.value('create_region', '', 64, 0), 0);
	announceExpectedError('create_shared_region with byte_length 0');
	equal('create_shared_region refuses byte_length 0', refused.value('create_region', 'bridge-empty', 0, 0), 0);
	equal('a worker maps the region as a SharedArrayBuffer', await inbox.ask(tree, 'stream', 'bridge-stream'), {
		shared: true,
		bytes: 328192,
		ringFrames: 256,
		frameSamples: 160,
		tag: '[object SharedMemoryRegion]',
	});
	equal('runtime_statistics counts the region and its mapping', statistics(), { shared_regions: 1, open_region_mappings: 1 });
	peer.value('start_stream', STREAM_FRAMES, 1000);
	check('the extension\'s audio thread streams its frames', await within(tree, () => peer.value('is_finished') === true));
	const counts = peer.counts();
	equal('every frame comes back from the worker, each sample as the worker computed it', [counts.frames_sent, counts.frames_verified, counts.sample_errors], [STREAM_FRAMES, STREAM_FRAMES, 0]);
	const callbacks = Number(counts.callbacks_entered);
	check('the worker\'s region.notify() calls the extension\'s on_worker_notify', callbacks > 0 && callbacks === counts.callbacks_left, JSON.stringify(counts));
	const worker = record(await inbox.ask(tree, 'stream-done', ''));
	check('notify_shared_region wakes the worker\'s onnotify', worker.frames === STREAM_FRAMES && Number(worker.wakes) > 0, JSON.stringify(worker));
	equal('region.close() unmaps the region', statistics(), { shared_regions: 1, open_region_mappings: 0 });
	equal('close_shared_region returns with no on_worker_notify under way', record(peer.value('close_region')).under_way_after_close, 0);
	equal('runtime_statistics counts no region once it closed', statistics(), { shared_regions: 0, open_region_mappings: 0 });
}

// The extension closes the region, and frees on_worker_notify's user_data at once, while the worker goes on reading and
// writing the region's memory and calling region.notify().
async function closingWhileMapped(tree: SceneTree): Promise<void> {
	const peer = new Peer();
	peer.value('find_bridge');
	// Each on_worker_notify sleeps 500 µs, so a close usually finds one under way.
	const id = peer.value('create_region', 'bridge-closing', 64 * 1024, 500);
	check('the extension creates the region it will close', typeof id === 'number' && id > 0, String(id));
	peer.value('write_int32', 1, MARKER);
	const inbox = new Inbox();
	equal('a worker maps it and starts writing and notifying', await inbox.ask(tree, 'scribble', 'bridge-closing'), { marker: MARKER, floats: (64 * 1024 - 64) / 4 });
	await within(tree, () => Number(peer.counts().callbacks_entered) >= 20);
	const closed = record(peer.value('close_region'));
	const enteredAtClose = peer.counts().callbacks_entered;
	equal('close_shared_region returns once no on_worker_notify is under way', closed.under_way_after_close, 0);
	equal('the closed region is no longer counted, and the worker still maps it', statistics(), { shared_regions: 0, open_region_mappings: 1 });
	equal('the worker reads and writes the memory 50 turns after the close, and can\'t open the region again', await inbox.ask(tree, 'closed', 'bridge-closing'), {
		turnsAfterClose: 50,
		mismatches: 0,
		marker: MARKER,
		reopened: "TypeError: openSharedMemory('bridge-closing'): no shared region of that name is open; another extension creates one with create_shared_region (addons/typescript/include/typescript_native_bridge.h)",
	});
	equal('no on_worker_notify runs after close_shared_region returned, so its freed user_data is never read', peer.counts().callbacks_entered, enteredAtClose);
	equal('the worker\'s close() unmaps the closed region', statistics(), { shared_regions: 0, open_region_mappings: 0 });
	inbox.worker.terminate();
}

// terminate() ends a worker while the extension notifies its region every 200 µs.
async function terminatingDuringNotifications(tree: SceneTree): Promise<void> {
	const peer = new Peer();
	peer.value('find_bridge');
	const id = peer.value('create_region', 'bridge-storm', 64, 0);
	check('the extension creates the region it will notify', typeof id === 'number' && id > 0, String(id));
	const inbox = new Inbox();
	const from = inbox.send('storm', 'bridge-storm');
	await within(tree, () => statistics().open_region_mappings === 1 || inbox.errors.length > 0);
	peer.value('start_notifying', 200);
	equal('the worker\'s onnotify runs at the extension\'s notifications', await inbox.answer(tree, from), 50);
	inbox.worker.terminate();
	equal('terminate() unmaps the worker\'s region at once', statistics(), { shared_regions: 1, open_region_mappings: 0 });
	const before = Number(peer.counts().notifications_sent);
	await milliseconds(tree, 40);
	check('the extension goes on notifying the region no worker maps', Number(peer.counts().notifications_sent) > before);
	equal('the extension closes the region', record(peer.value('close_region')).under_way_after_close, 0);
}

// A thread notifies a region without sleeping while two workers map and unmap it and trade 64 KB messages with the main
// thread. Then the region closes while both still map it, a second region takes another slot, and once every mapping
// of the two is gone, a third region reuses the first's slot.
async function contention(tree: SceneTree): Promise<void> {
	const producer = new Peer();
	producer.value('find_bridge');
	const first = new Peer();
	first.value('find_bridge');
	const firstId = Number(first.value('create_region', 'bridge-churn', 64, 0));
	producer.value('set_notified_region', firstId);
	producer.value('start_notifying', 0);
	// `old` keeps mapping the first region after it closes; `fresh` maps the second too.
	const old = new Inbox();
	const fresh = new Inbox();
	const workers = [old, fresh];
	const asked = workers.map((inbox) => inbox.send('churn', 'bridge-churn', 'kept'));
	const answered = () => workers.every((inbox, at) => inbox.replies.length > (asked[at] ?? 0) || inbox.errors.length > 0);
	const deadline = Time.get_ticks_msec() + SECONDS * 1000;
	while (!answered() && Time.get_ticks_msec() < deadline) {
		for (const inbox of workers) for (let message = 0; message < 4; message++) inbox.sendBulk();
		await nextFrame(tree);
	}
	const churned = await Promise.all(workers.map((inbox, at) => inbox.answer(tree, asked[at] ?? 0)));
	equal('two workers each map, are notified and unmap a region 200 times while a thread notifies it without sleeping', churned, [
		{ rounds: CHURN_ROUNDS, receivedBulk: true },
		{ rounds: CHURN_ROUNDS, receivedBulk: true },
	]);
	equal('each worker sends the main thread its 64 KB messages meanwhile', workers.map((inbox) => inbox.bulk), [CHURN_ROUNDS, CHURN_ROUNDS]);
	equal('the notifications reach the mappings current after the churn', await Promise.all(workers.map((inbox) => inbox.ask(tree, 'next-notify', '', 'kept'))), [true, true]);
	equal('runtime_statistics counts the region and its two mappings', statistics(), { shared_regions: 1, open_region_mappings: 2 });

	equal('the extension closes the region both workers map', record(first.value('close_region')).under_way_after_close, 0);
	await old.ask(tree, 'settle', '', 'kept');
	await milliseconds(tree, 40);
	equal('notifying the closed region wakes no worker that still maps it', await old.ask(tree, 'wakes', '', 'kept'), 0);
	const second = new Peer();
	second.value('find_bridge');
	const secondId = Number(second.value('create_region', 'bridge-churn', 64, 0));
	check('a region made while a closed one is still mapped takes another slot', secondId > 0 && secondId % REGION_SLOTS !== firstId % REGION_SLOTS, `${firstId}, then ${secondId}`);
	producer.value('set_notified_region', secondId);
	equal('a worker maps the second region', await fresh.ask(tree, 'map', 'bridge-churn', 'fresh'), true);
	equal('the thread\'s notifications reach the second region\'s mapping', await fresh.ask(tree, 'next-notify', '', 'fresh'), true);
	await milliseconds(tree, 40);
	equal('no mapping of the closed region sees the second region\'s notifications', await old.ask(tree, 'wakes', '', 'kept'), 0);

	for (const [inbox, label] of [[old, 'kept'], [fresh, 'kept'], [fresh, 'fresh']] as const) await inbox.ask(tree, 'close', '', label);
	second.value('close_region');
	equal('no region is open, nor mapped, once the workers close their mappings', statistics(), { shared_regions: 0, open_region_mappings: 0 });
	// The first region's id, which names no open region, while a third region takes the first's slot.
	producer.value('set_notified_region', firstId);
	const third = new Peer();
	third.value('find_bridge');
	const thirdId = Number(third.value('create_region', 'bridge-churn', 64, 0));
	check('a region made once the closed region\'s mappings are gone reuses its slot, with a new id', thirdId > 0 && thirdId !== firstId && thirdId % REGION_SLOTS === firstId % REGION_SLOTS, `${firstId}, then ${thirdId}`);
	equal('a worker maps the third region', await old.ask(tree, 'map', 'bridge-churn', 'reused'), true);
	await milliseconds(tree, 40);
	equal('notifications of the first region\'s id never reach the region that reused its slot', await old.ask(tree, 'wakes', '', 'reused'), 0);
	producer.value('set_notified_region', thirdId);
	equal('notifications of the third region\'s own id reach it', await old.ask(tree, 'next-notify', '', 'reused'), true);
	producer.value('close_region');
	await old.ask(tree, 'close', '', 'reused');
	third.value('close_region');
	for (const inbox of workers) inbox.worker.terminate();
}

// One worker waits with Atomics.waitAsync on a region's memory, and another, mapping the same region, wakes it with
// Atomics.notify: V8 posts the waiter a task, which must wake its idle thread.
async function waitingAcrossWorkers(tree: SceneTree): Promise<void> {
	const peer = new Peer();
	peer.value('find_bridge');
	const id = peer.value('create_region', 'bridge-wait', 64, 0);
	check('the extension creates the region two workers wait and notify on', typeof id === 'number' && id > 0, String(id));
	const waiter = new Inbox();
	const waker = new Inbox();
	equal('a worker waits with Atomics.waitAsync on the region', await waiter.ask(tree, 'wait', 'bridge-wait', 'wait'), { async: true });
	const from = waiter.replies.length;
	equal('another worker\'s Atomics.notify on the region wakes one waiter', await waker.ask(tree, 'store-notify', 'bridge-wait', 'wake'), 1);
	equal('the idle waiter resolves "ok" with no message to wake it', await waiter.answer(tree, from), 'ok');
	waiter.worker.terminate();
	waker.worker.terminate();
	peer.value('close_region');
}

// 64 regions open at once, and 16 mappings of one region.
async function limits(tree: SceneTree): Promise<void> {
	const peers = Array.from({ length: REGION_SLOTS }, () => new Peer());
	const ids = peers.map((peer, at) => {
		peer.value('find_bridge');
		return peer.value('create_region', `bridge-limit-${at}`, 64, 0);
	});
	check('64 regions can be open at once', ids.every((id) => typeof id === 'number' && id > 0), JSON.stringify(ids));
	const extra = new Peer();
	extra.value('find_bridge');
	announceExpectedError('create_shared_region with 64 regions open');
	equal('create_shared_region refuses a 65th region', extra.value('create_region', 'bridge-limit-extra', 64, 0), 0);
	for (const peer of peers) peer.value('close_region');

	const peer = new Peer();
	peer.value('find_bridge');
	peer.value('create_region', 'bridge-mappings', 64, 0);
	const inbox = new Inbox();
	equal('a region has 16 mappings at most, and openSharedMemory says so', await inbox.ask(tree, 'map-all', 'bridge-mappings'), {
		mapped: REGION_SUBSCRIBERS,
		refused: "TypeError: openSharedMemory('bridge-mappings'): 16 mappings of the region are open, the most a region can have across every worker; a region.close() ends one",
	});
	inbox.worker.terminate();
	peer.value('close_region');
}
